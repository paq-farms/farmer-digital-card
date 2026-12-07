// Dashboard: every number comes from /api/dashboard (database at request time).
import {
  h, mount, t, icon, callout, filterBar, pageHead, segmented, fmtDate, label, todayIST, addDays,
  GET, can, setTitle, renderChart, chartTable, SERIES, session,
} from './common.js';
import { refreshLookups } from '../offline.js';
import { sampleFilterFields } from './samples.js';

const EMPTY_LOOKUPS = { locations: [], dcs: [], collectors: [], parameters: [] };

export async function render(el) {
  setTitle(t('Dashboard'));
  const lookups = await refreshLookups().catch(() => EMPTY_LOOKUPS);
  const today = todayIST();
  const initial = { date_from: addDays(today, -29), date_to: today };
  const body = h('div');
  const fields = sampleFilterFields(lookups).filter((f) => f.name !== 'q');
  if (lookups.collectors.length && session.user.role !== 'COLLECTOR') fields.push({ name: 'collector_id', label: 'Collector', type: 'select', options: lookups.collectors.map((c) => [c.id, `${c.full_name} (${c.user_code})`]) });
  const fb = filterBar(fields, (p) => load(p), initial);
  const quality = { parameter: 'fat', source: 'prompt_analyser' };
  let filters = initial;

  mount(el,
    pageHead(t('Dashboard'), 'Live figures from recorded data. Experimental-study samples are excluded.',
      can('samples.create') ? h('a', { class: 'btn btn-primary', href: '#/collect' }, icon('plus'), t('New Sample')) : null),
    h('section', { class: 'card', style: { marginBottom: '16px' } }, fb.el),
    body);

  async function load(p) {
    filters = p;
    mount(body, h('div', { class: 'loading' }, t('Loading…')));
    const d = await GET('/api/dashboard', { ...p, quality_source: quality.source });
    draw(d);
  }

  function link(q) {
    const base = { ...Object.fromEntries(Object.entries(filters).filter(([, v]) => v)), ...q };
    return `#/samples?${new URLSearchParams(base)}`;
  }

  function draw(d) {
    const k = d.kpis;
    const pct = (a, b) => (b ? Math.round((a / b) * 100) : 0);
    const tile = (lbl, value, sub, href, tone = '') => h(href ? 'a' : 'div', { class: `tile ${tone}`, href },
      h('div', { class: 'label' }, t(lbl)), h('div', { class: 'value' }, typeof value === 'number' ? value.toLocaleString('en-IN') : value), sub ? h('div', { class: 'sub' }, sub) : null);
    const period = `${fmtDate(d.filters.date_from)} – ${fmtDate(d.filters.date_to)}`;

    const tiles = h('div', { class: 'tiles' },
      tile('Locations', k.locations, `${k.dcs_centres} DCS`, can('master.read') ? '#/locations' : null, 'accent'),
      tile('Farmers', k.farmers, 'active', can('master.read') ? '#/farmers' : null),
      tile('Animals / Cows', k.animals, 'active', can('master.read') ? '#/animals' : null),
      tile('Samples', k.samples_total, period, link({})),
      tile('Samples today', k.samples_today, `${t('Morning')} ${k.morning_today} · ${t('Evening')} ${k.evening_today}`, link({ date_from: today, date_to: today })),
      tile('Morning / Evening', `${k.morning} / ${k.evening}`, 'samples in the period', null),
      tile('Tested (analyser)', k.tested, `${pct(k.tested, k.samples_total)}% of samples`, null),
      tile('Pending testing', k.pending_testing, 'no analyser reading yet', link({ pending: 'analyser' }), k.pending_testing ? 'warn' : ''),
      tile('B469 scanned', k.b469_scanned_samples, `${k.b469_scans} real scans`, null),
      tile('B469 pending', k.b469_pending, 'no real scan yet', link({ pending: 'b469' }), k.b469_pending ? 'warn' : ''),
      tile('Sent to lab', k.lab_dispatched, `${k.lab_pending} awaiting result`, can('labs.read') ? '#/lab' : null),
      tile('Lab reports', k.lab_reported, `${pct(k.lab_reported, k.lab_dispatched)}% of dispatched`, null),
      tile('Pending verification', k.verification_pending, `${k.verified} verified`, link({ pending: 'verification' }), k.verification_pending ? 'warn' : ''),
      tile('Open data flags', k.open_flags, 'errors & warnings', can('qc.read') ? '#/quality' : null, k.open_flags ? 'crit' : ''));

    // schedule progress today
    const sched = (name, s) => {
      const p = pct(s.completed, s.expected);
      return h('div', null,
        h('div', { class: 'row', style: { justifyContent: 'space-between' } }, h('b', null, t(name)),
          h('span', { class: 'small' }, s.expected ? `${s.completed} / ${s.expected} ${t('collected')}` : t('No collections scheduled'))),
        h('div', { class: 'progress', role: 'progressbar', 'aria-valuenow': p, 'aria-valuemin': 0, 'aria-valuemax': 100 }, h('span', { style: { width: `${p}%` } })),
        s.missed ? h('div', { class: 'small', style: { color: 'var(--crit-ink)', marginTop: '4px' } }, `⚠ ${s.missed} ${t('missed')}`) : null);
    };
    const schedCard = h('section', { class: 'card' },
      h('div', { class: 'card-head' }, h('div', null, h('h2', null, t("Today's collection schedule")), h('p', null, fmtDate(today))),
        can('schedules.read') ? h('a', { class: 'btn btn-ghost btn-sm', href: '#/schedule' }, t('Open calendar')) : null),
      h('div', { class: 'stack' }, sched('Morning', d.schedule_today.morning), sched('Evening', d.schedule_today.evening)));

    // pipeline completion meters
    const meter = (lbl, a, b) => {
      const p = pct(a, b);
      return h('div', null, h('div', { class: 'row', style: { justifyContent: 'space-between' } }, h('span', null, t(lbl)), h('span', { class: 'small' }, `${a} / ${b} · ${p}%`)),
        h('div', { class: 'progress' }, h('span', { style: { width: `${p}%` } })));
    };
    const pipeline = h('section', { class: 'card' },
      h('div', { class: 'card-head' }, h('div', null, h('h2', null, t('Data completeness')), h('p', null, 'Share of samples in the period with each kind of data'))),
      h('div', { class: 'stack' },
        meter('Analyser readings', k.tested, k.samples_total),
        meter('B469 scans', k.b469_scanned_samples, k.samples_total),
        meter('Sent to reference lab', k.lab_dispatched, k.samples_total),
        meter('Lab results received', k.lab_reported, k.lab_dispatched),
        meter('Verified', k.verified, k.samples_total)));

    const chartCard = (title, sub, box, table, extra) => h('section', { class: 'card' },
      h('div', { class: 'card-head' }, h('div', null, h('h2', null, t(title)), sub ? h('p', null, sub) : null), extra || null), box, table);

    // 1. daily morning/evening
    const daily = d.charts.daily;
    const dailyBox = h('div', { class: 'chart-box' });
    const dailySeries = [{ label: t('Morning'), data: daily.map((x) => x.morning) }, { label: t('Evening'), data: daily.map((x) => x.evening) }];
    const dailyLabels = daily.map((x) => fmtDate(x.date).slice(0, 6));

    // 2. by location
    const loc = d.charts.by_location;
    const locBox = h('div', { class: 'chart-box', style: { height: `${Math.max(180, loc.length * 26 + 40)}px` } });
    const locLabels = loc.map((x) => `${x.location_code} ${x.village_name}`);

    // 3. milk type
    const order = ['cow', 'buffalo', 'mixed'];
    const mt = order.map((m) => d.charts.by_milk_type.find((x) => x.milk_type === m)?.n || 0);
    const mtBox = h('div', { class: 'chart-box' });

    // 4. status
    const STAT = ['collected', 'tested', 'sent_to_lab', 'lab_received', 'lab_reported', 'verified', 'flagged', 'rejected'];
    const st = STAT.map((s) => d.charts.by_status.find((x) => x.status === s)?.n || 0);
    const stBox = h('div', { class: 'chart-box' });

    // 5. quality trend — one parameter at a time (one axis, one unit)
    const qBox = h('div', { class: 'chart-box' });
    const qTable = h('div');
    const params = (lookups.parameters.length ? lookups.parameters : [{ code: 'fat', name: 'Fat', unit: '%' }, { code: 'snf', name: 'SNF', unit: '%' }, { code: 'protein', name: 'Protein', unit: '%' }, { code: 'lactose', name: 'Lactose', unit: '%' }])
      .filter((p) => ['fat', 'snf', 'protein', 'lactose'].includes(p.code));
    const drawQuality = () => {
      const rows = d.charts.quality_trend.filter((x) => x.parameter === quality.parameter);
      const p = params.find((x) => x.code === quality.parameter);
      if (!rows.length) { mount(qBox, h('div', { class: 'empty' }, t('No readings in this period'))); mount(qTable); return; }
      const labels = rows.map((x) => fmtDate(x.date).slice(0, 6));
      const series = [{ label: `${t(p?.name || quality.parameter)} (${p?.unit || ''}) — mean`, data: rows.map((x) => x.mean) }];
      renderChart(qBox, { type: 'line', labels, series, yTitle: `${t(p?.name || '')} ${p?.unit || ''}`, yBeginAtZero: false });
      mount(qTable, chartTable(labels, [...series, { label: 'n', data: rows.map((x) => x.n) }], { labelHead: 'Date' }));
    };
    const paramSeg = segmented(params.map((p) => [p.code, p.name]), quality.parameter, (v) => { quality.parameter = v; drawQuality(); });
    const srcSeg = segmented([['prompt_analyser', 'Prompt analyser'], ['reference_lab', 'Reference laboratory']], quality.source, (v) => { quality.source = v; load(filters); });

    const nothing = !k.samples_total;
    mount(body,
      session.env !== 'production' ? callout(`${session.env.toUpperCase()} environment: figures are computed from demonstration records, not project data.`, 'warn') : null,
      h('div', { style: { height: session.env !== 'production' ? '12px' : 0 } }),
      tiles,
      h('div', { class: 'grid g2', style: { marginBottom: '16px' } }, schedCard, pipeline),
      nothing ? callout('No samples match these filters yet. Charts will appear as soon as samples are recorded.') : h('div', { class: 'grid g2' },
        chartCard('Daily collection', 'Samples per day by session', dailyBox, chartTable(dailyLabels, dailySeries, { labelHead: 'Date' })),
        chartCard('Samples by location', 'Top 20 locations in the period', locBox, chartTable(locLabels, [{ label: 'Samples', data: loc.map((x) => x.n) }], { labelHead: 'Location' })),
        chartCard('Cow / buffalo / mixed', 'Individual and pooled samples by milk type', mtBox, chartTable(order.map((x) => t(label(x))), [{ label: 'Samples', data: mt }], { labelHead: 'Milk type' })),
        chartCard('Sample status', 'Where samples are in the workflow', stBox, chartTable(STAT.map((s) => t(label(s))), [{ label: 'Samples', data: st }], { labelHead: 'Status' })),
        h('section', { class: 'card spanall' },
          h('div', { class: 'card-head' }, h('div', null, h('h2', null, t('Milk quality trend')), h('p', null, 'Daily mean of effective readings (rejected and superseded readings excluded)'))),
          h('div', { class: 'row', style: { marginBottom: '10px', flexWrap: 'wrap' } }, paramSeg.el, srcSeg.el),
          qBox, qTable)));

    if (nothing) return;
    renderChart(dailyBox, { type: 'bar', labels: dailyLabels, series: dailySeries, stacked: true, yTitle: 'Samples' });
    renderChart(locBox, { type: 'bar', labels: locLabels, series: [{ label: 'Samples', data: loc.map((x) => x.n) }], horizontal: true });
    renderChart(mtBox, { type: 'bar', labels: order.map((x) => t(label(x))), series: [{ label: 'Samples', data: mt, color: SERIES[0] }], yTitle: 'Samples' });
    renderChart(stBox, { type: 'bar', labels: STAT.map((s) => t(label(s))), series: [{ label: 'Samples', data: st, color: SERIES[0] }], yTitle: 'Samples' });
    drawQuality();
  }

  await load(initial);
}

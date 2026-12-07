// Analytics: trends, group comparisons, method comparison vs reference lab, ML dataset export.
// Descriptive statistics only — no model is trained here and no accuracy is claimed.
import {
  h, mount, t, icon, callout, tabs, pageHead, form, busy, fmtDate, label, todayIST, addDays, toast,
  GET, download, can, setTitle, renderChart, chartTable, SOURCES,
} from './common.js';
import { refreshLookups } from '../offline.js';
import { simpleTable } from './samples.js';

export async function render(el, { query }) {
  setTitle(t('Analytics'));
  const lookups = await refreshLookups();
  const panel = h('div');
  const items = [
    { key: 'trend', label: 'Trend' },
    { key: 'groups', label: 'Compare groups' },
    { key: 'method', label: 'Method comparison' },
    can('export.datasets') ? { key: 'dataset', label: 'ML dataset export' } : null,
  ].filter(Boolean);
  const tb = tabs(items, (k) => show(k), query.tab || 'trend');
  mount(el, pageHead(t('Analytics'), 'Descriptive analysis of recorded readings. Rejected and superseded values are excluded; experimental-study samples are excluded unless chosen.'), tb.el, panel);
  const show = (k) => ({ trend, groups, method, dataset }[k])();

  const params = lookups.parameters.map((p) => [p.code, `${p.name} (${p.unit})`]);
  const unitOf = (code) => lookups.parameters.find((p) => p.code === code)?.unit || '';
  const nameOf = (code) => t(lookups.parameters.find((p) => p.code === code)?.name || code);
  const locOpts = lookups.locations.map((l) => [l.id, `${l.location_code} · ${l.village_name}`]);
  const common = (extra = []) => [
    { name: 'parameter', label: 'Parameter', type: 'select', placeholder: false, options: params },
    ...extra,
    { name: 'date_from', label: 'From', type: 'date' }, { name: 'date_to', label: 'To', type: 'date' },
    { name: 'location_id', label: 'Location', type: 'select', options: locOpts },
    { name: 'session', label: 'Session', type: 'select', options: [['morning', t('Morning')], ['evening', t('Evening')]] },
  ];
  const controls = (fields, values, onRun, runLabel = 'Show') => {
    const f = form(fields, { values, columns: 3 });
    const btn = h('button', { class: 'btn btn-primary' }, t(runLabel));
    btn.addEventListener('click', () => busy(btn, () => onRun(f.values())));
    return { el: h('section', { class: 'card', style: { marginBottom: '16px' } }, f.el, h('div', { class: 'row', style: { marginTop: '12px' } }, btn)), f, run: () => btn.click() };
  };
  const clean = (v) => Object.fromEntries(Object.entries(v).filter(([, x]) => x !== null && x !== ''));

  function trend() {
    const out = h('div');
    const c = controls(common([
      { name: 'source', label: 'Source', type: 'select', placeholder: false, options: SOURCES.map(([v, l]) => [v, t(l)]) },
      { name: 'farmer_id', label: 'Farmer', type: 'select', options: lookups.farmers.map((f) => [f.id, `${f.farmer_code} · ${f.full_name}`]) },
      { name: 'animal_id', label: 'Animal', type: 'select', options: lookups.animals.map((a) => [a.id, `${a.animal_code} · ${a.animal_type}`]) },
    ]), { parameter: 'fat', source: 'prompt_analyser', date_from: addDays(todayIST(), -6), date_to: todayIST(), animal_id: query.animal_id || '', farmer_id: query.farmer_id || '' }, async (v) => {
      const r = await GET('/api/analytics/trend', clean(v));
      if (!r.days.length) return mount(out, callout('No readings for this selection. Widen the date range or choose another source.'));
      const labels = r.days.map((d) => fmtDate(d.date).slice(0, 6));
      const series = [{ label: t('Morning'), data: r.days.map((d) => d.morning.mean) }, { label: t('Evening'), data: r.days.map((d) => d.evening.mean) }];
      const box = h('div', { class: 'chart-box tall' });
      mount(out, h('section', { class: 'card' },
        h('div', { class: 'card-head' }, h('div', null, h('h2', null, `${nameOf(r.parameter)} — ${t('daily mean')}`), h('p', null, `${t(SOURCES.find((s) => s[0] === r.source)?.[1] || r.source)} · ${r.scope === 'all' ? 'all matching samples' : r.scope} · ${fmtDate(r.from)} – ${fmtDate(r.to)}`))),
        box,
        simpleTable(['Date', 'Morning n', 'Morning mean', 'Morning SD', 'Evening n', 'Evening mean', 'Evening SD', 'All mean', 'Min', 'Max'],
          r.days.map((d) => [fmtDate(d.date), d.morning.n, d.morning.mean, d.morning.sd, d.evening.n, d.evening.mean, d.evening.sd, d.all.mean, d.all.min, d.all.max]))));
      renderChart(box, { type: 'line', labels, series, yTitle: `${nameOf(r.parameter)} (${unitOf(r.parameter)})`, yBeginAtZero: false });
    });
    mount(panel, c.el, out);
    c.run();
  }

  function groups() {
    const out = h('div');
    const c = controls(common([
      { name: 'source', label: 'Source', type: 'select', placeholder: false, options: SOURCES.map(([v, l]) => [v, t(l)]) },
      { name: 'by', label: 'Compare by', type: 'select', placeholder: false, options: [['session', 'Morning vs evening'], ['milk_type', 'Cow vs buffalo vs mixed'], ['breed', 'Breed'], ['location', 'Location'], ['farmer', 'Farmer']] },
    ]), { parameter: 'fat', source: 'prompt_analyser', by: 'session', date_from: addDays(todayIST(), -29), date_to: todayIST() }, async (v) => {
      const r = await GET('/api/analytics/compare-groups', clean(v));
      if (!r.groups.length) return mount(out, callout('No readings for this selection.'));
      const labels = r.groups.map((g) => t(label(g.group)));
      const box = h('div', { class: 'chart-box', style: { height: `${Math.max(220, r.groups.length * 30 + 60)}px` } });
      mount(out, h('section', { class: 'card' },
        h('div', { class: 'card-head' }, h('div', null, h('h2', null, `${nameOf(r.parameter)} by ${label(r.by).toLowerCase()}`), h('p', null, 'Mean of effective readings; see the table for spread (SD) and sample size (n). Small groups are not reliable.'))),
        box,
        simpleTable(['Group', 'n', 'Mean', 'SD', 'Min', 'Max'], r.groups.map((g) => [t(label(g.group)), g.n, g.mean, g.sd ?? '—', g.min, g.max]))));
      renderChart(box, { type: 'bar', horizontal: true, labels, series: [{ label: `${t('Mean')} ${unitOf(r.parameter)}`, data: r.groups.map((g) => g.mean) }] });
    });
    mount(panel, c.el, out);
    c.run();
  }

  function method() {
    const out = h('div');
    const c = controls(common([
      { name: 'method', label: 'Method under test', type: 'select', placeholder: false, options: [['prompt_analyser', t('Prompt analyser')], ['b469', 'B469'], ['manual', t('Manual entry')], ['other_instrument', t('Other instrument')]] },
    ]), { parameter: 'fat', method: 'prompt_analyser' }, async (v) => {
      const r = await GET('/api/analytics/method-comparison', clean(v));
      const unit = unitOf(r.parameter);
      if (!r.n_pairs) return mount(out, callout(r.note || 'No samples have both a reading from this method and a reference laboratory value yet.'));
      const s = r.stats;
      const tile = (l, val, sub) => h('div', { class: 'tile' }, h('div', { class: 'label' }, t(l)), h('div', { class: 'value' }, val ?? '—'), sub ? h('div', { class: 'sub' }, sub) : null);
      const sc = h('div', { class: 'chart-box tall' }); const ba = h('div', { class: 'chart-box tall' });
      mount(out,
        h('div', { class: 'tiles' }, tile('Paired samples', r.n_pairs), tile('Mean bias', s.bias, `${unit} (method − lab)`), tile('SD of differences', s.sd_diff, unit),
          tile('95% limits of agreement', s.loa_lower !== null ? `${s.loa_lower} … ${s.loa_upper}` : '—', unit), tile('MAE', s.mae, unit), tile('RMSE', s.rmse, unit), tile('Pearson r', s.pearson_r, r.n_pairs < 3 ? 'needs ≥ 3 pairs' : null)),
        callout('These are agreement statistics on recorded pairs, not a validated accuracy claim. Use enough samples spanning the full range before drawing conclusions.'),
        h('div', { class: 'grid g2', style: { marginTop: '16px' } },
          h('section', { class: 'card' }, h('div', { class: 'card-head' }, h('div', null, h('h2', null, 'Method vs reference'), h('p', null, `${nameOf(r.parameter)}, ${unit}`))), sc),
          h('section', { class: 'card' }, h('div', { class: 'card-head' }, h('div', null, h('h2', null, 'Bland–Altman'), h('p', null, `Difference vs mean. Bias ${s.bias}; limits ${s.loa_lower ?? '—'} … ${s.loa_upper ?? '—'}`))), ba)),
        h('section', { class: 'card', style: { marginTop: '16px' } }, simpleTable(['Sample ID', 'Method', 'Reference lab', 'Difference'], r.pairs.map((p) => [p.sample_code, p.test, p.reference, p.diff]))));
      renderChart(sc, { scatter: true, series: [{ label: 'Samples', data: r.pairs.map((p) => ({ x: p.reference, y: p.test })) }], xTitle: `${t('Reference laboratory')} (${unit})`, yTitle: `${t(label(r.method))} (${unit})` });
      renderChart(ba, { scatter: true, series: [{ label: 'Samples', data: r.pairs.map((p) => ({ x: +((p.test + p.reference) / 2).toFixed(4), y: p.diff })) }], xTitle: `Mean of methods (${unit})`, yTitle: `Method − lab (${unit})` });
    });
    mount(panel, c.el, out);
    c.run();
  }

  function dataset() {
    const f = form([
      { name: 'date_from', label: 'From', type: 'date' }, { name: 'date_to', label: 'To', type: 'date' },
      { name: 'location_id', label: 'Location', type: 'select', options: locOpts },
      { name: 'dcs_id', label: 'DCS', type: 'select', options: lookups.dcs.map((d) => [d.id, `${d.dcs_code} · ${d.name}`]) },
      { name: 'farmer_id', label: 'Farmer', type: 'select', options: lookups.farmers.map((x) => [x.id, `${x.farmer_code} · ${x.full_name}`]) },
      { name: 'animal_id', label: 'Animal', type: 'select', options: lookups.animals.map((a) => [a.id, a.animal_code]) },
      { name: 'session', label: 'Session', type: 'select', options: [['morning', t('Morning')], ['evening', t('Evening')]] },
      { name: 'milk_type', label: 'Milk type', type: 'select', options: [['cow', t('Cow')], ['buffalo', t('Buffalo')], ['mixed', t('Mixed')]] },
      { name: 'breed', label: 'Breed', type: 'select', options: lookups.breeds.map((b) => [b, b]) },
      { name: 'parameter', label: 'Has parameter', type: 'select', options: params },
      { name: 'instrument_id', label: 'Instrument', type: 'select', options: lookups.instruments.map((i) => [i.id, `${i.instrument_code} · ${i.name}`]) },
      { name: 'laboratory_id', label: 'Laboratory', type: 'select', options: lookups.laboratories.map((l) => [l.id, l.name]) },
      { name: 'device_id', label: 'B469 device', type: 'select', options: lookups.b469_devices.map((d) => [d.id, d.device_code]) },
      { name: 'purpose', label: 'Samples', type: 'select', placeholder: false, options: [['', 'Routine only'], ['experimental', 'Experimental only'], ['all', 'Routine + experimental']] },
      { name: 'verified_only', label: 'Verified samples only', type: 'checkbox' },
      { name: 'include_simulated', label: 'Include simulated B469 scans (development only)', type: 'checkbox' },
    ], { columns: 3, values: { purpose: '' } });
    const params0 = () => { const v = clean(f.values()); for (const k of ['verified_only', 'include_simulated']) v[k] = v[k] ? 'true' : undefined; return v; };
    const dl = (format, part) => (e) => busy(e.currentTarget, async () => { const n = await download('/api/analytics/dataset', { ...params0(), format, part }); toast(`Downloaded ${n}`); });
    const parts = ['samples_wide', 'measurements_long', 'b469_scans_raw', 'b469_preprocessed', 'b469_devices', 'b469_calibrations', 'experiments'];
    mount(panel, h('section', { class: 'card' },
      h('div', { class: 'card-head' }, h('div', null, h('h2', null, 'Machine-learning dataset'), h('p', null, 'Exports recorded data only. Raw spectra, preprocessed spectra, calibrations, analyser values and laboratory values are kept in separate sheets/columns. No model is trained by the platform.'))),
      f.el,
      h('div', { class: 'divider' }),
      h('div', { class: 'row', style: { flexWrap: 'wrap' } },
        h('button', { class: 'btn btn-primary', onclick: dl('xlsx') }, icon('download'), 'Excel workbook (all sheets)'),
        h('button', { class: 'btn btn-ghost', onclick: dl('json') }, icon('download'), 'JSON (all parts)')),
      h('div', { class: 'row', style: { flexWrap: 'wrap', marginTop: '10px' } }, h('span', { class: 'small muted' }, 'CSV by part:'),
        parts.map((p) => h('button', { class: 'btn btn-ghost btn-sm', onclick: dl('csv', p) }, p))),
      can('b469.raw') ? null : callout('Your role cannot export raw B469 spectral values; scan metadata is included without raw channels.', 'warn')));
  }

  show(query.tab || (query.animal_id || query.farmer_id ? 'trend' : 'trend'));
}

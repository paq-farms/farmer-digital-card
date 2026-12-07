// Reports & export: pick a report, set filters, preview on screen, download PDF / Excel / CSV / JSON.
import {
  h, mount, t, icon, callout, pageHead, form, busy, toast, fmtNum, todayIST, addDays, SAMPLE_TYPES,
  GET, download, can, setTitle,
} from './common.js';
import { refreshLookups } from '../offline.js';

const DESCR = {
  daily: 'One day: samples, readings and status per session.',
  weekly: 'Seven-day summary with daily breakdown.',
  monthly: 'Calendar-month summary with daily breakdown.',
  location: 'Counts and completeness per location.',
  dcs: 'Counts and completeness per DCS centre.',
  farmer: 'Per farmer: samples, completeness and mean fat / SNF / protein.',
  animal: 'Per animal: samples and mean composition.',
  session: 'Morning vs evening parameter statistics.',
  quality: 'Parameter statistics (n, mean, SD, min, max).',
  b469: 'B469 scans per device, status and repeat counts.',
  lab_comparison: 'Prompt / B469 vs reference laboratory, per sample and in summary.',
  data_quality: 'Open and resolved data-quality flags by rule.',
  experiment: 'Protocol, samples and observations of one experimental study.',
  progress: 'Overall project progress: registry, collection, schedule completion.',
};

export async function render(el, { query }) {
  setTitle(t('Reports & Export'));
  const [list, lookups] = await Promise.all([GET('/api/reports'), refreshLookups().catch(() => ({ locations: [], dcs: [], farmers: [], animals: [] }))]);
  const studies = list.some((r) => r.key === 'experiment') && can('studies.read') ? await GET('/api/studies').catch(() => []) : [];
  let current = query.report && list.find((r) => r.key === query.report) ? query.report : list[0]?.key;
  const picker = h('div', { class: 'stack', style: { gap: '6px' } });
  const right = h('div');
  mount(el, pageHead(t('Reports & Export'), 'Every report is computed from current records. Downloads are logged in the audit trail.'),
    h('div', { class: 'grid', style: { gridTemplateColumns: 'minmax(220px,300px) minmax(0,1fr)' } }, h('section', { class: 'card' }, picker), right));
  if (window.matchMedia('(max-width: 860px)').matches) el.querySelector('.grid').style.gridTemplateColumns = '1fr';

  const drawPicker = () => mount(picker, list.map((r) => h('button', {
    class: `btn ${r.key === current ? 'btn-primary' : 'btn-ghost'}`, style: { justifyContent: 'flex-start', textAlign: 'left', whiteSpace: 'normal' },
    onclick: () => { current = r.key; drawPicker(); open(); },
  }, icon('file'), t(r.title))));

  function fieldsFor(key) {
    const loc = { name: 'location_id', label: 'Location', type: 'select', options: lookups.locations.map((l) => [l.id, `${l.location_code} · ${l.village_name}`]) };
    const dcs = { name: 'dcs_id', label: 'DCS', type: 'select', options: lookups.dcs.map((d) => [d.id, `${d.dcs_code} · ${d.name}`]) };
    const range = [{ name: 'date_from', label: 'From', type: 'date' }, { name: 'date_to', label: 'To', type: 'date' }];
    const more = [
      { name: 'session', label: 'Session', type: 'select', options: [['morning', t('Morning')], ['evening', t('Evening')]] },
      { name: 'sample_type', label: 'Sample type', type: 'select', options: SAMPLE_TYPES.map(([v, l]) => [v, t(l)]) },
    ];
    if (key === 'daily') return [{ name: 'date', label: 'Date', type: 'date', required: true }, loc, dcs, ...more];
    if (key === 'monthly') return [{ name: 'month', label: 'Month', type: 'month', required: true }, loc, dcs];
    if (key === 'experiment') return [{ name: 'study_id', label: 'Study', type: 'select', required: true, options: studies.map((s) => [s.id, `${s.study_code} · ${s.name}`]) }];
    const base = [...range, loc, dcs, ...more];
    if (key === 'farmer') base.push({ name: 'farmer_id', label: 'Farmer', type: 'select', options: lookups.farmers.map((f) => [f.id, `${f.farmer_code} · ${f.full_name}`]) });
    if (key === 'animal') base.push({ name: 'animal_id', label: 'Animal', type: 'select', options: lookups.animals.map((a) => [a.id, a.animal_code]) });
    if (key === 'session' || key === 'quality') base.push({ name: 'source', label: 'Source', type: 'select', placeholder: false, options: [['prompt_analyser', t('Prompt analyser')], ['reference_lab', t('Reference laboratory')], ['manual', t('Manual entry')], ['other_instrument', t('Other instrument')], ['b469', 'B469']] });
    return base;
  }
  function defaultsFor(key) {
    const today = todayIST();
    if (key === 'daily') return { date: today };
    if (key === 'monthly') return { month: today.slice(0, 7) };
    if (key === 'weekly') return { date_from: addDays(today, -6), date_to: today };
    if (key === 'experiment') return { study_id: studies[0]?.id || '' };
    return { date_from: addDays(today, -29), date_to: today, source: 'prompt_analyser' };
  }

  function open() {
    const def = list.find((r) => r.key === current);
    if (!def) return mount(right, callout('No reports are available for your role.'));
    const f = form(fieldsFor(current), { values: defaultsFor(current), columns: 3 });
    const out = h('div');
    const params = () => Object.fromEntries(Object.entries(f.values()).filter(([, v]) => v !== null && v !== ''));
    const dl = (format) => (e) => busy(e.currentTarget, async () => { if (!f.validate()) return; const n = await download(`/api/reports/${current}`, { ...params(), format }); toast(`Downloaded ${n}`); });
    const preview = h('button', { class: 'btn btn-primary' }, t('Preview'));
    preview.addEventListener('click', () => busy(preview, async () => {
      if (!f.validate()) return;
      mount(out, h('div', { class: 'loading' }, t('Loading…')));
      const r = await GET(`/api/reports/${current}`, { ...params(), format: 'view' });
      mount(out, renderSections(r));
    }));
    mount(right, h('section', { class: 'card' },
      h('div', { class: 'card-head' }, h('div', null, h('h2', null, t(def.title)), h('p', null, DESCR[current] || ''))),
      current === 'experiment' && !studies.length ? callout('No experimental studies exist yet.') : f.el,
      h('div', { class: 'row', style: { marginTop: '14px', flexWrap: 'wrap' } }, preview,
        h('button', { class: 'btn btn-ghost', onclick: dl('pdf') }, icon('download'), 'PDF'),
        h('button', { class: 'btn btn-ghost', onclick: dl('xlsx') }, icon('download'), 'Excel'),
        h('button', { class: 'btn btn-ghost', onclick: dl('csv') }, icon('download'), 'CSV'),
        h('button', { class: 'btn btn-ghost', onclick: dl('json') }, icon('download'), 'JSON'))),
    out);
    preview.click();
  }

  drawPicker();
  open();
}

export function renderSections(r) {
  return h('div', { class: 'stack', style: { marginTop: '16px' } },
    r.environment && r.environment !== 'production' ? callout(`${r.environment.toUpperCase()} ENVIRONMENT — demonstration data, not project data.`, 'warn') : null,
    r.subtitle ? h('p', { class: 'muted small', style: { margin: 0 } }, r.subtitle) : null,
    r.sections.map((s) => h('section', { class: 'card' },
      s.heading ? h('h3', { style: { marginBottom: '10px' } }, s.heading) : null,
      s.summary ? h('div', { class: 'tiles', style: { marginBottom: s.columns ? '12px' : 0 } }, s.summary.map(([k, v]) => h('div', { class: 'tile' }, h('div', { class: 'label' }, k), h('div', { class: 'value', style: { fontSize: '1.3rem' } }, fmtNum(v))))) : null,
      s.columns ? (s.rows.length ? h('div', { class: 'table-wrap', style: { maxHeight: '480px' } }, h('table', { class: 'tbl' },
        h('thead', null, h('tr', null, s.columns.map((c) => h('th', null, c.label)))),
        h('tbody', null, s.rows.slice(0, 500).map((row) => h('tr', null, s.columns.map((c) => h('td', { class: typeof row[c.key] === 'number' ? 'r' : '' }, fmtNum(row[c.key])))))))) : h('div', { class: 'empty' }, 'No rows')) : null,
      s.rows && s.rows.length > 500 ? h('p', { class: 'small muted' }, `Showing 500 of ${s.rows.length} rows — download for the full table.`) : null,
      s.note ? h('p', { class: 'small muted', style: { marginTop: '8px' } }, s.note) : null)));
}

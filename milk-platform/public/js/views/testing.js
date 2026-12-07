// Milk Testing: enter analyser readings, import instrument files, verify readings.
import {
  h, mount, t, icon, badge, toast, showError, busy, modal, callout, dataTable, filterBar, tabs, pageHead, importDialog,
  fmtDate, fmtDateTime, label, sourceLabel, SOURCES, exporter, addDays, todayIST, confirmDialog,
  GET, POST, can, navigate, setTitle,
} from './common.js';
import { refreshLookups } from '../offline.js';
import { readingsForm } from './readings.js';

export async function render(el, { query }) {
  setTitle(t('Milk Testing'));
  const lookups = await refreshLookups();
  const panel = h('div');
  const items = [
    can('measurements.create') ? { key: 'enter', label: 'Enter readings' } : null,
    { key: 'register', label: 'Measurement register' },
    can('measurements.verify') ? { key: 'verify', label: 'Verification queue' } : null,
  ].filter(Boolean);
  const tb = tabs(items, (k) => show(k), query.tab || items[0].key);
  mount(el,
    pageHead(t('Milk Testing'), 'Prompt analyser, manual and other instrument readings. Original values are never overwritten.',
      can('measurements.import') ? h('button', { class: 'btn btn-ghost', onclick: () => importDialog({
        title: 'Import analyser / instrument readings', url: '/api/measurements/import', templateUrl: '/api/measurements/import/template',
        note: 'One row per reading: sample_code, parameter (fat, snf, protein, lactose, density, added_water, temperature, freezing_point, conductivity, ph, total_solids, acidity), value, unit, source, instrument_code, test_datetime, method. Rows outside plausible ranges are refused unless you tick the box below.',
        extraFields: [{ name: 'confirm_out_of_range', label: 'Save out-of-range values (flagged for review)', type: 'checkbox' }],
        onDone: () => show('register'),
      }) }, icon('upload'), 'Import file') : null),
    tb.el, panel);

  async function show(k) {
    if (k === 'enter') return enter();
    if (k === 'register') return register({});
    if (k === 'verify') return register({ verification_status: 'pending' }, true);
  }

  async function enter() {
    const codeIn = h('input', { class: 'input', placeholder: 'Scan or type Sample ID, e.g. S261207M-U3-001', value: query.sample || '' });
    const formBox = h('div');
    const open = async (code) => {
      try {
        const s = await GET(`/api/samples/by-code/${encodeURIComponent(code.trim())}`);
        mount(formBox, h('section', { class: 'card' }, h('div', { class: 'card-head' }, h('div', null, h('h2', null, `${t('Enter analyser readings')} · ${s.sample_code}`),
          h('p', null, `${s.farmer_code || 'pooled'} ${s.animal_code ? '· ' + s.animal_code : ''} · ${fmtDate(s.collection_date)} ${t(label(s.session))}`)),
        h('a', { class: 'btn btn-ghost btn-sm', href: `#/samples/${s.id}` }, 'Open sample')),
        s.measurements.filter((m) => m.source !== 'reference_lab').length ? callout(`This sample already has ${s.measurements.filter((m) => m.source !== 'reference_lab').length} reading(s). New readings are added alongside them; use Correct on the sample page to fix a wrong value.`, 'warn') : null,
        readingsForm({ sample: s, lookups, onSaved: () => { mount(formBox, callout(`Readings saved for ${s.sample_code}.`, 'good')); codeIn.value = ''; codeIn.focus(); loadPending(); } })));
      } catch (e) { showError(e); }
    };
    codeIn.addEventListener('keydown', (e) => { if (e.key === 'Enter' && codeIn.value.trim()) open(codeIn.value); });
    const pendingBox = h('div');
    async function loadPending() {
      const r = await GET('/api/samples', { pending: 'analyser', date_from: addDays(todayIST(), -7), page_size: 50, sort: 'date', dir: 'desc' });
      mount(pendingBox, r.rows.length ? h('div', { class: 'chips' }, r.rows.map((s) => h('button', { class: 'chip-btn', onclick: () => { codeIn.value = s.sample_code; open(s.sample_code); } },
        s.sample_code, h('small', null, `${s.farmer_code || s.location_code} ${s.animal_code || ''}`)))) : callout('No samples from the last 7 days are waiting for analyser readings.', 'good'));
    }
    mount(panel,
      h('section', { class: 'card' },
        h('div', { class: 'form' }, h('div', { class: 'field' }, h('label', null, t('Sample ID')), codeIn),
          h('div', { class: 'field', style: { justifyContent: 'flex-end' } }, h('button', { class: 'btn btn-primary', onclick: () => codeIn.value.trim() && open(codeIn.value) }, t('Next')))),
        h('div', { class: 'divider' }), h('h3', { style: { marginBottom: '10px' } }, 'Waiting for analyser readings (last 7 days)'), pendingBox),
      formBox);
    loadPending();
    if (query.sample) open(query.sample);
  }

  function register(initial, queue = false) {
    const params = lookups.parameters;
    const fb = filterBar([
      { name: 'q', label: 'Search', type: 'search', placeholder: 'Sample ID', grow: true },
      { name: 'date_from', label: 'From', type: 'date' }, { name: 'date_to', label: 'To', type: 'date' },
      { name: 'source', label: 'Source', type: 'select', options: SOURCES.map(([v, l]) => [v, t(l)]) },
      { name: 'parameter', label: 'Parameter', type: 'select', options: params.map((p) => [p.code, p.name]) },
      { name: 'verification_status', label: 'Verification', type: 'select', options: ['pending', 'verified', 'flagged', 'rejected'].map((x) => [x, label(x)]) },
      { name: 'location_id', label: 'Location', type: 'select', options: lookups.locations.map((l) => [l.id, `${l.location_code} · ${l.village_name}`]) },
    ], (p) => table.setParams({ ...p, purpose: 'all' }), initial);
    const table = dataTable({
      columns: [
        { key: 'sample_code', label: 'Sample ID', render: (r) => h('a', { class: 'code', href: `#/samples/${r.sample_id}` }, r.sample_code) },
        { key: 'parameter_name', label: 'Parameter', render: (r) => t(r.parameter_name) },
        { key: 'value', label: 'Value', cls: 'r', render: (r) => `${r.value} ${r.unit}` },
        { key: 'source', label: 'Source', render: (r) => h('span', null, sourceLabel(r.source), r.value_kind !== 'original' ? h('span', { class: 'badge info', style: { marginLeft: '6px' } }, r.value_kind) : null) },
        { key: 'instrument_code', label: 'Instrument' },
        { key: 'test_datetime', label: 'Tested', render: (r) => fmtDateTime(r.test_datetime) },
        { key: 'operator_name', label: 'Operator' },
        { key: 'verification_status', label: 'Verification', render: (r) => badge(r.verification_status) },
        ...(can('measurements.verify') ? [{ key: 'a', label: '', render: (r) => (r.verification_status === 'pending' && r.source !== 'reference_lab' ? h('span', { class: 'row', style: { gap: '4px' } },
          h('button', { class: 'btn btn-ghost btn-sm', onclick: (e) => busy(e.currentTarget, async () => { await POST(`/api/measurements/${r.id}/verify`, { status: 'verified' }); table.load(); }) }, '✓ Verify'),
          h('button', { class: 'btn btn-danger btn-sm', onclick: async () => { const why = await confirmDialog('Reject reading', `Reject ${r.parameter_name} ${r.value} ${r.unit} on ${r.sample_code}?`, { danger: true, okLabel: 'Reject', reason: 'Reason' }); if (why) { await POST(`/api/measurements/${r.id}/verify`, { status: 'rejected', note: why }).catch(showError); table.load(); } } }, '✕')) : null) }] : []),
      ],
      fetch: (p) => GET('/api/measurements', p),
      exportFn: exporter('/api/measurements'),
      pageSize: 50,
    });
    mount(panel, h('section', { class: 'card' }, queue ? callout('Readings awaiting verification. Verify only after checking against the analyser printout or display; reject with a reason if the reading is wrong — the value stays on record.') : null, fb.el, table.el));
    table.setParams({ ...fb.state, purpose: 'all' });
  }

  show(tb.el.querySelector('.on') ? items.find((i) => i.key === (query.tab || items[0].key)).key : items[0].key);
}

// Laboratory: incoming dispatches, receipt, report upload with parameter values, verification.
import {
  h, mount, t, icon, badge, toast, showError, busy, modal, form, callout, dataTable, filterBar, tabs, pageHead,
  fmtDate, fmtDateTime, label, confirmDialog, todayIST, GET, POST, UPLOAD, download, can, setTitle,
} from './common.js';
import { refreshLookups } from '../offline.js';
import { simpleTable, dispatchDialog } from './samples.js';

export async function render(el, { query }) {
  setTitle(t('Laboratory'));
  const lookups = await refreshLookups();
  const panel = h('div');
  const items = [
    { key: 'incoming', label: 'Samples at laboratory' },
    can('labs.report') ? { key: 'report', label: 'Enter / upload report' } : null,
    { key: 'reports', label: 'Reports' },
    can('labs.dispatch') ? { key: 'dispatch', label: 'Dispatch samples' } : null,
  ].filter(Boolean);
  const tb = tabs(items, (k) => show(k), query.tab || items[0].key);
  mount(el, pageHead(t('Laboratory'), 'Reference laboratory tracking: dispatch → receipt → report → verification.'), tb.el, panel);
  let handoff = null;
  const show = (k) => { const a = handoff; handoff = null; return ({ incoming, report, reports, dispatch }[k])(a); };

  function incoming() {
    const fb = filterBar([
      { name: 'q', label: 'Search', type: 'search', placeholder: 'Sample ID / lab sample ID', grow: true },
      { name: 'status', label: 'Status', type: 'select', options: ['dispatched', 'received', 'reported', 'rejected'].map((x) => [x, label(x)]) },
      { name: 'laboratory_id', label: 'Laboratory', type: 'select', options: lookups.laboratories.map((l) => [l.id, l.name]) },
    ], (p) => table.setParams(p), { status: query.status || '' });
    const table = dataTable({
      columns: [
        { key: 'sample_code', label: 'Sample ID', render: (r) => h('a', { class: 'code', href: `#/samples/${r.sample_id}` }, r.sample_code) },
        { key: 'laboratory_name', label: 'Laboratory' },
        { key: 'lab_sample_id', label: 'Lab sample ID' },
        { key: 'dispatched_at', label: 'Dispatched', render: (r) => fmtDateTime(r.dispatched_at) },
        { key: 'days', label: 'Days', cls: 'r', render: (r) => (r.status === 'reported' ? '—' : r.days_since_dispatch) },
        { key: 'preservation_method', label: 'Preservation' },
        { key: 'received_at', label: 'Received', render: (r) => fmtDateTime(r.received_at) },
        { key: 'status', label: 'Status', render: (r) => badge(r.status) },
        { key: 'a', label: '', render: (r) => h('span', { class: 'row', style: { gap: '4px' } },
          r.status === 'dispatched' && can('labs.receive') ? h('button', { class: 'btn btn-ghost btn-sm', onclick: () => receive(r) }, 'Receive') : null,
          ['received', 'dispatched'].includes(r.status) && can('labs.report') ? h('button', { class: 'btn btn-primary btn-sm', onclick: () => { handoff = r; tb.select('report'); } }, 'Enter report') : null) },
      ],
      fetch: (p) => GET('/api/lab/dispatches', p),
    });
    mount(panel, h('section', { class: 'card' }, fb.el, table.el));
    table.setParams(fb.state);
    function receive(r) {
      const f = form([
        { name: 'received_at', label: 'Received at', type: 'datetime-local' },
        { name: 'lab_sample_id', label: 'Lab sample ID', value: r.lab_sample_id },
        { name: 'receipt_condition', label: 'Condition on receipt', placeholder: 'e.g. cold, seal intact' },
        { name: 'accepted', label: 'Sample accepted for testing', type: 'checkbox' },
      ], { columns: 1, values: { accepted: true, lab_sample_id: r.lab_sample_id } });
      modal({ title: `Receive ${r.sample_code}`, body: f.el, actions: [{ label: 'Cancel', onClick: (c) => c() }, { label: 'Record receipt', primary: true, onClick: async (c) => {
        const v = f.values(); if (v.received_at) v.received_at = new Date(v.received_at).toISOString();
        try { await POST(`/api/lab/dispatches/${r.id}/receive`, v); c(); toast('Receipt recorded'); table.load(); } catch (e) { showError(e); }
      } }] });
    }
  }

  async function report(dispatch) {
    const params = lookups.parameters;
    const f = form([
      { name: 'sample_code', label: 'Sample ID', required: true, value: dispatch?.sample_code },
      { name: 'laboratory_id', label: 'Laboratory', type: 'select', required: true, options: lookups.laboratories.map((l) => [l.id, `${l.lab_code} · ${l.name}`]) },
      { name: 'lab_sample_id', label: 'Lab sample ID' },
      { name: 'report_number', label: 'Report number' },
      { name: 'test_date', label: 'Test date', type: 'date', required: true },
      { name: 'testing_method', label: 'Testing method', placeholder: 'e.g. FTIR ISO 9622, Gerber, Kjeldahl' },
      { name: 'instrument_name', label: 'Laboratory instrument' },
      { name: 'notes', label: 'Notes', type: 'textarea', full: true },
    ], { values: { sample_code: dispatch?.sample_code, laboratory_id: dispatch?.laboratory_id || (lookups.laboratories.length === 1 ? lookups.laboratories[0].id : ''), lab_sample_id: dispatch?.lab_sample_id, test_date: todayIST() } });
    const vals = {};
    const grid = h('div', { class: 'param-grid' }, params.map((p) => {
      const i = h('input', { class: 'input num', inputmode: 'decimal' });
      i.addEventListener('input', () => { vals[p.code] = i.value.replace(',', '.').trim(); });
      return h('div', { class: 'field' }, h('label', null, t(p.name)), h('div', { class: 'input-unit' }, i, h('span', { class: 'unit' }, p.unit)));
    }));
    const files = h('input', { type: 'file', class: 'input', multiple: true, accept: '.pdf,.xlsx,.csv,image/*' });
    const btn = h('button', { class: 'btn btn-primary btn-lg' }, icon('upload'), 'Save report');
    const submit = async (confirmRange) => {
      if (!f.validate()) return;
      const v = f.values();
      const readings = params.filter((p) => vals[p.code]).map((p) => ({ parameter_code: p.code, value: Number(vals[p.code]), unit: p.unit }));
      if (!readings.length && !files.files.length) { toast('Upload the report file and/or enter parameter values', 'warn'); return; }
      const fd = new FormData();
      for (const [k, x] of Object.entries(v)) if (x !== null) fd.append(k, x);
      if (dispatch?.id) fd.append('dispatch_id', dispatch.id);
      fd.append('readings', JSON.stringify(readings));
      if (confirmRange) fd.append('confirm_out_of_range', 'true');
      [...files.files].forEach((x) => fd.append('files', x));
      try {
        await UPLOAD('/api/lab/reports', fd);
        toast('Laboratory report saved');
        tb.select('reports');
      } catch (e) {
        if (e.status === 422 && Object.values(e.details || {}).some((m) => String(m).includes('plausible range'))) {
          if (await confirmDialog('Value outside plausible range', Object.values(e.details).join(' · '), { okLabel: 'Save and flag' })) return submit(true);
          return;
        }
        f.setErrors(e.details); showError(e);
      }
    };
    btn.addEventListener('click', () => busy(btn, () => submit(false)));
    mount(panel, h('section', { class: 'card' },
      h('div', { class: 'card-head' }, h('div', null, h('h2', null, 'Laboratory report'), h('p', null, 'One report can carry many parameters; a sample can have several reports. Enter values exactly as reported.'))),
      f.el, h('div', { class: 'divider' }), h('h3', { style: { marginBottom: '10px' } }, 'Reference values'), grid,
      h('div', { class: 'divider' }), h('div', { class: 'field' }, h('label', null, 'Report files (PDF, Excel, CSV or image)'), files),
      h('div', { class: 'row', style: { marginTop: '16px' } }, btn)));
  }

  function reports() {
    const fb = filterBar([
      { name: 'q', label: 'Search', type: 'search', placeholder: 'Sample ID / report number', grow: true },
      { name: 'verification_status', label: 'Verification', type: 'select', options: ['pending', 'verified', 'flagged', 'rejected'].map((x) => [x, label(x)]) },
      { name: 'laboratory_id', label: 'Laboratory', type: 'select', options: lookups.laboratories.map((l) => [l.id, l.name]) },
    ], (p) => table.setParams(p));
    const table = dataTable({
      columns: [
        { key: 'sample_code', label: 'Sample ID', render: (r) => h('a', { class: 'code', href: `#/samples/${r.sample_id}` }, r.sample_code) },
        { key: 'report_number', label: 'Report' }, { key: 'laboratory_name', label: 'Laboratory' },
        { key: 'test_date', label: 'Test date', render: (r) => fmtDate(r.test_date) },
        { key: 'testing_method', label: 'Method' }, { key: 'values_count', label: 'Values', cls: 'r' }, { key: 'files_count', label: 'Files', cls: 'r' },
        { key: 'verification_status', label: 'Verification', render: (r) => badge(r.verification_status) },
      ],
      fetch: (p) => GET('/api/lab/reports', p),
      onRowClick: (r) => reportDialog(r.id, () => table.load()),
    });
    mount(panel, h('section', { class: 'card' }, fb.el, table.el));
    table.setParams({});
  }

  function dispatch() {
    const inp = h('input', { class: 'input', placeholder: 'Sample ID' });
    const go = h('button', { class: 'btn btn-primary' }, 'Dispatch');
    go.addEventListener('click', () => busy(go, async () => { const s = await GET(`/api/samples/by-code/${encodeURIComponent(inp.value.trim())}`); dispatchDialog(s, lookups, () => { inp.value = ''; toast('Dispatched'); }); }));
    mount(panel, h('section', { class: 'card' }, h('h2', { style: { marginBottom: '12px' } }, 'Send a sample to the reference laboratory'),
      h('div', { class: 'row' }, inp, go), h('p', { class: 'small muted' }, 'You can also dispatch from a sample\'s page.')));
  }

  show(query.tab || items[0].key);
}

async function reportDialog(id, reload) {
  const r = await GET(`/api/lab/reports/${id}`);
  const acts = can('labs.verify') && r.verification_status === 'pending' ? [
    { label: 'Reject', danger: true, onClick: async (c) => { const why = await confirmDialog('Reject report', 'The report and its values stay on record, marked rejected.', { reason: 'Reason', danger: true, okLabel: 'Reject' }); if (why) { await POST(`/api/lab/reports/${id}/verify`, { status: 'rejected', note: why }).catch(showError); c(); reload(); } } },
    { label: 'Verify report', primary: true, onClick: async (c) => { try { await POST(`/api/lab/reports/${id}/verify`, { status: 'verified' }); c(); toast('Report verified'); reload(); } catch (e) { showError(e); } } },
  ] : [];
  modal({ title: `Report ${r.report_number || '#' + r.id} · ${r.sample_code}`, wide: true, body: h('div', { class: 'stack' },
    h('div', { class: 'kv' }, ...[['Laboratory', r.laboratory_name], ['Lab sample ID', r.lab_sample_id || '—'], ['Test date', fmtDate(r.test_date)], ['Method', r.testing_method || '—'], ['Instrument', r.instrument_name || '—'], ['Entered by', r.lab_operator_name || '—'], ['Verification', r.verification_status]].map(([k, v]) => h('div', null, h('span', null, k), h('b', null, v)))),
    r.measurements.length ? simpleTable(['Parameter', 'Value', 'Method', 'Status'], r.measurements.map((m) => [t(m.parameter_name), `${m.value} ${m.unit}`, m.method || '—', badge(m.verification_status)])) : callout('No parameter values entered.'),
    r.files.length ? h('div', { class: 'row' }, r.files.map((f) => h('button', { class: 'btn btn-ghost btn-sm', onclick: (e) => busy(e.currentTarget, () => download(`/api/attachments/${f.id}`)) }, icon('download'), f.original_name))) : callout('No report file uploaded.', 'warn'),
    r.notes ? h('p', { class: 'small' }, r.notes) : null),
  actions: acts });
}

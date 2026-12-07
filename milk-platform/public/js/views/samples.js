// Sample register + full traceability view of one sample.
import {
  h, mount, t, icon, badge, toast, showError, busy, modal, form, confirmDialog, callout, dataTable, filterBar, tabs, card, pageHead,
  fmtDate, fmtDateTime, fmtNum, label, sampleTypeLabel, sourceLabel, SAMPLE_TYPES, exporter, todayIST, addDays,
  GET, POST, PATCH, UPLOAD, download, session, can, navigate, setTitle, renderChart,
} from './common.js';
import { refreshLookups } from '../offline.js';
import { readingsForm } from './readings.js';

export const STATUSES = ['collected', 'tested', 'sent_to_lab', 'lab_received', 'lab_reported', 'verified', 'flagged', 'rejected'];

export function sampleFilterFields(lookups, extra = []) {
  return [
    { name: 'q', label: 'Search', type: 'search', placeholder: 'Sample ID, farmer, animal, container', grow: true },
    { name: 'date_from', label: 'From', type: 'date' },
    { name: 'date_to', label: 'To', type: 'date' },
    { name: 'location_id', label: 'Location', type: 'select', options: lookups.locations.map((l) => [l.id, `${l.location_code} · ${l.village_name}`]) },
    { name: 'dcs_id', label: 'DCS', type: 'select', options: lookups.dcs.map((d) => [d.id, `${d.dcs_code} · ${d.name}`]) },
    { name: 'session', label: 'Session', type: 'select', options: [['morning', t('Morning')], ['evening', t('Evening')]] },
    { name: 'sample_type', label: 'Sample type', type: 'select', options: SAMPLE_TYPES.map(([v, l]) => [v, t(l)]) },
    ...extra,
  ];
}

export async function render(el, { parts, query }) {
  if (parts[1]) return renderDetail(el, Number(parts[1]));
  setTitle(t('Samples'));
  const lookups = await refreshLookups();
  const fb = filterBar([
    ...sampleFilterFields(lookups),
    { name: 'status', label: 'Status', type: 'select', options: STATUSES.map((s) => [s, label(s)]) },
    { name: 'collector_id', label: 'Collector', type: 'select', options: lookups.collectors.map((c) => [c.id, `${c.full_name} (${c.user_code})`]) },
    { name: 'pending', label: 'Pending', type: 'select', options: [['analyser', 'Analyser readings'], ['b469', 'B469 scan'], ['lab', 'Lab report'], ['verification', 'Verification']] },
    { name: 'purpose', label: 'Purpose', type: 'select', all: 'Routine', options: [['experimental', 'Experimental'], ['all', 'All']] },
  ], (p) => table.setParams(p), query);
  const table = dataTable({
    columns: [
      { key: 'sample_code', label: 'Sample ID', sort: 'code', render: (r) => h('span', { class: 'code' }, r.sample_code) },
      { key: 'collection_date', label: 'Date', sort: 'date', render: (r) => `${fmtDate(r.collection_date)} ${r.collection_time || ''}` },
      { key: 'session', label: 'Session', render: (r) => t(label(r.session)) },
      { key: 'sample_type', label: 'Type', render: (r) => sampleTypeLabel(r.sample_type) },
      { key: 'location_code', label: 'Location', render: (r) => `${r.location_code} ${r.village_name}` },
      { key: 'farmer_code', label: 'Farmer', sort: 'farmer', render: (r) => (r.farmer_code ? `${r.farmer_code} · ${r.farmer_name}` : h('span', { class: 'muted' }, 'pooled')) },
      { key: 'animal_code', label: 'Animal', render: (r) => r.animal_code || '—' },
      { key: 'progress', label: 'Data', render: (r) => h('span', { class: 'row', style: { gap: '4px' } },
        h('span', { class: `badge ${r.prompt_count ? 'good' : 'plain'}`, title: 'Prompt analyser readings' }, 'P'),
        h('span', { class: `badge ${r.scan_count ? 'good' : 'plain'}`, title: 'B469 scans' }, 'B'),
        h('span', { class: `badge ${r.lab_count ? 'good' : 'plain'}`, title: 'Lab values' }, 'L'),
        r.open_flags ? h('span', { class: 'badge serious', title: 'Open data-quality flags' }, `${r.open_flags} ⚑`) : null) },
      { key: 'status', label: 'Status', sort: 'status', render: (r) => badge(r.status) },
    ],
    fetch: (p) => GET('/api/samples', p),
    onRowClick: (r) => navigate(`samples/${r.id}`),
    exportFn: exporter('/api/samples'),
  });
  mount(el,
    pageHead(t('Samples'), 'Every collection event, with its readings, B469 scans and laboratory results.',
      can('samples.create') ? h('a', { class: 'btn btn-primary', href: '#/collect' }, icon('plus'), t('New Sample')) : null),
    h('section', { class: 'card' }, fb.el, table.el));
  table.setParams(fb.state);
}

// ------------------------------------------------------------------ detail
export async function renderDetail(el, id) {
  const s = await GET(`/api/samples/${id}`);
  setTitle(`${t('Sample')} ${s.sample_code}`);
  const lookups = await refreshLookups();
  const reload = () => renderDetail(el, id);

  const node = (small, big, href) => h(href ? 'a' : 'span', { class: 'node', href }, h('small', null, small), h('b', null, big));
  const trail = h('div', { class: 'trail' },
    node('Location', `${s.location_code} · ${s.village_name}`, can('master.read') && session.user.role !== 'LAB_OPERATOR' ? `#/locations/${s.location_id}` : null), h('span', { class: 'arrow' }, '›'),
    s.dcs_code ? [node('DCS', `${s.dcs_code} · ${s.dcs_name}`), h('span', { class: 'arrow' }, '›')] : null,
    s.farmer_code ? [node('Farmer', `${s.farmer_code} · ${s.farmer_name}`, session.user.role !== 'LAB_OPERATOR' ? `#/farmers/${s.farmer_id}` : null), h('span', { class: 'arrow' }, '›')] : null,
    s.animal_code ? [node('Animal', `${s.animal_code} · ${label(s.animal_type)}${s.breed ? ' · ' + s.breed : ''}`, session.user.role !== 'LAB_OPERATOR' ? `#/animals/${s.animal_id}` : null), h('span', { class: 'arrow' }, '›')] : null,
    node('Sample', s.sample_code));

  const actions = [];
  if (can('measurements.create') && s.status !== 'rejected') actions.push(h('button', { class: 'btn btn-primary', onclick: () => modal({ title: t('Enter analyser readings'), wide: true, body: readingsForm({ sample: s, lookups, onSaved: () => { document.querySelector('.modal-back')?.remove(); reload(); } }) }) }, icon('flask'), t('Enter readings')));
  if (can('labs.dispatch') && s.status !== 'rejected') actions.push(h('button', { class: 'btn btn-ghost', onclick: () => dispatchDialog(s, lookups, reload) }, icon('lab'), 'Send to lab'));
  if (can('b469.scan')) actions.push(h('a', { class: 'btn btn-ghost', href: `#/b469?sample=${encodeURIComponent(s.sample_code)}` }, icon('spectrum'), 'B469 scan'));
  if (can('samples.update')) actions.push(h('button', { class: 'btn btn-ghost', onclick: () => editDialog(s, reload) }, 'Edit'));
  if (can('samples.status')) actions.push(h('button', { class: 'btn btn-ghost', onclick: () => statusDialog(s, reload) }, 'Status'));
  if (can('qc.flag')) actions.push(h('button', { class: 'btn btn-ghost', onclick: () => flagDialog(s, reload) }, '⚑ Flag'));
  if (can('samples.verify') && s.status !== 'verified' && s.status !== 'rejected') {
    actions.push(h('button', { class: 'btn btn-success', onclick: (e) => busy(e.currentTarget, async () => {
      const note = await confirmDialog('Verify sample', 'Verifying approves this sample record and all its pending readings. Open data-quality errors must be resolved first.', { okLabel: 'Verify' });
      if (!note) return;
      await POST(`/api/samples/${s.id}/verify`, {}); toast('Sample verified'); reload();
    }) }, icon('check'), 'Verify'));
  }

  const panel = h('div');
  const tabItems = [
    { key: 'measurements', label: 'Measurements', count: s.measurements.length },
    { key: 'compare', label: 'Comparison' },
    { key: 'b469', label: 'B469 scans', count: s.scans.length },
    { key: 'lab', label: 'Laboratory', count: s.lab_reports.length + s.dispatches.length },
    { key: 'files', label: 'Photos & files', count: s.attachments.length },
    { key: 'flags', label: 'Data quality', count: s.flags.filter((f) => f.status === 'open').length },
    { key: 'history', label: 'History' },
  ];
  const tb = tabs(tabItems, (k) => showTab(k));

  function showTab(k) {
    if (k === 'measurements') return mount(panel, measurementsTable(s, reload));
    if (k === 'compare') return compareTab(panel, s);
    if (k === 'b469') return mount(panel, s.scans.length ? simpleTable(['Scan', 'Repeat', 'Device', 'Scanned', 'Mode', 'Channels', 'Status'], s.scans.map((x) => [
      h('a', { href: `#/b469?scan=${x.id}` }, `#${x.scan_number}`), x.repeat_number, x.device_code, fmtDateTime(x.scanned_at),
      x.is_simulated ? badge('warning', 'SIMULATED') : label(x.acquisition_mode), x.channels, badge(x.status)])) : empty('No B469 scans yet'));
    if (k === 'lab') return mount(panel, h('div', { class: 'stack' },
      h('h3', null, 'Dispatches'),
      s.dispatches.length ? simpleTable(['Laboratory', 'Dispatched', 'Preservation', 'Received', 'Lab sample ID', 'Status'], s.dispatches.map((d) => [d.laboratory_name, fmtDateTime(d.dispatched_at), d.preservation_method || '—', fmtDateTime(d.received_at), d.lab_sample_id || '—', badge(d.status)])) : empty('Not sent to a laboratory'),
      h('h3', null, 'Reports'),
      s.lab_reports.length ? simpleTable(['Report', 'Laboratory', 'Test date', 'Method', 'Verification'], s.lab_reports.map((r) => [r.report_number || `#${r.id}`, r.laboratory_name, fmtDate(r.test_date), r.testing_method || '—', badge(r.verification_status)])) : empty('No laboratory report uploaded')));
    if (k === 'files') return mount(panel, filesTab(s, reload));
    if (k === 'flags') return mount(panel, s.flags.length ? simpleTable(['Severity', 'Rule', 'Message', 'Raised', 'Status', 'Resolution'], s.flags.map((f) => [badge(f.severity), f.rule_code, f.message, fmtDateTime(f.raised_at), badge(f.status), f.resolution_note || ''])) : empty('No data-quality issues'));
    if (k === 'history') return mount(panel, historyList(s.history));
  }

  mount(el,
    h('div', { class: 'page-head' },
      h('div', null, h('div', { class: 'row' }, h('h1', { class: 'code', style: { fontSize: '1.4rem' } }, s.sample_code), badge(s.status), s.sample_purpose === 'experimental' ? badge('info', 'Experimental') : null),
        h('p', null, `${sampleTypeLabel(s.sample_type)} · ${fmtDate(s.collection_date)} · ${t(label(s.session))} ${s.collection_time}`)),
      h('div', { class: 'row' }, actions)),
    h('section', { class: 'card' }, trail, h('div', { class: 'divider' }),
      h('div', { class: 'kv' },
        kv('Quantity', s.quantity_litres !== null ? `${s.quantity_litres} L` : '—'), kv('Temperature', s.sample_temperature_c !== null ? `${s.sample_temperature_c} °C` : '—'),
        kv('Container', s.container_id || '—'), kv('Condition', label(s.sample_condition)), kv('Collector', `${s.collector_name || '—'} (${s.collector_code || ''})`),
        kv('Route', s.collection_route || '—'), kv('Entry', label(s.entry_channel)), kv('Verified', s.verified_at ? `${s.verified_by_name} · ${fmtDateTime(s.verified_at)}` : '—'),
        s.gps_lat ? kv('GPS', `${s.gps_lat.toFixed(5)}, ${s.gps_lng.toFixed(5)}`) : null),
      s.sources.length ? h('div', { style: { marginTop: '12px' } }, h('span', { class: 'small muted' }, 'Contributing sources: '),
        s.sources.map((x) => h('span', { class: 'badge plain', style: { marginRight: '6px' } }, [x.farmer_code, x.animal_code, x.source_group].filter(Boolean).join(' · ') + (x.contribution_litres ? ` (${x.contribution_litres} L)` : '')))) : null,
      s.observations ? h('p', { class: 'small', style: { marginTop: '12px', whiteSpace: 'pre-wrap' } }, h('b', null, `${t('Observations')}: `), s.observations) : null),
    h('section', { class: 'card' }, tb.el, panel));
  showTab('measurements');
}

const kv = (k, v) => h('div', null, h('span', null, k), h('b', null, v));
const empty = (txt) => h('div', { class: 'empty' }, txt);
export function simpleTable(head, rows) {
  return h('div', { class: 'table-wrap' }, h('table', { class: 'tbl' }, h('thead', null, h('tr', null, head.map((x) => h('th', null, x)))), h('tbody', null, rows.map((r) => h('tr', null, r.map((c) => h('td', null, c ?? '—')))))));
}
export function historyList(rows) {
  if (!rows?.length) return empty('No history');
  return simpleTable(['When', 'Who', 'Action', 'Changes'], rows.map((a) => {
    let ch = '';
    try {
      const c = JSON.parse(a.changes_json || 'null');
      if (c) ch = Object.entries(c).map(([k, v]) => `${k}: ${v.old ?? '∅'} → ${v.new ?? '∅'}`).join('; ');
    } catch { /* ignore */ }
    let d = a.details || '';
    try { const o = JSON.parse(d); d = typeof o === 'object' ? Object.entries(o).map(([k, v]) => `${k}: ${typeof v === 'object' ? JSON.stringify(v) : v}`).join(', ') : o; } catch { /* plain */ }
    return [fmtDateTime(a.at), a.user_name || 'system', `${label(a.action)} ${a.entity_type && a.entity_type !== 'milk_sample' ? `(${a.entity_type})` : ''}`, h('span', { class: 'small' }, [ch, d].filter(Boolean).join(' · ') || '—')];
  }));
}

function measurementsTable(s, reload) {
  if (!s.measurements.length) return empty('No measurements recorded yet');
  const supersededBy = new Map(s.measurements.filter((m) => m.supersedes_id).map((m) => [m.supersedes_id, m]));
  return simpleTable(['Parameter', 'Value', 'Source', 'Instrument / report', 'Tested', 'Operator', 'Verification', ''], s.measurements.map((m) => {
    const sup = supersededBy.get(m.id);
    const acts = h('span', { class: 'row', style: { gap: '4px' } });
    if (m.verification_status !== 'rejected' && !sup) {
      if ((can('measurements.verify') && m.source !== 'reference_lab') || (can('labs.verify') && m.source === 'reference_lab')) {
        if (m.verification_status !== 'verified') acts.appendChild(h('button', { class: 'btn btn-ghost btn-sm', onclick: (e) => busy(e.currentTarget, async () => { await POST(`/api/measurements/${m.id}/verify`, { status: 'verified' }); reload(); }) }, '✓'));
        acts.appendChild(h('button', { class: 'btn btn-danger btn-sm', title: 'Reject', onclick: async () => { const r = await confirmDialog('Reject reading', `Reject ${m.parameter_name} = ${m.value} ${m.unit}? The value stays on record, marked rejected.`, { danger: true, okLabel: 'Reject', reason: 'Reason' }); if (r) { await POST(`/api/measurements/${m.id}/verify`, { status: 'rejected', note: r }).catch(showError); reload(); } } }, '✕'));
      }
      if (can('measurements.correct')) acts.appendChild(h('button', { class: 'btn btn-ghost btn-sm', onclick: () => correctDialog(m, reload) }, 'Correct'));
    }
    return [
      h('b', null, t(m.parameter_name)),
      h('span', { class: `num ${sup || m.verification_status === 'rejected' ? 'strike' : ''}` }, `${m.value} ${m.unit}`),
      h('span', null, sourceLabel(m.source), m.value_kind !== 'original' ? h('span', { class: 'badge info', style: { marginLeft: '6px' }, title: m.correction_reason }, m.value_kind) : null),
      m.instrument_code || (m.report_number ? `${m.laboratory_name} · ${m.report_number}` : m.laboratory_name) || '—',
      fmtDateTime(m.test_datetime), m.operator_name || '—',
      sup ? h('span', { class: 'small muted' }, `superseded → ${sup.value}`) : badge(m.verification_status),
      acts,
    ];
  }));
}

function correctDialog(m, reload) {
  const f = form([
    { name: 'value', label: `Corrected value (${m.unit})`, type: 'decimal', required: true },
    { name: 'correction_reason', label: 'Reason for correction', type: 'textarea', required: true, full: true, help: 'The original value is kept unchanged; this creates a new, linked record.' },
  ], { columns: 1 });
  modal({ title: `Correct ${m.parameter_name} (${m.value} ${m.unit})`, body: f.el, actions: [
    { label: 'Cancel', onClick: (c) => c() },
    { label: 'Save correction', primary: true, onClick: async (c) => { if (!f.validate()) return; try { await POST(`/api/measurements/${m.id}/correct`, f.values()); c(); toast('Correction recorded'); reload(); } catch (e) { f.setErrors(e.details); showError(e); } } },
  ] });
}

function editDialog(s, reload) {
  const f = form([
    { name: 'quantity_litres', label: 'Quantity', type: 'decimal', unit: 'L' },
    { name: 'sample_temperature_c', label: 'Temperature', type: 'decimal', unit: '°C' },
    { name: 'container_id', label: 'Container ID' },
    { name: 'collection_time', label: 'Collection time', type: 'time' },
    { name: 'sample_condition', label: 'Condition', type: 'select', placeholder: false, options: ['good', 'spilled', 'curdled', 'contaminated', 'leaking', 'insufficient', 'other'].map((x) => [x, label(x)]) },
    { name: 'observations', label: 'Observations', type: 'textarea', full: true },
    { name: 'change_reason', label: 'Reason for change', required: true, full: true, help: 'Recorded in the audit log with the old and new values.' },
  ], { values: s });
  modal({ title: `Edit ${s.sample_code}`, body: f.el, actions: [
    { label: 'Cancel', onClick: (c) => c() },
    { label: 'Save', primary: true, onClick: async (c) => { if (!f.validate()) return; try { await PATCH(`/api/samples/${s.id}`, f.values()); c(); toast('Saved'); reload(); } catch (e) { f.setErrors(e.details); showError(e); } } },
  ] });
}

function statusDialog(s, reload) {
  const f = form([
    { name: 'status', label: 'New status', type: 'select', required: true, options: STATUSES.filter((x) => x !== 'verified').map((x) => [x, label(x)]) },
    { name: 'reason', label: 'Reason', type: 'textarea', required: true, full: true },
  ], { columns: 1, values: { status: s.status === 'verified' ? '' : s.status } });
  modal({ title: 'Change sample status', body: f.el, actions: [
    { label: 'Cancel', onClick: (c) => c() },
    { label: 'Update', primary: true, onClick: async (c) => { if (!f.validate()) return; try { await POST(`/api/samples/${s.id}/status`, f.values()); c(); reload(); } catch (e) { showError(e); } } },
  ] });
}

function flagDialog(s, reload) {
  const f = form([
    { name: 'severity', label: 'Severity', type: 'select', placeholder: false, options: [['warning', 'Warning'], ['error', 'Error (blocks verification)'], ['info', 'Info']] },
    { name: 'message', label: 'What needs correcting?', type: 'textarea', required: true, full: true },
  ], { columns: 1, values: { severity: 'warning' } });
  modal({ title: 'Flag record for correction', body: f.el, actions: [
    { label: 'Cancel', onClick: (c) => c() },
    { label: 'Flag', primary: true, onClick: async (c) => { if (!f.validate()) return; try { await POST(`/api/samples/${s.id}/flag`, f.values()); c(); toast('Flag raised'); reload(); } catch (e) { showError(e); } } },
  ] });
}

export function dispatchDialog(s, lookups, reload) {
  const f = form([
    { name: 'laboratory_id', label: 'Laboratory', type: 'select', required: true, options: lookups.laboratories.map((l) => [l.id, `${l.lab_code} · ${l.name}`]) },
    { name: 'dispatched_at', label: 'Dispatched at', type: 'datetime-local', value: '' },
    { name: 'preservation_method', label: 'Preservation method', placeholder: 'e.g. Bronopol, 4 °C' },
    { name: 'transport_temp_c', label: 'Transport temperature', type: 'decimal', unit: '°C' },
    { name: 'lab_sample_id', label: 'Lab sample ID (if known)' },
    { name: 'notes', label: 'Notes', type: 'textarea', full: true },
  ], { values: { laboratory_id: lookups.laboratories.length === 1 ? lookups.laboratories[0].id : '' } });
  modal({ title: `Send ${s.sample_code} to laboratory`, body: f.el, actions: [
    { label: 'Cancel', onClick: (c) => c() },
    { label: 'Record dispatch', primary: true, onClick: async (c) => {
      if (!f.validate()) return;
      const v = f.values();
      if (v.dispatched_at) v.dispatched_at = new Date(v.dispatched_at).toISOString();
      try { await POST('/api/lab/dispatches', { ...v, sample_id: s.id }); c(); toast('Dispatch recorded'); reload(); } catch (e) { f.setErrors(e.details); showError(e); }
    } },
  ] });
}

async function compareTab(panel, s) {
  mount(panel, h('div', { class: 'loading' }, t('Loading…')));
  const c = await GET(`/api/lab/compare/${s.id}`);
  if (!c.rows.length) return mount(panel, empty('No readings to compare yet'));
  const f = (v) => (v === null || v === undefined ? h('span', { class: 'muted' }, '—') : v);
  mount(panel, h('div', { class: 'stack' },
    simpleTable(['Parameter', 'Unit', 'Prompt analyser', 'B469', 'Reference lab', 'Prompt − Lab', 'B469 − Lab'], c.rows.map((r) => [t(r.name), r.unit, f(r.prompt_analyser), f(r.b469), f(r.reference_lab), f(r.prompt_minus_lab), f(r.b469_minus_lab)])),
    c.b469_scans && !c.b469_predictions ? callout(`${c.b469_scans} B469 scan(s) hold raw spectra. B469 parameter values appear here only after a validated model is registered and its predictions are recorded — none are estimated automatically.`) : null,
    h('p', { class: 'small muted' }, 'Values shown are the effective readings: rejected readings and readings superseded by a correction are excluded. All originals remain under Measurements.')));
}

function filesTab(s, reload) {
  const photo = h('input', { type: 'file', accept: 'image/*', multiple: true, class: 'hidden' });
  photo.addEventListener('change', () => busy(upBtn, async () => { const fd = new FormData(); [...photo.files].forEach((x) => fd.append('files', x)); await UPLOAD(`/api/samples/${s.id}/photos`, fd); toast('Uploaded'); reload(); }));
  const upBtn = h('button', { class: 'btn btn-ghost', onclick: () => photo.click() }, icon('camera'), 'Upload photo');
  return h('div', { class: 'stack' },
    can('samples.photo') ? h('div', { class: 'row' }, upBtn, photo) : null,
    s.attachments.length ? h('div', { class: 'grid g3' }, s.attachments.map((a) => h('div', { class: 'card', style: { padding: '10px' } },
      a.mime_type.startsWith('image/') ? h('img', { src: `/api/attachments/${a.id}?inline=1`, alt: a.original_name, style: { width: '100%', borderRadius: '8px', maxHeight: '180px', objectFit: 'cover' } }) : h('div', { class: 'empty' }, icon('file')),
      h('div', { class: 'row small', style: { marginTop: '6px' } }, h('span', { style: { flex: 1, overflow: 'hidden', textOverflow: 'ellipsis' } }, a.original_name), badge('info', label(a.kind))),
      h('button', { class: 'btn btn-ghost btn-sm', style: { marginTop: '6px' }, onclick: (e) => busy(e.currentTarget, () => download(`/api/attachments/${a.id}`)) }, icon('download'), 'Download')))) : empty('No files'));
}

// Experimental studies (e.g. potassium dichromate stability study) — kept apart from routine data.
import {
  h, mount, t, icon, badge, toast, showError, busy, modal, form, callout, pageHead, confirmDialog,
  fmtDate, fmtDateTime, label, todayIST, SAMPLE_TYPES, GET, POST, PATCH, UPLOAD, download, can, setTitle, navigate,
  renderChart, chartTable, SERIES,
} from './common.js';
import { refreshLookups } from '../offline.js';
import { simpleTable } from './samples.js';

export async function render(el, { parts }) {
  if (parts[1]) return detail(el, Number(parts[1]));
  setTitle(t('Experiments'));
  const rows = await GET('/api/studies');
  mount(el,
    pageHead(t('Experiments'), 'Controlled studies run under an approved protocol. Experimental samples are excluded from routine dashboards and reports.',
      can('studies.protocol') ? h('button', { class: 'btn btn-primary', onclick: () => editStudy(null, (s) => navigate(`studies/${s.id}`)) }, icon('plus'), 'New study') : null),
    rows.length ? h('section', { class: 'card' }, simpleTable(['Code', 'Name', 'Protocol', 'Status', 'Samples', 'Observations', 'Approved by', 'Period'], rows.map((s) => [
      h('a', { class: 'code', href: `#/studies/${s.id}` }, s.study_code), s.name, s.protocol_reference, badge(s.status), s.samples_count, s.observations_count,
      s.approved_by_name || '—', `${fmtDate(s.start_date)} – ${fmtDate(s.end_date)}`])))
      : h('section', { class: 'card' }, callout('No studies yet. A study must have a protocol reference and be approved before samples and observations can be recorded.')));
}

function editStudy(s, done) {
  const locked = s && s.status !== 'draft';
  const f = form([
    { name: 'name', label: 'Study name', required: true, full: true, placeholder: 'e.g. Potassium dichromate preservation — stability over 72 h' },
    { name: 'protocol_reference', label: 'Approved protocol reference', required: true, disabled: locked },
    { name: 'measurement_interval_min', label: 'Measurement interval', type: 'number', unit: 'minutes', disabled: locked },
    { name: 'planned_duration_hours', label: 'Planned duration', type: 'number', unit: 'hours' },
    { name: 'start_date', label: 'Start date', type: 'date' }, { name: 'end_date', label: 'End date', type: 'date' },
    { name: 'objective', label: 'Objective', type: 'textarea', full: true },
    { name: 'protocol_details', label: 'Protocol details (preservative, dose, storage, sampling plan)', type: 'textarea', rows: 5, full: true, disabled: locked },
  ], { values: s || { start_date: todayIST() } });
  modal({ title: s ? `Edit ${s.study_code}` : 'New experimental study', wide: true,
    body: h('div', { class: 'stack' }, locked ? callout('The protocol is locked because the study is approved. Create a new study for a different protocol.', 'warn') : callout('Record the approved protocol exactly. Once approved, protocol fields cannot be changed.'), f.el),
    actions: [{ label: 'Cancel', onClick: (c) => c() }, { label: 'Save', primary: true, onClick: async (c) => {
      if (!f.validate()) return;
      const v = f.values();
      if (locked) { delete v.protocol_reference; delete v.protocol_details; delete v.measurement_interval_min; }
      try { const r = s ? await PATCH(`/api/studies/${s.id}`, v) : await POST('/api/studies', v); c(); toast('Study saved'); done(r); } catch (e) { f.setErrors(e.details); showError(e); }
    } }] });
}

async function detail(el, id) {
  const [s, lookups] = await Promise.all([GET(`/api/studies/${id}`), refreshLookups()]);
  setTitle(`${s.study_code} · ${s.name}`);
  const reload = () => detail(el, id);
  const runnable = ['approved', 'running'].includes(s.status);
  const setStatus = (status, msg) => async () => { if (await confirmDialog(label(status), msg, { okLabel: label(status) })) { try { await PATCH(`/api/studies/${s.id}`, { status }); toast('Updated'); reload(); } catch (e) { showError(e); } } };
  const actions = [
    h('a', { class: 'btn btn-ghost', href: '#/studies' }, '‹ ', t('Experiments')),
    can('studies.protocol') ? h('button', { class: 'btn btn-ghost', onclick: () => editStudy(s, reload) }, 'Edit') : null,
    can('studies.protocol') && s.status === 'draft' ? h('button', { class: 'btn btn-primary', onclick: setStatus('approved', 'Approving locks the protocol. Samples and observations can then be recorded.') }, 'Approve protocol') : null,
    can('studies.protocol') && s.status === 'running' ? h('button', { class: 'btn btn-ghost', onclick: setStatus('completed', 'Mark the study completed? No further records can be added.') }, 'Complete') : null,
    h('button', { class: 'btn btn-ghost', onclick: (e) => busy(e.currentTarget, () => download(`/api/studies/${s.id}/export`, { format: 'xlsx' })) }, icon('download'), 'Excel'),
    h('button', { class: 'btn btn-ghost', onclick: (e) => busy(e.currentTarget, () => download(`/api/studies/${s.id}/export`, { format: 'csv' })) }, icon('download'), 'CSV'),
  ];
  const kv = (k, v) => h('div', null, h('span', null, t(k)), h('b', null, v ?? '—'));

  // protocol files
  const fileIn = h('input', { type: 'file', class: 'hidden', multiple: true, accept: '.pdf,.xlsx,.csv,image/*' });
  fileIn.addEventListener('change', () => busy(upBtn, async () => { const fd = new FormData(); [...fileIn.files].forEach((x) => fd.append('files', x)); await UPLOAD(`/api/studies/${s.id}/protocol-files`, fd); toast('Uploaded'); reload(); }));
  const upBtn = h('button', { class: 'btn btn-ghost btn-sm', onclick: () => fileIn.click() }, icon('upload'), 'Upload protocol file');

  // chart: one parameter over elapsed hours, treated vs untreated
  const obsParams = [...new Set(s.observations.filter((o) => o.parameter_code).map((o) => o.parameter_code))];
  const chartBox = h('div', { class: 'chart-box tall' });
  const chartTbl = h('div');
  const paramSel = h('select', { class: 'input', style: { maxWidth: '220px' } }, obsParams.map((p) => h('option', { value: p }, t(lookups.parameters.find((x) => x.code === p)?.name || p))));
  const drawChart = () => {
    const p = paramSel.value;
    const obs = s.observations.filter((o) => o.parameter_code === p && o.elapsed_hours !== null);
    const groups = ['treated', 'untreated'];
    const hours = [...new Set(obs.map((o) => o.elapsed_hours))].sort((a, b) => a - b);
    const series = groups.map((g, i) => ({ label: t(label(g)), color: SERIES[i], data: hours.map((hr) => { const v = obs.filter((o) => o.treatment_status === g && o.elapsed_hours === hr).map((o) => o.value); return v.length ? +(v.reduce((a, b) => a + b, 0) / v.length).toFixed(3) : null; }) }))
      .filter((x) => x.data.some((v) => v !== null));
    const unit = lookups.parameters.find((x) => x.code === p)?.unit || '';
    renderChart(chartBox, { type: 'line', labels: hours.map((x) => `${x} h`), series, yTitle: `${t(lookups.parameters.find((x) => x.code === p)?.name || p)} (${unit})`, xTitle: 'Hours since treatment', yBeginAtZero: false });
    mount(chartTbl, chartTable(hours.map((x) => `${x} h`), series, { labelHead: 'Elapsed' }));
  };
  paramSel.addEventListener('change', drawChart);

  mount(el,
    pageHead(`${s.study_code} · ${s.name}`, s.objective || '', ...actions),
    h('section', { class: 'card' },
      h('div', { class: 'kv' }, kv('Status', label(s.status)), kv('Protocol', s.protocol_reference), kv('Interval', s.measurement_interval_min ? `${s.measurement_interval_min} min` : null),
        kv('Planned duration', s.planned_duration_hours ? `${s.planned_duration_hours} h` : null), kv('Start', fmtDate(s.start_date)), kv('End', fmtDate(s.end_date)),
        kv('Approved', s.approved_at ? fmtDateTime(s.approved_at) : null)),
      s.protocol_details ? h('p', { class: 'small', style: { whiteSpace: 'pre-wrap', marginTop: '12px' } }, s.protocol_details) : null,
      h('div', { class: 'row', style: { marginTop: '12px', flexWrap: 'wrap' } },
        s.files.map((f) => h('button', { class: 'btn btn-ghost btn-sm', onclick: (e) => busy(e.currentTarget, () => download(`/api/attachments/${f.id}`)) }, icon('file'), f.original_name)),
        can('studies.protocol') ? [upBtn, fileIn] : null)),
    !runnable && s.status === 'draft' ? callout('This study is a draft. Approve the protocol to start recording samples and observations.', 'warn') : null,
    h('section', { class: 'card' },
      h('div', { class: 'card-head' }, h('h2', null, `${t('Study samples')} (${s.samples.length})`),
        runnable && can('studies.record') ? h('button', { class: 'btn btn-primary btn-sm', onclick: () => addSample(s, lookups, reload) }, icon('plus'), 'Add sample') : null),
      s.samples.length ? simpleTable(['Sample ID', 'Group', 'Treatment', 'Treated at', 'Storage', 'Observations', ''], s.samples.map((x) => [
        h('a', { class: 'code', href: `#/samples/${x.sample_id}` }, x.sample_code), x.treatment_group, badge(x.treatment_status === 'treated' ? 'info' : 'plain', label(x.treatment_status)),
        fmtDateTime(x.treatment_datetime), x.storage_conditions, x.observations_count,
        runnable && can('studies.record') ? h('button', { class: 'btn btn-ghost btn-sm', onclick: () => addObservations(s, x, lookups, reload) }, 'Record observation') : null]))
        : h('div', { class: 'empty' }, 'No samples in this study yet')),
    obsParams.length ? h('section', { class: 'card' },
      h('div', { class: 'card-head' }, h('div', null, h('h2', null, t('Stability over time')), h('p', null, 'Mean observed value per elapsed hour, treated vs untreated')), paramSel), chartBox, chartTbl) : null,
    h('section', { class: 'card' }, h('h2', { style: { marginBottom: '10px' } }, `${t('Observations')} (${s.observations.length})`),
      s.observations.length ? simpleTable(['Observed', 'Elapsed', 'Sample', 'Group', 'Repeat', 'Parameter', 'Value', 'Temp °C', 'Storage', 'Notes', 'Operator'], s.observations.map((o) => [
        fmtDateTime(o.observed_at), o.elapsed_hours !== null ? `${o.elapsed_hours} h` : '—', o.sample_code, o.treatment_group, o.repeat_number, o.parameter_code || '—',
        o.value !== null ? `${o.value} ${o.unit || ''}` : '—', o.temperature_c, o.storage_conditions, o.observation_notes, o.operator_name])) : h('div', { class: 'empty' }, 'No observations yet')));
  if (obsParams.length) drawChart();
}

function addSample(st, lookups, done) {
  const mode = { v: 'existing' };
  const f = form([
    { name: 'mode', label: 'Sample', type: 'select', placeholder: false, options: [['existing', 'Existing sample ID'], ['new', 'Create a new experimental sample']] },
    { name: 'sample_code', label: 'Sample ID', show: (x) => x.mode !== 'new', required: true },
    { name: 'location_id', label: 'Location', type: 'select', show: (x) => x.mode === 'new', required: true, options: lookups.locations.map((l) => [l.id, `${l.location_code} · ${l.village_name}`]) },
    { name: 'sample_type', label: 'Sample type', type: 'select', show: (x) => x.mode === 'new', required: true, options: SAMPLE_TYPES.map(([v, l]) => [v, t(l)]) },
    { name: 'farmer_id', label: 'Farmer', type: 'select', show: (x) => x.mode === 'new' && x.sample_type?.startsWith('individual'), options: (x) => lookups.farmers.filter((fm) => String(fm.location_id) === String(x.location_id)).map((fm) => [fm.id, `${fm.farmer_code} · ${fm.full_name}`]) },
    { name: 'animal_id', label: 'Animal', type: 'select', show: (x) => x.mode === 'new' && x.sample_type?.startsWith('individual'), options: (x) => lookups.animals.filter((a) => String(a.farmer_id) === String(x.farmer_id)).map((a) => [a.id, `${a.animal_code} · ${a.animal_type}`]) },
    { name: 'session', label: 'Session', type: 'select', show: (x) => x.mode === 'new', placeholder: false, options: [['morning', t('Morning')], ['evening', t('Evening')]] },
    { name: 'treatment_group', label: 'Treatment group', required: true, placeholder: 'e.g. K2Cr2O7 0.1%, Control' },
    { name: 'treatment_status', label: 'Treated / untreated', type: 'select', required: true, options: [['treated', 'Treated'], ['untreated', 'Untreated (control)']] },
    { name: 'treatment_datetime', label: 'Treatment date & time', type: 'datetime-local', show: (x) => x.treatment_status === 'treated', required: true },
    { name: 'storage_conditions', label: 'Storage conditions', placeholder: 'e.g. 25 °C, dark' },
    { name: 'treatment_details', label: 'Treatment details', type: 'textarea', full: true },
  ], { values: { mode: mode.v, session: 'morning' } });
  modal({ title: `Add sample to ${st.study_code}`, wide: true, body: h('div', { class: 'stack' }, callout('New samples created here are marked experimental and stay out of routine dashboards.'), f.el),
    actions: [{ label: 'Cancel', onClick: (c) => c() }, { label: 'Add', primary: true, onClick: async (c) => {
      if (!f.validate()) return;
      const v = f.values();
      const body = { treatment_group: v.treatment_group, treatment_status: v.treatment_status, storage_conditions: v.storage_conditions, treatment_details: v.treatment_details,
        treatment_datetime: v.treatment_datetime ? new Date(v.treatment_datetime).toISOString() : null };
      if (v.mode === 'new') {
        const pooled = !v.sample_type.startsWith('individual');
        body.new_sample = { location_id: v.location_id, sample_type: v.sample_type, session: v.session, collection_date: todayIST(),
          farmer_id: pooled ? null : v.farmer_id, animal_id: pooled ? null : v.animal_id };
      } else body.sample_code = v.sample_code;
      try { await POST(`/api/studies/${st.id}/samples`, body); c(); toast('Sample added'); done(); } catch (e) { f.setErrors(e.details); showError(e); }
    } }] });
}

function addObservations(st, es, lookups, done) {
  const now = new Date(); now.setMinutes(now.getMinutes() - now.getTimezoneOffset());
  const head = form([
    { name: 'observed_at', label: 'Observed at', type: 'datetime-local', required: true },
    { name: 'repeat_number', label: 'Repeat', type: 'number', min: 1 },
    { name: 'temperature_c', label: 'Temperature', type: 'decimal', unit: '°C' },
    { name: 'storage_conditions', label: 'Storage conditions' },
    { name: 'observation_notes', label: 'Notes (appearance, smell, clotting …)', type: 'textarea', full: true },
  ], { values: { observed_at: now.toISOString().slice(0, 16), repeat_number: 1, storage_conditions: es.storage_conditions } });
  const vals = {};
  const grid = h('div', { class: 'param-grid' }, lookups.parameters.map((p) => {
    const i = h('input', { class: 'input num', inputmode: 'decimal' });
    i.addEventListener('input', () => { vals[p.code] = i.value.replace(',', '.').trim(); });
    return h('div', { class: 'field' }, h('label', null, t(p.name)), h('div', { class: 'input-unit' }, i, h('span', { class: 'unit' }, p.unit)));
  }));
  modal({ title: `Observation · ${es.sample_code} (${es.treatment_group})`, wide: true, body: h('div', { class: 'stack' }, head.el, h('h3', null, 'Measured values (optional)'), grid),
    actions: [{ label: 'Cancel', onClick: (c) => c() }, { label: 'Save', primary: true, onClick: async (c) => {
      if (!head.validate()) return;
      const v = head.values();
      const common = { study_sample_id: es.id, observed_at: new Date(v.observed_at).toISOString(), repeat_number: v.repeat_number || 1, temperature_c: v.temperature_c, storage_conditions: v.storage_conditions };
      const withValues = lookups.parameters.filter((p) => vals[p.code]).map((p) => ({ ...common, parameter_code: p.code, value: Number(vals[p.code]), unit: p.unit, observation_notes: v.observation_notes }));
      const observations = withValues.length ? withValues : [{ ...common, observation_notes: v.observation_notes }];
      if (!withValues.length && !v.observation_notes) { toast('Enter a value or a note', 'warn'); return; }
      try { const r = await POST(`/api/studies/${st.id}/observations`, { observations }); c(); toast(`${r.created} observation(s) saved`); done(); } catch (e) { showError(e); }
    } }] });
}

// Controlled experimental studies (e.g. potassium dichromate milk stability study).
// Kept apart from routine collection: experimental samples carry sample_purpose = 'experimental'
// and are excluded from routine dashboards by default.
import { Router } from 'express';
import { get, all, insert, update, run, tx, nextSeq } from '../lib/db.js';
import { ah, HttpError, validate, nowIso } from '../lib/http.js';
import { requirePerm, assertSampleAccess } from '../lib/auth.js';
import { audit } from '../lib/audit.js';
import { createSample, resolveParameter } from '../lib/samples-service.js';
import { sendTable } from '../lib/tabular.js';
import { uploader, storeAttachment } from '../lib/files.js';

const r = Router();

const studySpec = {
  name: { type: 'string', required: true, max_len: 160 }, objective: { type: 'string', max_len: 2000 },
  protocol_reference: { type: 'string', required: true, max_len: 200 }, protocol_details: { type: 'string', max_len: 5000 },
  measurement_interval_min: { type: 'int', min: 1, max: 10080 }, planned_duration_hours: { type: 'int', min: 1, max: 8760 },
  start_date: { type: 'date' }, end_date: { type: 'date' },
};

r.get('/', requirePerm('studies.read'), ah((req, res) => {
  res.json(all(`SELECT st.*, u.full_name AS created_by_name, au.full_name AS approved_by_name,
                       (SELECT COUNT(*) FROM experimental_samples es WHERE es.study_id = st.id) AS samples_count,
                       (SELECT COUNT(*) FROM experimental_observations eo WHERE eo.study_id = st.id) AS observations_count
                FROM experimental_studies st LEFT JOIN users u ON u.id = st.created_by LEFT JOIN users au ON au.id = st.approved_by ORDER BY st.id DESC`));
}));

r.post('/', requirePerm('studies.protocol'), ah((req, res) => {
  const v = validate(req.body, studySpec);
  const id = tx(() => {
    const code = `EXP${String(nextSeq('EXP')).padStart(3, '0')}`;
    const sid = insert('experimental_studies', { ...v, study_code: code, status: 'draft', created_by: req.user.id });
    audit(req, 'create', 'experimental_studies', sid, { code, after: v });
    return sid;
  });
  res.status(201).json(get('SELECT * FROM experimental_studies WHERE id = ?', id));
}));

r.patch('/:id', requirePerm('studies.protocol'), ah((req, res) => {
  const before = get('SELECT * FROM experimental_studies WHERE id = ?', req.params.id);
  if (!before) throw new HttpError(404, 'Study not found');
  const v = validate(req.body, { ...studySpec, status: { type: 'enum', values: ['draft', 'approved', 'running', 'completed', 'cancelled'] } }, { partial: true });
  if (before.status !== 'draft' && ['protocol_reference', 'protocol_details', 'measurement_interval_min'].some((k) => k in v && v[k] !== before[k])) {
    throw new HttpError(409, 'The protocol is locked once a study is approved. Create a new study version instead.');
  }
  if (v.status === 'approved' && before.status === 'draft') { v.approved_by = req.user.id; v.approved_at = nowIso(); }
  update('experimental_studies', before.id, { ...v, updated_at: nowIso() });
  const after = get('SELECT * FROM experimental_studies WHERE id = ?', before.id);
  audit(req, 'update', 'experimental_studies', before.id, { code: before.study_code, before, after });
  res.json(after);
}));

r.get('/:id', requirePerm('studies.read'), ah((req, res) => {
  const st = get('SELECT * FROM experimental_studies WHERE id = ?', req.params.id);
  if (!st) throw new HttpError(404, 'Study not found');
  st.samples = all(`SELECT es.*, s.sample_code, s.sample_type, s.collection_date,
                           (SELECT COUNT(*) FROM experimental_observations eo WHERE eo.study_sample_id = es.id) AS observations_count
                    FROM experimental_samples es JOIN milk_samples s ON s.id = es.sample_id WHERE es.study_id = ? ORDER BY es.treatment_group, es.id`, st.id);
  st.observations = all(`SELECT eo.*, s.sample_code, es.treatment_group, es.treatment_status, p.code AS parameter_code, u.full_name AS operator_name
                         FROM experimental_observations eo JOIN experimental_samples es ON es.id = eo.study_sample_id
                         JOIN milk_samples s ON s.id = es.sample_id LEFT JOIN parameters p ON p.id = eo.parameter_id
                         LEFT JOIN users u ON u.id = eo.operator_id WHERE eo.study_id = ? ORDER BY eo.observed_at, eo.id`, st.id);
  st.files = all(`SELECT id, original_name, mime_type, size_bytes, uploaded_at FROM sample_attachments WHERE study_id = ?`, st.id);
  res.json(st);
}));

r.post('/:id/protocol-files', requirePerm('studies.protocol'), uploader.array('files', 5), ah((req, res) => {
  const st = get('SELECT * FROM experimental_studies WHERE id = ?', req.params.id);
  if (!st) throw new HttpError(404, 'Study not found');
  tx(() => (req.files || []).forEach((f) => storeAttachment(f, { kind: 'protocol', study_id: st.id, user_id: req.user.id })));
  audit(req, 'upload', 'experimental_studies', st.id, { details: { files: req.files?.length || 0 } });
  res.status(201).json({ ok: true });
}));

function assertRunnable(st) {
  if (!st) throw new HttpError(404, 'Study not found');
  if (!['approved', 'running'].includes(st.status)) throw new HttpError(409, 'Records can only be added to an approved or running study');
}

r.post('/:id/samples', requirePerm('studies.record'), ah((req, res) => {
  const st = get('SELECT * FROM experimental_studies WHERE id = ?', req.params.id);
  assertRunnable(st);
  const v = validate(req.body, {
    treatment_group: { type: 'string', required: true, max_len: 60 },
    treatment_status: { type: 'enum', values: ['treated', 'untreated'], required: true },
    treatment_datetime: { type: 'datetime' }, treatment_details: { type: 'string', max_len: 2000 },
    storage_conditions: { type: 'string', max_len: 300 },
  });
  if (v.treatment_status === 'treated' && !v.treatment_datetime) throw new HttpError(422, 'Treated samples need the treatment date and time', { treatment_datetime: 'Required' });
  const out = tx(() => {
    let sample;
    if (req.body.sample_code) {
      sample = get('SELECT * FROM milk_samples WHERE sample_code = ? COLLATE NOCASE', req.body.sample_code.trim());
      assertSampleAccess(req.user, sample);
    } else if (req.body.new_sample) {
      sample = createSample(req, { ...req.body.new_sample, sample_purpose: 'experimental', confirm_duplicate: true }, { channel: 'online' }).sample;
    } else throw new HttpError(422, 'Give an existing sample ID or the new sample details');
    if (get('SELECT 1 AS x FROM experimental_samples WHERE study_id = ? AND sample_id = ?', st.id, sample.id)) throw new HttpError(409, 'Sample already in this study');
    const id = insert('experimental_samples', { ...v, study_id: st.id, sample_id: sample.id, created_by: req.user.id });
    if (st.status === 'approved') run(`UPDATE experimental_studies SET status = 'running', updated_at = ? WHERE id = ?`, nowIso(), st.id);
    audit(req, 'create', 'experimental_samples', id, { code: st.study_code, details: { sample: sample.sample_code, ...v } });
    return id;
  });
  res.status(201).json(get('SELECT * FROM experimental_samples WHERE id = ?', out));
}));

r.post('/:id/observations', requirePerm('studies.record'), ah((req, res) => {
  const st = get('SELECT * FROM experimental_studies WHERE id = ?', req.params.id);
  assertRunnable(st);
  const list = Array.isArray(req.body?.observations) ? req.body.observations : [req.body];
  const ids = tx(() => list.map((o, i) => {
    const v = validate(o, {
      study_sample_id: { type: 'id', required: true }, observed_at: { type: 'datetime', required: true },
      repeat_number: { type: 'int', min: 1, default: 1 }, temperature_c: { type: 'number', min: -30, max: 80 },
      storage_conditions: { type: 'string', max_len: 300 }, parameter_code: { type: 'string', max_len: 40 },
      value: { type: 'number' }, unit: { type: 'string', max_len: 20 }, observation_notes: { type: 'string', max_len: 2000 },
    });
    const es = get('SELECT * FROM experimental_samples WHERE id = ? AND study_id = ?', v.study_sample_id, st.id);
    if (!es) throw new HttpError(422, `Row ${i + 1}: sample is not part of this study`);
    let parameter_id = null;
    if (v.value !== null && v.value !== undefined) {
      if (!v.parameter_code) throw new HttpError(422, `Row ${i + 1}: a value needs its parameter`);
      const p = resolveParameter({ parameter_code: v.parameter_code });
      if (!v.unit) v.unit = p.unit;
      if (v.unit !== p.unit) throw new HttpError(422, `Row ${i + 1}: ${p.name} must be in ${p.unit}`);
      parameter_id = p.id;
    }
    const ref = es.treatment_datetime || st.start_date;
    const elapsed = ref ? +((Date.parse(v.observed_at) - Date.parse(ref)) / 3600e3).toFixed(2) : null;
    const id = insert('experimental_observations', {
      study_id: st.id, study_sample_id: es.id, observed_at: v.observed_at, elapsed_hours: elapsed, repeat_number: v.repeat_number,
      temperature_c: v.temperature_c, storage_conditions: v.storage_conditions || es.storage_conditions, parameter_id,
      value: v.value, unit: parameter_id ? v.unit : null, observation_notes: v.observation_notes, operator_id: req.user.id,
    });
    audit(req, 'create', 'experimental_observations', id, { code: st.study_code, details: { study_sample_id: es.id, parameter: v.parameter_code, value: v.value } });
    return id;
  }));
  res.status(201).json({ created: ids.length });
}));

r.get('/:id/export', requirePerm('studies.read'), ah(async (req, res) => {
  const st = get('SELECT * FROM experimental_studies WHERE id = ?', req.params.id);
  if (!st) throw new HttpError(404, 'Study not found');
  const rows = all(`SELECT st.study_code, st.name AS study_name, st.protocol_reference, s.sample_code, es.treatment_group, es.treatment_status,
                           es.treatment_datetime, eo.observed_at, eo.elapsed_hours, eo.repeat_number, eo.temperature_c, eo.storage_conditions,
                           p.code AS parameter, eo.value, eo.unit, eo.observation_notes, u.full_name AS operator
                    FROM experimental_observations eo JOIN experimental_studies st ON st.id = eo.study_id
                    JOIN experimental_samples es ON es.id = eo.study_sample_id JOIN milk_samples s ON s.id = es.sample_id
                    LEFT JOIN parameters p ON p.id = eo.parameter_id LEFT JOIN users u ON u.id = eo.operator_id
                    WHERE eo.study_id = ? ORDER BY s.sample_code, eo.observed_at`, st.id);
  const columns = Object.keys(rows[0] || { study_code: 1 }).map((k) => ({ key: k, label: k }));
  await sendTable(res, req.query.format || 'xlsx', { filename: `study_${st.study_code}`, title: `Experimental study ${st.study_code} — ${st.name}`, columns, rows });
}));

export default r;

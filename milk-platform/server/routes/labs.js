// Reference laboratory workflow: dispatch → receive → report (+ files, parameter values) → verify,
// and three-way comparison (Prompt analyser vs B469 vs reference laboratory).
import { Router } from 'express';
import { get, all, insert, run, tx } from '../lib/db.js';
import { ah, HttpError, validate, paging, Where, nowIso } from '../lib/http.js';
import { requirePerm, assertSampleAccess, assertLabAccess, sampleScopeSql } from '../lib/auth.js';
import { audit } from '../lib/audit.js';
import { createMeasurement, advanceStatus } from '../lib/samples-service.js';
import { uploader, storeAttachment } from '../lib/files.js';

const r = Router();

function sampleByRef(body) {
  return body.sample_id ? get('SELECT * FROM milk_samples WHERE id = ?', body.sample_id)
    : get('SELECT * FROM milk_samples WHERE sample_code = ? COLLATE NOCASE', String(body.sample_code || '').trim());
}

// ------------------------------------------------------------------ dispatch & receipt
r.post('/dispatches', requirePerm('labs.dispatch'), ah((req, res) => {
  const s = sampleByRef(req.body || {});
  assertSampleAccess(req.user, s);
  const v = validate(req.body, {
    laboratory_id: { type: 'id', required: true }, lab_sample_id: { type: 'string', max_len: 60 },
    dispatched_at: { type: 'datetime' }, preservation_method: { type: 'string', max_len: 120 },
    transport_temp_c: { type: 'number', min: -30, max: 50 }, notes: { type: 'string', max_len: 1000 },
  });
  if (!get("SELECT 1 AS x FROM laboratories WHERE id = ? AND status = 'active'", v.laboratory_id)) throw new HttpError(422, 'Unknown laboratory');
  if (get(`SELECT 1 AS x FROM lab_dispatches WHERE sample_id = ? AND laboratory_id = ? AND status IN ('dispatched','received')`, s.id, v.laboratory_id)) {
    throw new HttpError(409, 'This sample is already dispatched to that laboratory and awaiting results');
  }
  const id = tx(() => {
    const did = insert('lab_dispatches', { ...v, dispatched_at: v.dispatched_at || nowIso(), sample_id: s.id, dispatched_by: req.user.id });
    audit(req, 'dispatch', 'milk_sample', s.id, { code: s.sample_code, details: { laboratory_id: v.laboratory_id, dispatch_id: did } });
    advanceStatus(req, s.id, 'sent_to_lab');
    return did;
  });
  res.status(201).json(get('SELECT * FROM lab_dispatches WHERE id = ?', id));
}));

r.get('/dispatches', requirePerm('labs.read'), ah((req, res) => {
  const q = req.query;
  const w = new Where().scope(sampleScopeSql(req.user, 's'));
  w.eq('ld.status', q.status).eq('ld.laboratory_id', q.laboratory_id).search(['s.sample_code', 'ld.lab_sample_id'], q.q);
  if (req.user.labIds) w.add(`ld.laboratory_id IN (${[...req.user.labIds, 0].map(() => '?').join(',')})`, ...req.user.labIds, 0);
  const { limit, offset, page, pageSize } = paging(q);
  const base = `FROM lab_dispatches ld JOIN milk_samples s ON s.id = ld.sample_id JOIN laboratories lb ON lb.id = ld.laboratory_id
                LEFT JOIN users u ON u.id = ld.dispatched_by ${w.sql}`;
  const total = get(`SELECT COUNT(*) AS n ${base}`, ...w.params).n;
  const rows = all(`SELECT ld.*, s.sample_code, s.sample_type, s.collection_date, s.session, lb.name AS laboratory_name, u.full_name AS dispatched_by_name,
                           CAST(julianday('now') - julianday(ld.dispatched_at) AS INTEGER) AS days_since_dispatch,
                           (SELECT COUNT(*) FROM lab_reports lr WHERE lr.dispatch_id = ld.id) AS reports
                    ${base} ORDER BY ld.dispatched_at DESC LIMIT ? OFFSET ?`, ...w.params, limit, offset);
  res.json({ rows, total, page, page_size: pageSize });
}));

r.post('/dispatches/:id/receive', requirePerm('labs.receive'), ah((req, res) => {
  const d = get('SELECT * FROM lab_dispatches WHERE id = ?', req.params.id);
  if (!d) throw new HttpError(404, 'Dispatch not found');
  assertLabAccess(req.user, d.laboratory_id);
  if (d.status !== 'dispatched') throw new HttpError(409, `Dispatch is already ${d.status}`);
  const v = validate(req.body, {
    received_at: { type: 'datetime' }, lab_sample_id: { type: 'string', max_len: 60 },
    receipt_condition: { type: 'string', max_len: 200 }, accepted: { type: 'bool', default: 1 },
  });
  const s = get('SELECT * FROM milk_samples WHERE id = ?', d.sample_id);
  tx(() => {
    run(`UPDATE lab_dispatches SET status = ?, received_at = ?, received_by = ?, lab_sample_id = COALESCE(?, lab_sample_id), receipt_condition = ?, updated_at = ? WHERE id = ?`,
      v.accepted ? 'received' : 'rejected', v.received_at || nowIso(), req.user.id, v.lab_sample_id, v.receipt_condition, nowIso(), d.id);
    audit(req, 'receive', 'milk_sample', s.id, { code: s.sample_code, details: { dispatch_id: d.id, accepted: !!v.accepted, condition: v.receipt_condition } });
    if (v.accepted) advanceStatus(req, s.id, 'lab_received');
  });
  res.json(get('SELECT * FROM lab_dispatches WHERE id = ?', d.id));
}));

// ------------------------------------------------------------------ reports
r.post('/reports', requirePerm('labs.report'), uploader.array('files', 10), ah((req, res) => {
  // multipart: scalar fields + `readings` as JSON string
  const body = { ...req.body };
  const readings = typeof body.readings === 'string' ? JSON.parse(body.readings || '[]') : body.readings || [];
  const s = sampleByRef(body);
  assertSampleAccess(req.user, s);
  const v = validate(body, {
    laboratory_id: { type: 'id', required: true }, dispatch_id: { type: 'id' }, lab_sample_id: { type: 'string', max_len: 60 },
    report_number: { type: 'string', max_len: 60 }, test_date: { type: 'date', required: true },
    instrument_name: { type: 'string', max_len: 120 }, instrument_id: { type: 'id' }, testing_method: { type: 'string', max_len: 200 },
    notes: { type: 'string', max_len: 2000 },
  });
  assertLabAccess(req.user, v.laboratory_id);
  if (v.dispatch_id) {
    const d = get('SELECT * FROM lab_dispatches WHERE id = ? AND sample_id = ?', v.dispatch_id, s.id);
    if (!d) throw new HttpError(422, 'Dispatch does not belong to this sample');
  } else {
    v.dispatch_id = get(`SELECT id FROM lab_dispatches WHERE sample_id = ? AND laboratory_id = ? ORDER BY id DESC LIMIT 1`, s.id, v.laboratory_id)?.id ?? null;
  }
  const valid = readings.filter((x) => x && x.value !== '' && x.value !== null && x.value !== undefined);
  if (!valid.length && !req.files?.length) throw new HttpError(422, 'Upload the report file and/or enter at least one parameter value');

  const out = tx(() => {
    const rid = insert('lab_reports', { ...v, sample_id: s.id, lab_operator_id: req.user.id, created_by: req.user.id });
    const errors = {};
    for (const rd of valid) {
      try {
        createMeasurement(req, s, {
          parameter_code: rd.parameter_code, value: rd.value, unit: rd.unit, source: 'reference_lab',
          instrument_id: v.instrument_id, test_datetime: v.test_date + 'T00:00:00+05:30', method: rd.method || v.testing_method,
          confirm_out_of_range: body.confirm_out_of_range === 'true' || body.confirm_out_of_range === true,
        }, { labReportId: rid });
      } catch (e) {
        if (!(e instanceof HttpError)) throw e;
        errors[rd.parameter_code] = e.message;
      }
    }
    if (Object.keys(errors).length) throw new HttpError(422, 'Some laboratory values need attention — nothing was saved', errors);
    for (const f of req.files || []) storeAttachment(f, { kind: 'lab_report', sample_id: s.id, lab_report_id: rid, user_id: req.user.id });
    if (v.dispatch_id) run(`UPDATE lab_dispatches SET status = 'reported', updated_at = ? WHERE id = ?`, nowIso(), v.dispatch_id);
    audit(req, 'create', 'lab_report', rid, { code: s.sample_code, details: { readings: valid.length, files: req.files?.length || 0 } });
    advanceStatus(req, s.id, 'lab_reported');
    return rid;
  });
  res.status(201).json(reportDetail(out));
}));

function reportDetail(id) {
  const rep = get(`SELECT r.*, s.sample_code, lb.name AS laboratory_name, u.full_name AS lab_operator_name FROM lab_reports r
                   JOIN milk_samples s ON s.id = r.sample_id JOIN laboratories lb ON lb.id = r.laboratory_id
                   LEFT JOIN users u ON u.id = r.lab_operator_id WHERE r.id = ?`, id);
  if (!rep) throw new HttpError(404, 'Report not found');
  rep.measurements = all(`SELECT m.*, p.code AS parameter_code, p.name AS parameter_name FROM milk_measurements m JOIN parameters p ON p.id = m.parameter_id WHERE m.lab_report_id = ?`, id);
  rep.files = all('SELECT id, original_name, mime_type, size_bytes, uploaded_at FROM sample_attachments WHERE lab_report_id = ?', id);
  return rep;
}

r.get('/reports', requirePerm('labs.read'), ah((req, res) => {
  const q = req.query;
  const w = new Where().scope(sampleScopeSql(req.user, 's'));
  w.eq('r.verification_status', q.verification_status).eq('r.laboratory_id', q.laboratory_id).search(['s.sample_code', 'r.report_number', 'r.lab_sample_id'], q.q);
  if (req.user.labIds) w.add(`r.laboratory_id IN (${[...req.user.labIds, 0].map(() => '?').join(',')})`, ...req.user.labIds, 0);
  const { limit, offset, page, pageSize } = paging(q);
  const base = `FROM lab_reports r JOIN milk_samples s ON s.id = r.sample_id JOIN laboratories lb ON lb.id = r.laboratory_id ${w.sql}`;
  res.json({
    total: get(`SELECT COUNT(*) AS n ${base}`, ...w.params).n, page, page_size: pageSize,
    rows: all(`SELECT r.*, s.sample_code, lb.name AS laboratory_name,
                      (SELECT COUNT(*) FROM milk_measurements m WHERE m.lab_report_id = r.id) AS values_count,
                      (SELECT COUNT(*) FROM sample_attachments a WHERE a.lab_report_id = r.id) AS files_count
               ${base} ORDER BY r.id DESC LIMIT ? OFFSET ?`, ...w.params, limit, offset),
  });
}));

r.get('/reports/:id', requirePerm('labs.read'), ah((req, res) => {
  const rep = reportDetail(Number(req.params.id));
  assertSampleAccess(req.user, { id: rep.sample_id });
  res.json(rep);
}));

r.post('/reports/:id/files', requirePerm('labs.report'), uploader.array('files', 10), ah((req, res) => {
  const rep = get('SELECT * FROM lab_reports WHERE id = ?', req.params.id);
  if (!rep) throw new HttpError(404, 'Report not found');
  assertLabAccess(req.user, rep.laboratory_id);
  if (!req.files?.length) throw new HttpError(400, 'No file uploaded');
  tx(() => req.files.forEach((f) => storeAttachment(f, { kind: 'lab_report', sample_id: rep.sample_id, lab_report_id: rep.id, user_id: req.user.id })));
  audit(req, 'upload', 'lab_report', rep.id, { details: { files: req.files.length } });
  res.status(201).json(reportDetail(rep.id));
}));

r.post('/reports/:id/verify', requirePerm('labs.verify'), ah((req, res) => {
  const v = validate(req.body, { status: { type: 'enum', values: ['verified', 'rejected', 'flagged'], required: true }, note: { type: 'string', max_len: 500 } });
  const rep = get('SELECT * FROM lab_reports WHERE id = ?', req.params.id);
  if (!rep) throw new HttpError(404, 'Report not found');
  assertLabAccess(req.user, rep.laboratory_id);
  if (v.status !== 'verified' && !v.note) throw new HttpError(422, 'Give a reason', { note: 'Required' });
  tx(() => {
    run('UPDATE lab_reports SET verification_status = ?, verified_by = ?, verified_at = ?, updated_at = ? WHERE id = ?', v.status, req.user.id, nowIso(), nowIso(), rep.id);
    if (v.status === 'verified') run(`UPDATE milk_measurements SET verification_status = 'verified', verified_by = ?, verified_at = ? WHERE lab_report_id = ? AND verification_status = 'pending'`, req.user.id, nowIso(), rep.id);
    audit(req, 'verify', 'lab_report', rep.id, { before: { verification_status: rep.verification_status }, after: { verification_status: v.status }, details: v.note });
  });
  res.json(reportDetail(rep.id));
}));

// ------------------------------------------------------------------ comparison for one sample
r.get('/compare/:sampleId', requirePerm('samples.read'), ah((req, res) => {
  const s = get('SELECT * FROM milk_samples WHERE id = ?', req.params.sampleId);
  assertSampleAccess(req.user, s);
  const rows = all(`SELECT p.code, p.name, p.unit, m.source, m.value, m.value_kind, m.verification_status, m.id
                    FROM milk_measurements m JOIN parameters p ON p.id = m.parameter_id
                    WHERE m.sample_id = ? AND m.verification_status <> 'rejected'
                      AND NOT EXISTS (SELECT 1 FROM milk_measurements c WHERE c.supersedes_id = m.id AND c.verification_status <> 'rejected')
                    ORDER BY p.display_order, m.id`, s.id);
  const preds = all(`SELECT p.code, p.name, p.unit, bp.predicted_value AS value, bp.model_name, bp.model_version FROM b469_predictions bp
                     JOIN b469_scans sc ON sc.id = bp.scan_id JOIN parameters p ON p.id = bp.parameter_id WHERE sc.sample_id = ?`, s.id);
  const by = new Map();
  const slot = (r0) => { if (!by.has(r0.code)) by.set(r0.code, { parameter: r0.code, name: r0.name, unit: r0.unit, prompt_analyser: null, reference_lab: null, b469: null, manual: null, other_instrument: null }); return by.get(r0.code); };
  for (const x of rows) slot(x)[x.source] = x.value; // latest effective value per source
  for (const x of preds) slot(x).b469 = x.value;
  const out = [...by.values()].map((x) => ({
    ...x,
    prompt_minus_lab: x.prompt_analyser !== null && x.reference_lab !== null ? +(x.prompt_analyser - x.reference_lab).toFixed(4) : null,
    b469_minus_lab: x.b469 !== null && x.reference_lab !== null ? +(x.b469 - x.reference_lab).toFixed(4) : null,
  }));
  res.json({ sample_code: s.sample_code, rows: out, b469_scans: get('SELECT COUNT(*) AS n FROM b469_scans WHERE sample_id = ?', s.id).n, b469_predictions: preds.length });
}));

export default r;

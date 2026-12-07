import { Router } from 'express';
import fs from 'node:fs';
import multer from 'multer';
import { get, all, insert, run, tx } from '../lib/db.js';
import { ah, HttpError, paging, orderBy, Where, nowIso, validate } from '../lib/http.js';
import { requirePerm, sampleScopeSql, assertSampleAccess, can } from '../lib/auth.js';
import { audit } from '../lib/audit.js';
import {
  createSample, updateSample, sampleDetail, createMeasurement, correctMeasurement, SAMPLE_STATUSES, SOURCES,
} from '../lib/samples-service.js';
import { uploader, storeAttachment, attachmentPath, IMAGE_TYPES } from '../lib/files.js';
import { parseUpload, sendTable } from '../lib/tabular.js';

const r = Router();
const memUpload = multer({ storage: multer.memoryStorage(), limits: { fileSize: 10 * 1024 * 1024 } });

// ------------------------------------------------------------------ list / filter
export function sampleFilters(req, alias = 's') {
  const q = req.query;
  const w = new Where().scope(sampleScopeSql(req.user, alias));
  w.search([`${alias}.sample_code`, 'f.farmer_code', 'f.full_name', 'a.animal_code', `${alias}.container_id`], q.q);
  if (q.date_from) w.add(`${alias}.collection_date >= ?`, q.date_from);
  if (q.date_to) w.add(`${alias}.collection_date <= ?`, q.date_to);
  w.eq(`${alias}.location_id`, q.location_id).eq(`${alias}.dcs_id`, q.dcs_id).eq(`${alias}.farmer_id`, q.farmer_id)
    .eq(`${alias}.animal_id`, q.animal_id).eq(`${alias}.collector_id`, q.collector_id).eq(`${alias}.sample_type`, q.sample_type)
    .eq(`${alias}.session`, q.session).eq(`${alias}.status`, q.status).eq('a.breed', q.breed);
  w.eq(`${alias}.sample_purpose`, q.purpose === 'all' ? undefined : q.purpose || 'routine');
  if (q.milk_type === 'cow') w.add(`${alias}.sample_type IN ('individual_cow','pooled_cow')`);
  if (q.milk_type === 'buffalo') w.add(`${alias}.sample_type IN ('individual_buffalo','pooled_buffalo')`);
  if (q.milk_type === 'mixed') w.add(`${alias}.sample_type = 'mixed'`);
  if (q.pending === 'analyser') w.add(`NOT EXISTS (SELECT 1 FROM milk_measurements m WHERE m.sample_id = ${alias}.id AND m.source IN ('prompt_analyser','manual','other_instrument'))`);
  if (q.pending === 'b469') w.add(`NOT EXISTS (SELECT 1 FROM b469_scans b WHERE b.sample_id = ${alias}.id AND b.status = 'completed')`);
  if (q.pending === 'lab') w.add(`EXISTS (SELECT 1 FROM lab_dispatches d WHERE d.sample_id = ${alias}.id) AND NOT EXISTS (SELECT 1 FROM lab_reports lr WHERE lr.sample_id = ${alias}.id)`);
  if (q.pending === 'verification') w.add(`${alias}.status NOT IN ('verified','rejected')`);
  return w;
}

const SAMPLE_LIST_SQL = `
  SELECT s.id, s.sample_code, s.collection_date, s.session, s.collection_time, s.sample_type, s.sample_purpose, s.status,
         s.quantity_litres, s.sample_temperature_c, s.sample_condition, s.container_id, s.entry_channel,
         l.location_code, l.village_name, d.dcs_code, f.farmer_code, f.full_name AS farmer_name, a.animal_code, a.breed,
         u.full_name AS collector_name, u.user_code AS collector_code,
         (SELECT COUNT(*) FROM milk_measurements m WHERE m.sample_id = s.id AND m.source = 'prompt_analyser') AS prompt_count,
         (SELECT COUNT(*) FROM milk_measurements m WHERE m.sample_id = s.id AND m.source = 'reference_lab') AS lab_count,
         (SELECT COUNT(*) FROM b469_scans b WHERE b.sample_id = s.id AND b.status = 'completed') AS scan_count,
         (SELECT COUNT(*) FROM data_flags df WHERE df.sample_id = s.id AND df.status = 'open') AS open_flags
  FROM milk_samples s JOIN locations l ON l.id = s.location_id LEFT JOIN dcs_centres d ON d.id = s.dcs_id
  LEFT JOIN farmers f ON f.id = s.farmer_id LEFT JOIN animals a ON a.id = s.animal_id LEFT JOIN users u ON u.id = s.collector_id`;

r.get('/samples', requirePerm('samples.read'), ah(async (req, res) => {
  const w = sampleFilters(req);
  const sort = orderBy(req.query, { code: 's.sample_code', date: 's.collection_date', status: 's.status', farmer: 'f.farmer_code' }, 's.collection_date DESC, s.id DESC');
  if (req.query.format) {
    const rows = all(`${SAMPLE_LIST_SQL} ${w.sql} ${sort}`, ...w.params);
    const columns = Object.keys(rows[0] || { sample_code: 1 }).filter((k) => k !== 'id').map((k) => ({ key: k, label: k }));
    return sendTable(res, req.query.format, { filename: 'milk_samples', title: 'Milk samples', columns, rows });
  }
  const { limit, offset, page, pageSize } = paging(req.query);
  const total = get(`SELECT COUNT(*) AS n FROM milk_samples s LEFT JOIN farmers f ON f.id = s.farmer_id LEFT JOIN animals a ON a.id = s.animal_id ${w.sql}`, ...w.params).n;
  const rows = all(`${SAMPLE_LIST_SQL} ${w.sql} ${sort} LIMIT ? OFFSET ?`, ...w.params, limit, offset);
  res.json({ rows, total, page, page_size: pageSize });
}));

r.get('/samples/by-code/:code', requirePerm('samples.read'), ah((req, res) => {
  const s = get('SELECT * FROM milk_samples WHERE sample_code = ? COLLATE NOCASE', req.params.code.trim());
  assertSampleAccess(req.user, s);
  res.json(sampleDetail(s.id));
}));

r.get('/samples/:id', requirePerm('samples.read'), ah((req, res) => {
  const s = get('SELECT * FROM milk_samples WHERE id = ?', req.params.id);
  assertSampleAccess(req.user, s);
  const detail = sampleDetail(s.id);
  if (!can(req.user, 'farmers.write') && !can(req.user, 'samples.verify')) delete detail.farmer_contact;
  res.json(detail);
}));

r.post('/samples', requirePerm('samples.create'), ah((req, res) => {
  const out = tx(() => createSample(req, req.body, { channel: 'online' }));
  res.status(out.idempotent ? 200 : 201).json(sampleDetail(out.sample.id));
}));

r.patch('/samples/:id', requirePerm('samples.update'), ah((req, res) => {
  res.json(tx(() => updateSample(req, Number(req.params.id), req.body)));
}));

r.post('/samples/:id/status', requirePerm('samples.status'), ah((req, res) => {
  const { status, reason } = validate(req.body, {
    status: { type: 'enum', values: SAMPLE_STATUSES.filter((s) => s !== 'verified'), required: true },
    reason: { type: 'string', required: true, max_len: 500 },
  });
  const s = get('SELECT * FROM milk_samples WHERE id = ?', req.params.id);
  assertSampleAccess(req.user, s);
  if (s.status === 'verified' && !can(req.user, 'samples.verify')) throw new HttpError(409, 'Sample already verified');
  tx(() => {
    run('UPDATE milk_samples SET status = ?, updated_at = ?, verified_by = NULL, verified_at = NULL WHERE id = ?', status, nowIso(), s.id);
    audit(req, 'status', 'milk_sample', s.id, { code: s.sample_code, before: { status: s.status }, after: { status }, details: { reason } });
  });
  res.json(sampleDetail(s.id));
}));

r.post('/samples/:id/verify', requirePerm('samples.verify'), ah((req, res) => {
  const s = get('SELECT * FROM milk_samples WHERE id = ?', req.params.id);
  assertSampleAccess(req.user, s);
  if (s.status === 'rejected') throw new HttpError(409, 'Rejected samples cannot be verified');
  const blocking = all(`SELECT message FROM data_flags WHERE sample_id = ? AND status = 'open' AND severity = 'error'`, s.id);
  if (blocking.length) throw new HttpError(409, `Resolve ${blocking.length} open data-quality error(s) before verifying`, { flags: blocking.map((b) => b.message) });
  const n = get(`SELECT COUNT(*) AS n FROM milk_measurements WHERE sample_id = ? AND verification_status <> 'rejected'`, s.id).n;
  if (!n) throw new HttpError(409, 'A sample needs at least one measurement before it can be verified');
  tx(() => {
    const pend = all(`SELECT id FROM milk_measurements WHERE sample_id = ? AND verification_status = 'pending'`, s.id);
    run(`UPDATE milk_measurements SET verification_status = 'verified', verified_by = ?, verified_at = ? WHERE sample_id = ? AND verification_status = 'pending'`, req.user.id, nowIso(), s.id);
    run(`UPDATE milk_samples SET status = 'verified', verified_by = ?, verified_at = ?, updated_at = ? WHERE id = ?`, req.user.id, nowIso(), nowIso(), s.id);
    audit(req, 'verify', 'milk_sample', s.id, { code: s.sample_code, before: { status: s.status }, after: { status: 'verified' }, details: { note: req.body?.note, measurements_verified: pend.length } });
  });
  res.json(sampleDetail(s.id));
}));

r.post('/samples/:id/flag', requirePerm('qc.flag'), ah((req, res) => {
  const s = get('SELECT * FROM milk_samples WHERE id = ?', req.params.id);
  assertSampleAccess(req.user, s);
  const v = validate(req.body, { message: { type: 'string', required: true, max_len: 500 }, severity: { type: 'enum', values: ['info', 'warning', 'error'], default: 'warning' } });
  const id = insert('data_flags', { entity_type: 'milk_sample', entity_id: s.id, sample_id: s.id, rule_code: 'MANUAL', severity: v.severity, message: v.message, raised_by: req.user.id });
  audit(req, 'flag', 'milk_sample', s.id, { code: s.sample_code, details: v });
  res.status(201).json(get('SELECT * FROM data_flags WHERE id = ?', id));
}));

r.post('/samples/:id/photos', requirePerm('samples.photo'), uploader.array('files', 5), ah((req, res) => {
  const s = get('SELECT * FROM milk_samples WHERE id = ?', req.params.id);
  assertSampleAccess(req.user, s);
  if (!req.files?.length) throw new HttpError(400, 'No photo uploaded');
  const ids = tx(() => req.files.map((f) => storeAttachment(f, { kind: 'sample_photo', sample_id: s.id, user_id: req.user.id, allowed: IMAGE_TYPES })));
  audit(req, 'upload', 'milk_sample', s.id, { code: s.sample_code, details: { photos: ids.length } });
  res.status(201).json({ ids });
}));

r.get('/attachments/:id', requirePerm('samples.read', 'labs.read', 'studies.read'), ah((req, res) => {
  const a = get('SELECT * FROM sample_attachments WHERE id = ?', req.params.id);
  if (!a) throw new HttpError(404, 'File not found');
  const sampleId = a.sample_id || (a.lab_report_id && get('SELECT sample_id FROM lab_reports WHERE id = ?', a.lab_report_id)?.sample_id);
  if (sampleId) assertSampleAccess(req.user, { id: sampleId });
  const p = attachmentPath(a);
  if (!fs.existsSync(p)) throw new HttpError(410, 'File missing from storage');
  res.setHeader('Content-Type', a.mime_type);
  res.setHeader('X-Content-Type-Options', 'nosniff');
  res.setHeader('Content-Disposition', `${req.query.inline && a.mime_type.startsWith('image/') ? 'inline' : 'attachment'}; filename="${a.original_name.replace(/"/g, '')}"`);
  fs.createReadStream(p).pipe(res);
}));

// ------------------------------------------------------------------ measurements
r.post('/samples/:id/measurements', requirePerm('measurements.create'), ah((req, res) => {
  const s = get('SELECT * FROM milk_samples WHERE id = ?', req.params.id);
  assertSampleAccess(req.user, s);
  if (s.status === 'rejected') throw new HttpError(409, 'Sample was rejected');
  const b = req.body || {};
  const readings = Array.isArray(b.readings) ? b.readings.filter((x) => x && x.value !== '' && x.value !== null && x.value !== undefined) : [];
  if (!readings.length) throw new HttpError(422, 'Enter at least one reading');
  if (b.source === 'reference_lab') throw new HttpError(422, 'Use the Laboratory module for reference laboratory results');
  const errors = {};
  const created = [];
  try {
    tx(() => {
      for (const rd of readings) {
        try {
          created.push(createMeasurement(req, s, {
            client_uuid: rd.client_uuid, parameter_code: rd.parameter_code, parameter_id: rd.parameter_id, value: rd.value, unit: rd.unit,
            source: b.source, instrument_id: b.instrument_id, test_datetime: b.test_datetime, method: b.method, notes: rd.notes ?? b.notes,
            confirm_out_of_range: b.confirm_out_of_range,
          }, { channel: b.channel === 'offline_sync' ? 'offline_sync' : 'online' }));
        } catch (e) {
          if (!(e instanceof HttpError)) throw e;
          errors[rd.parameter_code || rd.parameter_id] = e.message;
        }
      }
      if (Object.keys(errors).length) throw new HttpError(422, 'Some readings need attention — nothing was saved', errors);
    });
  } catch (e) {
    if (e instanceof HttpError && e.details === errors) {
      const anyRange = Object.values(errors).some((m) => m.includes('plausible range'));
      throw new HttpError(422, e.message, { ...errors, code: anyRange ? 'OUT_OF_RANGE' : undefined });
    }
    throw e;
  }
  res.status(201).json({ created: created.map((c) => c.measurement), flagged: created.filter((c) => c.flagged).length });
}));

const MEAS_LIST = `
  SELECT m.id, s.id AS sample_id, s.sample_code, s.collection_date, s.session, s.sample_type, p.code AS parameter_code, p.name AS parameter_name,
         m.value, m.unit, m.source, i.instrument_code, m.test_datetime, m.method, m.value_kind, m.supersedes_id, m.correction_reason,
         m.verification_status, u.full_name AS operator_name, m.entry_channel, m.created_at
  FROM milk_measurements m JOIN milk_samples s ON s.id = m.sample_id JOIN parameters p ON p.id = m.parameter_id
  LEFT JOIN instruments i ON i.id = m.instrument_id LEFT JOIN users u ON u.id = m.operator_id
  LEFT JOIN farmers f ON f.id = s.farmer_id LEFT JOIN animals a ON a.id = s.animal_id`;

r.get('/measurements', requirePerm('samples.read'), ah(async (req, res) => {
  const w = sampleFilters(req);
  w.eq('m.source', req.query.source).eq('p.code', req.query.parameter).eq('m.verification_status', req.query.verification_status);
  const sort = 'ORDER BY m.id DESC';
  if (req.query.format) {
    const rows = all(`${MEAS_LIST} ${w.sql} ${sort}`, ...w.params);
    const columns = Object.keys(rows[0] || { sample_code: 1 }).map((k) => ({ key: k, label: k }));
    return sendTable(res, req.query.format, { filename: 'milk_measurements', title: 'Milk quality measurements', columns, rows });
  }
  const { limit, offset, page, pageSize } = paging(req.query);
  const total = get(`SELECT COUNT(*) AS n FROM milk_measurements m JOIN milk_samples s ON s.id = m.sample_id JOIN parameters p ON p.id = m.parameter_id
                     LEFT JOIN farmers f ON f.id = s.farmer_id LEFT JOIN animals a ON a.id = s.animal_id ${w.sql}`, ...w.params).n;
  res.json({ rows: all(`${MEAS_LIST} ${w.sql} ${sort} LIMIT ? OFFSET ?`, ...w.params, limit, offset), total, page, page_size: pageSize });
}));

r.post('/measurements/:id/verify', requirePerm('measurements.verify', 'labs.verify'), ah((req, res) => {
  const v = validate(req.body, { status: { type: 'enum', values: ['verified', 'rejected', 'flagged'], required: true }, note: { type: 'string', max_len: 500 } });
  const m = get('SELECT * FROM milk_measurements WHERE id = ?', req.params.id);
  if (!m) throw new HttpError(404, 'Measurement not found');
  assertSampleAccess(req.user, { id: m.sample_id });
  if (m.source === 'reference_lab' && !can(req.user, 'labs.verify') && !can(req.user, 'samples.verify')) throw new HttpError(403, 'Only laboratory staff verify reference results');
  if (v.status === 'rejected' && !v.note) throw new HttpError(422, 'Give a reason for rejecting', { note: 'Required' });
  run('UPDATE milk_measurements SET verification_status = ?, verified_by = ?, verified_at = ? WHERE id = ?', v.status, req.user.id, nowIso(), m.id);
  audit(req, 'verify', 'milk_measurement', m.id, { before: { verification_status: m.verification_status }, after: { verification_status: v.status }, details: v.note });
  res.json(get('SELECT * FROM milk_measurements WHERE id = ?', m.id));
}));

r.post('/measurements/:id/correct', requirePerm('measurements.correct'), ah((req, res) => {
  res.status(201).json(tx(() => correctMeasurement(req, Number(req.params.id), req.body)));
}));

// ---- bulk import of analyser / instrument readings (Prompt export, CSV/XLSX/JSON)
/** Interpret "YYYY-MM-DD HH:MM[:SS]" without a zone as India time. */
export function localDateTime(v) {
  if (!v) return undefined;
  let t = String(v).trim().replace(' ', 'T');
  if (/^\d{4}-\d{2}-\d{2}$/.test(t)) t += 'T00:00';
  if (/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}$/.test(t)) t += ':00';
  if (/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(\.\d+)?$/.test(t)) t += '+05:30';
  return t;
}

const MEAS_IMPORT_COLS = ['sample_code', 'parameter', 'value', 'unit', 'source', 'instrument_code', 'test_datetime', 'method'];

r.get('/measurements/import/template', requirePerm('measurements.import'), ah(async (req, res) => {
  await sendTable(res, req.query.format || 'csv', {
    filename: 'measurements_import_template', title: 'Measurement import template',
    columns: MEAS_IMPORT_COLS.map((k) => ({ key: k, label: k })),
    rows: [
      { sample_code: 'S261207M-U3-001', parameter: 'fat', value: '4.25', unit: '%', source: 'prompt_analyser', instrument_code: 'PROMPT-01', test_datetime: '2026-12-07 07:45', method: 'Ultrasonic analyser' },
      { sample_code: 'S261207M-U3-001', parameter: 'snf', value: '8.61', unit: '%', source: 'prompt_analyser', instrument_code: 'PROMPT-01', test_datetime: '2026-12-07 07:45', method: 'Ultrasonic analyser' },
    ],
  });
}));

r.post('/measurements/import', requirePerm('measurements.import'), memUpload.single('file'), ah(async (req, res) => {
  const rows = await parseUpload(req.file);
  if (!rows.length) throw new HttpError(422, 'The file has no data rows');
  const commit = req.body.commit === 'true';
  const skipInvalid = req.body.skip_invalid === 'true';
  const confirmRange = req.body.confirm_out_of_range === 'true';
  const errors = [];
  let ok = 0;
  const batchId = insert('import_batches', { entity: 'measurements', filename: req.file.originalname, rows_total: rows.length, user_id: req.user.id });
  try {
    tx(() => {
      for (const row of rows) {
        try {
          tx(() => {
            const s = get('SELECT * FROM milk_samples WHERE sample_code = ? COLLATE NOCASE', String(row.sample_code || row.sample_id || '').trim());
            if (!s) throw new HttpError(422, `Unknown sample ${row.sample_code || '(blank)'}`);
            assertSampleAccess(req.user, s);
            const source = String(row.source || 'prompt_analyser').toLowerCase().replace(/\s+/g, '_');
            if (!SOURCES.includes(source) || source === 'reference_lab') throw new HttpError(422, `Source "${row.source}" not importable here`);
            let instrument_id;
            if (row.instrument_code) {
              const i = get('SELECT id FROM instruments WHERE instrument_code = ?', row.instrument_code);
              if (!i) throw new HttpError(422, `Unknown instrument ${row.instrument_code}`);
              instrument_id = i.id;
            }
            if (row.value === '' || row.value === undefined) throw new HttpError(422, 'Missing value');
            if (!row.unit) throw new HttpError(422, 'Missing unit');
            createMeasurement(req, s, {
              parameter_code: row.parameter || row.parameter_code, value: row.value, unit: row.unit, source, instrument_id,
              test_datetime: localDateTime(row.test_datetime),
              method: row.method, confirm_out_of_range: confirmRange,
            }, { channel: 'import', importBatchId: batchId });
            ok++;
          });
        } catch (e) {
          if (!(e instanceof HttpError)) throw e;
          errors.push({ row: row.__row, error: e.message });
        }
      }
      if (!commit || (errors.length && !skipInvalid)) throw Object.assign(new Error('rollback'), { rollback: true });
    });
  } catch (e) { if (!e.rollback) throw e; }
  const committed = commit && (!errors.length || skipInvalid);
  run('UPDATE import_batches SET rows_ok = ?, rows_failed = ?, errors_json = ? WHERE id = ?', committed ? ok : 0, errors.length, JSON.stringify(errors.slice(0, 500)), batchId);
  if (committed) audit(req, 'import', 'milk_measurement', batchId, { details: { file: req.file.originalname, created: ok, failed: errors.length } });
  res.json({ committed, total: rows.length, valid: rows.length - errors.length, created: committed ? ok : 0, errors, batch_id: batchId });
}));

// ------------------------------------------------------------------ parameters (configurable)
r.get('/parameters', requirePerm('master.read'), ah((req, res) => res.json(all('SELECT * FROM parameters ORDER BY display_order'))));

const paramSpec = {
  code: { type: 'string', required: true, max_len: 40, pattern: /^[a-z0-9_]+$/, pattern_msg: 'lowercase letters, digits, _' },
  name: { type: 'string', required: true, max_len: 80 }, name_gu: { type: 'string', max_len: 80 },
  unit: { type: 'string', required: true, max_len: 20 },
  min_valid: { type: 'number' }, max_valid: { type: 'number' },
  decimals: { type: 'int', min: 0, max: 6, default: 2 }, is_active: { type: 'bool', default: 1 }, display_order: { type: 'int', default: 500 },
};
r.post('/parameters', requirePerm('parameters.manage'), ah((req, res) => {
  const v = validate(req.body, paramSpec);
  if (get('SELECT 1 AS x FROM parameters WHERE code = ?', v.code)) throw new HttpError(409, 'Parameter code exists');
  const id = insert('parameters', v);
  audit(req, 'create', 'parameters', id, { code: v.code, after: v });
  res.status(201).json(get('SELECT * FROM parameters WHERE id = ?', id));
}));
r.patch('/parameters/:id', requirePerm('parameters.manage'), ah((req, res) => {
  const before = get('SELECT * FROM parameters WHERE id = ?', req.params.id);
  if (!before) throw new HttpError(404, 'Not found');
  const body = { ...req.body }; delete body.code;
  if (body.unit && body.unit !== before.unit && get('SELECT 1 AS x FROM milk_measurements WHERE parameter_id = ? LIMIT 1', before.id)) {
    throw new HttpError(409, 'Unit cannot change once measurements exist — create a new parameter instead');
  }
  const { code: _code, ...editable } = paramSpec;
  const v = validate(body, editable, { partial: true });
  const keys = Object.keys(v);
  if (keys.length) run(`UPDATE parameters SET ${keys.map((k) => `${k} = ?`).join(', ')} WHERE id = ?`, ...keys.map((k) => v[k]), before.id);
  const after = get('SELECT * FROM parameters WHERE id = ?', before.id);
  audit(req, 'update', 'parameters', before.id, { code: before.code, before, after });
  res.json(after);
}));

export default r;

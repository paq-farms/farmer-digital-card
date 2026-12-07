// Business rules for samples and measurements, shared by the API, offline sync and imports.
import crypto from 'node:crypto';
import { get, all, insert, update, nextSeq, run } from './db.js';
import { HttpError, validate, todayLocal, nowTimeLocal, nowIso } from './http.js';
import { assertLocationAccess, assertSampleAccess, can } from './auth.js';
import { audit } from './audit.js';

export const SAMPLE_TYPES = ['individual_cow', 'individual_buffalo', 'pooled_cow', 'pooled_buffalo', 'mixed'];
export const INDIVIDUAL = ['individual_cow', 'individual_buffalo'];
export const SAMPLE_STATUSES = ['collected', 'tested', 'sent_to_lab', 'lab_received', 'lab_reported', 'verified', 'flagged', 'rejected'];
export const SOURCES = ['prompt_analyser', 'reference_lab', 'b469', 'manual', 'other_instrument'];
const STATUS_RANK = { collected: 0, tested: 1, sent_to_lab: 2, lab_received: 3, lab_reported: 4, verified: 5 };

const sampleSpec = {
  client_uuid: { type: 'string', max_len: 64 },
  sample_code: { type: 'string', max_len: 40, pattern: /^[A-Za-z0-9-]+$/ },
  sample_purpose: { type: 'enum', values: ['routine', 'experimental'], default: 'routine' },
  location_id: { type: 'id', required: true },
  farmer_id: { type: 'id' },
  animal_id: { type: 'id' },
  sample_type: { type: 'enum', values: SAMPLE_TYPES, required: true },
  collection_date: { type: 'date' },
  session: { type: 'enum', values: ['morning', 'evening'], required: true },
  collection_time: { type: 'time' },
  quantity_litres: { type: 'number', min: 0, max: 10000 },
  sample_temperature_c: { type: 'number', min: -5, max: 60 },
  collector_id: { type: 'id' },
  collection_route: { type: 'string', max_len: 120 },
  container_id: { type: 'string', max_len: 60 },
  sample_condition: { type: 'enum', values: ['good', 'spilled', 'curdled', 'contaminated', 'leaking', 'insufficient', 'other'], default: 'good' },
  observations: { type: 'string', max_len: 2000 },
  gps_lat: { type: 'number', min: -90, max: 90 },
  gps_lng: { type: 'number', min: -180, max: 180 },
  schedule_id: { type: 'id' },
};

export function sampleCodePrefix(date, session, collectorCode) {
  return `S${date.slice(2).replace(/-/g, '')}${session === 'evening' ? 'E' : 'M'}-${collectorCode}`;
}

export function generateSampleCode(date, session, collectorCode) {
  const prefix = sampleCodePrefix(date, session, collectorCode);
  for (;;) {
    const code = `${prefix}-${String(nextSeq('sample:' + prefix)).padStart(3, '0')}`;
    if (!get('SELECT 1 AS x FROM milk_samples WHERE sample_code = ?', code)) return code;
  }
}

/** Validate hierarchy (location → farmer → animal) and the individual/pooled rules. */
function checkHierarchy(v) {
  const loc = get('SELECT * FROM locations WHERE id = ?', v.location_id);
  if (!loc) throw new HttpError(422, 'Unknown location', { location_id: 'Not found' });
  if (loc.status !== 'active') throw new HttpError(422, 'Location is inactive', { location_id: 'Inactive' });

  let animal = null;
  if (v.animal_id) {
    animal = get('SELECT a.*, f.location_id FROM animals a JOIN farmers f ON f.id = a.farmer_id WHERE a.id = ?', v.animal_id);
    if (!animal) throw new HttpError(422, 'Unknown animal', { animal_id: 'Not found' });
    if (!v.farmer_id) v.farmer_id = animal.farmer_id;
    if (animal.farmer_id !== v.farmer_id) throw new HttpError(422, 'Animal does not belong to the selected farmer', { animal_id: 'Belongs to another farmer' });
  }
  if (v.farmer_id) {
    const f = get('SELECT * FROM farmers WHERE id = ?', v.farmer_id);
    if (!f) throw new HttpError(422, 'Unknown farmer', { farmer_id: 'Not found' });
    if (f.location_id !== v.location_id) throw new HttpError(422, 'Farmer is registered under a different location', { farmer_id: 'Different location' });
  }
  if (INDIVIDUAL.includes(v.sample_type)) {
    if (!animal) throw new HttpError(422, 'An individual sample must identify the animal', { animal_id: 'Required for individual samples' });
    const expected = v.sample_type === 'individual_cow' ? 'cow' : 'buffalo';
    if (animal.animal_type !== expected) throw new HttpError(422, `Animal ${animal.animal_code} is a ${animal.animal_type}, not a ${expected}`, { animal_id: 'Animal type mismatch' });
  } else if (v.animal_id) {
    throw new HttpError(422, 'Pooled or mixed samples must not be linked to a single animal — list contributors instead', { animal_id: 'Not allowed for pooled/mixed' });
  }
  v.dcs_id = loc.dcs_id;
  if (!v.collection_route) v.collection_route = loc.collection_route;
  return loc;
}

/**
 * Create a sample. Returns { sample, duplicateOf? }.
 * opts.channel: online | offline_sync | import
 */
export function createSample(req, body, opts = {}) {
  const v = validate(body, sampleSpec);
  const user = req.user;
  assertLocationAccess(user, v.location_id);
  checkHierarchy(v);

  v.collection_date ||= todayLocal();
  v.collection_time ||= nowTimeLocal();
  if (v.collection_date > todayLocal()) throw new HttpError(422, 'Collection date cannot be in the future', { collection_date: 'Future date' });

  // collectors record their own samples; admins may record on behalf of a collector
  if (!v.collector_id || !can(user, 'samples.verify')) v.collector_id = user.id;
  const collector = get('SELECT id, user_code FROM users WHERE id = ?', v.collector_id);
  if (!collector) throw new HttpError(422, 'Unknown collector', { collector_id: 'Not found' });

  // idempotency (offline re-submits)
  if (v.client_uuid) {
    const existing = get('SELECT * FROM milk_samples WHERE client_uuid = ?', v.client_uuid);
    if (existing) return { sample: existing, idempotent: true };
  }

  // duplicate collection detection (same animal or same pooled source, same date + session)
  const dup = v.animal_id
    ? get(`SELECT sample_code FROM milk_samples WHERE animal_id = ? AND collection_date = ? AND session = ? AND status <> 'rejected'`, v.animal_id, v.collection_date, v.session)
    : v.farmer_id
      ? get(`SELECT sample_code FROM milk_samples WHERE farmer_id = ? AND animal_id IS NULL AND sample_type = ? AND collection_date = ? AND session = ? AND status <> 'rejected'`, v.farmer_id, v.sample_type, v.collection_date, v.session)
      : null;
  if (dup && !body.confirm_duplicate) {
    throw new HttpError(409, `${v.session === 'evening' ? 'An' : 'A'} ${v.session} sample for this source already exists on ${v.collection_date} (${dup.sample_code}). Confirm to record another.`, { code: 'DUPLICATE_SAMPLE', existing: dup.sample_code });
  }

  let requestedCode = v.sample_code;
  let conflict = null;
  if (requestedCode && get('SELECT 1 AS x FROM milk_samples WHERE sample_code = ?', requestedCode)) {
    if (opts.channel !== 'offline_sync') throw new HttpError(409, `Sample ID ${requestedCode} already exists`, { sample_code: 'Duplicate Sample ID' });
    conflict = requestedCode; // offline code collided: keep the record, assign a fresh ID, log it
    requestedCode = null;
  }
  const code = requestedCode || generateSampleCode(v.collection_date, v.session, collector.user_code);
  if (conflict) v.observations = [v.observations, `[sync] Device-assigned ID ${conflict} was already taken; reassigned ${code}.`].filter(Boolean).join('\n');

  const sources = Array.isArray(body.sources) ? body.sources : [];
  const id = insert('milk_samples', {
    ...v,
    sample_code: code,
    entry_channel: opts.channel || 'online',
    created_by: user.id,
    status: 'collected',
  });
  for (const s of sources) {
    const fs = s.farmer_id ? get('SELECT id FROM farmers WHERE id = ?', s.farmer_id) : null;
    if (s.farmer_id && !fs) throw new HttpError(422, 'Unknown contributing farmer');
    if (s.animal_id) {
      const a = get('SELECT farmer_id FROM animals WHERE id = ?', s.animal_id);
      if (!a || (s.farmer_id && a.farmer_id !== Number(s.farmer_id))) throw new HttpError(422, 'Contributing animal does not match farmer');
    }
    insert('sample_sources', {
      sample_id: id, farmer_id: s.farmer_id || null, animal_id: s.animal_id || null,
      source_group: s.source_group || null, contribution_litres: s.contribution_litres || null, notes: s.notes || null,
    });
  }
  const sample = get('SELECT * FROM milk_samples WHERE id = ?', id);
  audit(req, 'create', 'milk_sample', id, { code, after: sample, details: opts.channel !== 'online' ? { channel: opts.channel } : undefined });
  return { sample, conflict, dupConfirmed: !!dup };
}

const editableSampleSpec = {
  quantity_litres: sampleSpec.quantity_litres,
  sample_temperature_c: sampleSpec.sample_temperature_c,
  container_id: sampleSpec.container_id,
  sample_condition: { type: 'enum', values: sampleSpec.sample_condition.values },
  observations: sampleSpec.observations,
  collection_time: sampleSpec.collection_time,
  collection_route: sampleSpec.collection_route,
};

export function updateSample(req, id, body) {
  const before = get('SELECT * FROM milk_samples WHERE id = ?', id);
  assertSampleAccess(req.user, before);
  if (before.status === 'verified' && !can(req.user, 'samples.verify')) throw new HttpError(409, 'Verified samples can only be changed by an administrator');
  if (!body.change_reason || String(body.change_reason).trim().length < 3) throw new HttpError(422, 'Give a reason for the change', { change_reason: 'Required' });
  const v = validate(body, editableSampleSpec, { partial: true });
  update('milk_samples', id, { ...v, updated_at: nowIso() });
  const after = get('SELECT * FROM milk_samples WHERE id = ?', id);
  audit(req, 'update', 'milk_sample', id, { code: before.sample_code, before, after, details: { reason: body.change_reason } });
  return after;
}

/** Move a sample forward through the workflow without ever regressing it automatically. */
export function advanceStatus(req, sampleId, target) {
  const s = get('SELECT id, sample_code, status FROM milk_samples WHERE id = ?', sampleId);
  if (!s || ['flagged', 'rejected', 'verified'].includes(s.status)) return;
  if ((STATUS_RANK[target] ?? -1) > (STATUS_RANK[s.status] ?? -1)) {
    run('UPDATE milk_samples SET status = ?, updated_at = ? WHERE id = ?', target, nowIso(), sampleId);
    audit(req, 'status', 'milk_sample', sampleId, { code: s.sample_code, before: { status: s.status }, after: { status: target }, details: 'automatic workflow step' });
  }
}

// ------------------------------------------------------------------ measurements
const measSpec = {
  client_uuid: { type: 'string', max_len: 64 },
  parameter_id: { type: 'id' },
  parameter_code: { type: 'string', max_len: 40 },
  value: { type: 'number', required: true },
  unit: { type: 'string', required: true, max_len: 20 },
  source: { type: 'enum', values: SOURCES, required: true },
  instrument_id: { type: 'id' },
  test_datetime: { type: 'datetime' },
  method: { type: 'string', max_len: 200 },
  notes: { type: 'string', max_len: 1000 },
};

export function resolveParameter(v) {
  const p = v.parameter_id
    ? get('SELECT * FROM parameters WHERE id = ?', v.parameter_id)
    : get('SELECT * FROM parameters WHERE code = ? OR lower(name) = lower(?)', v.parameter_code, v.parameter_code);
  if (!p) throw new HttpError(422, `Unknown parameter ${v.parameter_code || v.parameter_id}`);
  if (!p.is_active) throw new HttpError(422, `Parameter ${p.name} is not active`);
  return p;
}

/**
 * Record one measured value exactly as measured. Out-of-range values are refused unless
 * confirmed, in which case they are stored unchanged and flagged for review.
 */
export function createMeasurement(req, sample, body, opts = {}) {
  const v = validate(body, measSpec);
  const p = resolveParameter(v);
  if (v.unit.trim() !== p.unit) {
    throw new HttpError(422, `${p.name} must be recorded in ${p.unit} (got "${v.unit}")`, { unit: `Expected ${p.unit}` });
  }
  if (v.source === 'reference_lab' && !opts.labReportId) throw new HttpError(422, 'Reference laboratory values must be entered against a laboratory report');
  if (v.client_uuid) {
    const ex = get('SELECT * FROM milk_measurements WHERE client_uuid = ?', v.client_uuid);
    if (ex) return { measurement: ex, idempotent: true };
  }
  if (v.instrument_id && !get('SELECT 1 AS x FROM instruments WHERE id = ?', v.instrument_id)) throw new HttpError(422, 'Unknown instrument');
  const outOfRange = (p.min_valid !== null && v.value < p.min_valid) || (p.max_valid !== null && v.value > p.max_valid);
  if (outOfRange && !body.confirm_out_of_range) {
    throw new HttpError(422, `${p.name} ${v.value} ${p.unit} is outside the plausible range ${p.min_valid}–${p.max_valid}. Re-check the reading, or confirm to save it flagged for review.`,
      { code: 'OUT_OF_RANGE', parameter: p.code, value: 'Out of plausible range' });
  }
  const id = insert('milk_measurements', {
    client_uuid: v.client_uuid,
    sample_id: sample.id,
    parameter_id: p.id,
    value: v.value,
    unit: p.unit,
    source: v.source,
    instrument_id: v.instrument_id,
    lab_report_id: opts.labReportId || null,
    test_datetime: v.test_datetime || nowIso(),
    operator_id: req.user.id,
    method: v.method,
    notes: v.notes,
    verification_status: outOfRange ? 'flagged' : 'pending',
    entry_channel: opts.channel || 'online',
    import_batch_id: opts.importBatchId || null,
    created_by: req.user.id,
  });
  if (outOfRange) {
    insert('data_flags', {
      entity_type: 'milk_measurement', entity_id: id, sample_id: sample.id, rule_code: 'INVALID_VALUE', severity: 'error',
      message: `${p.name} = ${v.value} ${p.unit} outside ${p.min_valid}–${p.max_valid} (saved on user confirmation)`, raised_by: req.user.id,
    });
  }
  audit(req, 'create', 'milk_measurement', id, { code: sample.sample_code, details: { parameter: p.code, value: v.value, unit: p.unit, source: v.source, flagged: outOfRange || undefined } });
  if (v.source === 'prompt_analyser' || v.source === 'manual' || v.source === 'other_instrument') advanceStatus(req, sample.id, 'tested');
  return { measurement: get('SELECT * FROM milk_measurements WHERE id = ?', id), flagged: outOfRange };
}

/** A correction is a NEW measurement row that supersedes (never replaces) the original. */
export function correctMeasurement(req, originalId, body) {
  const orig = get('SELECT m.*, p.code AS parameter_code FROM milk_measurements m JOIN parameters p ON p.id = m.parameter_id WHERE m.id = ?', originalId);
  if (!orig) throw new HttpError(404, 'Measurement not found');
  const sample = get('SELECT * FROM milk_samples WHERE id = ?', orig.sample_id);
  assertSampleAccess(req.user, sample);
  const reason = String(body.correction_reason || '').trim();
  if (reason.length < 5) throw new HttpError(422, 'Explain the correction (at least 5 characters)', { correction_reason: 'Required' });
  const value = Number(body.value);
  if (!Number.isFinite(value)) throw new HttpError(422, 'Corrected value must be a number', { value: 'Invalid' });
  const p = get('SELECT * FROM parameters WHERE id = ?', orig.parameter_id);
  const id = insert('milk_measurements', {
    sample_id: orig.sample_id, parameter_id: orig.parameter_id, value, unit: orig.unit, source: orig.source,
    instrument_id: orig.instrument_id, lab_report_id: orig.lab_report_id, test_datetime: orig.test_datetime,
    operator_id: req.user.id, method: orig.method, value_kind: 'corrected', supersedes_id: orig.id,
    correction_reason: reason, verification_status: 'pending', created_by: req.user.id,
    notes: (p.min_valid !== null && (value < p.min_valid || value > p.max_valid)) ? 'Corrected value still outside plausible range' : null,
  });
  run("UPDATE milk_measurements SET verification_status = 'flagged' WHERE id = ? AND verification_status <> 'rejected'", orig.id);
  audit(req, 'correct', 'milk_measurement', id, { code: sample.sample_code, before: { value: orig.value }, after: { value }, details: { supersedes: orig.id, reason } });
  return get('SELECT * FROM milk_measurements WHERE id = ?', id);
}

export const newUuid = () => crypto.randomUUID();

export function sampleDetail(id) {
  const s = get(`SELECT s.*, l.location_code, l.village_name, d.dcs_code, d.name AS dcs_name, f.farmer_code, f.full_name AS farmer_name,
                        a.animal_code, a.animal_type, a.breed, u.full_name AS collector_name, u.user_code AS collector_code,
                        vu.full_name AS verified_by_name
                 FROM milk_samples s JOIN locations l ON l.id = s.location_id
                 LEFT JOIN dcs_centres d ON d.id = s.dcs_id LEFT JOIN farmers f ON f.id = s.farmer_id
                 LEFT JOIN animals a ON a.id = s.animal_id LEFT JOIN users u ON u.id = s.collector_id
                 LEFT JOIN users vu ON vu.id = s.verified_by
                 WHERE s.id = ?`, id);
  if (!s) return null;
  s.sources = all(`SELECT ss.*, f.farmer_code, f.full_name AS farmer_name, a.animal_code FROM sample_sources ss
                   LEFT JOIN farmers f ON f.id = ss.farmer_id LEFT JOIN animals a ON a.id = ss.animal_id WHERE ss.sample_id = ?`, id);
  s.measurements = all(`SELECT m.*, p.code AS parameter_code, p.name AS parameter_name, i.instrument_code, u.full_name AS operator_name,
                               r.report_number, lb.name AS laboratory_name
                        FROM milk_measurements m JOIN parameters p ON p.id = m.parameter_id
                        LEFT JOIN instruments i ON i.id = m.instrument_id LEFT JOIN users u ON u.id = m.operator_id
                        LEFT JOIN lab_reports r ON r.id = m.lab_report_id LEFT JOIN laboratories lb ON lb.id = r.laboratory_id
                        WHERE m.sample_id = ? ORDER BY p.display_order, m.source, m.id`, id);
  s.scans = all(`SELECT sc.id, sc.scan_uuid, sc.scan_number, sc.repeat_number, sc.scanned_at, sc.acquisition_mode, sc.is_simulated, sc.status,
                        d.device_code, (SELECT COUNT(*) FROM b469_spectral_readings r WHERE r.scan_id = sc.id) AS channels
                 FROM b469_scans sc JOIN b469_devices d ON d.id = sc.device_id WHERE sc.sample_id = ? ORDER BY sc.scan_number, sc.repeat_number`, id);
  s.dispatches = all(`SELECT ld.*, l.name AS laboratory_name FROM lab_dispatches ld JOIN laboratories l ON l.id = ld.laboratory_id WHERE ld.sample_id = ?`, id);
  s.lab_reports = all(`SELECT r.*, l.name AS laboratory_name FROM lab_reports r JOIN laboratories l ON l.id = r.laboratory_id WHERE r.sample_id = ?`, id);
  s.attachments = all(`SELECT id, kind, original_name, mime_type, size_bytes, lab_report_id, uploaded_at FROM sample_attachments WHERE sample_id = ?`, id);
  s.flags = all(`SELECT * FROM data_flags WHERE sample_id = ? ORDER BY raised_at DESC`, id);
  s.history = all(`SELECT a.at, a.action, a.entity_type, a.changes_json, a.details, u.full_name AS user_name FROM audit_logs a
                   LEFT JOIN users u ON u.id = a.user_id
                   WHERE (a.entity_type = 'milk_sample' AND a.entity_id = ?) OR a.entity_code = ? ORDER BY a.id DESC LIMIT 200`, id, s.sample_code);
  return s;
}

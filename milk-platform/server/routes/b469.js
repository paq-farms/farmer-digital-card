// B469 portable optical analyser: devices, channel configurations, calibrations, raw scans,
// preprocessing and (validated) model predictions — each stored separately.
import { Router } from 'express';
import multer from 'multer';
import crypto from 'node:crypto';
import { get, all, insert, update, run, tx, getSetting } from '../lib/db.js';
import { ah, HttpError, validate, paging, Where, nowIso } from '../lib/http.js';
import { requirePerm, assertSampleAccess, sampleScopeSql, can } from '../lib/auth.js';
import { audit } from '../lib/audit.js';
import { parseUpload, sendTable } from '../lib/tabular.js';
import { config } from '../config.js';
import { localDateTime } from './samples.js';

const r = Router();
const memUpload = multer({ storage: multer.memoryStorage(), limits: { fileSize: 20 * 1024 * 1024 } });

const cfgWavelengths = (id) => {
  const c = get('SELECT * FROM b469_channel_configs WHERE id = ?', id);
  if (!c) throw new HttpError(422, 'Unknown channel configuration');
  return { ...c, wavelengths: JSON.parse(c.wavelengths_json) };
};

// ------------------------------------------------------------------ devices & configurations
const deviceSpec = {
  device_code: { type: 'string', required: true, max_len: 40 }, name: { type: 'string', required: true, max_len: 120 },
  ble_name: { type: 'string', max_len: 80 }, ble_device_id: { type: 'string', max_len: 200 }, serial_number: { type: 'string', max_len: 80 },
  hardware_version: { type: 'string', max_len: 40 }, firmware_version: { type: 'string', max_len: 40 },
  channel_config_id: { type: 'id', required: true },
  status: { type: 'enum', values: ['active', 'inactive', 'maintenance'], default: 'active' }, notes: { type: 'string', max_len: 1000 },
};

r.get('/devices', requirePerm('b469.read'), ah((req, res) => {
  res.json(all(`SELECT d.*, c.code AS channel_config_code, c.name AS channel_config_name, json_array_length(c.wavelengths_json) AS channels,
                       (SELECT COUNT(*) FROM b469_scans s WHERE s.device_id = d.id) AS scans_count,
                       (SELECT MAX(calibrated_at) FROM b469_calibrations k WHERE k.device_id = d.id) AS last_calibration
                FROM b469_devices d JOIN b469_channel_configs c ON c.id = d.channel_config_id ORDER BY d.device_code`));
}));
r.post('/devices', requirePerm('b469.devices'), ah((req, res) => {
  const v = validate(req.body, deviceSpec);
  cfgWavelengths(v.channel_config_id);
  if (get('SELECT 1 AS x FROM b469_devices WHERE device_code = ?', v.device_code)) throw new HttpError(409, 'Device code exists');
  const id = insert('b469_devices', { ...v, created_by: req.user.id });
  audit(req, 'create', 'b469_devices', id, { code: v.device_code, after: v });
  res.status(201).json(get('SELECT * FROM b469_devices WHERE id = ?', id));
}));
r.patch('/devices/:id', requirePerm('b469.devices'), ah((req, res) => {
  const before = get('SELECT * FROM b469_devices WHERE id = ?', req.params.id);
  if (!before) throw new HttpError(404, 'Device not found');
  const { device_code: _c, ...spec } = deviceSpec;
  const v = validate(req.body, spec, { partial: true });
  update('b469_devices', before.id, { ...v, updated_at: nowIso() });
  const after = get('SELECT * FROM b469_devices WHERE id = ?', before.id);
  audit(req, 'update', 'b469_devices', before.id, { code: before.device_code, before, after });
  res.json(after);
}));

r.get('/channel-configs', requirePerm('b469.read'), ah((req, res) => {
  res.json(all('SELECT * FROM b469_channel_configs ORDER BY id').map((c) => ({ ...c, wavelengths: JSON.parse(c.wavelengths_json) })));
}));
r.post('/channel-configs', requirePerm('b469.devices'), ah((req, res) => {
  const v = validate(req.body, {
    code: { type: 'string', required: true, max_len: 40 }, name: { type: 'string', required: true, max_len: 120 },
    sensor: { type: 'string', max_len: 120 }, value_unit: { type: 'string', max_len: 20, default: 'counts' }, notes: { type: 'string', max_len: 500 },
  });
  const wl = (Array.isArray(req.body.wavelengths) ? req.body.wavelengths : String(req.body.wavelengths || '').split(/[,\s]+/)).filter(Boolean).map(Number);
  if (!wl.length || wl.some((x) => !Number.isFinite(x) || x < 200 || x > 2600)) throw new HttpError(422, 'Wavelengths must be numbers in nm (200–2600)', { wavelengths: 'Invalid' });
  if (get('SELECT 1 AS x FROM b469_channel_configs WHERE code = ?', v.code)) throw new HttpError(409, 'Configuration code exists');
  const id = insert('b469_channel_configs', { ...v, wavelengths_json: JSON.stringify(wl) });
  audit(req, 'create', 'b469_channel_configs', id, { code: v.code, details: { wavelengths: wl } });
  res.status(201).json(cfgWavelengths(id));
}));

r.get('/ble-config', requirePerm('b469.read'), ah((req, res) => {
  const ble = getSetting('b469_ble');
  res.json({ ...ble, configured: !!(ble.service_uuid && ble.spectral_characteristic_uuid), simulation_allowed: config.APP_ENV !== 'production' });
}));

// ------------------------------------------------------------------ calibrations
r.get('/devices/:id/calibrations', requirePerm('b469.read'), ah((req, res) => {
  res.json(all(`SELECT k.*, u.full_name AS operator_name FROM b469_calibrations k LEFT JOIN users u ON u.id = k.operator_id WHERE device_id = ? ORDER BY calibrated_at DESC`, req.params.id));
}));
r.post('/devices/:id/calibrations', requirePerm('b469.scan'), ah((req, res) => {
  const d = get('SELECT * FROM b469_devices WHERE id = ?', req.params.id);
  if (!d) throw new HttpError(404, 'Device not found');
  const v = validate(req.body, {
    calibrated_at: { type: 'datetime' },
    calibration_type: { type: 'enum', values: ['dark_reference', 'white_reference', 'factory', 'wavelength', 'other'], required: true },
    valid_until: { type: 'date' }, notes: { type: 'string', max_len: 1000 },
  });
  let refs = req.body.reference_values;
  if (refs !== undefined && refs !== null && refs !== '') {
    refs = Array.isArray(refs) ? refs.map(Number) : String(refs).split(/[,\s]+/).filter(Boolean).map(Number);
    const n = cfgWavelengths(d.channel_config_id).wavelengths.length;
    if (refs.length !== n || refs.some((x) => !Number.isFinite(x))) throw new HttpError(422, `Reference values must be ${n} numbers`, { reference_values: 'Invalid' });
  } else refs = null;
  const id = insert('b469_calibrations', { ...v, calibrated_at: v.calibrated_at || nowIso(), device_id: d.id, reference_values_json: refs ? JSON.stringify(refs) : null, operator_id: req.user.id });
  audit(req, 'create', 'b469_calibrations', id, { code: d.device_code, details: { type: v.calibration_type } });
  res.status(201).json(get('SELECT * FROM b469_calibrations WHERE id = ?', id));
}));

// ------------------------------------------------------------------ scans
/** Store one scan with its raw channel readings exactly as received. */
export function saveScan(req, body, mode) {
  const s = body.sample_id
    ? get('SELECT * FROM milk_samples WHERE id = ?', body.sample_id)
    : get('SELECT * FROM milk_samples WHERE sample_code = ? COLLATE NOCASE', String(body.sample_code || '').trim());
  if (!s) throw new HttpError(422, `Unknown sample ${body.sample_code || body.sample_id || ''}`.trim(), { sample: 'Not found' });
  assertSampleAccess(req.user, s);
  const dev = body.device_id
    ? get('SELECT * FROM b469_devices WHERE id = ?', body.device_id)
    : get('SELECT * FROM b469_devices WHERE device_code = ?', body.device_code);
  if (!dev) throw new HttpError(422, 'Unknown or unregistered B469 device — register it first', { device: 'Invalid device association' });
  if (dev.status !== 'active') throw new HttpError(422, `Device ${dev.device_code} is ${dev.status}`);
  const conf = cfgWavelengths(dev.channel_config_id);

  if (mode === 'simulated' && config.APP_ENV === 'production') throw new HttpError(403, 'Simulated scans are disabled in the production environment');
  const scan_uuid = body.scan_uuid || body.client_uuid || crypto.randomUUID();
  const ex = get('SELECT id FROM b469_scans WHERE scan_uuid = ?', scan_uuid);
  if (ex) return { id: ex.id, idempotent: true };

  // channel values: either an ordered array or {wavelength: value} pairs
  let values;
  if (Array.isArray(body.values)) values = body.values.map((x) => (x === '' || x === null ? NaN : Number(x)));
  else if (Array.isArray(body.readings)) {
    const map = new Map(body.readings.map((x) => [Number(x.wavelength_nm), Number(x.raw_value)]));
    values = conf.wavelengths.map((w) => (map.has(w) ? map.get(w) : NaN));
  } else throw new HttpError(422, 'No spectral values supplied');
  if (values.length !== conf.wavelengths.length) throw new HttpError(422, `Expected ${conf.wavelengths.length} channels for ${conf.code}, got ${values.length}`);
  const bad = values.map((v, i) => (Number.isFinite(v) ? null : conf.wavelengths[i])).filter((x) => x !== null);
  if (bad.length) throw new HttpError(422, `Missing or non-numeric values at ${bad.join(', ')} nm`);

  const scan_number = body.scan_number ? Number(body.scan_number)
    : (get('SELECT COALESCE(MAX(scan_number),0) AS n FROM b469_scans WHERE sample_id = ? AND device_id = ?', s.id, dev.id).n + 1);
  const repeat_number = body.repeat_number ? Number(body.repeat_number) : 1;
  if (get('SELECT 1 AS x FROM b469_scans WHERE sample_id = ? AND device_id = ? AND scan_number = ? AND repeat_number = ?', s.id, dev.id, scan_number, repeat_number)) {
    throw new HttpError(409, `Duplicate B469 scan: ${s.sample_code} already has scan ${scan_number} repeat ${repeat_number} on ${dev.device_code}`, { code: 'DUPLICATE_SCAN' });
  }
  const calib = body.calibration_id ? get('SELECT id FROM b469_calibrations WHERE id = ? AND device_id = ?', body.calibration_id, dev.id) : null;
  if (body.calibration_id && !calib) throw new HttpError(422, 'Calibration does not belong to this device');

  const id = insert('b469_scans', {
    scan_uuid, sample_id: s.id, device_id: dev.id, channel_config_id: conf.id, calibration_id: calib?.id,
    scan_number, repeat_number, scanned_at: body.scanned_at ? new Date(localDateTime(body.scanned_at)).toISOString() : nowIso(),
    operator_id: req.user.id, firmware_version: body.firmware_version || dev.firmware_version, hardware_version: body.hardware_version || dev.hardware_version,
    integration_time_ms: body.integration_time_ms === undefined || body.integration_time_ms === '' ? null : Number(body.integration_time_ms),
    gain: body.gain ?? null, led_mode: body.led_mode ?? null,
    sample_temperature_c: body.sample_temperature_c === undefined || body.sample_temperature_c === '' ? null : Number(body.sample_temperature_c),
    acquisition_mode: mode, is_simulated: mode === 'simulated' ? 1 : 0,
    raw_payload: typeof body.raw_payload === 'string' ? body.raw_payload.slice(0, 20000) : JSON.stringify(body.raw_payload ?? body.values ?? body.readings),
    notes: body.notes ?? null, created_by: req.user.id,
  });
  values.forEach((v, i) => run('INSERT INTO b469_spectral_readings(scan_id,channel_index,wavelength_nm,raw_value) VALUES (?,?,?,?)', id, i, conf.wavelengths[i], v));
  run('UPDATE b469_devices SET last_seen_at = ? WHERE id = ?', nowIso(), dev.id);
  audit(req, 'create', 'b469_scan', id, { code: s.sample_code, details: { device: dev.device_code, scan_number, repeat_number, mode } });
  return { id };
}

r.post('/scans', requirePerm('b469.scan'), ah((req, res) => {
  const mode = ['ble', 'manual', 'simulated'].includes(req.body?.acquisition_mode) ? req.body.acquisition_mode : 'manual';
  const out = tx(() => saveScan(req, req.body, mode));
  res.status(out.idempotent ? 200 : 201).json(scanDetail(out.id, req.user));
}));

r.post('/scans/import', requirePerm('b469.scan'), memUpload.single('file'), ah(async (req, res) => {
  const rows = await parseUpload(req.file);
  if (!rows.length) throw new HttpError(422, 'The file has no data rows');
  const commit = req.body.commit === 'true';
  const skipInvalid = req.body.skip_invalid === 'true';
  const errors = [];
  let created = 0;
  try {
    tx(() => {
      for (const row of rows) {
        try {
          tx(() => {
            const body = { ...row, raw_payload: JSON.stringify(row) };
            delete body.__row;
            if (!Array.isArray(row.values)) {
              const readings = [];
              for (const [k, v] of Object.entries(row)) {
                const m = k.match(/^(?:ch_|nm_|wl_|raw_|r_)?(\d{3,4})(?:_?nm)?$/);
                if (m && v !== '' && v !== null) readings.push({ wavelength_nm: Number(m[1]), raw_value: v });
              }
              if (row.readings && typeof row.readings === 'object' && !Array.isArray(row.readings)) {
                for (const [k, v] of Object.entries(row.readings)) readings.push({ wavelength_nm: Number(String(k).replace(/\D/g, '')), raw_value: v });
              }
              body.readings = Array.isArray(row.readings) ? row.readings : readings;
            }
            saveScan(req, body, 'file_import');
            created++;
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
  insert('import_batches', { entity: 'b469_scans', filename: req.file.originalname, rows_total: rows.length, rows_ok: committed ? created : 0, rows_failed: errors.length, errors_json: JSON.stringify(errors.slice(0, 500)), user_id: req.user.id });
  res.json({ committed, total: rows.length, valid: rows.length - errors.length, created: committed ? created : 0, errors });
}));

r.get('/scans/import/template', requirePerm('b469.scan'), ah(async (req, res) => {
  const wl = cfgWavelengths(1).wavelengths;
  const cols = ['sample_code', 'device_code', 'scan_number', 'repeat_number', 'scanned_at', 'integration_time_ms', 'gain', ...wl.map((w) => `nm_${w}`)];
  const row = { sample_code: 'S261207M-U3-001', device_code: 'B469-P01', scan_number: 1, repeat_number: 1, scanned_at: '2026-12-07 08:10', integration_time_ms: 50, gain: '16x' };
  await sendTable(res, req.query.format || 'csv', { filename: 'b469_scan_import_template', title: 'B469 scan import', columns: cols.map((k) => ({ key: k, label: k })), rows: [row] });
}));

function scanDetail(id, user) {
  const sc = get(`SELECT sc.*, s.sample_code, s.sample_type, s.collection_date, s.session, d.device_code, d.name AS device_name,
                         c.code AS channel_config_code, c.value_unit, u.full_name AS operator_name
                  FROM b469_scans sc JOIN milk_samples s ON s.id = sc.sample_id JOIN b469_devices d ON d.id = sc.device_id
                  JOIN b469_channel_configs c ON c.id = sc.channel_config_id LEFT JOIN users u ON u.id = sc.operator_id WHERE sc.id = ?`, id);
  if (!sc) throw new HttpError(404, 'Scan not found');
  if (can(user, 'b469.raw') || can(user, 'b469.scan')) {
    sc.readings = all('SELECT channel_index, wavelength_nm, raw_value FROM b469_spectral_readings WHERE scan_id = ? ORDER BY channel_index', id);
  } else delete sc.raw_payload;
  sc.preprocessed = all('SELECT id, method, params_json, values_json, created_at FROM b469_preprocessed_spectra WHERE scan_id = ?', id)
    .map((p) => ({ ...p, values: JSON.parse(p.values_json) }));
  sc.predictions = all(`SELECT bp.*, p.code AS parameter_code FROM b469_predictions bp JOIN parameters p ON p.id = bp.parameter_id WHERE scan_id = ?`, id);
  return sc;
}

r.get('/scans', requirePerm('b469.read'), ah(async (req, res) => {
  const q = req.query;
  const w = new Where().scope(sampleScopeSql(req.user, 's'));
  w.search(['s.sample_code', 'd.device_code'], q.q).eq('sc.device_id', q.device_id).eq('sc.status', q.status).eq('sc.acquisition_mode', q.mode).eq('s.id', q.sample_id);
  if (q.date_from) w.add('s.collection_date >= ?', q.date_from);
  if (q.date_to) w.add('s.collection_date <= ?', q.date_to);
  if (q.include_simulated !== 'true') w.add('sc.is_simulated = 0');
  const base = `FROM b469_scans sc JOIN milk_samples s ON s.id = sc.sample_id JOIN b469_devices d ON d.id = sc.device_id LEFT JOIN users u ON u.id = sc.operator_id ${w.sql}`;
  const cols = `sc.id, sc.scan_uuid, s.sample_code, s.collection_date, s.session, s.sample_type, d.device_code, sc.scan_number, sc.repeat_number,
                sc.scanned_at, sc.acquisition_mode, sc.is_simulated, sc.status, sc.firmware_version, sc.hardware_version, sc.integration_time_ms, sc.gain,
                u.full_name AS operator_name`;
  if (q.format) {
    if (!can(req.user, 'b469.raw')) throw new HttpError(403, 'Raw spectral export is restricted to SAPL analysts');
    const rows = all(`SELECT ${cols} ${base} ORDER BY sc.id`, ...w.params);
    const wls = new Set();
    for (const row of rows) {
      for (const rd of all('SELECT wavelength_nm, raw_value FROM b469_spectral_readings WHERE scan_id = ? ORDER BY channel_index', row.id)) {
        row[`raw_${rd.wavelength_nm}nm`] = rd.raw_value; wls.add(rd.wavelength_nm);
      }
    }
    const columns = [...Object.keys(rows[0] || { sample_code: 1 }).filter((k) => !k.startsWith('raw_')), ...[...wls].sort((a, b) => a - b).map((x) => `raw_${x}nm`)].map((k) => ({ key: k, label: k }));
    audit(req, 'export', 'b469_scans', null, { details: { rows: rows.length, format: q.format } });
    return sendTable(res, q.format, { filename: 'b469_raw_scans', title: 'B469 raw spectral scans', columns, rows });
  }
  const { limit, offset, page, pageSize } = paging(q);
  const total = get(`SELECT COUNT(*) AS n ${base}`, ...w.params).n;
  res.json({ rows: all(`SELECT ${cols} ${base} ORDER BY sc.id DESC LIMIT ? OFFSET ?`, ...w.params, limit, offset), total, page, page_size: pageSize });
}));

r.get('/scans/:id', requirePerm('b469.read'), ah((req, res) => {
  const sc = scanDetail(Number(req.params.id), req.user);
  assertSampleAccess(req.user, { id: sc.sample_id });
  res.json(sc);
}));

r.post('/scans/:id/status', requirePerm('b469.scan', 'qc.flag'), ah((req, res) => {
  const v = validate(req.body, { status: { type: 'enum', values: ['completed', 'flagged', 'rejected'], required: true }, reason: { type: 'string', required: true, max_len: 500 } });
  const sc = get('SELECT * FROM b469_scans WHERE id = ?', req.params.id);
  if (!sc) throw new HttpError(404, 'Scan not found');
  assertSampleAccess(req.user, { id: sc.sample_id });
  run('UPDATE b469_scans SET status = ? WHERE id = ?', v.status, sc.id);
  audit(req, 'status', 'b469_scan', sc.id, { before: { status: sc.status }, after: { status: v.status }, details: v.reason });
  res.json(scanDetail(sc.id, req.user));
}));

/** Preprocessing writes a NEW record; raw readings are never touched. */
r.post('/scans/:id/preprocess', requirePerm('b469.process'), ah((req, res) => {
  const sc = get('SELECT * FROM b469_scans WHERE id = ?', req.params.id);
  if (!sc) throw new HttpError(404, 'Scan not found');
  const raw = all('SELECT raw_value FROM b469_spectral_readings WHERE scan_id = ? ORDER BY channel_index', sc.id).map((x) => x.raw_value);
  const method = req.body?.method;
  let values; let params = {};
  if (method === 'reflectance') {
    const dark = get(`SELECT * FROM b469_calibrations WHERE device_id = ? AND calibration_type = 'dark_reference' AND reference_values_json IS NOT NULL AND calibrated_at <= ? ORDER BY calibrated_at DESC LIMIT 1`, sc.device_id, sc.scanned_at);
    const white = get(`SELECT * FROM b469_calibrations WHERE device_id = ? AND calibration_type = 'white_reference' AND reference_values_json IS NOT NULL AND calibrated_at <= ? ORDER BY calibrated_at DESC LIMIT 1`, sc.device_id, sc.scanned_at);
    if (!dark || !white) throw new HttpError(422, 'Reflectance needs a dark and a white reference calibration recorded before this scan');
    const D = JSON.parse(dark.reference_values_json); const Wt = JSON.parse(white.reference_values_json);
    values = raw.map((x, i) => (Wt[i] - D[i] === 0 ? null : (x - D[i]) / (Wt[i] - D[i])));
    params = { dark_calibration_id: dark.id, white_calibration_id: white.id, formula: '(raw - dark) / (white - dark)' };
  } else if (method === 'normalize_max') {
    const mx = Math.max(...raw);
    values = raw.map((x) => (mx ? x / mx : null));
    params = { formula: 'raw / max(raw)' };
  } else if (method === 'snv') {
    const mean = raw.reduce((a, b) => a + b, 0) / raw.length;
    const sd = Math.sqrt(raw.reduce((a, b) => a + (b - mean) ** 2, 0) / (raw.length - 1));
    values = raw.map((x) => (sd ? (x - mean) / sd : null));
    params = { formula: '(raw - mean) / sd  (standard normal variate)' };
  } else throw new HttpError(422, 'method must be reflectance, normalize_max or snv');
  const id = insert('b469_preprocessed_spectra', { scan_id: sc.id, method, params_json: JSON.stringify(params), values_json: JSON.stringify(values), created_by: req.user.id });
  audit(req, 'preprocess', 'b469_scan', sc.id, { details: { method, preprocessed_id: id } });
  res.status(201).json(scanDetail(sc.id, req.user));
}));

/** Repeatability across repeated scans of the same sample: per-channel mean, SD and CV%. */
r.get('/repeatability', requirePerm('b469.read'), ah((req, res) => {
  const s = get('SELECT * FROM milk_samples WHERE id = ? OR sample_code = ?', Number(req.query.sample_id) || -1, req.query.sample_code || '');
  assertSampleAccess(req.user, s);
  const rows = all(`SELECT r.wavelength_nm, r.raw_value, sc.id AS scan_id, sc.scan_number, sc.repeat_number FROM b469_spectral_readings r
                    JOIN b469_scans sc ON sc.id = r.scan_id WHERE sc.sample_id = ? AND sc.status = 'completed' ORDER BY r.wavelength_nm`, s.id);
  const by = new Map();
  for (const x of rows) { if (!by.has(x.wavelength_nm)) by.set(x.wavelength_nm, []); by.get(x.wavelength_nm).push(x.raw_value); }
  const channels = [...by.entries()].map(([wl, vals]) => {
    const n = vals.length; const mean = vals.reduce((a, b) => a + b, 0) / n;
    const sd = n > 1 ? Math.sqrt(vals.reduce((a, b) => a + (b - mean) ** 2, 0) / (n - 1)) : null;
    return { wavelength_nm: wl, n, mean, sd, cv_percent: sd !== null && mean ? (sd / mean) * 100 : null, values: vals };
  });
  res.json({ sample_code: s.sample_code, scans: new Set(rows.map((x) => x.scan_id)).size, channels });
}));

// ------------------------------------------------------------------ predictions (validated models only)
r.get('/predictions', requirePerm('b469.read'), ah((req, res) => {
  res.json(all(`SELECT bp.*, p.code AS parameter_code, s.sample_code FROM b469_predictions bp JOIN parameters p ON p.id = bp.parameter_id
                JOIN b469_scans sc ON sc.id = bp.scan_id JOIN milk_samples s ON s.id = sc.sample_id ORDER BY bp.id DESC LIMIT 500`));
}));
r.post('/scans/:id/predictions', requirePerm('b469.process'), ah((req, res) => {
  const sc = get('SELECT * FROM b469_scans WHERE id = ?', req.params.id);
  if (!sc) throw new HttpError(404, 'Scan not found');
  const v = validate(req.body, {
    model_name: { type: 'string', required: true, max_len: 80 }, model_version: { type: 'string', required: true, max_len: 40 },
    parameter_code: { type: 'string', required: true }, predicted_value: { type: 'number', required: true }, unit: { type: 'string', required: true },
    validation_ref: { type: 'string', required: true, max_len: 300 },
  });
  const p = get('SELECT * FROM parameters WHERE code = ?', v.parameter_code);
  if (!p) throw new HttpError(422, 'Unknown parameter');
  if (v.unit !== p.unit) throw new HttpError(422, `Unit must be ${p.unit}`);
  const id = insert('b469_predictions', { scan_id: sc.id, model_name: v.model_name, model_version: v.model_version, parameter_id: p.id, predicted_value: v.predicted_value, unit: p.unit, validation_ref: v.validation_ref, created_by: req.user.id });
  audit(req, 'create', 'b469_prediction', id, { details: v });
  res.status(201).json(get('SELECT * FROM b469_predictions WHERE id = ?', id));
}));

export default r;

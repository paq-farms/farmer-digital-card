// Dashboard metrics, analytical comparisons and ML dataset export.
// Every figure is computed from database records at request time — nothing is hard-coded.
import { Router } from 'express';
import { get, all } from '../lib/db.js';
import { ah, HttpError, todayLocal, addDays } from '../lib/http.js';
import { requirePerm, locationScopeSql, can } from '../lib/auth.js';
import { audit } from '../lib/audit.js';
import { sampleFilters } from './samples.js';
import { expectedCollections } from '../lib/schedule.js';
import { sendTable, toXlsx } from '../lib/tabular.js';
import { config } from '../config.js';

const r = Router();
const FROM = `FROM milk_samples s LEFT JOIN farmers f ON f.id = s.farmer_id LEFT JOIN animals a ON a.id = s.animal_id`;

// ------------------------------------------------------------------ dashboard
r.get('/dashboard', requirePerm('dashboard.read'), ah((req, res) => {
  const today = todayLocal();
  const q = req.query;
  if (!q.date_from && !q.date_to && q.all_time !== 'true') { q.date_from = addDays(today, -29); q.date_to = today; }
  const w = sampleFilters(req);
  const P = w.params;
  const ls = locationScopeSql(req.user, 'l.id');
  const fsScope = req.user.labIds !== null ? { sql: '1=0', params: [] } : locationScopeSql(req.user, 'f.location_id');

  const n = (sql, ...p) => get(sql, ...p).n;
  const where = (extra) => `${w.sql ? w.sql + ' AND ' : 'WHERE '}${extra}`;
  const kpis = {
    locations: n(`SELECT COUNT(*) AS n FROM locations l WHERE l.status = 'active' AND ${ls.sql}`, ...ls.params),
    dcs_centres: n(`SELECT COUNT(DISTINCT l.dcs_id) AS n FROM locations l WHERE l.status = 'active' AND ${ls.sql}`, ...ls.params),
    farmers: n(`SELECT COUNT(*) AS n FROM farmers f WHERE f.status = 'active' AND ${fsScope.sql}`, ...fsScope.params),
    animals: n(`SELECT COUNT(*) AS n FROM animals a JOIN farmers f ON f.id = a.farmer_id WHERE a.status = 'active' AND ${fsScope.sql}`, ...fsScope.params),
    samples_total: n(`SELECT COUNT(*) AS n ${FROM} ${w.sql}`, ...P),
    samples_today: n(`SELECT COUNT(*) AS n ${FROM} ${where('s.collection_date = ?')}`, ...P, today),
    morning_today: n(`SELECT COUNT(*) AS n ${FROM} ${where("s.collection_date = ? AND s.session = 'morning'")}`, ...P, today),
    evening_today: n(`SELECT COUNT(*) AS n ${FROM} ${where("s.collection_date = ? AND s.session = 'evening'")}`, ...P, today),
    morning: n(`SELECT COUNT(*) AS n ${FROM} ${where("s.session = 'morning'")}`, ...P),
    evening: n(`SELECT COUNT(*) AS n ${FROM} ${where("s.session = 'evening'")}`, ...P),
    tested: n(`SELECT COUNT(*) AS n ${FROM} ${where("EXISTS (SELECT 1 FROM milk_measurements m WHERE m.sample_id = s.id AND m.source IN ('prompt_analyser','manual','other_instrument'))")}`, ...P),
    pending_testing: n(`SELECT COUNT(*) AS n ${FROM} ${where("s.status <> 'rejected' AND NOT EXISTS (SELECT 1 FROM milk_measurements m WHERE m.sample_id = s.id AND m.source IN ('prompt_analyser','manual','other_instrument'))")}`, ...P),
    b469_scanned_samples: n(`SELECT COUNT(*) AS n ${FROM} ${where("EXISTS (SELECT 1 FROM b469_scans b WHERE b.sample_id = s.id AND b.status = 'completed' AND b.is_simulated = 0)")}`, ...P),
    b469_scans: n(`SELECT COUNT(*) AS n FROM b469_scans b WHERE b.status = 'completed' AND b.is_simulated = 0 AND b.sample_id IN (SELECT s.id ${FROM} ${w.sql})`, ...P),
    b469_pending: n(`SELECT COUNT(*) AS n ${FROM} ${where("s.status <> 'rejected' AND NOT EXISTS (SELECT 1 FROM b469_scans b WHERE b.sample_id = s.id AND b.status = 'completed' AND b.is_simulated = 0)")}`, ...P),
    lab_dispatched: n(`SELECT COUNT(DISTINCT d.sample_id) AS n FROM lab_dispatches d WHERE d.sample_id IN (SELECT s.id ${FROM} ${w.sql})`, ...P),
    lab_pending: n(`SELECT COUNT(*) AS n FROM lab_dispatches d WHERE d.status IN ('dispatched','received') AND d.sample_id IN (SELECT s.id ${FROM} ${w.sql})`, ...P),
    lab_reported: n(`SELECT COUNT(DISTINCT r.sample_id) AS n FROM lab_reports r WHERE r.sample_id IN (SELECT s.id ${FROM} ${w.sql})`, ...P),
    verification_pending: n(`SELECT COUNT(*) AS n ${FROM} ${where("s.status NOT IN ('verified','rejected')")}`, ...P),
    verified: n(`SELECT COUNT(*) AS n ${FROM} ${where("s.status = 'verified'")}`, ...P),
    open_flags: n(`SELECT COUNT(*) AS n FROM data_flags df WHERE df.status = 'open' AND df.severity IN ('error','warning') AND df.sample_id IN (SELECT s.id ${FROM} ${w.sql})`, ...P),
  };

  // today's schedule progress
  const exp = expectedCollections(req.user, today, today, { location_id: q.location_id, collector_id: q.collector_id });
  const prog = (session) => {
    const e = exp.filter((x) => x.session === session);
    return { expected: e.length, completed: e.filter((x) => x.status === 'completed').length, missed: e.filter((x) => x.status === 'missed').length };
  };

  const charts = {
    daily: all(`SELECT s.collection_date AS date, SUM(s.session = 'morning') AS morning, SUM(s.session = 'evening') AS evening, COUNT(*) AS total
                ${FROM} ${w.sql} GROUP BY s.collection_date ORDER BY s.collection_date`, ...P),
    by_location: all(`SELECT l.location_code, l.village_name, COUNT(*) AS n FROM milk_samples s JOIN locations l ON l.id = s.location_id
                      LEFT JOIN farmers f ON f.id = s.farmer_id LEFT JOIN animals a ON a.id = s.animal_id ${w.sql}
                      GROUP BY l.id ORDER BY n DESC LIMIT 20`, ...P),
    by_milk_type: all(`SELECT CASE WHEN s.sample_type IN ('individual_cow','pooled_cow') THEN 'cow' WHEN s.sample_type IN ('individual_buffalo','pooled_buffalo') THEN 'buffalo' ELSE 'mixed' END AS milk_type,
                       COUNT(*) AS n ${FROM} ${w.sql} GROUP BY milk_type`, ...P),
    by_status: all(`SELECT s.status, COUNT(*) AS n ${FROM} ${w.sql} GROUP BY s.status`, ...P),
    quality_trend: all(`SELECT s.collection_date AS date, p.code AS parameter, ROUND(AVG(m.value), 3) AS mean, COUNT(*) AS n
                        ${FROM} JOIN milk_measurements m ON m.sample_id = s.id JOIN parameters p ON p.id = m.parameter_id
                        ${where(`m.source = ? AND m.verification_status <> 'rejected' AND p.code IN ('fat','snf','protein','lactose')
                                 AND NOT EXISTS (SELECT 1 FROM milk_measurements c WHERE c.supersedes_id = m.id AND c.verification_status <> 'rejected')`)}
                        GROUP BY s.collection_date, p.code ORDER BY s.collection_date`, ...P, q.quality_source || 'prompt_analyser'),
  };
  res.json({ filters: { date_from: q.date_from, date_to: q.date_to }, kpis, schedule_today: { morning: prog('morning'), evening: prog('evening') }, charts, environment: config.APP_ENV });
}));

// ------------------------------------------------------------------ statistics helpers
const mean = (xs) => xs.reduce((a, b) => a + b, 0) / xs.length;
const sd = (xs) => (xs.length > 1 ? Math.sqrt(xs.reduce((a, b) => a + (b - mean(xs)) ** 2, 0) / (xs.length - 1)) : null);
const r4 = (x) => (x === null || x === undefined || Number.isNaN(x) ? null : Math.round(x * 10000) / 10000);
function describe(xs) {
  if (!xs.length) return { n: 0, mean: null, sd: null, min: null, max: null };
  return { n: xs.length, mean: r4(mean(xs)), sd: r4(sd(xs)), min: r4(Math.min(...xs)), max: r4(Math.max(...xs)) };
}
function pearson(x, y) {
  if (x.length < 3) return null;
  const mx = mean(x); const my = mean(y);
  let num = 0; let dx = 0; let dy = 0;
  for (let i = 0; i < x.length; i++) { num += (x[i] - mx) * (y[i] - my); dx += (x[i] - mx) ** 2; dy += (y[i] - my) ** 2; }
  return dx && dy ? r4(num / Math.sqrt(dx * dy)) : null;
}

/** Effective (non-rejected, non-superseded) values for a parameter and source, within the filter. */
function effectiveValues(req, parameter, source) {
  const w = sampleFilters(req);
  return all(`SELECT s.id AS sample_id, s.sample_code, s.session, s.sample_type, s.collection_date, s.farmer_id, s.animal_id, s.location_id,
                     f.farmer_code, a.animal_code, a.breed, a.animal_type, m.value
              ${FROM} JOIN milk_measurements m ON m.sample_id = s.id JOIN parameters p ON p.id = m.parameter_id
              ${w.sql ? w.sql + ' AND ' : 'WHERE '} p.code = ? AND m.source = ? AND m.verification_status <> 'rejected'
                AND NOT EXISTS (SELECT 1 FROM milk_measurements c WHERE c.supersedes_id = m.id AND c.verification_status <> 'rejected')
              ORDER BY s.collection_date, m.id`, ...w.params, parameter, source);
}

const groupBy = (rows, fn) => rows.reduce((m, x) => { const k = fn(x); (m[k] ||= []).push(x.value); return m; }, {});

r.get('/analytics/compare-groups', requirePerm('analytics.read'), ah((req, res) => {
  const { parameter = 'fat', source = 'prompt_analyser', by = 'session' } = req.query;
  const rows = effectiveValues(req, parameter, source);
  const fns = {
    session: (x) => x.session,
    milk_type: (x) => (x.sample_type.includes('cow') ? 'cow' : x.sample_type.includes('buffalo') ? 'buffalo' : 'mixed'),
    breed: (x) => x.breed || '(not recorded)',
    location: (x) => x.location_id,
    farmer: (x) => x.farmer_code || '(pooled)',
  };
  if (!fns[by]) throw new HttpError(422, 'by must be session, milk_type, breed, location or farmer');
  const g = groupBy(rows, fns[by]);
  const out = Object.entries(g).map(([k, vals]) => ({ group: k, ...describe(vals) }));
  if (by === 'location') out.forEach((o) => { o.group = get('SELECT location_code || \' \' || village_name AS n FROM locations WHERE id = ?', o.group)?.n || o.group; });
  res.json({ parameter, source, by, groups: out.sort((a, b) => String(a.group).localeCompare(String(b.group))) });
}));

r.get('/analytics/trend', requirePerm('analytics.read'), ah((req, res) => {
  const { parameter = 'fat', source = 'prompt_analyser' } = req.query;
  if (!req.query.date_from) { req.query.date_from = addDays(todayLocal(), -6); req.query.date_to = todayLocal(); }
  const rows = effectiveValues(req, parameter, source);
  const key = req.query.animal_id ? 'animal' : req.query.farmer_id ? 'farmer' : 'all';
  const byDay = {};
  for (const x of rows) ((byDay[x.collection_date] ||= { morning: [], evening: [] })[x.session]).push(x.value);
  res.json({
    parameter, source, scope: key, from: req.query.date_from, to: req.query.date_to,
    days: Object.entries(byDay).map(([date, s]) => ({ date, morning: describe(s.morning), evening: describe(s.evening), all: describe([...s.morning, ...s.evening]) })),
  });
}));

/** Method comparison against reference lab: paired samples, bias, SD of differences, limits of agreement, r. */
r.get('/analytics/method-comparison', requirePerm('analytics.read'), ah((req, res) => {
  const { parameter = 'fat', method = 'prompt_analyser' } = req.query;
  const lab = new Map(effectiveValues(req, parameter, 'reference_lab').map((x) => [x.sample_id, x]));
  let test;
  if (method === 'b469') {
    const w = sampleFilters(req);
    test = all(`SELECT s.id AS sample_id, s.sample_code, AVG(bp.predicted_value) AS value FROM b469_predictions bp JOIN b469_scans sc ON sc.id = bp.scan_id
                JOIN milk_samples s ON s.id = sc.sample_id JOIN parameters p ON p.id = bp.parameter_id LEFT JOIN farmers f ON f.id = s.farmer_id LEFT JOIN animals a ON a.id = s.animal_id
                ${w.sql ? w.sql + ' AND ' : 'WHERE '} p.code = ? GROUP BY s.id`, ...w.params, parameter);
    const mvals = effectiveValues(req, parameter, 'b469');
    const seen = new Set(test.map((t) => t.sample_id));
    for (const m of mvals) if (!seen.has(m.sample_id)) test.push(m);
  } else test = effectiveValues(req, parameter, method);
  const pairs = test.filter((t) => lab.has(t.sample_id)).map((t) => ({ sample_code: t.sample_code, test: t.value, reference: lab.get(t.sample_id).value, diff: r4(t.value - lab.get(t.sample_id).value) }));
  const d = pairs.map((p) => p.diff);
  const bias = d.length ? mean(d) : null; const sdd = sd(d);
  res.json({
    parameter, method, reference: 'reference_lab', n_pairs: pairs.length,
    stats: pairs.length ? {
      bias: r4(bias), sd_diff: r4(sdd), loa_lower: sdd !== null ? r4(bias - 1.96 * sdd) : null, loa_upper: sdd !== null ? r4(bias + 1.96 * sdd) : null,
      mae: r4(mean(d.map(Math.abs))), rmse: r4(Math.sqrt(mean(d.map((x) => x * x)))), pearson_r: pearson(pairs.map((p) => p.test), pairs.map((p) => p.reference)),
    } : null,
    note: method === 'b469' && !pairs.length ? 'No B469 parameter values are available. B469 values appear here only once a validated model has been registered and its predictions recorded, or values are entered with source "B469".' : undefined,
    pairs,
  });
}));

// ------------------------------------------------------------------ ML dataset export
r.get('/analytics/dataset', requirePerm('export.datasets'), ah(async (req, res) => {
  const fmt = req.query.format || 'json';
  const w = sampleFilters(req);
  const params = all('SELECT id, code, unit FROM parameters ORDER BY display_order');
  if (req.query.parameter) w.add('EXISTS (SELECT 1 FROM milk_measurements mx JOIN parameters px ON px.id = mx.parameter_id WHERE mx.sample_id = s.id AND px.code = ?)', req.query.parameter);
  if (req.query.instrument_id) w.add('EXISTS (SELECT 1 FROM milk_measurements mx WHERE mx.sample_id = s.id AND mx.instrument_id = ?)', req.query.instrument_id);
  if (req.query.laboratory_id) w.add('EXISTS (SELECT 1 FROM lab_reports lr WHERE lr.sample_id = s.id AND lr.laboratory_id = ?)', req.query.laboratory_id);
  if (req.query.device_id) w.add('EXISTS (SELECT 1 FROM b469_scans bx WHERE bx.sample_id = s.id AND bx.device_id = ?)', req.query.device_id);
  if (req.query.verified_only === 'true') w.add("s.status = 'verified'");

  const samples = all(`SELECT s.id AS sample_db_id, s.sample_code, s.sample_purpose, s.collection_date, s.session, s.collection_time, s.sample_type,
                              s.quantity_litres, s.sample_temperature_c, s.sample_condition, s.status, l.location_code, l.village_name, l.district,
                              d.dcs_code, f.farmer_code, a.animal_code, a.animal_type, a.breed, a.age_years, a.lactation_number, a.days_in_milk, a.health_status,
                              u.user_code AS collector_code
                       FROM milk_samples s JOIN locations l ON l.id = s.location_id LEFT JOIN dcs_centres d ON d.id = s.dcs_id
                       LEFT JOIN farmers f ON f.id = s.farmer_id LEFT JOIN animals a ON a.id = s.animal_id LEFT JOIN users u ON u.id = s.collector_id
                       ${w.sql} ORDER BY s.collection_date, s.sample_code`, ...w.params);
  const ids = samples.map((s) => s.sample_db_id);
  const idList = ids.length ? ids.join(',') : '0';
  const meas = all(`SELECT m.id AS measurement_id, s.sample_code, p.code AS parameter, m.value, m.unit, m.source, i.instrument_code, m.test_datetime,
                           m.method, m.value_kind, m.supersedes_id, m.verification_status, lr.report_number, lb.lab_code
                    FROM milk_measurements m JOIN milk_samples s ON s.id = m.sample_id JOIN parameters p ON p.id = m.parameter_id
                    LEFT JOIN instruments i ON i.id = m.instrument_id LEFT JOIN lab_reports lr ON lr.id = m.lab_report_id LEFT JOIN laboratories lb ON lb.id = lr.laboratory_id
                    WHERE m.sample_id IN (${idList}) ORDER BY s.sample_code, p.display_order, m.id`);
  // wide view: effective value per parameter × source
  const eff = new Map();
  const superseded = new Set(meas.filter((c) => c.supersedes_id && c.verification_status !== 'rejected').map((c) => c.supersedes_id));
  for (const m of meas) {
    if (m.verification_status === 'rejected' || superseded.has(m.measurement_id)) continue;
    eff.set(`${m.sample_code}|${m.parameter}|${m.source}`, m.value);
  }
  const srcShort = { prompt_analyser: 'prompt', reference_lab: 'lab', b469: 'b469', manual: 'manual', other_instrument: 'other' };
  const wide = samples.map((s) => {
    const o = { ...s }; delete o.sample_db_id;
    for (const p of params) for (const [src, short] of Object.entries(srcShort)) {
      const v = eff.get(`${s.sample_code}|${p.code}|${src}`);
      if (v !== undefined) o[`${short}_${p.code}`] = v;
    }
    return o;
  });
  const includeSim = req.query.include_simulated === 'true';
  const scans = all(`SELECT sc.id AS scan_id, sc.scan_uuid, s.sample_code, dv.device_code, sc.scan_number, sc.repeat_number, sc.scanned_at, sc.acquisition_mode,
                            sc.is_simulated, sc.status, sc.firmware_version, sc.hardware_version, sc.integration_time_ms, sc.gain, sc.led_mode,
                            sc.sample_temperature_c, sc.calibration_id, cc.code AS channel_config
                     FROM b469_scans sc JOIN milk_samples s ON s.id = sc.sample_id JOIN b469_devices dv ON dv.id = sc.device_id
                     JOIN b469_channel_configs cc ON cc.id = sc.channel_config_id
                     WHERE sc.sample_id IN (${idList}) ${includeSim ? '' : 'AND sc.is_simulated = 0'} ORDER BY s.sample_code, sc.scan_number, sc.repeat_number`);
  const wls = new Set();
  const canRaw = can(req.user, 'b469.raw');
  for (const sc of scans) {
    if (!canRaw) continue;
    for (const rd of all('SELECT wavelength_nm, raw_value FROM b469_spectral_readings WHERE scan_id = ? ORDER BY channel_index', sc.scan_id)) {
      sc[`raw_${rd.wavelength_nm}nm`] = rd.raw_value; wls.add(rd.wavelength_nm);
    }
  }
  const pre = all(`SELECT pp.id, pp.scan_id, pp.method, pp.params_json, pp.values_json, pp.created_at FROM b469_preprocessed_spectra pp
                   JOIN b469_scans sc ON sc.id = pp.scan_id WHERE sc.sample_id IN (${idList})`);
  const devices = all(`SELECT dv.device_code, dv.name, dv.serial_number, dv.hardware_version, dv.firmware_version, cc.code AS channel_config, cc.wavelengths_json
                       FROM b469_devices dv JOIN b469_channel_configs cc ON cc.id = dv.channel_config_id`);
  const calibrations = all(`SELECT k.id, dv.device_code, k.calibrated_at, k.calibration_type, k.reference_values_json, k.valid_until FROM b469_calibrations k JOIN b469_devices dv ON dv.id = k.device_id`);
  const experiments = all(`SELECT st.study_code, st.name, st.protocol_reference, s.sample_code, es.treatment_group, es.treatment_status, es.treatment_datetime,
                                  eo.observed_at, eo.elapsed_hours, eo.repeat_number, eo.temperature_c, eo.storage_conditions, p.code AS parameter, eo.value, eo.unit
                           FROM experimental_observations eo JOIN experimental_studies st ON st.id = eo.study_id JOIN experimental_samples es ON es.id = eo.study_sample_id
                           JOIN milk_samples s ON s.id = es.sample_id LEFT JOIN parameters p ON p.id = eo.parameter_id
                           WHERE s.id IN (${idList}) ORDER BY st.study_code, s.sample_code, eo.observed_at`);
  audit(req, 'export', 'dataset', null, { details: { format: fmt, samples: samples.length, scans: scans.length, filters: req.query } });

  const sortedWl = [...wls].sort((a, b) => a - b);
  const meta = {
    title: 'Milk quality ML dataset', generated_at: new Date().toISOString(), environment: config.APP_ENV,
    filters: Object.fromEntries(Object.entries(req.query).filter(([k]) => k !== 'format')),
    notes: [
      'Raw spectral values are exactly as received from the device; preprocessed spectra are listed separately.',
      'Wide columns hold the effective value per parameter and source: rejected values and values superseded by a correction are excluded; every original value remains in the measurements sheet.',
      config.IS_DEMO ? 'DEMO ENVIRONMENT — synthetic data, not project data.' : 'Project data.',
    ],
  };
  if (fmt === 'json') {
    res.setHeader('Content-Type', 'application/json; charset=utf-8');
    res.setHeader('Content-Disposition', `attachment; filename="milk_ml_dataset_${todayLocal()}${config.IS_DEMO ? '_DEMO' : ''}.json"`);
    return res.send(JSON.stringify({ meta, samples: wide, measurements: meas, b469_scans: scans, b469_preprocessed: pre.map((p) => ({ ...p, params: JSON.parse(p.params_json || '{}'), values: JSON.parse(p.values_json) })), b469_devices: devices, b469_calibrations: calibrations, experiments }, null, 1));
  }
  const cols = (rows) => { const ks = new Set(); rows.forEach((x) => Object.keys(x).forEach((k) => ks.add(k))); return [...ks].map((k) => ({ key: k, label: k })); };
  const sheets = [
    { name: 'samples_wide', columns: cols(wide.length ? wide : [{ sample_code: null }]), rows: wide },
    { name: 'measurements_long', columns: cols(meas), rows: meas },
    { name: 'b469_scans_raw', columns: [...cols(scans).filter((c) => !c.key.startsWith('raw_')), ...sortedWl.map((x) => ({ key: `raw_${x}nm`, label: `raw_${x}nm` }))], rows: scans },
    { name: 'b469_preprocessed', columns: cols(pre), rows: pre },
    { name: 'b469_devices', columns: cols(devices), rows: devices },
    { name: 'b469_calibrations', columns: cols(calibrations), rows: calibrations },
    { name: 'experiments', columns: cols(experiments), rows: experiments },
    { name: 'README', columns: [{ key: 'note', label: 'note' }], rows: [...meta.notes, `Filters: ${JSON.stringify(meta.filters)}`].map((note) => ({ note })) },
  ];
  if (fmt === 'xlsx') {
    const buf = await toXlsx(sheets);
    res.setHeader('Content-Type', 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet');
    res.setHeader('Content-Disposition', `attachment; filename="milk_ml_dataset_${todayLocal()}${config.IS_DEMO ? '_DEMO' : ''}.xlsx"`);
    return res.send(buf);
  }
  if (fmt === 'csv') {
    const part = req.query.part || 'samples_wide';
    const sh = sheets.find((s) => s.name === part);
    if (!sh) throw new HttpError(422, `part must be one of ${sheets.map((s) => s.name).join(', ')}`);
    return sendTable(res, 'csv', { filename: `milk_ml_${part}`, columns: sh.columns, rows: sh.rows });
  }
  throw new HttpError(422, 'format must be json, xlsx or csv');
}));

export default r;

// Downloadable reports (PDF / Excel / CSV / JSON). All computed from live records.
import { Router } from 'express';
import { get, all } from '../lib/db.js';
import { ah, HttpError, todayLocal, addDays } from '../lib/http.js';
import { requirePerm, can } from '../lib/auth.js';
import { audit } from '../lib/audit.js';
import { sampleFilters } from './samples.js';
import { sendTable, toXlsx } from '../lib/tabular.js';
import { expectedCollections } from '../lib/schedule.js';
import { config } from '../config.js';

const r = Router();
const FROM = `FROM milk_samples s JOIN locations l ON l.id = s.location_id LEFT JOIN dcs_centres d ON d.id = s.dcs_id
              LEFT JOIN farmers f ON f.id = s.farmer_id LEFT JOIN animals a ON a.id = s.animal_id`;
const col = (...keys) => keys.map((k) => (Array.isArray(k) ? { key: k[0], label: k[1] } : { key: k, label: k.replace(/_/g, ' ') }));
const and = (w, extra) => `${w.sql ? w.sql + ' AND ' : 'WHERE '}${extra}`;
const stats = (xs) => {
  if (!xs.length) return { n: 0, mean: null, sd: null, min: null, max: null };
  const m = xs.reduce((a, b) => a + b, 0) / xs.length;
  const s = xs.length > 1 ? Math.sqrt(xs.reduce((a, b) => a + (b - m) ** 2, 0) / (xs.length - 1)) : null;
  const r3 = (x) => (x === null ? null : Math.round(x * 1000) / 1000);
  return { n: xs.length, mean: r3(m), sd: r3(s), min: r3(Math.min(...xs)), max: r3(Math.max(...xs)) };
};
const EFFECTIVE = `m.verification_status <> 'rejected' AND NOT EXISTS (SELECT 1 FROM milk_measurements c WHERE c.supersedes_id = m.id AND c.verification_status <> 'rejected')`;

const SAMPLE_COUNTS = `COUNT(*) AS samples, SUM(s.session = 'morning') AS morning, SUM(s.session = 'evening') AS evening,
  SUM(EXISTS (SELECT 1 FROM milk_measurements m WHERE m.sample_id = s.id AND m.source IN ('prompt_analyser','manual','other_instrument'))) AS tested,
  SUM(EXISTS (SELECT 1 FROM b469_scans b WHERE b.sample_id = s.id AND b.status = 'completed' AND b.is_simulated = 0)) AS b469_scanned,
  SUM(EXISTS (SELECT 1 FROM lab_reports lr WHERE lr.sample_id = s.id)) AS lab_reported,
  SUM(s.status = 'verified') AS verified`;

function paramMeans(w, source = 'prompt_analyser', groupExpr = null) {
  return all(`SELECT ${groupExpr ? groupExpr + ' AS grp,' : ''} p.code, p.name, p.unit, m.value ${FROM}
              JOIN milk_measurements m ON m.sample_id = s.id JOIN parameters p ON p.id = m.parameter_id
              ${and(w, `m.source = ? AND ${EFFECTIVE}`)} ORDER BY p.display_order`, ...w.params, source);
}

function summaryOf(w) {
  const k = get(`SELECT ${SAMPLE_COUNTS} ${FROM} ${w.sql}`, ...w.params);
  return [['Samples', k.samples || 0], ['Morning', k.morning || 0], ['Evening', k.evening || 0], ['Analyser tested', k.tested || 0],
    ['B469 scanned', k.b469_scanned || 0], ['Lab reported', k.lab_reported || 0], ['Verified', k.verified || 0],
    ['Pending verification', (k.samples || 0) - (k.verified || 0)]];
}

function qualityTable(w, source = 'prompt_analyser') {
  const rows = paramMeans(w, source);
  const by = {};
  for (const x of rows) (by[x.code] ||= { parameter: x.name, unit: x.unit, vals: [] }).vals.push(x.value);
  return Object.values(by).map((x) => ({ parameter: x.parameter, unit: x.unit, ...stats(x.vals) }));
}

const SAMPLE_COLS = col('sample_code', 'collection_date', 'session', 'collection_time', 'sample_type', 'location_code', 'village_name', 'farmer_code', 'animal_code', 'quantity_litres', 'sample_temperature_c', 'status', 'collector');
const sampleRows = (w) => all(`SELECT s.sample_code, s.collection_date, s.session, s.collection_time, s.sample_type, l.location_code, l.village_name,
                                      f.farmer_code, a.animal_code, s.quantity_litres, s.sample_temperature_c, s.status, u.full_name AS collector
                               ${FROM} LEFT JOIN users u ON u.id = s.collector_id ${w.sql} ORDER BY s.collection_date, s.session, s.sample_code`, ...w.params);

export const REPORTS = {
  daily: {
    title: 'Daily milk collection report', perm: 'reports.read',
    build(req) {
      const date = req.query.date || todayLocal();
      req.query.date_from = date; req.query.date_to = date;
      const w = sampleFilters(req);
      const exp = expectedCollections(req.user, date, date, req.query);
      return {
        subtitle: `Collection date ${date}`,
        sections: [
          { heading: 'Summary', summary: [...summaryOf(w), ['Scheduled', exp.length], ['Schedule completed', exp.filter((x) => x.status === 'completed').length], ['Missed', exp.filter((x) => x.status === 'missed').length]] },
          { heading: 'Samples collected', columns: SAMPLE_COLS, rows: sampleRows(w) },
          { heading: 'Missed scheduled collections', columns: col('session', 'location_code', 'village_name', 'farmer_code', 'animal_code', 'collector_name'), rows: exp.filter((x) => x.status === 'missed') },
        ],
      };
    },
  },
  weekly: {
    title: 'Weekly collection report', perm: 'reports.read',
    build(req) {
      const end = req.query.date_to || todayLocal(); const start = req.query.date_from || addDays(end, -6);
      req.query.date_from = start; req.query.date_to = end;
      const w = sampleFilters(req);
      return {
        subtitle: `${start} to ${end}`,
        sections: [
          { heading: 'Summary', summary: summaryOf(w) },
          { heading: 'Day by day', columns: col('date', 'samples', 'morning', 'evening', 'tested', 'b469_scanned', 'lab_reported', 'verified'), rows: all(`SELECT s.collection_date AS date, ${SAMPLE_COUNTS} ${FROM} ${w.sql} GROUP BY s.collection_date ORDER BY date`, ...w.params) },
          { heading: 'Milk quality (Prompt analyser)', columns: col('parameter', 'unit', 'n', 'mean', 'sd', 'min', 'max'), rows: qualityTable(w) },
        ],
      };
    },
  },
  monthly: {
    title: 'Monthly collection report', perm: 'reports.read',
    build(req) {
      const month = req.query.month || todayLocal().slice(0, 7);
      if (!/^\d{4}-\d{2}$/.test(month)) throw new HttpError(422, 'month must be YYYY-MM');
      req.query.date_from = `${month}-01`; req.query.date_to = `${month}-31`;
      const w = sampleFilters(req);
      return {
        subtitle: `Month ${month}`,
        sections: [
          { heading: 'Summary', summary: summaryOf(w) },
          { heading: 'By location', columns: col('location_code', 'village_name', 'samples', 'morning', 'evening', 'tested', 'b469_scanned', 'lab_reported', 'verified'), rows: all(`SELECT l.location_code, l.village_name, ${SAMPLE_COUNTS} ${FROM} ${w.sql} GROUP BY l.id ORDER BY l.location_code`, ...w.params) },
          { heading: 'By day', columns: col('date', 'samples', 'morning', 'evening', 'tested', 'b469_scanned', 'lab_reported', 'verified'), rows: all(`SELECT s.collection_date AS date, ${SAMPLE_COUNTS} ${FROM} ${w.sql} GROUP BY s.collection_date ORDER BY date`, ...w.params) },
          { heading: 'Milk quality (Prompt analyser)', columns: col('parameter', 'unit', 'n', 'mean', 'sd', 'min', 'max'), rows: qualityTable(w) },
        ],
      };
    },
  },
  location: {
    title: 'Location-wise report', perm: 'reports.read',
    build(req) {
      const w = sampleFilters(req);
      const rows = all(`SELECT l.location_code, l.village_name, l.taluka, l.district, d.name AS dcs, ${SAMPLE_COUNTS}, COUNT(DISTINCT s.farmer_id) AS farmers_sampled, COUNT(DISTINCT s.animal_id) AS animals_sampled
                        ${FROM} ${w.sql} GROUP BY l.id ORDER BY l.location_code`, ...w.params);
      return { sections: [{ heading: 'Summary', summary: summaryOf(w) }, { heading: 'Locations', columns: col('location_code', 'village_name', 'taluka', 'district', 'dcs', 'farmers_sampled', 'animals_sampled', 'samples', 'morning', 'evening', 'tested', 'b469_scanned', 'lab_reported', 'verified'), rows }] };
    },
  },
  dcs: {
    title: 'DCS-wise report', perm: 'reports.read',
    build(req) {
      const w = sampleFilters(req);
      const rows = all(`SELECT d.dcs_code, d.name AS dcs_name, COUNT(DISTINCT s.location_id) AS locations, ${SAMPLE_COUNTS} ${FROM} ${w.sql} GROUP BY d.id ORDER BY d.dcs_code`, ...w.params);
      return { sections: [{ heading: 'Summary', summary: summaryOf(w) }, { heading: 'DCS centres', columns: col('dcs_code', 'dcs_name', 'locations', 'samples', 'morning', 'evening', 'tested', 'b469_scanned', 'lab_reported', 'verified'), rows }] };
    },
  },
  farmer: {
    title: 'Farmer-wise report', perm: 'reports.read',
    build(req) {
      const w = sampleFilters(req);
      const base = all(`SELECT f.id, f.farmer_code, f.full_name AS farmer_name, l.location_code, ${SAMPLE_COUNTS}, MAX(s.collection_date) AS last_sample
                        ${FROM} ${and(w, 's.farmer_id IS NOT NULL')} GROUP BY f.id ORDER BY CAST(substr(f.farmer_code,2) AS INTEGER)`, ...w.params);
      const q = paramMeans(w, 'prompt_analyser', 's.farmer_id').filter((x) => ['fat', 'snf', 'protein'].includes(x.code));
      for (const b of base) for (const p of ['fat', 'snf', 'protein']) b[`mean_${p}`] = stats(q.filter((x) => x.grp === b.id && x.code === p).map((x) => x.value)).mean;
      return { sections: [{ heading: 'Farmers', columns: col('farmer_code', 'farmer_name', 'location_code', 'samples', 'morning', 'evening', 'tested', 'lab_reported', 'verified', 'last_sample', 'mean_fat', 'mean_snf', 'mean_protein'), rows: base, note: 'Means use effective Prompt analyser values (rejected and superseded readings excluded).' }] };
    },
  },
  animal: {
    title: 'Animal-wise report', perm: 'reports.read',
    build(req) {
      const w = sampleFilters(req);
      const base = all(`SELECT a.id, a.animal_code, a.animal_type, a.breed, a.lactation_number, a.days_in_milk, f.farmer_code, ${SAMPLE_COUNTS}, MAX(s.collection_date) AS last_sample
                        ${FROM} ${and(w, 's.animal_id IS NOT NULL')} GROUP BY a.id ORDER BY CAST(substr(a.animal_code,2) AS INTEGER)`, ...w.params);
      const q = paramMeans(w, 'prompt_analyser', 's.animal_id').filter((x) => ['fat', 'snf', 'protein', 'lactose'].includes(x.code));
      for (const b of base) for (const p of ['fat', 'snf', 'protein', 'lactose']) b[`mean_${p}`] = stats(q.filter((x) => x.grp === b.id && x.code === p).map((x) => x.value)).mean;
      return { sections: [{ heading: 'Animals', columns: col('animal_code', 'animal_type', 'breed', 'lactation_number', 'days_in_milk', 'farmer_code', 'samples', 'morning', 'evening', 'last_sample', 'mean_fat', 'mean_snf', 'mean_protein', 'mean_lactose'), rows: base }] };
    },
  },
  session: {
    title: 'Morning and evening comparison', perm: 'reports.read',
    build(req) {
      const w = sampleFilters(req);
      const rows = paramMeans(w, req.query.source || 'prompt_analyser', 's.session');
      const by = {};
      for (const x of rows) (by[x.code] ||= { parameter: x.name, unit: x.unit, morning: [], evening: [] })[x.grp].push(x.value);
      const out = Object.values(by).map((x) => {
        const m = stats(x.morning); const e = stats(x.evening);
        return { parameter: x.parameter, unit: x.unit, morning_n: m.n, morning_mean: m.mean, morning_sd: m.sd, evening_n: e.n, evening_mean: e.mean, evening_sd: e.sd, difference: m.mean !== null && e.mean !== null ? Math.round((e.mean - m.mean) * 1000) / 1000 : null };
      });
      return { sections: [{ heading: 'Summary', summary: summaryOf(w) }, { heading: `Parameters (${req.query.source || 'prompt_analyser'})`, columns: col('parameter', 'unit', 'morning_n', 'morning_mean', 'morning_sd', 'evening_n', 'evening_mean', 'evening_sd', ['difference', 'evening − morning']), rows: out, note: 'Descriptive statistics only; differences are not tested for significance.' }] };
    },
  },
  quality: {
    title: 'Milk quality report', perm: 'reports.read',
    build(req) {
      const w = sampleFilters(req);
      const sources = ['prompt_analyser', 'reference_lab', 'manual', 'other_instrument', 'b469'];
      return { sections: sources.map((src) => ({ heading: `Source: ${src}`, columns: col('parameter', 'unit', 'n', 'mean', 'sd', 'min', 'max'), rows: qualityTable(w, src) })).filter((s) => s.rows.length || s.heading.includes('prompt')) };
    },
  },
  b469: {
    title: 'B469 scan report', perm: 'reports.read',
    build(req) {
      const w = sampleFilters(req);
      const byDevice = all(`SELECT dv.device_code, dv.firmware_version, COUNT(*) AS scans, COUNT(DISTINCT b.sample_id) AS samples, SUM(b.repeat_number > 1) AS repeats,
                                   SUM(b.status = 'flagged') AS flagged, SUM(b.status = 'rejected') AS rejected, MIN(b.scanned_at) AS first_scan, MAX(b.scanned_at) AS last_scan
                            FROM b469_scans b JOIN b469_devices dv ON dv.id = b.device_id
                            WHERE b.is_simulated = 0 AND b.sample_id IN (SELECT s.id ${FROM} ${w.sql}) GROUP BY dv.id`, ...w.params);
      const k = get(`SELECT COUNT(*) AS samples, SUM(EXISTS (SELECT 1 FROM b469_scans b WHERE b.sample_id = s.id AND b.status = 'completed' AND b.is_simulated = 0)) AS scanned ${FROM} ${w.sql}`, ...w.params);
      const list = all(`SELECT s.sample_code, s.collection_date, s.session, dv.device_code, b.scan_number, b.repeat_number, b.scanned_at, b.acquisition_mode, b.status
                        FROM b469_scans b JOIN b469_devices dv ON dv.id = b.device_id JOIN milk_samples s ON s.id = b.sample_id
                        WHERE b.is_simulated = 0 AND b.sample_id IN (SELECT s.id ${FROM} ${w.sql}) ORDER BY b.scanned_at`, ...w.params);
      return { sections: [
        { heading: 'Completion', summary: [['Samples in scope', k.samples || 0], ['Samples scanned', k.scanned || 0], ['Pending', (k.samples || 0) - (k.scanned || 0)], ['Completion', k.samples ? `${Math.round((100 * (k.scanned || 0)) / k.samples)}%` : '—']] },
        { heading: 'By device', columns: col('device_code', 'firmware_version', 'scans', 'samples', 'repeats', 'flagged', 'rejected', 'first_scan', 'last_scan'), rows: byDevice },
        { heading: 'Scans', columns: col('sample_code', 'collection_date', 'session', 'device_code', 'scan_number', 'repeat_number', 'scanned_at', 'acquisition_mode', 'status'), rows: list, note: 'Simulated development scans are excluded.' },
      ] };
    },
  },
  lab_comparison: {
    title: 'Laboratory comparison report', perm: 'reports.read',
    build(req) {
      const w = sampleFilters(req);
      const vals = all(`SELECT s.id AS sid, s.sample_code, p.code, p.name, p.unit, m.source, m.value ${FROM}
                        JOIN milk_measurements m ON m.sample_id = s.id JOIN parameters p ON p.id = m.parameter_id
                        ${and(w, `m.source IN ('prompt_analyser','reference_lab','b469') AND ${EFFECTIVE}`)}`, ...w.params);
      const preds = all(`SELECT s.id AS sid, p.code, AVG(bp.predicted_value) AS value FROM b469_predictions bp JOIN b469_scans sc ON sc.id = bp.scan_id
                         JOIN milk_samples s ON s.id = sc.sample_id JOIN parameters p ON p.id = bp.parameter_id GROUP BY s.id, p.code`);
      const idx = new Map();
      for (const v of vals) idx.set(`${v.sid}|${v.code}|${v.source}`, v.value);
      for (const p of preds) if (!idx.has(`${p.sid}|${p.code}|b469`)) idx.set(`${p.sid}|${p.code}|b469`, p.value);
      const params = [...new Map(vals.map((v) => [v.code, v])).values()];
      const sids = [...new Set(vals.map((v) => v.sid))];
      const statRows = []; const detail = [];
      for (const p of params) {
        for (const method of ['prompt_analyser', 'b469']) {
          const d = sids.filter((sid) => idx.has(`${sid}|${p.code}|${method}`) && idx.has(`${sid}|${p.code}|reference_lab`))
            .map((sid) => idx.get(`${sid}|${p.code}|${method}`) - idx.get(`${sid}|${p.code}|reference_lab`));
          if (!d.length) continue;
          const st = stats(d);
          statRows.push({ parameter: p.name, unit: p.unit, method, pairs: st.n, bias: st.mean, sd_diff: st.sd, loa_low: st.sd !== null ? Math.round((st.mean - 1.96 * st.sd) * 1000) / 1000 : null, loa_high: st.sd !== null ? Math.round((st.mean + 1.96 * st.sd) * 1000) / 1000 : null, rmse: Math.round(Math.sqrt(d.reduce((a, b) => a + b * b, 0) / d.length) * 1000) / 1000 });
        }
      }
      for (const sid of sids) {
        const code = vals.find((v) => v.sid === sid).sample_code;
        for (const p of params) {
          const lab = idx.get(`${sid}|${p.code}|reference_lab`);
          if (lab === undefined) continue;
          detail.push({ sample_code: code, parameter: p.code, unit: p.unit, reference_lab: lab, prompt_analyser: idx.get(`${sid}|${p.code}|prompt_analyser`) ?? null, b469: idx.get(`${sid}|${p.code}|b469`) ?? null });
        }
      }
      return { sections: [
        { heading: 'Agreement with reference laboratory', columns: col('parameter', 'unit', 'method', 'pairs', ['bias', 'bias (test − lab)'], 'sd_diff', ['loa_low', 'LoA low'], ['loa_high', 'LoA high'], 'rmse'), rows: statRows, note: 'Bland–Altman style descriptive agreement. B469 rows appear only when B469 parameter values exist from a registered, validated model.' },
        { heading: 'Paired values', columns: col('sample_code', 'parameter', 'unit', 'reference_lab', 'prompt_analyser', 'b469'), rows: detail },
      ] };
    },
  },
  data_quality: {
    title: 'Data quality report', perm: 'qc.read',
    build(req) {
      const w = sampleFilters(req);
      const byRule = all(`SELECT df.rule_code, df.severity, COUNT(*) AS open FROM data_flags df WHERE df.status = 'open' AND (df.sample_id IS NULL OR df.sample_id IN (SELECT s.id ${FROM} ${w.sql})) GROUP BY df.rule_code, df.severity ORDER BY open DESC`, ...w.params);
      const list = all(`SELECT df.rule_code, df.severity, df.message, df.raised_at, s.sample_code FROM data_flags df LEFT JOIN milk_samples s ON s.id = df.sample_id
                        WHERE df.status = 'open' AND (df.sample_id IS NULL OR df.sample_id IN (SELECT s.id ${FROM} ${w.sql})) ORDER BY df.severity, df.rule_code`, ...w.params);
      const resolved = get(`SELECT COUNT(*) AS n FROM data_flags WHERE status IN ('resolved','dismissed')`).n;
      return { sections: [
        { heading: 'Summary', summary: [['Open errors', list.filter((x) => x.severity === 'error').length], ['Open warnings', list.filter((x) => x.severity === 'warning').length], ['Open info', list.filter((x) => x.severity === 'info').length], ['Resolved / dismissed', resolved]] },
        { heading: 'Open issues by rule', columns: col('rule_code', 'severity', 'open'), rows: byRule },
        { heading: 'Open issues', columns: col('severity', 'rule_code', 'sample_code', 'message', 'raised_at'), rows: list },
      ] };
    },
  },
  experiment: {
    title: 'Experimental study report', perm: 'studies.read',
    build(req) {
      const st = get('SELECT * FROM experimental_studies WHERE id = ? OR study_code = ?', Number(req.query.study_id) || -1, req.query.study_code || '');
      if (!st) throw new HttpError(422, 'Choose a study');
      const samples = all(`SELECT s.sample_code, es.treatment_group, es.treatment_status, es.treatment_datetime, es.storage_conditions,
                                  (SELECT COUNT(*) FROM experimental_observations eo WHERE eo.study_sample_id = es.id) AS observations
                           FROM experimental_samples es JOIN milk_samples s ON s.id = es.sample_id WHERE es.study_id = ? ORDER BY es.treatment_group`, st.id);
      const obs = all(`SELECT s.sample_code, es.treatment_status, eo.observed_at, eo.elapsed_hours, eo.repeat_number, eo.temperature_c, p.code AS parameter, eo.value, eo.unit, eo.observation_notes
                       FROM experimental_observations eo JOIN experimental_samples es ON es.id = eo.study_sample_id JOIN milk_samples s ON s.id = es.sample_id
                       LEFT JOIN parameters p ON p.id = eo.parameter_id WHERE eo.study_id = ? ORDER BY s.sample_code, eo.observed_at`, st.id);
      return { subtitle: `${st.study_code} — ${st.name}`, sections: [
        { heading: 'Study', summary: [['Study ID', st.study_code], ['Status', st.status], ['Protocol', st.protocol_reference], ['Interval (min)', st.measurement_interval_min ?? '—'], ['Start', st.start_date ?? '—'], ['End', st.end_date ?? '—'], ['Samples', samples.length], ['Observations', obs.length]] },
        { heading: 'Samples and treatment', columns: col('sample_code', 'treatment_group', 'treatment_status', 'treatment_datetime', 'storage_conditions', 'observations'), rows: samples },
        { heading: 'Observations', columns: col('sample_code', 'treatment_status', 'observed_at', 'elapsed_hours', 'repeat_number', 'temperature_c', 'parameter', 'value', 'unit', 'observation_notes'), rows: obs },
      ] };
    },
  },
  progress: {
    title: 'Overall project progress report', perm: 'reports.read',
    build(req) {
      const w = sampleFilters(req);
      const totals = get(`SELECT (SELECT COUNT(*) FROM locations WHERE status='active') AS locations, (SELECT COUNT(*) FROM dcs_centres WHERE status='active') AS dcs,
                                 (SELECT COUNT(*) FROM farmers WHERE status='active') AS farmers, (SELECT COUNT(*) FROM animals WHERE status='active') AS animals,
                                 (SELECT COUNT(*) FROM laboratories) AS labs, (SELECT COUNT(*) FROM b469_devices) AS devices, (SELECT COUNT(*) FROM experimental_studies) AS studies`);
      const from = req.query.date_from || addDays(todayLocal(), -29); const to = req.query.date_to || todayLocal();
      const exp = expectedCollections(req.user, from, to < todayLocal() ? to : todayLocal());
      const done = exp.filter((x) => x.status === 'completed').length; const due = exp.filter((x) => x.status !== 'upcoming' && x.status !== 'pending').length;
      const monthly = all(`SELECT substr(s.collection_date,1,7) AS month, ${SAMPLE_COUNTS} ${FROM} ${w.sql} GROUP BY month ORDER BY month`, ...w.params);
      return { subtitle: `Schedule window ${from} to ${to}`, sections: [
        { heading: 'Registry', summary: [['Locations', totals.locations], ['DCS centres', totals.dcs], ['Farmers', totals.farmers], ['Animals', totals.animals], ['Laboratories', totals.labs], ['B469 devices', totals.devices], ['Experimental studies', totals.studies]] },
        { heading: 'Collection & processing', summary: [...summaryOf(w), ['Scheduled (due)', due], ['Schedule completion', due ? `${Math.round((100 * done) / due)}%` : '—']] },
        { heading: 'By month', columns: col('month', 'samples', 'morning', 'evening', 'tested', 'b469_scanned', 'lab_reported', 'verified'), rows: monthly },
      ] };
    },
  },
};

r.get('/', requirePerm('reports.read', 'qc.read', 'studies.read'), (req, res) => {
  res.json(Object.entries(REPORTS).filter(([, d]) => can(req.user, d.perm)).map(([key, d]) => ({ key, title: d.title })));
});

r.get('/:key', ah(async (req, res) => {
  const def = REPORTS[req.params.key];
  if (!def) throw new HttpError(404, 'Unknown report');
  if (!can(req.user, def.perm)) throw new HttpError(403, 'You do not have access to this report');
  const fmt = req.query.format || 'json';
  const out = def.build(req);
  const filters = Object.entries(req.query).filter(([k, v]) => v && !['format', 'page', 'page_size'].includes(k)).map(([k, v]) => `${k}=${v}`).join(', ');
  audit(req, 'report', 'report', null, { code: req.params.key, details: { format: fmt, filters } });
  const tables = out.sections.filter((s) => s.columns);
  if (fmt === 'view') return res.json({ title: def.title, subtitle: out.subtitle, sections: out.sections, environment: config.APP_ENV });
  if (fmt === 'json') return sendTable(res, 'json', { filename: `report_${req.params.key}`, json: { title: def.title, subtitle: out.subtitle, filters, generated_at: new Date().toISOString(), environment: config.APP_ENV, sections: out.sections } });
  if (fmt === 'pdf') return sendTable(res, 'pdf', { filename: `report_${req.params.key}`, title: def.title, subtitle: out.subtitle, filters, pdfSections: out.sections });
  if (fmt === 'xlsx') {
    const sheets = [];
    const sums = out.sections.filter((s) => s.summary).flatMap((s) => s.summary.map(([k, v]) => ({ section: s.heading, measure: k, value: v })));
    if (sums.length) sheets.push({ name: 'Summary', columns: col('section', 'measure', 'value'), rows: sums });
    tables.forEach((t, i) => sheets.push({ name: (t.heading || `Table ${i + 1}`).replace(/[\\/?*[\]:]/g, ' ').slice(0, 31), columns: t.columns, rows: t.rows }));
    const buf = await toXlsx(sheets.length ? sheets : [{ name: 'Report', columns: col('note'), rows: [{ note: 'No data' }] }], { title: `${def.title}${out.subtitle ? ' — ' + out.subtitle : ''}` });
    res.setHeader('Content-Type', 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet');
    res.setHeader('Content-Disposition', `attachment; filename="report_${req.params.key}_${todayLocal()}${config.IS_DEMO ? '_DEMO' : ''}.xlsx"`);
    return res.send(buf);
  }
  if (fmt === 'csv') {
    const t = tables[Number(req.query.table || 0)] || tables[0];
    if (!t) throw new HttpError(422, 'This report has no tabular section');
    return sendTable(res, 'csv', { filename: `report_${req.params.key}`, columns: t.columns, rows: t.rows });
  }
  throw new HttpError(422, 'format must be pdf, xlsx, csv, json or view');
}));

export default r;

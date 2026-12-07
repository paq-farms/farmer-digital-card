// Automated data-quality rules. Each rule is a query; results are kept as data_flags
// (raised_by NULL) and auto-cleared when the underlying problem disappears.
import { all, get, run, insert, tx, getSetting } from './db.js';
import { sampleAgeHoursSql, localNow } from './http.js';

export const RULES = {
  DUPLICATE_SAMPLE: { label: 'Duplicate sample collection', severity: 'error' },
  MISSING_TRACEABILITY: { label: 'Missing farmer / source identification', severity: 'error' },
  MISSING_ANIMAL: { label: 'Individual sample without animal ID', severity: 'error' },
  MISSING_SESSION: { label: 'Missing collection session or timestamp', severity: 'error' },
  INVALID_VALUE: { label: 'Measurement outside plausible range', severity: 'error' },
  MISSING_UNIT: { label: 'Missing or inconsistent measurement unit', severity: 'error' },
  DUPLICATE_B469: { label: 'Duplicate B469 scan (identical raw spectrum)', severity: 'warning' },
  MISSING_LAB_REPORT: { label: 'Laboratory report overdue', severity: 'warning' },
  INCOMPLETE_SAMPLE: { label: 'Sample without analyser readings', severity: 'warning' },
  INVALID_DEVICE: { label: 'Invalid B469 device association', severity: 'error' },
  SAMPLE_CONDITION: { label: 'Poor sample condition', severity: 'warning' },
  PENDING_VERIFICATION: { label: 'Awaiting verification', severity: 'info' },
};

export function evaluateRules() {
  const th = getSetting('thresholds');
  const issues = [];
  const push = (rule, entity_type, entity_id, sample_id, message) => issues.push({ rule_code: rule, severity: RULES[rule].severity, entity_type, entity_id, sample_id, message });

  // duplicates: same animal (or same farmer+pooled type) on same date+session
  for (const d of all(`SELECT s.id, s.sample_code, others.codes FROM milk_samples s JOIN (
                         SELECT animal_id, collection_date, session, GROUP_CONCAT(sample_code, ', ') AS codes, COUNT(*) AS n FROM milk_samples
                         WHERE animal_id IS NOT NULL AND status <> 'rejected' GROUP BY animal_id, collection_date, session HAVING n > 1) others
                       ON others.animal_id = s.animal_id AND others.collection_date = s.collection_date AND others.session = s.session
                       WHERE s.status <> 'rejected'`)) push('DUPLICATE_SAMPLE', 'milk_sample', d.id, d.id, `Same animal, date and session: ${d.codes}`);
  for (const d of all(`SELECT s.id, others.codes FROM milk_samples s JOIN (
                         SELECT farmer_id, sample_type, collection_date, session, GROUP_CONCAT(sample_code, ', ') AS codes, COUNT(*) AS n FROM milk_samples
                         WHERE animal_id IS NULL AND farmer_id IS NOT NULL AND status <> 'rejected' GROUP BY farmer_id, sample_type, collection_date, session HAVING n > 1) others
                       ON others.farmer_id = s.farmer_id AND others.sample_type = s.sample_type AND others.collection_date = s.collection_date AND others.session = s.session
                       WHERE s.animal_id IS NULL AND s.status <> 'rejected'`)) push('DUPLICATE_SAMPLE', 'milk_sample', d.id, d.id, `Same farmer, sample type, date and session: ${d.codes}`);

  for (const s of all(`SELECT id, sample_code FROM milk_samples s WHERE farmer_id IS NULL AND status <> 'rejected'
                        AND NOT EXISTS (SELECT 1 FROM sample_sources ss WHERE ss.sample_id = s.id)`)) {
    push('MISSING_TRACEABILITY', 'milk_sample', s.id, s.id, `${s.sample_code}: no farmer or contributing source recorded`);
  }
  for (const s of all(`SELECT id, sample_code FROM milk_samples WHERE sample_type IN ('individual_cow','individual_buffalo') AND animal_id IS NULL`)) {
    push('MISSING_ANIMAL', 'milk_sample', s.id, s.id, `${s.sample_code}: individual sample has no animal ID`);
  }
  for (const s of all(`SELECT id, sample_code FROM milk_samples WHERE session IS NULL OR session = '' OR collection_time IS NULL OR collection_time = ''`)) {
    push('MISSING_SESSION', 'milk_sample', s.id, s.id, `${s.sample_code}: session or collection time missing`);
  }
  for (const m of all(`SELECT m.id, m.sample_id, m.value, m.unit, p.name, p.unit AS p_unit, p.min_valid, p.max_valid, s.sample_code
                       FROM milk_measurements m JOIN parameters p ON p.id = m.parameter_id JOIN milk_samples s ON s.id = m.sample_id
                       WHERE m.verification_status <> 'rejected'
                         AND NOT EXISTS (SELECT 1 FROM milk_measurements c WHERE c.supersedes_id = m.id AND c.verification_status <> 'rejected')`)) {
    if ((m.min_valid !== null && m.value < m.min_valid) || (m.max_valid !== null && m.value > m.max_valid)) {
      push('INVALID_VALUE', 'milk_measurement', m.id, m.sample_id, `${m.sample_code}: ${m.name} = ${m.value} ${m.unit} (plausible ${m.min_valid}–${m.max_valid})`);
    }
    if (!m.unit || m.unit !== m.p_unit) push('MISSING_UNIT', 'milk_measurement', m.id, m.sample_id, `${m.sample_code}: ${m.name} unit "${m.unit || ''}" should be ${m.p_unit}`);
  }
  // identical raw spectra uploaded twice for the same sample
  for (const d of all(`WITH sig AS (SELECT sc.id, sc.sample_id, sc.device_id, s.sample_code,
                                    (SELECT GROUP_CONCAT(raw_value, ',') FROM (SELECT raw_value FROM b469_spectral_readings r WHERE r.scan_id = sc.id ORDER BY channel_index)) AS spec
                                    FROM b469_scans sc JOIN milk_samples s ON s.id = sc.sample_id WHERE sc.status <> 'rejected')
                       SELECT a.id, a.sample_id, a.sample_code, b.id AS other FROM sig a JOIN sig b ON a.sample_id = b.sample_id AND a.spec = b.spec AND a.id > b.id`)) {
    push('DUPLICATE_B469', 'b469_scan', d.id, d.sample_id, `${d.sample_code}: scan #${d.id} has the same raw spectrum as scan #${d.other}`);
  }
  for (const d of all(`SELECT ld.id, ld.sample_id, s.sample_code, lb.name, CAST(julianday('now') - julianday(ld.dispatched_at) AS INTEGER) AS days
                       FROM lab_dispatches ld JOIN milk_samples s ON s.id = ld.sample_id JOIN laboratories lb ON lb.id = ld.laboratory_id
                       WHERE ld.status IN ('dispatched','received') AND julianday('now') - julianday(ld.dispatched_at) > ?`, th.lab_report_overdue_days)) {
    push('MISSING_LAB_REPORT', 'lab_dispatch', d.id, d.sample_id, `${d.sample_code}: no report from ${d.name} after ${d.days} days`);
  }
  for (const s of all(`SELECT id, sample_code FROM milk_samples s WHERE status NOT IN ('rejected') AND sample_purpose = 'routine'
                        AND ${sampleAgeHoursSql('s')} > ?
                        AND NOT EXISTS (SELECT 1 FROM milk_measurements m WHERE m.sample_id = s.id AND m.source IN ('prompt_analyser','manual','other_instrument'))`, localNow(), th.analyser_pending_hours)) {
    push('INCOMPLETE_SAMPLE', 'milk_sample', s.id, s.id, `${s.sample_code}: no analyser readings ${th.analyser_pending_hours}+ hours after collection`);
  }
  for (const d of all(`SELECT sc.id, sc.sample_id, s.sample_code, dv.device_code, dv.status,
                              (SELECT COUNT(*) FROM b469_spectral_readings r WHERE r.scan_id = sc.id) AS n, json_array_length(c.wavelengths_json) AS expected
                       FROM b469_scans sc JOIN milk_samples s ON s.id = sc.sample_id JOIN b469_devices dv ON dv.id = sc.device_id
                       JOIN b469_channel_configs c ON c.id = sc.channel_config_id
                       WHERE sc.status <> 'rejected' AND (dv.channel_config_id <> sc.channel_config_id OR n <> expected OR dv.status = 'inactive')`)) {
    push('INVALID_DEVICE', 'b469_scan', d.id, d.sample_id, `${d.sample_code}: scan #${d.id} on ${d.device_code} (${d.n}/${d.expected} channels, device ${d.status})`);
  }
  for (const s of all(`SELECT id, sample_code, sample_condition FROM milk_samples WHERE sample_condition IN ('spilled','curdled','contaminated','leaking','insufficient') AND status NOT IN ('rejected')`)) {
    push('SAMPLE_CONDITION', 'milk_sample', s.id, s.id, `${s.sample_code}: recorded as ${s.sample_condition}`);
  }
  for (const s of all(`SELECT id, sample_code FROM milk_samples s WHERE status NOT IN ('verified','rejected') AND sample_purpose = 'routine'
                        AND ${sampleAgeHoursSql('s')} > ?`, localNow(), th.verification_pending_hours)) {
    push('PENDING_VERIFICATION', 'milk_sample', s.id, s.id, `${s.sample_code}: not verified after ${th.verification_pending_hours} hours`);
  }
  return issues;
}

/** Persist rule results as flags; clear automated flags whose cause is gone. */
export function syncFlags() {
  const issues = evaluateRules();
  return tx(() => {
    const open = all(`SELECT id, rule_code, entity_type, entity_id, raised_by FROM data_flags WHERE status = 'open'`);
    const k = (x) => `${x.rule_code}|${x.entity_type}|${x.entity_id}`;
    const current = new Set(issues.map(k));
    const existing = new Set(open.map(k));
    // a human decision (dismissed, or resolved with a note by a user) is not re-raised
    const decided = new Set(all(`SELECT rule_code, entity_type, entity_id FROM data_flags WHERE status = 'dismissed' OR (status = 'resolved' AND resolved_by IS NOT NULL)`).map(k));
    let added = 0; let cleared = 0;
    for (const i of issues) {
      if (existing.has(k(i)) || decided.has(k(i))) continue;
      insert('data_flags', i);
      added++;
    }
    for (const f of open.filter((x) => x.raised_by === null)) {
      const key = k(f); const id = f.id;
      if (!current.has(key)) {
        run(`UPDATE data_flags SET status = 'resolved', resolved_at = strftime('%Y-%m-%dT%H:%M:%fZ','now'), resolution_note = 'Automatically cleared: condition no longer present' WHERE id = ?`, id);
        cleared++;
      }
    }
    return { issues: issues.length, added, cleared };
  });
}

export function qcSummary(scopeSql = { sql: '1=1', params: [] }) {
  const rows = all(`SELECT df.rule_code, df.severity, COUNT(*) AS n FROM data_flags df LEFT JOIN milk_samples s ON s.id = df.sample_id
                    WHERE df.status = 'open' AND (df.sample_id IS NULL OR ${scopeSql.sql}) GROUP BY df.rule_code, df.severity`, ...scopeSql.params);
  return Object.entries(RULES).map(([code, r]) => ({ rule_code: code, label: r.label, severity: r.severity, open: rows.filter((x) => x.rule_code === code).reduce((a, b) => a + b.n, 0) }))
    .concat(rows.filter((x) => !RULES[x.rule_code]).map((x) => ({ rule_code: x.rule_code, label: x.rule_code === 'MANUAL' ? 'Flagged by a user' : x.rule_code, severity: x.severity, open: x.n })));
}

export const lastRun = { at: null, result: null };
export function runQc() {
  lastRun.result = syncFlags();
  lastRun.at = new Date().toISOString();
  return lastRun;
}

export function openFlagCount() {
  return get(`SELECT COUNT(*) AS n FROM data_flags WHERE status = 'open'`).n;
}

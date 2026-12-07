// In-app notifications generated from schedules, pending work and data-quality results.
// Each notification has a dedupe_key so re-running the generator never duplicates it.
import { all, get, run, insert, getSetting, tx } from './db.js';
import { todayLocal, addDays, sampleAgeHoursSql, localNow } from './http.js';
import { expectedCollections } from './schedule.js';

function upsert(n) {
  const ex = get('SELECT id, resolved_at FROM notifications WHERE dedupe_key = ?', n.dedupe_key);
  if (ex) {
    if (ex.resolved_at) run('UPDATE notifications SET resolved_at = NULL, message = ?, title = ? WHERE id = ?', n.message, n.title, ex.id);
    else run('UPDATE notifications SET message = ?, title = ? WHERE id = ?', n.message, n.title, ex.id);
    return ex.id;
  }
  return insert('notifications', n);
}

function forRoles(type, base) {
  const cfg = getSetting('notifications')[type];
  if (!cfg?.enabled) return [];
  return cfg.roles.map((role) => ({ ...base, type, role_code: role, dedupe_key: `${base.dedupe_key}|${role}` }));
}

export function generateNotifications() {
  const th = getSetting('thresholds');
  const today = todayLocal();
  const live = new Set();
  const emit = (list) => list.forEach((n) => { upsert(n); live.add(n.dedupe_key); });

  return tx(() => {
    // 1. missed scheduled collections (today + yesterday), grouped by location/date/session
    const missed = expectedCollections(null, addDays(today, -1), today).filter((x) => x.status === 'missed' || x.status === 'pending');
    const groups = new Map();
    for (const m of missed) {
      const k = `${m.location_id}|${m.date}|${m.session}|${m.status}`;
      if (!groups.has(k)) groups.set(k, { ...m, n: 0 });
      groups.get(k).n++;
    }
    for (const g of groups.values()) {
      const isMissed = g.status === 'missed';
      emit(forRoles('missing_collection', {
        severity: isMissed ? 'warning' : 'info',
        title: isMissed ? `Missing ${g.session} collection — ${g.location_code}` : `Pending ${g.session} collection — ${g.location_code}`,
        message: `${g.n} scheduled ${g.session} collection(s) at ${g.village_name} on ${g.date} ${isMissed ? 'were not recorded' : 'are still pending'}.`,
        location_id: g.location_id, link: `#/schedule?date=${g.date}`, dedupe_key: `missing_collection|${g.location_id}|${g.date}|${g.session}|${g.status}`,
      }));
      if (g.collector_id && getSetting('notifications').missing_collection?.enabled) {
        const key = `missing_collection_user|${g.collector_id}|${g.location_id}|${g.date}|${g.session}|${g.status}`;
        upsert({ type: 'missing_collection', severity: isMissed ? 'warning' : 'info', user_id: g.collector_id, location_id: g.location_id,
          title: `${isMissed ? 'Missed' : 'Pending'}: ${g.session} collection at ${g.village_name}`, message: `${g.n} scheduled sample(s) on ${g.date}.`, link: '#/collect', dedupe_key: key });
        live.add(key);
      }
    }

    // 2-3. pending analyser readings / B469 scans per location
    for (const p of all(`SELECT s.location_id, l.location_code, COUNT(*) AS n FROM milk_samples s JOIN locations l ON l.id = s.location_id
                         WHERE s.status NOT IN ('rejected') AND s.sample_purpose = 'routine' AND ${sampleAgeHoursSql('s')} > ?
                         AND NOT EXISTS (SELECT 1 FROM milk_measurements m WHERE m.sample_id = s.id AND m.source IN ('prompt_analyser','manual','other_instrument'))
                         GROUP BY s.location_id`, localNow(), th.analyser_pending_hours)) {
      emit(forRoles('pending_analyser', { severity: 'warning', title: `Analyser readings pending — ${p.location_code}`,
        message: `${p.n} sample(s) have no analyser readings after ${th.analyser_pending_hours} hours.`, location_id: p.location_id,
        link: `#/testing?pending=analyser&location_id=${p.location_id}`, dedupe_key: `pending_analyser|${p.location_id}` }));
    }
    const b = get(`SELECT COUNT(*) AS n FROM milk_samples s WHERE s.status NOT IN ('rejected') AND s.sample_purpose = 'routine'
                   AND ${sampleAgeHoursSql('s')} > ?
                   AND NOT EXISTS (SELECT 1 FROM b469_scans sc WHERE sc.sample_id = s.id AND sc.status = 'completed' AND sc.is_simulated = 0)`, localNow(), th.b469_pending_hours).n;
    if (b) emit(forRoles('pending_b469', { severity: 'info', title: 'B469 scans pending', message: `${b} sample(s) older than ${th.b469_pending_hours} h have no B469 scan.`, link: '#/b469?pending=b469', dedupe_key: 'pending_b469' }));

    // 4. lab reports overdue, per laboratory (also sent to that lab's operators)
    for (const l of all(`SELECT ld.laboratory_id, lb.name, COUNT(*) AS n FROM lab_dispatches ld JOIN laboratories lb ON lb.id = ld.laboratory_id
                         WHERE ld.status IN ('dispatched','received') AND julianday('now') - julianday(ld.dispatched_at) > ? GROUP BY ld.laboratory_id`, th.lab_report_overdue_days)) {
      const base = { severity: 'warning', title: `Laboratory reports overdue — ${l.name}`, message: `${l.n} dispatched sample(s) have no report after ${th.lab_report_overdue_days} days.`, link: '#/lab' };
      emit(forRoles('lab_report_missing', { ...base, dedupe_key: `lab_report_missing|${l.laboratory_id}` }));
      if (getSetting('notifications').lab_report_missing?.enabled) {
        for (const u of all(`SELECT user_id FROM user_assignments WHERE scope_type = 'laboratory' AND scope_id = ?`, l.laboratory_id)) {
          const key = `lab_report_missing_user|${l.laboratory_id}|${u.user_id}`;
          upsert({ ...base, type: 'lab_report_missing', user_id: u.user_id, dedupe_key: key }); live.add(key);
        }
      }
    }

    // 5. invalid data
    const inv = get(`SELECT COUNT(*) AS n FROM data_flags WHERE status = 'open' AND severity = 'error'`).n;
    if (inv) emit(forRoles('invalid_data', { severity: 'error', title: 'Data-quality errors need attention', message: `${inv} open data-quality error(s).`, link: '#/quality', dedupe_key: 'invalid_data' }));

    // 6. pending verification
    const pv = get(`SELECT COUNT(*) AS n FROM milk_samples s WHERE status NOT IN ('verified','rejected') AND sample_purpose = 'routine'
                    AND ${sampleAgeHoursSql('s')} > ?`, localNow(), th.verification_pending_hours).n;
    if (pv) emit(forRoles('pending_verification', { severity: 'info', title: 'Samples awaiting verification', message: `${pv} sample(s) not verified after ${th.verification_pending_hours} hours.`, link: '#/samples?pending=verification', dedupe_key: 'pending_verification' }));

    // 7. offline sync failures in the last 24 h
    for (const s of all(`SELECT user_id, COUNT(*) AS n FROM synchronization_logs WHERE status = 'error' AND received_at > datetime('now','-1 day') GROUP BY user_id`)) {
      const u = get('SELECT full_name FROM users WHERE id = ?', s.user_id);
      emit(forRoles('sync_failure', { severity: 'error', title: 'Offline synchronisation failures', message: `${s.n} record(s) from ${u?.full_name || 'a device'} failed to synchronise in the last 24 h.`, link: '#/admin/sync', dedupe_key: `sync_failure|${s.user_id}` }));
      const key = `sync_failure_user|${s.user_id}`;
      upsert({ type: 'sync_failure', severity: 'error', user_id: s.user_id, title: 'Some offline records failed to synchronise', message: `${s.n} record(s) need attention — open the Sync page to retry.`, link: '#/sync', dedupe_key: key });
      live.add(key);
    }

    // resolve generated notifications that no longer apply
    const auto = all(`SELECT id, dedupe_key FROM notifications WHERE resolved_at IS NULL AND dedupe_key IS NOT NULL`);
    let resolved = 0;
    for (const n of auto) {
      if (!live.has(n.dedupe_key)) { run(`UPDATE notifications SET resolved_at = strftime('%Y-%m-%dT%H:%M:%fZ','now') WHERE id = ?`, n.id); resolved++; }
    }
    return { active: live.size, resolved };
  });
}

export function notificationsFor(user, { includeRead = true, limit = 100 } = {}) {
  const locs = user.locationIds;
  const locSql = locs === null ? '1=1' : locs.length ? `(n.location_id IS NULL OR n.location_id IN (${locs.map(() => '?').join(',')}))` : 'n.location_id IS NULL';
  const rows = all(`SELECT n.*, nr.read_at FROM notifications n LEFT JOIN notification_reads nr ON nr.notification_id = n.id AND nr.user_id = ?
                    WHERE n.resolved_at IS NULL AND (n.user_id = ? OR (n.user_id IS NULL AND n.role_code = ? AND ${locSql}))
                    ${includeRead ? '' : 'AND nr.read_at IS NULL'}
                    ORDER BY (nr.read_at IS NULL) DESC, CASE n.severity WHEN 'error' THEN 0 WHEN 'warning' THEN 1 ELSE 2 END, n.created_at DESC LIMIT ?`,
  user.id, user.id, user.role, ...(locs || []), limit);
  return rows;
}

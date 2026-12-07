// Users, assignments, settings, audit log, backups, QC, notifications and offline sync.
import { Router } from 'express';
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { get, all, insert, update, run, tx, nextSeq, getSetting, getDb } from '../lib/db.js';
import { ah, HttpError, validate, paging, Where, nowIso } from '../lib/http.js';
import { requirePerm, hashPassword, validatePasswordStrength, revokeAllSessions, can, sampleScopeSql } from '../lib/auth.js';
import { audit } from '../lib/audit.js';
import { ROLES, DEFAULT_SETTINGS } from '../lib/reference-data.js';
import { runQc, qcSummary, lastRun, RULES } from '../lib/qc.js';
import { generateNotifications, notificationsFor } from '../lib/notify.js';
import { createSample, createMeasurement } from '../lib/samples-service.js';
import { sendTable } from '../lib/tabular.js';
import { config } from '../config.js';

const r = Router();

// ------------------------------------------------------------------ users
const SCOPED_TEAM_ROLES = ['AHC_VET', 'COLLECTOR', 'DCS_OPERATOR'];
const userSpec = {
  username: { type: 'string', required: true, max_len: 40, pattern: /^[a-zA-Z0-9._-]{3,40}$/, pattern_msg: '3–40 letters, digits, . _ -' },
  full_name: { type: 'string', required: true, max_len: 120 },
  phone: { type: 'string', max_len: 20 }, email: { type: 'string', max_len: 120 },
  role_code: { type: 'enum', values: ROLES.map((x) => x.code), required: true },
  language: { type: 'enum', values: ['en', 'gu'], default: 'en' },
  is_active: { type: 'bool', default: 1 },
};
const assertCanManage = (req, role) => {
  if (can(req.user, 'users.manage')) return;
  if (!SCOPED_TEAM_ROLES.includes(role)) throw new HttpError(403, 'Banas administrators can manage AHC, collector and DCS operator accounts only');
};

r.get('/users', requirePerm('users.manage_team'), ah((req, res) => {
  const w = new Where().search(['u.username', 'u.full_name', 'u.user_code', 'u.phone'], req.query.q).eq('u.role_code', req.query.role).eq('u.is_active', req.query.is_active);
  if (!can(req.user, 'users.manage')) w.add(`u.role_code IN (${SCOPED_TEAM_ROLES.map(() => '?').join(',')})`, ...SCOPED_TEAM_ROLES);
  const rows = all(`SELECT u.id, u.user_code, u.username, u.full_name, u.phone, u.email, u.role_code, rl.name AS role_name, u.is_active, u.language,
                           u.last_login_at, u.must_change_password, u.created_at, u.locked_until,
                           (SELECT GROUP_CONCAT(ua.scope_type || ':' || ua.scope_id) FROM user_assignments ua WHERE ua.user_id = u.id) AS assignments
                    FROM users u JOIN roles rl ON rl.code = u.role_code ${w.sql} ORDER BY u.is_active DESC, u.full_name`, ...w.params);
  res.json({ rows, roles: ROLES });
}));

r.post('/users', requirePerm('users.manage_team'), ah((req, res) => {
  const v = validate(req.body, userSpec);
  assertCanManage(req, v.role_code);
  const pw = req.body.password;
  const err = validatePasswordStrength(pw);
  if (err) throw new HttpError(422, err, { password: err });
  if (get('SELECT 1 AS x FROM users WHERE username = ?', v.username)) throw new HttpError(409, 'Username already taken', { username: 'Taken' });
  const id = tx(() => {
    const uid = insert('users', { ...v, user_code: `U${nextSeq('U')}`, password_hash: hashPassword(pw), must_change_password: 1, created_by: req.user.id });
    audit(req, 'create', 'users', uid, { code: v.username, after: { ...v } });
    return uid;
  });
  res.status(201).json(get('SELECT id, user_code, username, full_name, role_code, is_active FROM users WHERE id = ?', id));
}));

r.patch('/users/:id', requirePerm('users.manage_team'), ah((req, res) => {
  const before = get('SELECT * FROM users WHERE id = ?', req.params.id);
  if (!before) throw new HttpError(404, 'User not found');
  assertCanManage(req, before.role_code);
  const body = { ...req.body }; delete body.username;
  const { username: _u, ...spec } = userSpec;
  const v = validate(body, spec, { partial: true });
  if (v.role_code) assertCanManage(req, v.role_code);
  if (before.id === req.user.id && (v.is_active === 0 || (v.role_code && v.role_code !== before.role_code))) throw new HttpError(409, 'You cannot deactivate or change the role of your own account');
  tx(() => {
    update('users', before.id, { ...v, updated_at: nowIso() });
    if (v.is_active === 0) revokeAllSessions(before.id);
    const after = get('SELECT * FROM users WHERE id = ?', before.id);
    audit(req, 'update', 'users', before.id, { code: before.username, before, after });
  });
  res.json(get('SELECT id, user_code, username, full_name, role_code, is_active FROM users WHERE id = ?', before.id));
}));

r.post('/users/:id/reset-password', requirePerm('users.manage_team'), ah((req, res) => {
  const u = get('SELECT * FROM users WHERE id = ?', req.params.id);
  if (!u) throw new HttpError(404, 'User not found');
  assertCanManage(req, u.role_code);
  const pw = req.body?.password;
  const err = validatePasswordStrength(pw);
  if (err) throw new HttpError(422, err, { password: err });
  run('UPDATE users SET password_hash = ?, must_change_password = 1, failed_logins = 0, locked_until = NULL, updated_at = ? WHERE id = ?', hashPassword(pw), nowIso(), u.id);
  revokeAllSessions(u.id);
  audit(req, 'reset_password', 'users', u.id, { code: u.username });
  res.json({ ok: true });
}));

r.put('/users/:id/assignments', requirePerm('users.manage_team'), ah((req, res) => {
  const u = get('SELECT * FROM users WHERE id = ?', req.params.id);
  if (!u) throw new HttpError(404, 'User not found');
  assertCanManage(req, u.role_code);
  const list = Array.isArray(req.body?.assignments) ? req.body.assignments : [];
  for (const a of list) {
    if (!['location', 'dcs', 'laboratory'].includes(a.scope_type)) throw new HttpError(422, 'Invalid assignment type');
    const table = { location: 'locations', dcs: 'dcs_centres', laboratory: 'laboratories' }[a.scope_type];
    if (!get(`SELECT 1 AS x FROM ${table} WHERE id = ?`, a.scope_id)) throw new HttpError(422, `Unknown ${a.scope_type} ${a.scope_id}`);
    if (!can(req.user, 'users.manage') && a.scope_type === 'location' && !req.user.locationIds.includes(Number(a.scope_id))) throw new HttpError(403, 'You can only assign your own locations');
    if (!can(req.user, 'users.manage') && a.scope_type !== 'location') throw new HttpError(403, 'Only Super Admin assigns DCS or laboratory scopes');
  }
  const before = all('SELECT scope_type, scope_id FROM user_assignments WHERE user_id = ?', u.id);
  tx(() => {
    run('DELETE FROM user_assignments WHERE user_id = ?', u.id);
    for (const a of list) insert('user_assignments', { user_id: u.id, scope_type: a.scope_type, scope_id: Number(a.scope_id), created_by: req.user.id });
    audit(req, 'assign', 'users', u.id, { code: u.username, before: { assignments: JSON.stringify(before) }, after: { assignments: JSON.stringify(list) } });
  });
  res.json(all('SELECT scope_type, scope_id FROM user_assignments WHERE user_id = ?', u.id));
}));

// ------------------------------------------------------------------ settings
r.get('/settings', requirePerm('settings.manage', 'notifications.manage'), ah((req, res) => {
  const out = {};
  for (const k of Object.keys(DEFAULT_SETTINGS)) out[k] = getSetting(k);
  res.json({ settings: out, environment: config.APP_ENV, db_file: path.basename(config.DB_FILE) });
}));
r.put('/settings/:key', requirePerm('settings.manage'), ah((req, res) => {
  const key = req.params.key;
  if (!(key in DEFAULT_SETTINGS)) throw new HttpError(404, 'Unknown setting');
  const value = req.body?.value;
  if (value === undefined || typeof value !== 'object') throw new HttpError(422, 'value must be an object');
  if (key === 'thresholds') for (const [k, v] of Object.entries(value)) if (!(Number(v) > 0)) throw new HttpError(422, `${k} must be a positive number`);
  if (key === 'b469_ble') {
    const uuid = /^$|^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$|^0x[0-9a-f]{4}$/i;
    for (const f of ['service_uuid', 'spectral_characteristic_uuid', 'control_characteristic_uuid']) if (value[f] && !uuid.test(value[f])) throw new HttpError(422, `${f} must be a 128-bit UUID or 0xNNNN`);
  }
  const before = getSetting(key);
  run(`INSERT INTO settings(key,value_json,updated_by,updated_at) VALUES (?,?,?,?) ON CONFLICT(key) DO UPDATE SET value_json = excluded.value_json, updated_by = excluded.updated_by, updated_at = excluded.updated_at`,
    key, JSON.stringify(value), req.user.id, nowIso());
  audit(req, 'update', 'settings', null, { code: key, before: { value: JSON.stringify(before) }, after: { value: JSON.stringify(value) } });
  res.json(getSetting(key));
}));

// ------------------------------------------------------------------ audit log
r.get('/audit', requirePerm('audit.read'), ah(async (req, res) => {
  const q = req.query;
  const w = new Where().eq('a.entity_type', q.entity_type).eq('a.action', q.action).eq('a.user_id', q.user_id).eq('a.entity_id', q.entity_id).search(['a.entity_code', 'a.details', 'a.changes_json'], q.q);
  if (q.date_from) w.add('a.at >= ?', q.date_from);
  if (q.date_to) w.add('a.at < ?', q.date_to + 'T23:59:59.999Z');
  const base = `FROM audit_logs a LEFT JOIN users u ON u.id = a.user_id ${w.sql}`;
  if (q.format) {
    const rows = all(`SELECT a.id, a.at, u.username, a.action, a.entity_type, a.entity_id, a.entity_code, a.changes_json, a.details, a.ip ${base} ORDER BY a.id DESC LIMIT 100000`, ...w.params);
    return sendTable(res, q.format, { filename: 'audit_log', title: 'Audit log', columns: Object.keys(rows[0] || { id: 1 }).map((k) => ({ key: k, label: k })), rows });
  }
  const { limit, offset, page, pageSize } = paging(q);
  res.json({ total: get(`SELECT COUNT(*) AS n ${base}`, ...w.params).n, page, page_size: pageSize,
    rows: all(`SELECT a.*, u.full_name AS user_name, u.username ${base} ORDER BY a.id DESC LIMIT ? OFFSET ?`, ...w.params, limit, offset) });
}));

// ------------------------------------------------------------------ backups
export function backupNow() {
  fs.mkdirSync(config.BACKUP_DIR, { recursive: true });
  const file = path.join(config.BACKUP_DIR, `milk-platform-${config.APP_ENV}-${new Date().toISOString().replace(/[:.]/g, '-')}.db`);
  getDb().exec(`VACUUM INTO '${file.replace(/'/g, "''")}'`);
  return { file: path.basename(file), size: fs.statSync(file).size };
}
r.post('/backup', requirePerm('backup.run'), ah((req, res) => {
  const out = backupNow();
  audit(req, 'backup', 'database', null, { details: out });
  res.json(out);
}));
r.get('/backups', requirePerm('backup.run'), ah((req, res) => {
  const list = fs.existsSync(config.BACKUP_DIR) ? fs.readdirSync(config.BACKUP_DIR).filter((f) => f.endsWith('.db')).map((f) => ({ file: f, size: fs.statSync(path.join(config.BACKUP_DIR, f)).size, at: fs.statSync(path.join(config.BACKUP_DIR, f)).mtime })) : [];
  res.json(list.sort((a, b) => b.at - a.at));
}));

// ------------------------------------------------------------------ data quality
r.get('/qc/summary', requirePerm('qc.read'), ah((req, res) => {
  res.json({ rules: qcSummary(sampleScopeSql(req.user, 's')), last_run: lastRun.at, last_result: lastRun.result });
}));
r.post('/qc/run', requirePerm('qc.read'), ah((req, res) => {
  const out = runQc();
  generateNotifications();
  res.json(out);
}));
r.get('/qc/flags', requirePerm('qc.read'), ah(async (req, res) => {
  const q = req.query;
  const w = new Where().scope({ sql: `(df.sample_id IS NULL OR ${sampleScopeSql(req.user, 's').sql})`, params: sampleScopeSql(req.user, 's').params });
  w.eq('df.status', q.status || 'open').eq('df.rule_code', q.rule_code).eq('df.severity', q.severity).search(['df.message', 's.sample_code'], q.q);
  const base = `FROM data_flags df LEFT JOIN milk_samples s ON s.id = df.sample_id LEFT JOIN users u ON u.id = df.raised_by LEFT JOIN users ru ON ru.id = df.resolved_by ${w.sql}`;
  if (q.format) {
    const rows = all(`SELECT df.id, df.rule_code, df.severity, df.status, s.sample_code, df.message, df.raised_at, u.full_name AS raised_by, df.resolved_at, ru.full_name AS resolved_by, df.resolution_note ${base} ORDER BY df.id DESC`, ...w.params);
    return sendTable(res, q.format, { filename: 'data_quality_flags', title: 'Data-quality flags', columns: Object.keys(rows[0] || { id: 1 }).map((k) => ({ key: k, label: k })), rows });
  }
  const { limit, offset, page, pageSize } = paging(q);
  res.json({ total: get(`SELECT COUNT(*) AS n ${base}`, ...w.params).n, page, page_size: pageSize, rules: RULES,
    rows: all(`SELECT df.*, s.sample_code, u.full_name AS raised_by_name, ru.full_name AS resolved_by_name ${base}
               ORDER BY CASE df.severity WHEN 'error' THEN 0 WHEN 'warning' THEN 1 ELSE 2 END, df.id DESC LIMIT ? OFFSET ?`, ...w.params, limit, offset) });
}));
r.post('/qc/flags/:id/resolve', requirePerm('qc.resolve'), ah((req, res) => {
  const v = validate(req.body, { status: { type: 'enum', values: ['resolved', 'dismissed'], required: true }, note: { type: 'string', required: true, max_len: 1000 } });
  const f = get('SELECT * FROM data_flags WHERE id = ?', req.params.id);
  if (!f) throw new HttpError(404, 'Flag not found');
  if (f.status !== 'open') throw new HttpError(409, 'Flag already closed');
  run('UPDATE data_flags SET status = ?, resolved_by = ?, resolved_at = ?, resolution_note = ? WHERE id = ?', v.status, req.user.id, nowIso(), v.note, f.id);
  audit(req, 'resolve_flag', f.entity_type, f.entity_id, { before: { status: 'open' }, after: { status: v.status }, details: { flag: f.id, rule: f.rule_code, note: v.note } });
  res.json(get('SELECT * FROM data_flags WHERE id = ?', f.id));
}));

// ------------------------------------------------------------------ notifications
r.get('/notifications', ah((req, res) => {
  const rows = notificationsFor(req.user, { includeRead: req.query.unread !== 'true' });
  res.json({ rows, unread: rows.filter((x) => !x.read_at).length });
}));
r.post('/notifications/:id/read', ah((req, res) => {
  run('INSERT OR IGNORE INTO notification_reads(notification_id,user_id) VALUES (?,?)', req.params.id, req.user.id);
  res.json({ ok: true });
}));
r.post('/notifications/read-all', ah((req, res) => {
  for (const n of notificationsFor(req.user, { includeRead: false, limit: 1000 })) run('INSERT OR IGNORE INTO notification_reads(notification_id,user_id) VALUES (?,?)', n.id, req.user.id);
  res.json({ ok: true });
}));
r.post('/notifications/generate', requirePerm('notifications.manage'), ah((req, res) => res.json(generateNotifications())));

// ------------------------------------------------------------------ offline synchronisation
/**
 * Body: { batch_uuid, device_label, items: [{ client_uuid, type: 'sample'|'measurements', created_at, payload }] }
 * Samples are applied before measurements; a measurement may reference its sample by sample_client_uuid.
 * Every item is logged verbatim. Re-sending an item is harmless (idempotent on client_uuid).
 */
r.post('/sync', ah((req, res) => {
  const { batch_uuid = crypto.randomUUID(), device_label = null, items = [] } = req.body || {};
  if (!Array.isArray(items) || items.length > 1000) throw new HttpError(422, 'items must be an array of at most 1000 records');
  const order = { sample: 0, measurements: 1 };
  const results = [];
  for (const it of [...items].sort((a, b) => (order[a.type] ?? 9) - (order[b.type] ?? 9))) {
    const log = { batch_uuid, client_uuid: String(it.client_uuid || ''), device_label, user_id: req.user.id, entity_type: it.type, payload_json: JSON.stringify(it.payload ?? null).slice(0, 100000), client_created_at: it.created_at || null };
    try {
      if (!it.client_uuid) throw new HttpError(422, 'client_uuid missing');
      const out = tx(() => {
        if (it.type === 'sample') {
          if (!can(req.user, 'samples.create')) throw new HttpError(403, 'Not allowed to create samples');
          const before = get('SELECT id FROM milk_samples WHERE client_uuid = ?', it.client_uuid);
          const o = createSample(req, { ...it.payload, client_uuid: it.client_uuid, confirm_duplicate: true }, { channel: 'offline_sync' });
          return { status: before ? 'duplicate' : o.conflict ? 'conflict_resolved' : 'applied', entity_id: o.sample.id, sample_code: o.sample.sample_code,
            message: o.conflict ? `Sample ID ${o.conflict} was taken; assigned ${o.sample.sample_code}` : o.dupConfirmed ? 'Saved; another sample exists for the same source and session (flagged for review)' : undefined };
        }
        if (it.type === 'measurements') {
          if (!can(req.user, 'measurements.create')) throw new HttpError(403, 'Not allowed to record measurements');
          const p = it.payload || {};
          const s = p.sample_client_uuid ? get('SELECT * FROM milk_samples WHERE client_uuid = ?', p.sample_client_uuid) : get('SELECT * FROM milk_samples WHERE id = ? OR sample_code = ?', p.sample_id || -1, p.sample_code || '');
          if (!s) throw new HttpError(422, 'Sample for these readings was not found (sync the sample first)');
          let created = 0; let dup = 0; let flagged = 0;
          (p.readings || []).forEach((rd, i) => {
            const o = createMeasurement(req, s, { ...rd, client_uuid: `${it.client_uuid}:${i}`, source: p.source, instrument_id: p.instrument_id, test_datetime: p.test_datetime, method: p.method, confirm_out_of_range: true }, { channel: 'offline_sync' });
            if (o.idempotent) dup++; else created++;
            if (o.flagged) flagged++;
          });
          return { status: created ? 'applied' : 'duplicate', entity_id: s.id, sample_code: s.sample_code, message: flagged ? `${flagged} reading(s) outside plausible range were saved and flagged for review` : undefined };
        }
        throw new HttpError(422, `Unknown item type ${it.type}`);
      });
      insert('synchronization_logs', { ...log, status: out.status, entity_id: out.entity_id, message: out.message || null });
      results.push({ client_uuid: it.client_uuid, ...out });
    } catch (e) {
      const msg = e instanceof HttpError ? `${e.message}${e.details ? ' — ' + Object.entries(e.details).filter(([k]) => k !== 'code').map(([k, v]) => `${k}: ${v}`).join('; ') : ''}` : 'Server error';
      if (!(e instanceof HttpError)) console.error('sync error', e);
      insert('synchronization_logs', { ...log, status: 'error', message: msg });
      results.push({ client_uuid: it.client_uuid, status: 'error', message: msg });
    }
  }
  res.json({ batch_uuid, results });
}));

r.get('/sync/logs', ah((req, res) => {
  const mine = !can(req.user, 'users.manage') || req.query.mine === 'true';
  const w = new Where().eq('sl.status', req.query.status);
  if (mine) w.add('sl.user_id = ?', req.user.id);
  const { limit, offset, page, pageSize } = paging(req.query);
  const base = `FROM synchronization_logs sl LEFT JOIN users u ON u.id = sl.user_id ${w.sql}`;
  res.json({ total: get(`SELECT COUNT(*) AS n ${base}`, ...w.params).n, page, page_size: pageSize,
    rows: all(`SELECT sl.id, sl.batch_uuid, sl.client_uuid, sl.device_label, sl.entity_type, sl.status, sl.message, sl.entity_id, sl.client_created_at, sl.received_at, u.full_name AS user_name ${base} ORDER BY sl.id DESC LIMIT ? OFFSET ?`, ...w.params, limit, offset) });
}));

export default r;

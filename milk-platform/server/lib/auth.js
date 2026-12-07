import crypto from 'node:crypto';
import { config } from '../config.js';
import { get, all, run } from './db.js';
import { PERMISSIONS, permissionsFor } from './reference-data.js';
import { HttpError } from './http.js';

// ---- password hashing (scrypt, per-user salt) --------------------------
const SCRYPT = { N: 16384, r: 8, p: 1, keylen: 64 };

export function hashPassword(password) {
  const salt = crypto.randomBytes(16);
  const hash = crypto.scryptSync(password, salt, SCRYPT.keylen, { N: SCRYPT.N, r: SCRYPT.r, p: SCRYPT.p });
  return `scrypt$${SCRYPT.N}$${SCRYPT.r}$${SCRYPT.p}$${salt.toString('base64')}$${hash.toString('base64')}`;
}

export function verifyPassword(password, stored) {
  try {
    const [algo, N, r, p, saltB64, hashB64] = stored.split('$');
    if (algo !== 'scrypt') return false;
    const expected = Buffer.from(hashB64, 'base64');
    const actual = crypto.scryptSync(password, Buffer.from(saltB64, 'base64'), expected.length, { N: +N, r: +r, p: +p });
    return crypto.timingSafeEqual(expected, actual);
  } catch {
    return false;
  }
}

export function validatePasswordStrength(pw) {
  if (typeof pw !== 'string' || pw.length < 10) return 'Password must be at least 10 characters';
  if (!/[A-Za-z]/.test(pw) || !/[0-9]/.test(pw)) return 'Password must contain letters and numbers';
  return null;
}

// ---- sessions ------------------------------------------------------------
const sha256 = (s) => crypto.createHash('sha256').update(s).digest('hex');
export const COOKIE = 'mdp_session';

export function createSession(userId, req) {
  const token = crypto.randomBytes(32).toString('base64url');
  const expires = new Date(Date.now() + config.SESSION_TTL_HOURS * 3600e3).toISOString();
  run('INSERT INTO sessions(token_hash,user_id,expires_at,ip,user_agent) VALUES (?,?,?,?,?)',
    sha256(token), userId, expires, req.ip || null, String(req.headers['user-agent'] || '').slice(0, 200));
  return { token, expires };
}

export function revokeSession(token) {
  if (token) run("UPDATE sessions SET revoked_at = strftime('%Y-%m-%dT%H:%M:%fZ','now') WHERE token_hash = ?", sha256(token));
}

export function revokeAllSessions(userId) {
  run("UPDATE sessions SET revoked_at = strftime('%Y-%m-%dT%H:%M:%fZ','now') WHERE user_id = ? AND revoked_at IS NULL", userId);
}

function readToken(req) {
  const auth = req.headers.authorization;
  if (auth && auth.startsWith('Bearer ')) return auth.slice(7).trim();
  const cookie = req.headers.cookie || '';
  const m = cookie.split(';').map((c) => c.trim()).find((c) => c.startsWith(COOKIE + '='));
  return m ? decodeURIComponent(m.slice(COOKIE.length + 1)) : null;
}

export function setSessionCookie(res, token, expires) {
  const parts = [`${COOKIE}=${encodeURIComponent(token)}`, 'Path=/', 'HttpOnly', 'SameSite=Strict', `Expires=${new Date(expires).toUTCString()}`];
  if (config.COOKIE_SECURE) parts.push('Secure');
  res.setHeader('Set-Cookie', parts.join('; '));
}
export function clearSessionCookie(res) {
  res.setHeader('Set-Cookie', `${COOKIE}=; Path=/; HttpOnly; SameSite=Strict; Max-Age=0${config.COOKIE_SECURE ? '; Secure' : ''}`);
}

/** Express middleware: attaches req.user (or 401). */
export function authenticate(req, _res, next) {
  const token = readToken(req);
  if (!token) return next(new HttpError(401, 'Not signed in'));
  const s = get(`SELECT s.token_hash, s.expires_at, s.revoked_at, u.* FROM sessions s JOIN users u ON u.id = s.user_id
                 WHERE s.token_hash = ?`, sha256(token));
  if (!s || s.revoked_at || s.expires_at < new Date().toISOString() || !s.is_active) {
    return next(new HttpError(401, 'Session expired — please sign in again'));
  }
  // sliding expiry
  const newExpiry = new Date(Date.now() + config.SESSION_TTL_HOURS * 3600e3).toISOString();
  run("UPDATE sessions SET last_seen_at = strftime('%Y-%m-%dT%H:%M:%fZ','now'), expires_at = ? WHERE token_hash = ?", newExpiry, s.token_hash);
  req.token = token;
  req.user = buildUserContext(s);
  next();
}

export function buildUserContext(u) {
  const role = get('SELECT * FROM roles WHERE code = ?', u.role_code);
  const assignments = all('SELECT scope_type, scope_id FROM user_assignments WHERE user_id = ?', u.id);
  const ctx = {
    id: u.id,
    user_code: u.user_code,
    username: u.username,
    full_name: u.full_name,
    role: u.role_code,
    role_name: role?.name,
    scope_kind: role?.scope_kind,
    language: u.language,
    must_change_password: !!u.must_change_password,
    permissions: permissionsFor(u.role_code),
    assignments,
  };
  ctx.locationIds = resolveLocationScope(ctx);   // null = all
  ctx.labIds = resolveLabScope(ctx);             // null = all
  return ctx;
}

/** Location ids a user may see; null means unrestricted. */
function resolveLocationScope(ctx) {
  if (ctx.scope_kind === 'all') return null;
  if (ctx.scope_kind === 'laboratory') return null; // lab users are restricted by laboratory instead
  const ids = new Set();
  for (const a of ctx.assignments) {
    if (a.scope_type === 'location') ids.add(a.scope_id);
    if (a.scope_type === 'dcs') all('SELECT id FROM locations WHERE dcs_id = ?', a.scope_id).forEach((r) => ids.add(r.id));
  }
  all('SELECT id FROM locations WHERE assigned_collector_id = ?', ctx.id).forEach((r) => ids.add(r.id));
  return [...ids];
}
function resolveLabScope(ctx) {
  if (ctx.scope_kind !== 'laboratory') return null;
  return ctx.assignments.filter((a) => a.scope_type === 'laboratory').map((a) => a.scope_id);
}

export const can = (user, perm) => {
  if (!PERMISSIONS[perm]) throw new Error(`Unknown permission ${perm}`);
  return PERMISSIONS[perm].includes(user.role);
};

export function requirePerm(...perms) {
  return (req, _res, next) => {
    if (!req.user) return next(new HttpError(401, 'Not signed in'));
    if (!perms.some((p) => can(req.user, p))) return next(new HttpError(403, 'You do not have permission for this action'));
    next();
  };
}

/**
 * SQL fragment restricting rows to the user's locations.
 * @param col column holding a location id, e.g. 's.location_id'
 */
export function locationScopeSql(user, col) {
  if (user.locationIds === null) return { sql: '1=1', params: [] };
  if (!user.locationIds.length) return { sql: '1=0', params: [] };
  return { sql: `${col} IN (${user.locationIds.map(() => '?').join(',')})`, params: user.locationIds };
}

/** Restriction for sample-level data, covering both location- and lab-scoped users. */
export function sampleScopeSql(user, alias = 's') {
  if (user.labIds !== null) {
    if (!user.labIds.length) return { sql: '1=0', params: [] };
    const ph = user.labIds.map(() => '?').join(',');
    return {
      sql: `${alias}.id IN (SELECT sample_id FROM lab_dispatches WHERE laboratory_id IN (${ph})
              UNION SELECT sample_id FROM lab_reports WHERE laboratory_id IN (${ph}))`,
      params: [...user.labIds, ...user.labIds],
    };
  }
  return locationScopeSql(user, `${alias}.location_id`);
}

export function assertLocationAccess(user, locationId) {
  if (user.locationIds === null && user.labIds === null) return;
  if (user.labIds !== null) throw new HttpError(403, 'Laboratory users cannot manage field records');
  if (!user.locationIds.includes(Number(locationId))) throw new HttpError(403, 'This location is not assigned to you');
}

export function assertSampleAccess(user, sample) {
  if (!sample) throw new HttpError(404, 'Sample not found');
  const scope = sampleScopeSql(user, 's');
  const ok = get(`SELECT 1 AS ok FROM milk_samples s WHERE s.id = ? AND ${scope.sql}`, sample.id, ...scope.params);
  if (!ok) throw new HttpError(403, 'This sample is outside your assigned scope');
}

export function assertLabAccess(user, labId) {
  if (user.labIds === null) return;
  if (!user.labIds.includes(Number(labId))) throw new HttpError(403, 'This laboratory is not assigned to you');
}

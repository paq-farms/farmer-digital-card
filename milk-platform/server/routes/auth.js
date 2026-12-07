import { Router } from 'express';
import { get, run } from '../lib/db.js';
import { ah, HttpError, nowIso } from '../lib/http.js';
import {
  authenticate, verifyPassword, hashPassword, validatePasswordStrength, createSession, revokeSession,
  setSessionCookie, clearSessionCookie, buildUserContext, revokeAllSessions,
} from '../lib/auth.js';
import { audit } from '../lib/audit.js';
import { config } from '../config.js';

const r = Router();

// naive in-memory throttle per IP, in addition to per-account lockout
const attempts = new Map();
function throttle(ip) {
  const now = Date.now();
  const rec = attempts.get(ip) || { n: 0, t: now };
  if (now - rec.t > 10 * 60e3) { rec.n = 0; rec.t = now; }
  rec.n++;
  attempts.set(ip, rec);
  if (rec.n > 30) throw new HttpError(429, 'Too many sign-in attempts. Try again in a few minutes.');
}

r.post('/login', ah((req, res) => {
  throttle(req.ip);
  const { username, password } = req.body || {};
  if (!username || !password) throw new HttpError(400, 'Enter username and password');
  const u = get('SELECT * FROM users WHERE username = ?', String(username).trim());
  const fail = () => { throw new HttpError(401, 'Incorrect username or password'); };
  if (!u) { verifyPassword(password, 'scrypt$16384$8$1$AAAAAAAAAAAAAAAAAAAAAA==$AAAA'); fail(); }
  if (!u.is_active) throw new HttpError(403, 'This account has been deactivated');
  if (u.locked_until && u.locked_until > nowIso()) throw new HttpError(423, 'Account temporarily locked after failed attempts. Try again later.');
  if (!verifyPassword(password, u.password_hash)) {
    const fails = u.failed_logins + 1;
    const lock = fails >= config.LOGIN_MAX_FAILS ? new Date(Date.now() + config.LOGIN_LOCK_MINUTES * 60e3).toISOString() : null;
    run('UPDATE users SET failed_logins = ?, locked_until = ? WHERE id = ?', lock ? 0 : fails, lock, u.id);
    audit({ ip: req.ip, user: { id: u.id } }, 'login_failed', 'user', u.id, { code: u.username });
    fail();
  }
  run('UPDATE users SET failed_logins = 0, locked_until = NULL, last_login_at = ? WHERE id = ?', nowIso(), u.id);
  const { token, expires } = createSession(u.id, req);
  setSessionCookie(res, token, expires);
  const user = buildUserContext(u);
  audit({ ip: req.ip, user }, 'login', 'user', u.id, { code: u.username });
  // token also returned for non-browser API clients (Bearer auth)
  res.json({ user, token, expires, environment: config.APP_ENV });
}));

r.post('/logout', authenticate, ah((req, res) => {
  revokeSession(req.token);
  clearSessionCookie(res);
  audit(req, 'logout', 'user', req.user.id);
  res.json({ ok: true });
}));

r.get('/me', authenticate, (req, res) => res.json({ user: req.user, environment: config.APP_ENV }));

r.post('/change-password', authenticate, ah((req, res) => {
  const { current_password, new_password } = req.body || {};
  const u = get('SELECT * FROM users WHERE id = ?', req.user.id);
  if (!verifyPassword(current_password || '', u.password_hash)) throw new HttpError(400, 'Current password is incorrect', { current_password: 'Incorrect' });
  const err = validatePasswordStrength(new_password);
  if (err) throw new HttpError(422, err, { new_password: err });
  run('UPDATE users SET password_hash = ?, must_change_password = 0, updated_at = ? WHERE id = ?', hashPassword(new_password), nowIso(), u.id);
  revokeAllSessions(u.id);
  const { token, expires } = createSession(u.id, req);
  setSessionCookie(res, token, expires);
  audit(req, 'change_password', 'user', u.id);
  res.json({ ok: true });
}));

r.post('/language', authenticate, ah((req, res) => {
  const lang = req.body?.language === 'gu' ? 'gu' : 'en';
  run('UPDATE users SET language = ? WHERE id = ?', lang, req.user.id);
  res.json({ ok: true, language: lang });
}));

export default r;

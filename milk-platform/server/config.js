import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

// APP_ENV separates real project data from demonstration data.
//   production -> data/production/milk-platform.db   (never seeded with demo data)
//   demo       -> data/demo/milk-platform-demo.db    (may be seeded / reset)
//   test       -> a throw-away database supplied by the test runner
const APP_ENV = (process.env.APP_ENV || 'production').toLowerCase();
if (!['production', 'demo', 'test'].includes(APP_ENV)) {
  throw new Error(`APP_ENV must be production, demo or test (got "${APP_ENV}")`);
}

const DATA_DIR = path.resolve(process.env.DATA_DIR || path.join(ROOT, 'data', APP_ENV));
const DB_FILE = process.env.DB_FILE
  ? path.resolve(process.env.DB_FILE)
  : path.join(DATA_DIR, APP_ENV === 'demo' ? 'milk-platform-demo.db' : 'milk-platform.db');

export const config = {
  ROOT,
  APP_ENV,
  IS_DEMO: APP_ENV === 'demo',
  PORT: Number(process.env.PORT || 4600),
  HOST: process.env.HOST || '127.0.0.1',
  DATA_DIR,
  DB_FILE,
  UPLOAD_DIR: path.resolve(process.env.UPLOAD_DIR || path.join(DATA_DIR, 'uploads')),
  BACKUP_DIR: path.resolve(process.env.BACKUP_DIR || path.join(DATA_DIR, 'backups')),
  SESSION_TTL_HOURS: Number(process.env.SESSION_TTL_HOURS || 12),
  // Set COOKIE_SECURE=true when served over HTTPS (always, in production behind TLS).
  COOKIE_SECURE: process.env.COOKIE_SECURE === 'true',
  TRUST_PROXY: process.env.TRUST_PROXY === 'true',
  MAX_UPLOAD_MB: Number(process.env.MAX_UPLOAD_MB || 15),
  LOGIN_MAX_FAILS: 5,
  LOGIN_LOCK_MINUTES: 15,
  TIMEZONE: process.env.APP_TIMEZONE || 'Asia/Kolkata',
};

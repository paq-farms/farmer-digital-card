import fs from 'node:fs';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { config } from '../config.js';
import { ROLES, PARAMETERS, TRIAD_18, DEFAULT_SETTINGS } from './reference-data.js';

let db;

export function openDb(file = config.DB_FILE) {
  if (db) return db;
  if (file !== ':memory:') fs.mkdirSync(path.dirname(file), { recursive: true });
  db = new DatabaseSync(file);
  db.exec('PRAGMA journal_mode = WAL; PRAGMA foreign_keys = ON; PRAGMA busy_timeout = 5000; PRAGMA synchronous = NORMAL;');
  migrate();
  return db;
}

export function getDb() {
  if (!db) throw new Error('Database not opened');
  return db;
}

export function closeDb() {
  if (db) { db.close(); db = undefined; }
}

function migrate() {
  const schema = fs.readFileSync(new URL('../schema.sql', import.meta.url), 'utf8');
  db.exec(schema);
  const applied = db.prepare('SELECT version FROM schema_migrations WHERE version = 1').get();
  if (!applied) {
    tx(() => {
      seedReference();
      db.prepare('INSERT INTO schema_migrations(version) VALUES (1)').run();
    });
  }
}

function seedReference() {
  const r = db.prepare('INSERT OR IGNORE INTO roles(code,name,description,scope_kind) VALUES (?,?,?,?)');
  for (const role of ROLES) r.run(role.code, role.name, role.description, role.scope_kind);

  const p = db.prepare(`INSERT OR IGNORE INTO parameters(code,name,name_gu,unit,min_valid,max_valid,decimals,is_core,display_order)
                        VALUES (?,?,?,?,?,?,?,?,?)`);
  PARAMETERS.forEach((x, i) => p.run(x.code, x.name, x.name_gu, x.unit, x.min, x.max, x.decimals, x.core ? 1 : 0, (i + 1) * 10));

  db.prepare(`INSERT OR IGNORE INTO b469_channel_configs(code,name,sensor,wavelengths_json,value_unit,notes) VALUES (?,?,?,?,?,?)`)
    .run(TRIAD_18.code, TRIAD_18.name, TRIAD_18.sensor, JSON.stringify(TRIAD_18.wavelengths), TRIAD_18.unit, TRIAD_18.notes);

  const s = db.prepare('INSERT OR IGNORE INTO settings(key,value_json) VALUES (?,?)');
  for (const [k, v] of Object.entries(DEFAULT_SETTINGS)) s.run(k, JSON.stringify(v));
}

// ---- small helpers ---------------------------------------------------
const norm = (row) => (row ? { ...row } : row); // node:sqlite returns null-prototype objects

export const all = (sql, ...params) => getDb().prepare(sql).all(...params).map(norm);
export const get = (sql, ...params) => norm(getDb().prepare(sql).get(...params));
export const run = (sql, ...params) => getDb().prepare(sql).run(...params);

let depth = 0;
export function tx(fn) {
  const d = getDb();
  const name = `sp${depth}`;
  d.exec(depth === 0 ? 'BEGIN IMMEDIATE' : `SAVEPOINT ${name}`);
  depth++;
  try {
    const out = fn();
    depth--;
    d.exec(depth === 0 ? 'COMMIT' : `RELEASE ${name}`);
    return out;
  } catch (e) {
    depth--;
    d.exec(depth === 0 ? 'ROLLBACK' : `ROLLBACK TO ${name}; RELEASE ${name}`);
    throw e;
  }
}

/** Insert a row from an object, returning the new id. */
export function insert(table, obj) {
  // null/empty values are omitted so column DEFAULTs apply
  const keys = Object.keys(obj).filter((k) => obj[k] !== undefined && obj[k] !== null && obj[k] !== '');
  const sql = `INSERT INTO ${table} (${keys.join(',')}) VALUES (${keys.map(() => '?').join(',')})`;
  const res = run(sql, ...keys.map((k) => toSql(obj[k])));
  return Number(res.lastInsertRowid);
}

export function update(table, id, obj, idCol = 'id') {
  const keys = Object.keys(obj).filter((k) => obj[k] !== undefined);
  if (!keys.length) return;
  run(`UPDATE ${table} SET ${keys.map((k) => `${k} = ?`).join(', ')} WHERE ${idCol} = ?`, ...keys.map((k) => toSql(obj[k])), id);
}

export function toSql(v) {
  if (v === undefined || v === '') return null;
  if (typeof v === 'boolean') return v ? 1 : 0;
  return v;
}

/** Next value of a named counter (L, F, C, U, sample prefixes...). */
export function nextSeq(name) {
  run('INSERT INTO id_sequences(name,last_value) VALUES (?,0) ON CONFLICT(name) DO NOTHING', name);
  run('UPDATE id_sequences SET last_value = last_value + 1 WHERE name = ?', name);
  return get('SELECT last_value FROM id_sequences WHERE name = ?', name).last_value;
}

/** Make sure a counter is at least `value` (used after imports with explicit codes). */
export function bumpSeq(name, value) {
  run('INSERT INTO id_sequences(name,last_value) VALUES (?,?) ON CONFLICT(name) DO UPDATE SET last_value = MAX(last_value, excluded.last_value)', name, value);
}

export function getSetting(key) {
  const row = get('SELECT value_json FROM settings WHERE key = ?', key);
  return row ? JSON.parse(row.value_json) : DEFAULT_SETTINGS[key];
}

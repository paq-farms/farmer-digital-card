import { config } from '../config.js';

export class HttpError extends Error {
  constructor(status, message, details) {
    super(message);
    this.status = status;
    this.details = details;
  }
}

// ---- time helpers (project runs on IST) ---------------------------------
const dateFmt = new Intl.DateTimeFormat('en-CA', { timeZone: config.TIMEZONE, year: 'numeric', month: '2-digit', day: '2-digit' });
const timeFmt = new Intl.DateTimeFormat('en-GB', { timeZone: config.TIMEZONE, hour: '2-digit', minute: '2-digit', hour12: false });
export const todayLocal = (d = new Date()) => dateFmt.format(d);
export const nowTimeLocal = (d = new Date()) => timeFmt.format(d);
export const nowIso = () => new Date().toISOString();
export function addDays(dateStr, n) {
  const d = new Date(dateStr + 'T00:00:00Z');
  d.setUTCDate(d.getUTCDate() + n);
  return d.toISOString().slice(0, 10);
}

// ---- tiny declarative validator -------------------------------------------
// spec: { field: { type: 'string'|'int'|'number'|'date'|'time'|'datetime'|'enum'|'bool'|'id', required, min, max, max_len, values, pattern } }
const DATE_RE = /^\d{4}-\d{2}-\d{2}$/;
const TIME_RE = /^([01]\d|2[0-3]):[0-5]\d(:[0-5]\d)?$/;

export function validate(body, spec, { partial = false } = {}) {
  const out = {};
  const errors = {};
  for (const [key, rule] of Object.entries(spec)) {
    let v = body?.[key];
    if (typeof v === 'string') v = v.trim();
    const missing = v === undefined || v === null || v === '';
    if (missing) {
      if (rule.required && !partial) errors[key] = 'Required';
      else if (!partial || key in (body || {})) out[key] = rule.default !== undefined && !partial ? rule.default : null;
      continue;
    }
    switch (rule.type) {
      case 'string':
        v = String(v);
        if (rule.max_len && v.length > rule.max_len) errors[key] = `Max ${rule.max_len} characters`;
        if (rule.pattern && !rule.pattern.test(v)) errors[key] = rule.pattern_msg || 'Invalid format';
        break;
      case 'int':
      case 'id':
        v = Number(v);
        if (!Number.isInteger(v)) errors[key] = 'Must be a whole number';
        break;
      case 'number':
        v = Number(v);
        if (!Number.isFinite(v)) errors[key] = 'Must be a number';
        break;
      case 'date':
        v = String(v).slice(0, 10);
        if (!DATE_RE.test(v) || Number.isNaN(Date.parse(v))) errors[key] = 'Use YYYY-MM-DD';
        break;
      case 'time':
        if (!TIME_RE.test(String(v))) errors[key] = 'Use HH:MM';
        v = String(v).slice(0, 5);
        break;
      case 'datetime':
        if (Number.isNaN(Date.parse(v))) errors[key] = 'Invalid date/time';
        else v = new Date(v).toISOString();
        break;
      case 'enum':
        if (!rule.values.includes(v)) errors[key] = `Must be one of: ${rule.values.join(', ')}`;
        break;
      case 'bool':
        v = v === true || v === 1 || v === '1' || v === 'true' ? 1 : 0;
        break;
      default:
        break;
    }
    if (!errors[key] && (rule.type === 'number' || rule.type === 'int')) {
      if (rule.min !== undefined && v < rule.min) errors[key] = `Must be ≥ ${rule.min}`;
      if (rule.max !== undefined && v > rule.max) errors[key] = `Must be ≤ ${rule.max}`;
    }
    out[key] = v;
  }
  if (Object.keys(errors).length) throw new HttpError(422, 'Please correct the highlighted fields', errors);
  return out;
}

// ---- list helpers -----------------------------------------------------------
export function paging(q) {
  const pageSize = Math.min(Math.max(parseInt(q.page_size, 10) || 25, 1), 500);
  const page = Math.max(parseInt(q.page, 10) || 1, 1);
  return { limit: pageSize, offset: (page - 1) * pageSize, page, pageSize };
}

/** Safe ORDER BY from a whitelist. */
export function orderBy(q, allowed, fallback) {
  const col = allowed[q.sort];
  if (!col) return `ORDER BY ${fallback}`;
  return `ORDER BY ${col} ${q.dir === 'asc' ? 'ASC' : 'DESC'}`;
}

/** Build WHERE from simple filters. */
export class Where {
  constructor() { this.parts = []; this.params = []; }
  add(sql, ...params) { this.parts.push(sql); this.params.push(...params); return this; }
  eq(col, v) { if (v !== undefined && v !== null && v !== '') this.add(`${col} = ?`, v); return this; }
  scope(s) { this.add(s.sql, ...s.params); return this; }
  search(cols, term) {
    if (term) this.add(`(${cols.map((c) => `${c} LIKE ?`).join(' OR ')})`, ...cols.map(() => `%${term}%`));
    return this;
  }
  get sql() { return this.parts.length ? 'WHERE ' + this.parts.join(' AND ') : ''; }
}

export const ah = (fn) => (req, res, next) => {
  try {
    const out = fn(req, res, next);
    if (out && typeof out.then === 'function') out.catch(next);
  } catch (e) {
    next(e);
  }
};

/** SQL for a sample's age in hours, measured from its collection date/time (local), not from data entry.
 *  Use with the parameter localNow(): backdated and offline-synced samples age correctly. */
export const sampleAgeHoursSql = (a = 's') => `(julianday(?) - julianday(${a}.collection_date || ' ' || COALESCE(${a}.collection_time, '00:00'))) * 24`;
export const localNow = () => `${todayLocal()} ${nowTimeLocal()}`;

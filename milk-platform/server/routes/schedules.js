import { Router } from 'express';
import { get, all, insert, update } from '../lib/db.js';
import { ah, HttpError, validate, todayLocal, addDays, nowIso } from '../lib/http.js';
import { requirePerm, assertLocationAccess, locationScopeSql } from '../lib/auth.js';
import { audit } from '../lib/audit.js';
import { expectedCollections } from '../lib/schedule.js';

const r = Router();

const spec = {
  title: { type: 'string', required: true, max_len: 160 },
  scope_type: { type: 'enum', values: ['location', 'farmer', 'animal'], required: true },
  location_id: { type: 'id' }, farmer_id: { type: 'id' }, animal_id: { type: 'id' },
  sessions: { type: 'enum', values: ['morning', 'evening', 'both'], default: 'both' },
  start_date: { type: 'date', required: true }, end_date: { type: 'date', required: true },
  days_of_week: { type: 'string', pattern: /^[01]{7}$/, pattern_msg: 'Seven 0/1 flags Mon..Sun', default: '1111111' },
  expected_sample_type: { type: 'string', max_len: 40 },
  assigned_collector_id: { type: 'id' }, is_active: { type: 'bool', default: 1 }, notes: { type: 'string', max_len: 1000 },
};

function resolveScope(v) {
  if (v.animal_id) {
    const a = get('SELECT a.*, f.location_id FROM animals a JOIN farmers f ON f.id = a.farmer_id WHERE a.id = ?', v.animal_id);
    if (!a) throw new HttpError(422, 'Unknown animal');
    v.farmer_id = a.farmer_id; v.location_id = a.location_id;
  } else if (v.farmer_id) {
    const f = get('SELECT * FROM farmers WHERE id = ?', v.farmer_id);
    if (!f) throw new HttpError(422, 'Unknown farmer');
    v.location_id = f.location_id;
  }
  if (!v.location_id) throw new HttpError(422, 'Choose a location, farmer or animal', { location_id: 'Required' });
  if (v.scope_type === 'animal' && !v.animal_id) throw new HttpError(422, 'Choose the animal', { animal_id: 'Required' });
  if (v.scope_type === 'farmer' && !v.farmer_id) throw new HttpError(422, 'Choose the farmer', { farmer_id: 'Required' });
  if (v.end_date < v.start_date) throw new HttpError(422, 'End date is before start date', { end_date: 'Invalid' });
}

r.get('/', requirePerm('schedules.read'), ah((req, res) => {
  const sc = locationScopeSql(req.user, 'cs.location_id');
  res.json(all(`SELECT cs.*, l.location_code, l.village_name, f.farmer_code, a.animal_code, u.full_name AS collector_name
                FROM collection_schedules cs JOIN locations l ON l.id = cs.location_id LEFT JOIN farmers f ON f.id = cs.farmer_id
                LEFT JOIN animals a ON a.id = cs.animal_id LEFT JOIN users u ON u.id = COALESCE(cs.assigned_collector_id, l.assigned_collector_id)
                WHERE ${sc.sql} ORDER BY cs.is_active DESC, cs.start_date DESC`, ...sc.params));
}));

r.post('/', requirePerm('schedules.manage'), ah((req, res) => {
  const v = validate(req.body, spec);
  resolveScope(v);
  assertLocationAccess(req.user, v.location_id);
  const id = insert('collection_schedules', { ...v, created_by: req.user.id });
  audit(req, 'create', 'collection_schedules', id, { after: v });
  res.status(201).json(get('SELECT * FROM collection_schedules WHERE id = ?', id));
}));

r.patch('/:id', requirePerm('schedules.manage'), ah((req, res) => {
  const before = get('SELECT * FROM collection_schedules WHERE id = ?', req.params.id);
  if (!before) throw new HttpError(404, 'Schedule not found');
  assertLocationAccess(req.user, before.location_id);
  const v = { ...before, ...validate(req.body, spec, { partial: true }) };
  resolveScope(v);
  const { id: _i, created_at: _c, created_by: _b, ...rest } = v;
  update('collection_schedules', before.id, { ...rest, updated_at: nowIso() });
  const after = get('SELECT * FROM collection_schedules WHERE id = ?', before.id);
  audit(req, 'update', 'collection_schedules', before.id, { before, after });
  res.json(after);
}));

/** Month/period calendar: per-day expected vs completed vs missed, per session. */
r.get('/calendar', requirePerm('schedules.read'), ah((req, res) => {
  const from = req.query.from || addDays(todayLocal(), -14);
  const to = req.query.to || addDays(todayLocal(), 14);
  if (addDays(from, 93) < to) throw new HttpError(422, 'Choose a range of at most 3 months');
  const items = expectedCollections(req.user, from, to, req.query);
  const days = {};
  for (const it of items) {
    const d = (days[it.date] ||= { date: it.date, morning: { expected: 0, completed: 0, missed: 0, pending: 0 }, evening: { expected: 0, completed: 0, missed: 0, pending: 0 } });
    const s = d[it.session];
    s.expected++;
    if (it.status === 'completed') s.completed++;
    if (it.status === 'missed') s.missed++;
    if (it.status === 'pending') s.pending++;
  }
  res.json({ from, to, days: Object.values(days).sort((a, b) => a.date.localeCompare(b.date)) });
}));

r.get('/day', requirePerm('schedules.read'), ah((req, res) => {
  const date = req.query.date || todayLocal();
  let items = expectedCollections(req.user, date, date, req.query);
  if (req.query.session) items = items.filter((x) => x.session === req.query.session);
  if (req.query.status) items = items.filter((x) => x.status === req.query.status);
  res.json({ date, items });
}));

export default r;

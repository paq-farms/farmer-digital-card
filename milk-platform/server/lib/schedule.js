// Expected collections derived from collection_schedules, matched against actual samples.
import { all, getSetting } from './db.js';
import { todayLocal, nowTimeLocal, addDays } from './http.js';
import { locationScopeSql } from './auth.js';

/** Mon=0 .. Sun=6 index into days_of_week flags */
const dowIndex = (date) => (new Date(date + 'T00:00:00Z').getUTCDay() + 6) % 7;

export function expectedCollections(user, from, to, filters = {}) {
  const scope = user ? locationScopeSql(user, 'cs.location_id') : { sql: '1=1', params: [] };
  const params = [to, from, ...scope.params];
  let extra = '';
  if (filters.location_id) { extra += ' AND cs.location_id = ?'; params.push(filters.location_id); }
  if (filters.collector_id) { extra += ' AND COALESCE(cs.assigned_collector_id, l.assigned_collector_id) = ?'; params.push(filters.collector_id); }
  if (filters.farmer_id) { extra += ' AND cs.farmer_id = ?'; params.push(filters.farmer_id); }
  const schedules = all(`SELECT cs.*, l.location_code, l.village_name, f.farmer_code, f.full_name AS farmer_name, a.animal_code,
                                COALESCE(cs.assigned_collector_id, l.assigned_collector_id) AS collector_id, u.full_name AS collector_name
                         FROM collection_schedules cs JOIN locations l ON l.id = cs.location_id
                         LEFT JOIN farmers f ON f.id = cs.farmer_id LEFT JOIN animals a ON a.id = cs.animal_id
                         LEFT JOIN users u ON u.id = COALESCE(cs.assigned_collector_id, l.assigned_collector_id)
                         WHERE cs.is_active = 1 AND cs.start_date <= ? AND cs.end_date >= ? AND ${scope.sql} ${extra}`, ...params);
  if (!schedules.length) return [];

  const samples = all(`SELECT id, sample_code, location_id, farmer_id, animal_id, collection_date, session FROM milk_samples
                       WHERE collection_date BETWEEN ? AND ? AND status <> 'rejected' AND sample_purpose = 'routine'`, from, to);
  const key = (...k) => k.join('|');
  const byAnimal = new Map(); const byFarmer = new Map(); const byLoc = new Map();
  for (const s of samples) {
    if (s.animal_id) byAnimal.set(key(s.animal_id, s.collection_date, s.session), s);
    if (s.farmer_id) byFarmer.set(key(s.farmer_id, s.collection_date, s.session), s);
    byLoc.set(key(s.location_id, s.collection_date, s.session), s);
  }
  const sess = getSetting('sessions');
  const today = todayLocal();
  const now = nowTimeLocal();
  const out = [];
  for (let d = from; d <= to; d = addDays(d, 1)) {
    for (const cs of schedules) {
      if (d < cs.start_date || d > cs.end_date || cs.days_of_week[dowIndex(d)] !== '1') continue;
      for (const session of cs.sessions === 'both' ? ['morning', 'evening'] : [cs.sessions]) {
        const hit = cs.scope_type === 'animal' ? byAnimal.get(key(cs.animal_id, d, session))
          : cs.scope_type === 'farmer' ? byFarmer.get(key(cs.farmer_id, d, session))
            : byLoc.get(key(cs.location_id, d, session));
        let status = 'completed';
        if (!hit) {
          const ended = d < today || (d === today && now > sess[session].to);
          status = d > today ? 'upcoming' : ended ? 'missed' : 'pending';
        }
        out.push({
          date: d, session, status, schedule_id: cs.id, title: cs.title, scope_type: cs.scope_type,
          location_id: cs.location_id, location_code: cs.location_code, village_name: cs.village_name,
          farmer_id: cs.farmer_id, farmer_code: cs.farmer_code, farmer_name: cs.farmer_name,
          animal_id: cs.animal_id, animal_code: cs.animal_code, collector_id: cs.collector_id, collector_name: cs.collector_name,
          sample_id: hit?.id ?? null, sample_code: hit?.sample_code ?? null,
        });
      }
    }
  }
  return out;
}

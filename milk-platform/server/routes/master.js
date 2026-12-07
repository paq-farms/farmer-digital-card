// Master data: DCS centres, locations (L), farmers (F), animals (C), laboratories, instruments.
import { Router } from 'express';
import multer from 'multer';
import { get, all, insert, update, nextSeq, bumpSeq, tx } from '../lib/db.js';
import { ah, HttpError, validate, paging, orderBy, Where, nowIso } from '../lib/http.js';
import { requirePerm, locationScopeSql, assertLocationAccess, can } from '../lib/auth.js';
import { audit } from '../lib/audit.js';
import { parseUpload, sendTable } from '../lib/tabular.js';

const r = Router();
const upload = multer({ storage: multer.memoryStorage(), limits: { fileSize: 10 * 1024 * 1024 } });

const noLab = (user) => (user.labIds !== null ? { sql: '1=0', params: [] } : null);

export const ENTITIES = {
  dcs: {
    table: 'dcs_centres', codeCol: 'dcs_code', label: 'DCS centre', writePerm: 'locations.write',
    spec: {
      dcs_code: { type: 'string', required: true, max_len: 30 },
      name: { type: 'string', required: true, max_len: 120 },
      village: { type: 'string', max_len: 120 }, taluka: { type: 'string', max_len: 80 },
      district: { type: 'string', max_len: 80 }, state: { type: 'string', max_len: 80, default: 'Gujarat' },
      contact: { type: 'string', max_len: 80 },
      status: { type: 'enum', values: ['active', 'inactive'], default: 'active' },
    },
    select: `SELECT d.*, (SELECT COUNT(*) FROM locations l WHERE l.dcs_id = d.id) AS locations_count,
                    (SELECT COUNT(*) FROM farmers f WHERE f.dcs_id = d.id) AS farmers_count FROM dcs_centres d`,
    alias: 'd', search: ['d.dcs_code', 'd.name', 'd.village', 'd.district'], sort: { code: 'd.dcs_code', name: 'd.name' },
    filters: { status: 'd.status', district: 'd.district' },
    scope: (u) => {
      if (u.locationIds === null) return { sql: '1=1', params: [] };
      const dcsIds = u.assignments.filter((a) => a.scope_type === 'dcs').map((a) => a.scope_id);
      const ids = [...u.locationIds, 0];
      return {
        sql: `(d.id IN (${[...dcsIds, 0].map(() => '?').join(',')}) OR EXISTS (SELECT 1 FROM locations l WHERE l.dcs_id = d.id AND l.id IN (${ids.map(() => '?').join(',')})))`,
        params: [...dcsIds, 0, ...ids],
      };
    },
    importCols: ['dcs_code', 'name', 'village', 'taluka', 'district', 'state', 'contact'],
  },
  locations: {
    table: 'locations', codeCol: 'location_code', codePrefix: 'L', label: 'Location', writePerm: 'locations.write',
    spec: {
      location_code: { type: 'string', max_len: 20, pattern: /^[A-Za-z0-9-]+$/ },
      village_name: { type: 'string', required: true, max_len: 120 },
      taluka: { type: 'string', max_len: 80 }, district: { type: 'string', max_len: 80 },
      state: { type: 'string', max_len: 80, default: 'Gujarat' },
      dcs_id: { type: 'id', required: true },
      collection_route: { type: 'string', max_len: 120 },
      gps_lat: { type: 'number', min: -90, max: 90 }, gps_lng: { type: 'number', min: -180, max: 180 },
      assigned_collector_id: { type: 'id' },
      status: { type: 'enum', values: ['active', 'inactive'], default: 'active' },
    },
    select: `SELECT l.*, d.dcs_code, d.name AS dcs_name, u.full_name AS collector_name, u.user_code AS collector_code,
                    (SELECT COUNT(*) FROM farmers f WHERE f.location_id = l.id) AS farmers_count,
                    (SELECT COUNT(*) FROM animals a JOIN farmers f ON f.id = a.farmer_id WHERE f.location_id = l.id) AS animals_count
             FROM locations l LEFT JOIN dcs_centres d ON d.id = l.dcs_id LEFT JOIN users u ON u.id = l.assigned_collector_id`,
    alias: 'l', search: ['l.location_code', 'l.village_name', 'l.taluka', 'l.district', 'd.name', 'd.dcs_code', 'l.collection_route'],
    sort: { code: 'CAST(substr(l.location_code,2) AS INTEGER)', village: 'l.village_name', district: 'l.district' },
    filters: { status: 'l.status', dcs_id: 'l.dcs_id', district: 'l.district', collector_id: 'l.assigned_collector_id' },
    scope: (u) => locationScopeSql(u, 'l.id'),
    check: (v, req) => {
      if (v.dcs_id && !get('SELECT 1 AS x FROM dcs_centres WHERE id = ?', v.dcs_id)) throw new HttpError(422, 'Unknown DCS', { dcs_id: 'Not found' });
      if (v.assigned_collector_id && !get("SELECT 1 AS x FROM users WHERE id = ? AND role_code = 'COLLECTOR'", v.assigned_collector_id)) {
        throw new HttpError(422, 'Assigned collector must be a Milk Collector user', { assigned_collector_id: 'Not a collector' });
      }
      if (req.user.locationIds !== null && !can(req.user, 'users.manage')) {
        // scoped admins may only create locations under a DCS they already manage
        const allowed = all(`SELECT DISTINCT dcs_id FROM locations WHERE id IN (${req.user.locationIds.map(() => '?').join(',') || 'NULL'})`, ...req.user.locationIds).map((x) => x.dcs_id);
        const dcsAssign = req.user.assignments.filter((a) => a.scope_type === 'dcs').map((a) => a.scope_id);
        if (v.dcs_id && !allowed.includes(v.dcs_id) && !dcsAssign.includes(v.dcs_id)) throw new HttpError(403, 'This DCS is not assigned to you');
      }
    },
    importCols: ['location_code', 'village_name', 'taluka', 'district', 'state', 'dcs_code', 'collection_route', 'gps_lat', 'gps_lng', 'collector_username'],
  },
  farmers: {
    table: 'farmers', codeCol: 'farmer_code', codePrefix: 'F', label: 'Farmer', writePerm: 'farmers.write',
    spec: {
      farmer_code: { type: 'string', max_len: 20, pattern: /^[A-Za-z0-9-]+$/ },
      full_name: { type: 'string', required: true, max_len: 120 },
      contact_number: { type: 'string', max_len: 20, pattern: /^[0-9+ -]{6,20}$/, pattern_msg: 'Digits only' },
      location_id: { type: 'id', required: true },
      dcs_member_number: { type: 'string', max_len: 40 },
      declared_animals: { type: 'int', min: 0, max: 500 },
      ownership_notes: { type: 'string', max_len: 1000 },
      registration_date: { type: 'date' },
      status: { type: 'enum', values: ['active', 'inactive'], default: 'active' },
    },
    select: `SELECT f.*, l.location_code, l.village_name, d.dcs_code, d.name AS dcs_name,
                    (SELECT COUNT(*) FROM animals a WHERE a.farmer_id = f.id AND a.status = 'active') AS animals_count,
                    (SELECT COUNT(*) FROM milk_samples s WHERE s.farmer_id = f.id) AS samples_count
             FROM farmers f JOIN locations l ON l.id = f.location_id LEFT JOIN dcs_centres d ON d.id = f.dcs_id`,
    alias: 'f', search: ['f.farmer_code', 'f.full_name', 'f.contact_number', 'l.village_name', 'f.dcs_member_number'],
    sort: { code: 'CAST(substr(f.farmer_code,2) AS INTEGER)', name: 'f.full_name', village: 'l.village_name', registered: 'f.registration_date' },
    filters: { status: 'f.status', location_id: 'f.location_id', dcs_id: 'f.dcs_id' },
    scope: (u) => noLab(u) || locationScopeSql(u, 'f.location_id'),
    check: (v, req) => {
      if (v.location_id) {
        const loc = get('SELECT * FROM locations WHERE id = ?', v.location_id);
        if (!loc) throw new HttpError(422, 'Unknown location', { location_id: 'Not found' });
        assertLocationAccess(req.user, v.location_id);
        v.dcs_id = loc.dcs_id;
      }
    },
    importCols: ['farmer_code', 'full_name', 'contact_number', 'location_code', 'dcs_member_number', 'declared_animals', 'registration_date'],
  },
  animals: {
    table: 'animals', codeCol: 'animal_code', codePrefix: 'C', label: 'Animal', writePerm: 'animals.write',
    spec: {
      animal_code: { type: 'string', max_len: 20, pattern: /^[A-Za-z0-9-]+$/ },
      farmer_id: { type: 'id', required: true },
      animal_type: { type: 'enum', values: ['cow', 'buffalo'], required: true },
      tag_number: { type: 'string', max_len: 40 }, name: { type: 'string', max_len: 60 },
      breed: { type: 'string', max_len: 60 },
      age_years: { type: 'number', min: 0, max: 40 },
      lactation_number: { type: 'int', min: 0, max: 20 },
      days_in_milk: { type: 'int', min: 0, max: 1000 },
      last_calving_date: { type: 'date' },
      feed_info: { type: 'string', max_len: 1000 },
      veterinary_observations: { type: 'string', max_len: 2000 },
      health_status: { type: 'enum', values: ['healthy', 'under_treatment', 'sick', 'dry', 'pregnant', 'other'], default: 'healthy' },
      registration_date: { type: 'date' },
      status: { type: 'enum', values: ['active', 'inactive', 'sold', 'deceased'], default: 'active' },
    },
    select: `SELECT a.*, f.farmer_code, f.full_name AS farmer_name, f.location_id, l.location_code, l.village_name,
                    (SELECT COUNT(*) FROM milk_samples s WHERE s.animal_id = a.id) AS samples_count,
                    (SELECT MAX(collection_date) FROM milk_samples s WHERE s.animal_id = a.id) AS last_sample_date
             FROM animals a JOIN farmers f ON f.id = a.farmer_id JOIN locations l ON l.id = f.location_id`,
    alias: 'a', search: ['a.animal_code', 'a.tag_number', 'a.name', 'a.breed', 'f.farmer_code', 'f.full_name'],
    sort: { code: 'CAST(substr(a.animal_code,2) AS INTEGER)', breed: 'a.breed', farmer: 'f.farmer_code', dim: 'a.days_in_milk' },
    filters: { status: 'a.status', farmer_id: 'a.farmer_id', animal_type: 'a.animal_type', location_id: 'f.location_id', breed: 'a.breed', health_status: 'a.health_status' },
    scope: (u) => noLab(u) || locationScopeSql(u, 'f.location_id'),
    check: (v, req) => {
      if (v.farmer_id) {
        const f = get('SELECT * FROM farmers WHERE id = ?', v.farmer_id);
        if (!f) throw new HttpError(422, 'Unknown farmer', { farmer_id: 'Not found' });
        assertLocationAccess(req.user, f.location_id);
      }
    },
    importCols: ['animal_code', 'farmer_code', 'animal_type', 'tag_number', 'breed', 'age_years', 'lactation_number', 'days_in_milk', 'last_calving_date', 'feed_info', 'veterinary_observations', 'health_status'],
  },
  laboratories: {
    table: 'laboratories', codeCol: 'lab_code', label: 'Laboratory', writePerm: 'labs.manage',
    spec: {
      lab_code: { type: 'string', required: true, max_len: 30 }, name: { type: 'string', required: true, max_len: 160 },
      address: { type: 'string', max_len: 400 }, contact: { type: 'string', max_len: 120 },
      accreditation: { type: 'string', max_len: 160 }, status: { type: 'enum', values: ['active', 'inactive'], default: 'active' },
    },
    select: `SELECT lb.*, (SELECT COUNT(*) FROM lab_dispatches d WHERE d.laboratory_id = lb.id AND d.status IN ('dispatched','received')) AS pending_count FROM laboratories lb`,
    alias: 'lb', search: ['lb.lab_code', 'lb.name'], sort: { code: 'lb.lab_code', name: 'lb.name' }, filters: { status: 'lb.status' },
    scope: (u) => u.labIds === null ? { sql: '1=1', params: [] } : (u.labIds.length ? { sql: `lb.id IN (${u.labIds.map(() => '?').join(',')})`, params: u.labIds } : { sql: '1=0', params: [] }),
  },
  instruments: {
    table: 'instruments', codeCol: 'instrument_code', label: 'Instrument', writePerm: 'instruments.manage',
    spec: {
      instrument_code: { type: 'string', required: true, max_len: 40 }, name: { type: 'string', required: true, max_len: 120 },
      instrument_type: { type: 'enum', values: ['prompt_analyser', 'lab_instrument', 'other'], required: true },
      make: { type: 'string', max_len: 80 }, model: { type: 'string', max_len: 80 }, serial_number: { type: 'string', max_len: 80 },
      dcs_id: { type: 'id' }, laboratory_id: { type: 'id' },
      last_calibrated: { type: 'date' }, calibration_due: { type: 'date' },
      status: { type: 'enum', values: ['active', 'inactive', 'maintenance'], default: 'active' },
    },
    select: `SELECT i.*, d.name AS dcs_name, lb.name AS laboratory_name FROM instruments i
             LEFT JOIN dcs_centres d ON d.id = i.dcs_id LEFT JOIN laboratories lb ON lb.id = i.laboratory_id`,
    alias: 'i', search: ['i.instrument_code', 'i.name', 'i.serial_number', 'i.model'], sort: { code: 'i.instrument_code' },
    filters: { instrument_type: 'i.instrument_type', status: 'i.status', dcs_id: 'i.dcs_id' },
    scope: () => ({ sql: '1=1', params: [] }),
  },
};

function listEntity(cfg, req) {
  const q = req.query;
  const w = new Where().scope(cfg.scope(req.user)).search(cfg.search, q.q);
  for (const [k, col] of Object.entries(cfg.filters || {})) w.eq(col, q[k]);
  const { limit, offset, page, pageSize } = paging(q);
  const base = `SELECT * FROM (${cfg.select} ${w.sql} ${orderBy(q, cfg.sort, `${cfg.alias}.id DESC`)})`;
  const total = get(`SELECT COUNT(*) AS n FROM (${cfg.select} ${w.sql})`, ...w.params).n;
  const rows = all(`${base} LIMIT ? OFFSET ?`, ...w.params, limit, offset);
  return { rows, total, page, page_size: pageSize };
}

function assignCode(cfg, v) {
  if (!cfg.codePrefix) return;
  if (v[cfg.codeCol]) {
    v[cfg.codeCol] = v[cfg.codeCol].toUpperCase();
    const m = v[cfg.codeCol].match(new RegExp(`^${cfg.codePrefix}(\\d+)$`));
    if (m) bumpSeq(cfg.codePrefix, Number(m[1]));
    return;
  }
  for (;;) {
    const code = `${cfg.codePrefix}${nextSeq(cfg.codePrefix)}`;
    if (!get(`SELECT 1 AS x FROM ${cfg.table} WHERE ${cfg.codeCol} = ?`, code)) { v[cfg.codeCol] = code; return; }
  }
}

export function createEntity(cfg, req, body) {
  const v = validate(body, cfg.spec);
  cfg.check?.(v, req);
  return tx(() => {
    assignCode(cfg, v);
    if (get(`SELECT 1 AS x FROM ${cfg.table} WHERE ${cfg.codeCol} = ?`, v[cfg.codeCol])) {
      throw new HttpError(409, `${cfg.label} ${v[cfg.codeCol]} already exists`, { [cfg.codeCol]: 'Already exists' });
    }
    const id = insert(cfg.table, { ...v, created_by: req.user.id });
    const row = get(`SELECT * FROM ${cfg.table} WHERE id = ?`, id);
    audit(req, 'create', cfg.table, id, { code: v[cfg.codeCol], after: row });
    return row;
  });
}

for (const [name, cfg] of Object.entries(ENTITIES)) {
  const readPerm = name === 'laboratories' ? 'labs.read' : 'master.read';

  r.get(`/${name}`, requirePerm(readPerm), ah(async (req, res) => {
    if (req.query.format) {
      req.query.page_size = 500000;
      const data = listEntity(cfg, req);
      const columns = Object.keys(data.rows[0] || cfg.spec).filter((k) => !['created_by'].includes(k)).map((k) => ({ key: k, label: k }));
      return sendTable(res, req.query.format, { filename: name, title: `${cfg.label} register`, columns, rows: data.rows });
    }
    res.json(listEntity(cfg, req));
  }));

  r.get(`/${name}/:id`, requirePerm(readPerm), ah((req, res) => {
    const scope = cfg.scope(req.user);
    const row = get(`${cfg.select} WHERE ${cfg.alias}.id = ? AND ${scope.sql}`, req.params.id, ...scope.params);
    if (!row) throw new HttpError(404, `${cfg.label} not found`);
    if (name === 'farmers') {
      row.animals = all(`SELECT * FROM animals WHERE farmer_id = ? ORDER BY id`, row.id);
      row.recent_samples = all(`SELECT id, sample_code, collection_date, session, sample_type, status FROM milk_samples WHERE farmer_id = ? ORDER BY collection_date DESC, id DESC LIMIT 20`, row.id);
    }
    if (name === 'animals') {
      row.recent_samples = all(`SELECT id, sample_code, collection_date, session, status FROM milk_samples WHERE animal_id = ? ORDER BY collection_date DESC, id DESC LIMIT 30`, row.id);
    }
    row.history = all(`SELECT a.at, a.action, a.changes_json, a.details, u.full_name AS user_name FROM audit_logs a LEFT JOIN users u ON u.id = a.user_id
                       WHERE a.entity_type = ? AND a.entity_id = ? ORDER BY a.id DESC LIMIT 50`, cfg.table, row.id);
    res.json(row);
  }));

  r.post(`/${name}`, requirePerm(cfg.writePerm), ah((req, res) => {
    res.status(201).json(createEntity(cfg, req, req.body));
  }));

  r.patch(`/${name}/:id`, requirePerm(cfg.writePerm), ah((req, res) => {
    const before = get(`SELECT * FROM ${cfg.table} WHERE id = ?`, req.params.id);
    if (!before) throw new HttpError(404, `${cfg.label} not found`);
    const scope = cfg.scope(req.user);
    if (!get(`${cfg.select} WHERE ${cfg.alias}.id = ? AND ${scope.sql}`, before.id, ...scope.params)) throw new HttpError(403, 'Outside your assigned scope');
    const body = { ...req.body };
    delete body[cfg.codeCol]; // codes are permanent identifiers
    const v = validate(body, cfg.spec, { partial: true });
    cfg.check?.(v, req);
    update(cfg.table, before.id, { ...v, updated_at: nowIso() });
    const after = get(`SELECT * FROM ${cfg.table} WHERE id = ?`, before.id);
    audit(req, 'update', cfg.table, before.id, { code: before[cfg.codeCol], before, after });
    res.json(after);
  }));
}

// ---------------------------------------------------------------- lookups for forms + offline cache
r.get('/lookups', requirePerm('master.read'), ah((req, res) => {
  const u = req.user;
  const ls = locationScopeSql(u, 'l.id');
  const fs = ENTITIES.farmers.scope(u);
  const as = ENTITIES.animals.scope(u);
  res.json({
    generated_at: nowIso(),
    dcs: all(`SELECT id, dcs_code, name FROM dcs_centres WHERE status = 'active' ORDER BY name`),
    locations: all(`SELECT l.id, l.location_code, l.village_name, l.dcs_id, l.collection_route, l.assigned_collector_id, d.name AS dcs_name, d.dcs_code
                    FROM locations l LEFT JOIN dcs_centres d ON d.id = l.dcs_id WHERE l.status = 'active' AND ${ls.sql} ORDER BY CAST(substr(l.location_code,2) AS INTEGER)`, ...ls.params),
    farmers: all(`SELECT f.id, f.farmer_code, f.full_name, f.location_id FROM farmers f WHERE f.status = 'active' AND ${fs.sql} ORDER BY CAST(substr(f.farmer_code,2) AS INTEGER)`, ...fs.params),
    animals: all(`SELECT a.id, a.animal_code, a.farmer_id, a.animal_type, a.breed, a.tag_number, a.name FROM animals a JOIN farmers f ON f.id = a.farmer_id
                  WHERE a.status = 'active' AND ${as.sql} ORDER BY CAST(substr(a.animal_code,2) AS INTEGER)`, ...as.params),
    parameters: all(`SELECT * FROM parameters WHERE is_active = 1 ORDER BY display_order`),
    instruments: all(`SELECT id, instrument_code, name, instrument_type, dcs_id, laboratory_id FROM instruments WHERE status = 'active' ORDER BY instrument_code`),
    laboratories: all(`SELECT id, lab_code, name FROM laboratories WHERE status = 'active' ORDER BY name`),
    b469_devices: all(`SELECT d.id, d.device_code, d.name, d.ble_name, d.firmware_version, d.hardware_version, d.channel_config_id FROM b469_devices d WHERE d.status = 'active'`),
    channel_configs: all(`SELECT * FROM b469_channel_configs`).map((c) => ({ ...c, wavelengths: JSON.parse(c.wavelengths_json) })),
    collectors: all(`SELECT id, user_code, full_name FROM users WHERE role_code = 'COLLECTOR' AND is_active = 1 ORDER BY full_name`),
    breeds: all(`SELECT DISTINCT breed FROM animals WHERE breed IS NOT NULL AND breed <> '' ORDER BY breed`).map((x) => x.breed),
  });
}));

// ---------------------------------------------------------------- bulk import of master data
const IMPORTABLE = ['dcs', 'locations', 'farmers', 'animals'];

r.get('/import/:entity/template', requirePerm('import.master'), ah(async (req, res) => {
  const cfg = ENTITIES[req.params.entity];
  if (!IMPORTABLE.includes(req.params.entity)) throw new HttpError(404, 'Unknown import type');
  const examples = {
    dcs: { dcs_code: '1234', name: 'Example Dudh Mandali', village: 'Example', taluka: 'Palanpur', district: 'Banaskantha', state: 'Gujarat', contact: '' },
    locations: { location_code: '', village_name: 'Example village', taluka: 'Palanpur', district: 'Banaskantha', state: 'Gujarat', dcs_code: '1234', collection_route: 'Route 1', gps_lat: '24.17', gps_lng: '72.43', collector_username: '' },
    farmers: { farmer_code: '', full_name: 'Example Farmer', contact_number: '9800000000', location_code: 'L1', dcs_member_number: '', declared_animals: '3', registration_date: '2026-12-01' },
    animals: { animal_code: '', farmer_code: 'F1', animal_type: 'cow', tag_number: '', breed: 'Gir', age_years: '5', lactation_number: '2', days_in_milk: '60', last_calving_date: '', feed_info: '', veterinary_observations: '', health_status: 'healthy' },
  };
  await sendTable(res, req.query.format || 'csv', {
    filename: `${req.params.entity}_import_template`, title: `${cfg.label} import template`,
    columns: cfg.importCols.map((k) => ({ key: k, label: k })), rows: [examples[req.params.entity]],
  });
}));

function mapImportRow(entity, row) {
  const o = { ...row };
  if (entity === 'locations') {
    if (row.dcs_code) { const d = get('SELECT id FROM dcs_centres WHERE dcs_code = ?', row.dcs_code); if (!d) throw new Error(`Unknown DCS code ${row.dcs_code}`); o.dcs_id = d.id; }
    if (row.collector_username) { const u = get("SELECT id FROM users WHERE username = ? AND role_code = 'COLLECTOR'", row.collector_username); if (!u) throw new Error(`Unknown collector ${row.collector_username}`); o.assigned_collector_id = u.id; }
  }
  if (entity === 'farmers') {
    const l = get('SELECT id FROM locations WHERE location_code = ?', String(row.location_code || '').toUpperCase());
    if (!l) throw new Error(`Unknown location ${row.location_code || '(blank)'}`);
    o.location_id = l.id;
  }
  if (entity === 'animals') {
    const f = get('SELECT id FROM farmers WHERE farmer_code = ?', String(row.farmer_code || '').toUpperCase());
    if (!f) throw new Error(`Unknown farmer ${row.farmer_code || '(blank)'}`);
    o.farmer_id = f.id;
    if (o.animal_type) o.animal_type = String(o.animal_type).toLowerCase();
    if (o.health_status) o.health_status = String(o.health_status).toLowerCase().replace(/\s+/g, '_');
  }
  return o;
}

r.post('/import/:entity', requirePerm('import.master'), upload.single('file'), ah(async (req, res) => {
  const entity = req.params.entity;
  if (!IMPORTABLE.includes(entity)) throw new HttpError(404, 'Unknown import type');
  const cfg = ENTITIES[entity];
  if (!can(req.user, cfg.writePerm)) throw new HttpError(403, `You cannot create ${cfg.label} records`);
  const rows = await parseUpload(req.file);
  if (!rows.length) throw new HttpError(422, 'The file has no data rows');
  if (rows.length > 20000) throw new HttpError(413, 'Import at most 20,000 rows per file');
  const commit = req.body.commit === 'true';
  const skipInvalid = req.body.skip_invalid === 'true';

  const errors = [];
  const created = [];
  const runAll = () => {
    for (const row of rows) {
      try {
        tx(() => created.push(createEntity(cfg, req, mapImportRow(entity, row))[cfg.codeCol]));
      } catch (e) {
        errors.push({ row: row.__row, error: e.details ? `${e.message}: ${Object.entries(e.details).map(([k, v]) => `${k} ${v}`).join('; ')}` : e.message });
      }
    }
  };
  // dry run: validate everything inside a transaction that is rolled back
  try {
    tx(() => {
      runAll();
      if (!commit || (errors.length && !skipInvalid)) throw Object.assign(new Error('rollback'), { rollback: true });
    });
  } catch (e) {
    if (!e.rollback) throw e;
  }
  const committed = commit && (!errors.length || skipInvalid);
  const batchId = insert('import_batches', {
    entity, filename: req.file.originalname, rows_total: rows.length, rows_ok: committed ? created.length : 0,
    rows_failed: errors.length, errors_json: JSON.stringify(errors.slice(0, 500)), user_id: req.user.id,
  });
  if (committed) audit(req, 'import', cfg.table, batchId, { details: { file: req.file.originalname, created: created.length, failed: errors.length } });
  res.json({ committed, total: rows.length, valid: rows.length - errors.length, created: committed ? created : [], errors, batch_id: batchId });
}));

export default r;

// DEMO DATA ONLY. Fills the *demo* database (data/demo) with clearly synthetic records so every screen
// can be tried. Refuses to run unless APP_ENV=demo, so it can never touch the production database.
//
//   npm run seed:demo            -> wipe the demo database and seed it again
//   node scripts/seed-demo.js --if-empty   (used by `npm run demo`: seeds only a brand-new demo database)
//
// All records go through the real HTTP API as the relevant role (collector, DCS operator, lab operator …),
// so they pass the same validation, scoping and audit trail as real entries. B469 scans created here are
// marked SIMULATED; no B469 parameter predictions are created (no validated model exists).
import fs from 'node:fs';
import path from 'node:path';

if (process.env.APP_ENV !== 'demo') {
  console.error('Refusing to seed: APP_ENV must be "demo". Demo data is never written to the production or test database.');
  process.exit(1);
}
const { config } = await import('../server/config.js');
const reset = process.argv.includes('--reset');
const ifEmpty = process.argv.includes('--if-empty');

if (reset) {
  for (const f of [config.DB_FILE, `${config.DB_FILE}-wal`, `${config.DB_FILE}-shm`]) fs.rmSync(f, { force: true });
  fs.rmSync(config.UPLOAD_DIR, { recursive: true, force: true });
  console.log(`Demo database reset (${config.DB_FILE})`);
}

const { openDb, get, insert, nextSeq, run, closeDb } = await import('../server/lib/db.js');
const { hashPassword } = await import('../server/lib/auth.js');
const { createApp } = await import('../server/app.js');
const { runQc } = await import('../server/lib/qc.js');
const { generateNotifications } = await import('../server/lib/notify.js');

openDb();
if (ifEmpty && get('SELECT COUNT(*) AS n FROM users').n > 0) { console.log('Demo database already has data — leaving it as is.'); closeDb(); process.exit(0); }
if (get('SELECT COUNT(*) AS n FROM users').n > 0) { console.error('Demo database is not empty. Use --reset.'); process.exit(1); }

const DEMO_PASSWORD = 'DemoPass2026';
insert('users', { user_code: `U${nextSeq('U')}`, username: 'admin', full_name: 'Demo Super Admin (SAPL)', role_code: 'SUPER_ADMIN', password_hash: hashPassword(DEMO_PASSWORD) });

const server = createApp().listen(0, '127.0.0.1');
await new Promise((r) => server.once('listening', r));
const base = `http://127.0.0.1:${server.address().port}`;

async function call(token, method, url, body, form) {
  const headers = { 'X-Requested-With': 'mdp', Authorization: `Bearer ${token}` };
  let payload;
  if (form) payload = form; else if (body !== undefined) { headers['Content-Type'] = 'application/json'; payload = JSON.stringify(body); }
  const res = await fetch(base + url, { method, headers, body: payload });
  const text = await res.text();
  let data; try { data = JSON.parse(text); } catch { data = text; }
  if (res.status >= 400) throw new Error(`${method} ${url} → ${res.status} ${typeof data === 'object' ? JSON.stringify(data) : data}`);
  return data;
}
const login = async (username) => {
  const res = await fetch(`${base}/api/auth/login`, { method: 'POST', headers: { 'Content-Type': 'application/json', 'X-Requested-With': 'mdp' }, body: JSON.stringify({ username, password: DEMO_PASSWORD }) });
  const d = await res.json();
  if (!d.token) throw new Error(`login ${username}: ${JSON.stringify(d)}`);
  return d.token;
};

// deterministic pseudo-random numbers so the demo looks the same every time
let seed = 469;
const rnd = () => { seed |= 0; seed = (seed + 0x6d2b79f5) | 0; let t = Math.imul(seed ^ (seed >>> 15), 1 | seed); t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t; return ((t ^ (t >>> 14)) >>> 0) / 4294967296; };
const norm = (m, s) => m + s * Math.sqrt(-2 * Math.log(rnd() || 1e-9)) * Math.cos(2 * Math.PI * rnd());
const pick = (a) => a[Math.floor(rnd() * a.length)];
const r2 = (x, d = 2) => Math.round(x * 10 ** d) / 10 ** d;
const today = new Intl.DateTimeFormat('en-CA', { timeZone: config.TIMEZONE }).format(new Date());
const nowHour = Number(new Intl.DateTimeFormat('en-GB', { timeZone: config.TIMEZONE, hour: '2-digit', hour12: false }).format(new Date()));
const addDays = (d, n) => { const x = new Date(d + 'T00:00:00Z'); x.setUTCDate(x.getUTCDate() + n); return x.toISOString().slice(0, 10); };

try {
  const admin = await login('admin');
  console.log('Creating demo users…');
  const people = [
    ['banas', 'Demo Banas Admin', 'BANAS_ADMIN'], ['vet', 'Demo AHC Vet', 'AHC_VET'],
    ['collector1', 'Demo Collector One', 'COLLECTOR'], ['collector2', 'Demo Collector Two', 'COLLECTOR'],
    ['dcsop', 'Demo DCS Operator', 'DCS_OPERATOR'], ['labop', 'Demo Lab Operator', 'LAB_OPERATOR'],
    ['analyst', 'Demo SAPL Analyst', 'DATA_ANALYST'], ['manager', 'Demo Project Manager', 'PROJECT_MANAGER'],
  ];
  const U = {};
  for (const [username, full_name, role_code] of people) U[username] = await call(admin, 'POST', '/api/users', { username, full_name, role_code, password: DEMO_PASSWORD });
  run('UPDATE users SET must_change_password = 0');

  console.log('Creating DCS centres, locations, laboratory and instruments…');
  const dcs1 = await call(admin, 'POST', '/api/dcs', { dcs_code: 'DEMO-DCS-1', name: 'Demo DCS North', village: 'Demo Village A', district: 'Banaskantha' });
  const dcs2 = await call(admin, 'POST', '/api/dcs', { dcs_code: 'DEMO-DCS-2', name: 'Demo DCS South', village: 'Demo Village C', district: 'Banaskantha' });
  const villages = [['Demo Village A', dcs1, 'collector1'], ['Demo Village B', dcs1, 'collector1'], ['Demo Village C', dcs2, 'collector2'], ['Demo Village D', dcs2, 'collector2']];
  const L = [];
  for (const [i, [village_name, d, col]] of villages.entries()) {
    L.push(await call(admin, 'POST', '/api/locations', { village_name, dcs_id: d.id, taluka: 'Demo Taluka', district: 'Banaskantha', collection_route: `Route ${i < 2 ? 'N' : 'S'}${(i % 2) + 1}`, assigned_collector_id: U[col].id, gps_lat: r2(24.17 + i * 0.03, 5), gps_lng: r2(72.43 + i * 0.02, 5) }));
  }
  const lab = await call(admin, 'POST', '/api/laboratories', { lab_code: 'DEMO-LAB', name: 'Demo Reference Laboratory', accreditation: 'Demo only — not a real laboratory' });
  const pa1 = await call(admin, 'POST', '/api/instruments', { instrument_code: 'DEMO-PA-01', name: 'Demo Prompt analyser North', instrument_type: 'prompt_analyser', dcs_id: dcs1.id });
  const pa2 = await call(admin, 'POST', '/api/instruments', { instrument_code: 'DEMO-PA-02', name: 'Demo Prompt analyser South', instrument_type: 'prompt_analyser', dcs_id: dcs2.id });
  const assign = { banas: L.map((l) => ['location', l.id]), vet: L.map((l) => ['location', l.id]), dcsop: L.map((l) => ['location', l.id]),
    collector1: [['location', L[0].id], ['location', L[1].id]], collector2: [['location', L[2].id], ['location', L[3].id]], labop: [['laboratory', lab.id]] };
  for (const [u, list] of Object.entries(assign)) await call(admin, 'PUT', `/api/users/${U[u].id}/assignments`, { assignments: list.map(([scope_type, scope_id]) => ({ scope_type, scope_id })) });

  console.log('Registering farmers and animals…');
  const vet = await login('vet');
  const first = ['Demo Farmer', 'Sample Farmer', 'Test Farmer'];
  const F = []; const A = [];
  const breeds = { cow: ['Gir', 'Kankrej', 'HF cross'], buffalo: ['Mehsani', 'Banni'] };
  for (const loc of L) {
    for (let k = 0; k < 3; k++) {
      const f = await call(vet, 'POST', '/api/farmers', { full_name: `${first[k]} ${loc.location_code}-${k + 1}`, contact_number: `90000${String(F.length + 1).padStart(5, '0')}`, location_id: loc.id, dcs_member_number: `DM-${loc.location_code}-${k + 1}`, declared_animals: 2, registration_date: addDays(today, -60) });
      f.location_id = loc.id; F.push(f);
      for (const type of ['cow', 'buffalo'].slice(0, k === 2 ? 1 : 2)) {
        const a = await call(vet, 'POST', '/api/animals', { farmer_id: f.id, animal_type: type, tag_number: `DEMO-${String(A.length + 1).padStart(4, '0')}`, breed: pick(breeds[type]), age_years: r2(3 + rnd() * 6, 1), lactation_number: 1 + Math.floor(rnd() * 4), days_in_milk: 20 + Math.floor(rnd() * 220), health_status: 'healthy', registration_date: addDays(today, -60) });
        a.farmer = f; a.loc = loc; A.push(a);
      }
    }
  }

  console.log('B469 device…');
  const lookups = await call(admin, 'GET', '/api/lookups');
  const cfg = lookups.channel_configs[0];
  const dev = await call(admin, 'POST', '/api/b469/devices', { device_code: 'DEMO-B469-01', name: 'Demo B469 unit (simulated data)', ble_name: 'B469-DEMO', serial_number: 'DEMO-0001', hardware_version: 'demo', firmware_version: 'demo', channel_config_id: cfg.id, notes: 'Demo device — all its scans are simulated.' });

  console.log('Schedules…');
  for (const loc of L) await call(admin, 'POST', '/api/schedules', { title: `${loc.location_code} morning & evening (demo)`, scope_type: 'location', location_id: loc.id, sessions: 'both', start_date: addDays(today, -14), end_date: addDays(today, 30) });

  console.log('Samples, analyser readings and simulated B469 scans (14 days)…');
  const tok = { collector1: await login('collector1'), collector2: await login('collector2'), dcsop: await login('dcsop'), labop: await login('labop'), banas: await login('banas') };
  const comp = (type, session) => {
    const b = type === 'buffalo';
    const fat = norm(b ? 6.9 : 4.1, b ? 0.6 : 0.35) + (session === 'evening' ? 0.25 : 0);
    const snf = norm(b ? 9.2 : 8.5, 0.25); const protein = norm(b ? 3.7 : 3.25, 0.15); const lactose = norm(4.65, 0.12);
    return { fat: r2(fat), snf: r2(snf), protein: r2(protein), lactose: r2(lactose), density: r2(norm(b ? 1031 : 1029, 1), 1), added_water: r2(Math.max(0, norm(0.3, 0.6))),
      temperature: r2(norm(31, 2), 1), freezing_point: r2(norm(-0.53, 0.006), 3), conductivity: r2(norm(4.8, 0.35)), ph: r2(norm(6.68, 0.05)), total_solids: r2(fat + snf), acidity: r2(norm(0.14, 0.01), 3) };
  };
  const units = Object.fromEntries(lookups.parameters.map((p) => [p.code, p.unit]));
  const spectrum = (c) => cfg.wavelengths.map((w, i) => Math.round(1800 + 900 * Math.sin(i / 3) + c.fat * 140 * (w > 700 ? 1.6 : 0.6) + c.protein * 90 + norm(0, 25)));
  const samples = [];
  for (let d = 13; d >= 0; d--) {
    const date = addDays(today, -d);
    for (const session of ['morning', 'evening']) {
      if (d === 0 && session === 'evening' && nowHour < 14) continue;
      for (const loc of L) {
        if (d === 3 && session === 'evening' && loc === L[3]) continue; // one missed collection for the schedule view
        const colName = loc === L[0] || loc === L[1] ? 'collector1' : 'collector2';
        const animals = A.filter((a) => a.loc === loc);
        const chosen = animals.filter(() => rnd() < 0.6).slice(0, 3);
        const time = session === 'morning' ? `0${6 + Math.floor(rnd() * 3)}:${String(Math.floor(rnd() * 60)).padStart(2, '0')}` : `1${7 + Math.floor(rnd() * 2)}:${String(Math.floor(rnd() * 60)).padStart(2, '0')}`;
        const plan = chosen.map((a) => ({ sample_type: `individual_${a.animal_type}`, farmer_id: a.farmer.id, animal_id: a.id, type: a.animal_type }));
        plan.push({ sample_type: 'pooled_cow', farmer_ids: F.filter((f) => f.location_id === loc.id).map((f) => f.id), type: 'cow' });
        if (rnd() < 0.3) plan.push({ sample_type: 'mixed', farmer_ids: F.filter((f) => f.location_id === loc.id).map((f) => f.id), type: rnd() < 0.5 ? 'cow' : 'buffalo' });
        for (const p of plan) {
          const body = { location_id: loc.id, sample_type: p.sample_type, session, collection_date: date, collection_time: time, quantity_litres: r2(p.animal_id ? 0.25 : 0.5, 2), sample_temperature_c: r2(norm(30, 3), 1),
            sample_condition: rnd() < 0.03 ? 'spilled' : 'good', container_id: `BTL-${Math.floor(rnd() * 9000 + 1000)}`, confirm_duplicate: true };
          if (p.animal_id) { body.farmer_id = p.farmer_id; body.animal_id = p.animal_id; }
          if (p.farmer_ids) body.sources = p.farmer_ids.map((farmer_id) => ({ farmer_id }));
          const sres = await call(tok[colName], 'POST', '/api/samples', body);
          const s = sres.sample || sres;
          samples.push({ ...s, type: p.type, date, session });
          const c = comp(p.type, session);
          s._comp = c; samples[samples.length - 1]._comp = c;
          // analyser readings: all but the most recent few
          if (!(d === 0 && rnd() < 0.5)) {
            const readings = Object.entries(c).map(([parameter_code, value]) => ({ parameter_code, value, unit: units[parameter_code] }));
            await call(tok.dcsop, 'POST', `/api/samples/${s.id}/measurements`, { source: 'prompt_analyser', instrument_id: (loc === L[0] || loc === L[1] ? pa1 : pa2).id, test_datetime: `${date}T${time}:00+05:30`, readings, confirm_out_of_range: true });
          }
          // simulated B469 scans on ~half the individual samples, 3 repeats
          if (p.animal_id && rnd() < 0.5 && d > 0) {
            for (let rep = 1; rep <= 3; rep++) await call(tok.dcsop, 'POST', '/api/b469/scans', { sample_id: s.id, device_id: dev.id, acquisition_mode: 'simulated', scan_number: 1, repeat_number: rep, values: spectrum(c), integration_time_ms: 100, sample_temperature_c: r2(norm(28, 1), 1) });
          }
        }
      }
    }
  }

  console.log('Laboratory dispatch, receipt, reports and verification…');
  const forLab = samples.filter((s) => s.sample_type.startsWith('individual') && s.date <= addDays(today, -4)).filter(() => rnd() < 0.35);
  for (const [i, s] of forLab.entries()) {
    const disp = await call(tok.banas, 'POST', '/api/lab/dispatches', { sample_id: s.id, laboratory_id: lab.id, dispatched_at: `${s.date}T12:30:00+05:30`, preservation_method: 'Bronopol, 4 °C', transport_temp_c: 4 });
    if (i % 6 === 5) continue; // some still in transit
    await call(tok.labop, 'POST', `/api/lab/dispatches/${disp.id}/receive`, { received_at: `${addDays(s.date, 1)}T10:00:00+05:30`, lab_sample_id: `DL-${1000 + i}`, receipt_condition: 'Cold, seal intact', accepted: true });
    if (i % 5 === 4) continue; // received, report pending
    const ref = Object.fromEntries(Object.entries(s._comp).map(([k, v]) => [k, k === 'fat' ? r2(v - 0.05 + norm(0, 0.06)) : k === 'protein' ? r2(v + norm(0, 0.05)) : v]));
    const readings = ['fat', 'snf', 'protein', 'lactose', 'total_solids'].map((k) => ({ parameter_code: k, value: ref[k], unit: units[k] }));
    const fd = new FormData();
    for (const [k, v] of Object.entries({ sample_id: s.id, laboratory_id: lab.id, dispatch_id: disp.id, report_number: `DEMO-R-${2000 + i}`, test_date: addDays(s.date, 2), testing_method: 'FTIR (demo)', lab_sample_id: `DL-${1000 + i}` })) fd.append(k, String(v));
    fd.append('readings', JSON.stringify(readings));
    fd.append('files', new Blob([`sample_code,parameter,value\n${readings.map((r) => `${s.sample_code},${r.parameter_code},${r.value}`).join('\n')}\n`], { type: 'text/csv' }), `DEMO-R-${2000 + i}.csv`);
    const rep = await call(tok.labop, 'POST', '/api/lab/reports', undefined, fd);
    if (i % 3 !== 2) await call(admin, 'POST', `/api/lab/reports/${rep.id}/verify`, { status: 'verified' });
  }

  console.log('Verifying older samples…');
  for (const s of samples.filter((x) => x.date <= addDays(today, -7))) {
    if (rnd() < 0.7) await call(tok.banas, 'POST', `/api/samples/${s.id}/verify`, {}).catch(() => {}); // samples with open errors stay unverified, by design
  }

  console.log('Experimental study (potassium dichromate stability — demo)…');
  const st = await call(admin, 'POST', '/api/studies', { name: 'DEMO — Potassium dichromate preservation stability (72 h)', objective: 'Demonstration of the experimental-study workflow. Not a real study.', protocol_reference: 'DEMO-PROTOCOL-001', protocol_details: 'Demo protocol: split pooled sample; treat half with preservative; observe fat, SNF and pH every 12 h for 72 h at room temperature.', measurement_interval_min: 720, planned_duration_hours: 72, start_date: addDays(today, -3) });
  await call(admin, 'PATCH', `/api/studies/${st.id}`, { status: 'approved' });
  const groups = [['Treated', 'treated'], ['Control', 'untreated']];
  const t0 = new Date(`${addDays(today, -3)}T09:00:00+05:30`);
  for (const [g, status] of groups) {
    const es = await call(admin, 'POST', `/api/studies/${st.id}/samples`, { treatment_group: g, treatment_status: status, treatment_datetime: status === 'treated' ? t0.toISOString() : null, storage_conditions: 'Room temperature (~28 °C)', new_sample: { location_id: L[0].id, sample_type: 'pooled_cow', session: 'morning', collection_date: addDays(today, -3) } });
    const obs = [];
    for (let hr = 0; hr <= 72; hr += 12) {
      const at = new Date(t0.getTime() + hr * 3600e3).toISOString();
      const drift = status === 'treated' ? hr * 0.0004 : hr * 0.0035;
      obs.push({ study_sample_id: es.id, observed_at: at, temperature_c: 28, parameter_code: 'fat', value: r2(4.2 - drift * 2 + norm(0, 0.02)), unit: '%' });
      obs.push({ study_sample_id: es.id, observed_at: at, temperature_c: 28, parameter_code: 'ph', value: r2(6.68 - drift * 3 + norm(0, 0.01)), unit: units.ph });
    }
    // the treated-group reference time is the treatment time; untreated uses the study start
    await call(admin, 'POST', `/api/studies/${st.id}/observations`, { observations: obs });
  }

  runQc();
  generateNotifications();
  const n = (sql) => get(sql).n;
  console.log(`\nDemo data ready: ${n('SELECT COUNT(*) AS n FROM milk_samples')} samples, ${n('SELECT COUNT(*) AS n FROM milk_measurements')} readings, ${n('SELECT COUNT(*) AS n FROM b469_scans')} simulated B469 scans, ${n('SELECT COUNT(*) AS n FROM lab_reports')} lab reports.`);
  console.log(`Sign in with any of: admin, banas, vet, collector1, collector2, dcsop, labop, analyst, manager — password ${DEMO_PASSWORD}`);
} catch (e) {
  console.error('Seeding failed:', e.message);
  process.exitCode = 1;
} finally {
  server.close();
  closeDb();
}

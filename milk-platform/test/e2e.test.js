// End-to-end workflow test against a real server and a throw-away database:
// Register Location → Farmer → Animal → Sample → Prompt readings → B469 scan →
// Lab report → Verify → Report → Dataset export, plus RBAC, immutability and offline sync.
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'mdp-test-'));
process.env.APP_ENV = 'test';
process.env.DB_FILE = path.join(dir, 'test.db');
process.env.UPLOAD_DIR = path.join(dir, 'uploads');
process.env.BACKUP_DIR = path.join(dir, 'backups');

const { openDb, insert, nextSeq, run: dbRun, closeDb } = await import('../server/lib/db.js');
const { hashPassword } = await import('../server/lib/auth.js');
const { createApp } = await import('../server/app.js');

let server; let base;
const PW = 'Testpass12345';

before(async () => {
  openDb();
  insert('users', { user_code: `U${nextSeq('U')}`, username: 'root', full_name: 'Root Admin', role_code: 'SUPER_ADMIN', password_hash: hashPassword(PW) });
  server = createApp().listen(0);
  await new Promise((r) => server.once('listening', r));
  base = `http://127.0.0.1:${server.address().port}`;
});
after(() => { server?.close(); closeDb(); fs.rmSync(dir, { recursive: true, force: true }); });

async function call(token, method, url, body, { form, raw } = {}) {
  const headers = { 'X-Requested-With': 'mdp' };
  if (token) headers.Authorization = `Bearer ${token}`;
  let payload;
  if (form) payload = form;
  else if (body !== undefined) { headers['Content-Type'] = 'application/json'; payload = JSON.stringify(body); }
  const res = await fetch(base + url, { method, headers, body: payload });
  if (raw) return res;
  const text = await res.text();
  let data; try { data = JSON.parse(text); } catch { data = text; }
  return { status: res.status, data };
}
const login = async (u) => (await call(null, 'POST', '/api/auth/login', { username: u, password: PW })).data.token;

const S = {}; // shared state across steps

test('full workflow', async (t) => {
  const root = await login('root');
  assert.ok(root, 'root login');

  await t.test('unauthenticated and CSRF protections', async () => {
    assert.equal((await call(null, 'GET', '/api/samples')).status, 401);
    const r = await fetch(base + '/api/auth/login', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: '{}' });
    assert.equal(r.status, 403, 'POST without X-Requested-With is refused');
  });

  await t.test('users and master data', async () => {
    for (const [username, role] of [['banas', 'BANAS_ADMIN'], ['col1', 'COLLECTOR'], ['col2', 'COLLECTOR'], ['dcsop', 'DCS_OPERATOR'], ['labop', 'LAB_OPERATOR'], ['analyst', 'DATA_ANALYST'], ['vet', 'AHC_VET']]) {
      const r = await call(root, 'POST', '/api/users', { username, full_name: username.toUpperCase(), role_code: role, password: PW });
      assert.equal(r.status, 201, JSON.stringify(r.data));
      S[username] = r.data.id;
    }
    const weak = await call(root, 'POST', '/api/users', { username: 'weak', full_name: 'W', role_code: 'COLLECTOR', password: 'short' });
    assert.equal(weak.status, 422);

    const dcs = await call(root, 'POST', '/api/dcs', { dcs_code: '1001', name: 'Test Dudh Mandali', district: 'Banaskantha' });
    assert.equal(dcs.status, 201); S.dcs = dcs.data.id;
    const loc = await call(root, 'POST', '/api/locations', { village_name: 'Testpur', dcs_id: S.dcs, collection_route: 'R1', assigned_collector_id: S.col1, gps_lat: 24.1, gps_lng: 72.4 });
    assert.equal(loc.status, 201); assert.equal(loc.data.location_code, 'L1'); S.loc = loc.data.id;
    const loc2 = await call(root, 'POST', '/api/locations', { village_name: 'Otherpur', dcs_id: S.dcs, assigned_collector_id: S.col2 });
    assert.equal(loc2.data.location_code, 'L2'); S.loc2 = loc2.data.id;

    await call(root, 'PUT', `/api/users/${S.banas}/assignments`, { assignments: [{ scope_type: 'dcs', scope_id: S.dcs }] });
    await call(root, 'PUT', `/api/users/${S.dcsop}/assignments`, { assignments: [{ scope_type: 'location', scope_id: S.loc }] });
    await call(root, 'PUT', `/api/users/${S.vet}/assignments`, { assignments: [{ scope_type: 'location', scope_id: S.loc }] });

    const vet = await login('vet');
    const f = await call(vet, 'POST', '/api/farmers', { full_name: 'Ramesh Patel', contact_number: '9800000001', location_id: S.loc });
    assert.equal(f.status, 201, JSON.stringify(f.data)); assert.equal(f.data.farmer_code, 'F1'); S.farmer = f.data.id;
    const fOut = await call(vet, 'POST', '/api/farmers', { full_name: 'Outside', location_id: S.loc2 });
    assert.equal(fOut.status, 403, 'vet cannot register in unassigned location');
    const a = await call(vet, 'POST', '/api/animals', { farmer_id: S.farmer, animal_type: 'cow', breed: 'Gir', age_years: 5, lactation_number: 2, days_in_milk: 80 });
    assert.equal(a.status, 201); assert.equal(a.data.animal_code, 'C1'); S.cow = a.data.id;
    const b = await call(vet, 'POST', '/api/animals', { farmer_id: S.farmer, animal_type: 'buffalo', breed: 'Banni' });
    S.buffalo = b.data.id;
    const col = await login('col1');
    assert.equal((await call(col, 'POST', '/api/farmers', { full_name: 'X', location_id: S.loc })).status, 403, 'collector cannot register farmers');
  });

  await t.test('sample collection rules', async () => {
    const col = await login('col1');
    S.col1Token = col;
    const s = await call(col, 'POST', '/api/samples', { location_id: S.loc, farmer_id: S.farmer, animal_id: S.cow, sample_type: 'individual_cow', session: 'morning', quantity_litres: 0.25, sample_temperature_c: 6.5, container_id: 'BOT-01' });
    assert.equal(s.status, 201, JSON.stringify(s.data));
    assert.match(s.data.sample_code, /^S\d{6}M-U\d+-001$/);
    S.sample = s.data.id; S.sampleCode = s.data.sample_code;

    const dup = await call(col, 'POST', '/api/samples', { location_id: S.loc, animal_id: S.cow, sample_type: 'individual_cow', session: 'morning' });
    assert.equal(dup.status, 409); assert.equal(dup.data.details.code, 'DUPLICATE_SAMPLE');
    const wrongType = await call(col, 'POST', '/api/samples', { location_id: S.loc, animal_id: S.buffalo, sample_type: 'individual_cow', session: 'evening' });
    assert.equal(wrongType.status, 422);
    const pooledWithAnimal = await call(col, 'POST', '/api/samples', { location_id: S.loc, farmer_id: S.farmer, animal_id: S.cow, sample_type: 'pooled_cow', session: 'evening' });
    assert.equal(pooledWithAnimal.status, 422);
    const pooled = await call(col, 'POST', '/api/samples', { location_id: S.loc, sample_type: 'mixed', session: 'evening', sources: [{ farmer_id: S.farmer, contribution_litres: 3 }] });
    assert.equal(pooled.status, 201); assert.equal(pooled.data.animal_id, null); assert.equal(pooled.data.sources.length, 1);
    const indivNoAnimal = await call(col, 'POST', '/api/samples', { location_id: S.loc, farmer_id: S.farmer, sample_type: 'individual_buffalo', session: 'evening' });
    assert.equal(indivNoAnimal.status, 422);
    const outside = await call(col, 'POST', '/api/samples', { location_id: S.loc2, sample_type: 'mixed', session: 'morning' });
    assert.equal(outside.status, 403, 'collector limited to own route');
    const col2 = await login('col2');
    assert.equal((await call(col2, 'GET', `/api/samples/${S.sample}`)).status, 403, 'other collector cannot read sample');
  });

  await t.test('Prompt analyser readings, validation and corrections', async () => {
    const col = S.col1Token;
    const instr = await call(root, 'POST', '/api/instruments', { instrument_code: 'PROMPT-01', name: 'Prompt analyser', instrument_type: 'prompt_analyser', dcs_id: S.dcs });
    assert.equal(instr.status, 201); S.instr = instr.data.id;
    const readings = [
      { parameter_code: 'fat', value: 4.3, unit: '%' }, { parameter_code: 'snf', value: 8.6, unit: '%' }, { parameter_code: 'protein', value: 3.2, unit: '%' },
      { parameter_code: 'lactose', value: 4.7, unit: '%' }, { parameter_code: 'density', value: 1029.5, unit: 'kg/m³' }, { parameter_code: 'added_water', value: 0, unit: '%' },
    ];
    const wrongUnit = await call(col, 'POST', `/api/samples/${S.sample}/measurements`, { source: 'prompt_analyser', instrument_id: S.instr, readings: [{ parameter_code: 'fat', value: 4.3, unit: 'g/L' }] });
    assert.equal(wrongUnit.status, 422);
    const oor = await call(col, 'POST', `/api/samples/${S.sample}/measurements`, { source: 'prompt_analyser', instrument_id: S.instr, readings: [...readings, { parameter_code: 'ph', value: 66, unit: 'pH' }] });
    assert.equal(oor.status, 422); assert.equal(oor.data.details.code, 'OUT_OF_RANGE');
    const ok = await call(col, 'POST', `/api/samples/${S.sample}/measurements`, { source: 'prompt_analyser', instrument_id: S.instr, method: 'Ultrasonic', readings: [...readings, { parameter_code: 'ph', value: 66, unit: 'pH' }], confirm_out_of_range: true });
    assert.equal(ok.status, 201, JSON.stringify(ok.data)); assert.equal(ok.data.created.length, 7); assert.equal(ok.data.flagged, 1);
    S.phId = ok.data.created.find((m) => m.unit === 'pH').id;
    const det = await call(col, 'GET', `/api/samples/${S.sample}`);
    assert.equal(det.data.status, 'tested');

    const dcsop = await login('dcsop');
    const corr = await call(dcsop, 'POST', `/api/measurements/${S.phId}/correct`, { value: 6.6, correction_reason: 'Decimal point missed on entry; analyser display showed 6.6' });
    assert.equal(corr.status, 201); assert.equal(corr.data.value_kind, 'corrected'); assert.equal(corr.data.supersedes_id, S.phId);
    // original is preserved
    const after2 = await call(root, 'GET', `/api/samples/${S.sample}`);
    assert.equal(after2.data.measurements.find((m) => m.id === S.phId).value, 66);
    // database refuses to change raw values
    assert.throws(() => dbRun('UPDATE milk_measurements SET value = 1 WHERE id = ?', S.phId), /immutable/);
    assert.throws(() => dbRun('DELETE FROM milk_measurements WHERE id = ?', S.phId), /cannot be deleted/);
  });

  await t.test('B469 device, scans, immutability', async () => {
    const analyst = await login('analyst');
    const dev = await call(analyst, 'POST', '/api/b469/devices', { device_code: 'B469-P01', name: 'Prototype 1', channel_config_id: 1, firmware_version: '0.3.1', hardware_version: 'Triad-proto' });
    assert.equal(dev.status, 201); S.dev = dev.data.id;
    const values = [412, 530, 610, 702, 801, 905, 1010, 1102, 1203, 1300, 1404, 1500, 1590, 1700, 1820, 1950, 2010, 2104];
    const scan = await call(S.col1Token, 'POST', '/api/b469/scans', { sample_code: S.sampleCode, device_id: S.dev, values, acquisition_mode: 'manual', integration_time_ms: 50 });
    assert.equal(scan.status, 201, JSON.stringify(scan.data)); assert.equal(scan.data.readings.length, 18); assert.equal(scan.data.readings[0].wavelength_nm, 410);
    S.scan = scan.data.id;
    const rep = await call(S.col1Token, 'POST', '/api/b469/scans', { sample_code: S.sampleCode, device_id: S.dev, values: values.map((v) => v + 3), scan_number: 1, repeat_number: 2 });
    assert.equal(rep.status, 201);
    const dupScan = await call(S.col1Token, 'POST', '/api/b469/scans', { sample_code: S.sampleCode, device_id: S.dev, values, scan_number: 1, repeat_number: 1 });
    assert.equal(dupScan.status, 409);
    const short = await call(S.col1Token, 'POST', '/api/b469/scans', { sample_code: S.sampleCode, device_id: S.dev, values: values.slice(0, 17) });
    assert.equal(short.status, 422);
    const noDev = await call(S.col1Token, 'POST', '/api/b469/scans', { sample_code: S.sampleCode, device_code: 'NOPE', values });
    assert.equal(noDev.status, 422);
    assert.throws(() => dbRun('UPDATE b469_spectral_readings SET raw_value = 0 WHERE scan_id = ?', S.scan), /immutable/);
    const pre = await call(analyst, 'POST', `/api/b469/scans/${S.scan}/preprocess`, { method: 'snv' });
    assert.equal(pre.status, 201); assert.equal(pre.data.preprocessed.length, 1); assert.equal(pre.data.readings[0].raw_value, 412, 'raw untouched');
    const rpt = await call(analyst, 'GET', `/api/b469/repeatability?sample_id=${S.sample}`);
    assert.equal(rpt.data.channels[0].n, 2);
    // file import (CSV with nm columns)
    const csv = `sample_code,device_code,scan_number,repeat_number,scanned_at,${[410, 435, 460, 485, 510, 535, 560, 585, 610, 645, 680, 705, 730, 760, 810, 860, 900, 940].map((w) => `nm_${w}`).join(',')}\n${S.sampleCode},B469-P01,2,1,2026-12-07 08:10,${values.map((v) => v + 9).join(',')}\n`;
    const fd = new FormData(); fd.append('file', new Blob([csv], { type: 'text/csv' }), 'scan.csv'); fd.append('commit', 'true');
    const imp = await call(analyst, 'POST', '/api/b469/scans/import', undefined, { form: fd });
    assert.equal(imp.status, 200, JSON.stringify(imp.data)); assert.equal(imp.data.created, 1);
    const simProd = await call(analyst, 'GET', '/api/b469/ble-config');
    assert.equal(simProd.data.configured, false);
  });

  await t.test('laboratory dispatch, receipt, report upload and comparison', async () => {
    const lab = await call(root, 'POST', '/api/laboratories', { lab_code: 'REF-LAB', name: 'Reference Lab' });
    assert.equal(lab.status, 201); S.lab = lab.data.id;
    await call(root, 'PUT', `/api/users/${S.labop}/assignments`, { assignments: [{ scope_type: 'laboratory', scope_id: S.lab }] });
    const labop = await login('labop');
    assert.equal((await call(labop, 'GET', `/api/samples/${S.sample}`)).status, 403, 'lab cannot see undispatched sample');
    const d = await call(S.col1Token, 'POST', '/api/lab/dispatches', { sample_id: S.sample, laboratory_id: S.lab, preservation_method: 'Bronopol, 4 °C' });
    assert.equal(d.status, 201); S.dispatch = d.data.id;
    assert.equal((await call(labop, 'GET', `/api/samples/${S.sample}`)).status, 200, 'lab can see dispatched sample');
    const rec = await call(labop, 'POST', `/api/lab/dispatches/${S.dispatch}/receive`, { lab_sample_id: 'RL-0001', receipt_condition: 'Cold, intact' });
    assert.equal(rec.status, 200); assert.equal(rec.data.status, 'received');
    const fd = new FormData();
    fd.append('sample_id', String(S.sample)); fd.append('laboratory_id', String(S.lab)); fd.append('test_date', '2026-12-07');
    fd.append('report_number', 'RPT-1'); fd.append('testing_method', 'FTIR (ISO 9622)');
    fd.append('readings', JSON.stringify([{ parameter_code: 'fat', value: 4.21, unit: '%' }, { parameter_code: 'snf', value: 8.7, unit: '%' }, { parameter_code: 'protein', value: 3.25, unit: '%' }]));
    fd.append('files', new Blob([Buffer.from('%PDF-1.4\n%test\n')], { type: 'application/pdf' }), 'report.pdf');
    const rep = await call(labop, 'POST', '/api/lab/reports', undefined, { form: fd });
    assert.equal(rep.status, 201, JSON.stringify(rep.data)); assert.equal(rep.data.measurements.length, 3); assert.equal(rep.data.files.length, 1);
    S.report = rep.data.id;
    const bad = new FormData();
    bad.append('sample_id', String(S.sample)); bad.append('laboratory_id', String(S.lab)); bad.append('test_date', '2026-12-07');
    bad.append('files', new Blob(['MZ fake exe']), 'evil.pdf');
    assert.equal((await call(labop, 'POST', '/api/lab/reports', undefined, { form: bad })).status, 415, 'file type checked by content');
    const ver = await call(labop, 'POST', `/api/lab/reports/${S.report}/verify`, { status: 'verified' });
    assert.equal(ver.data.verification_status, 'verified');
    const cmp = await call(root, 'GET', `/api/lab/compare/${S.sample}`);
    const fat = cmp.data.rows.find((x) => x.parameter === 'fat');
    assert.equal(fat.prompt_analyser, 4.3); assert.equal(fat.reference_lab, 4.21); assert.equal(fat.prompt_minus_lab, 0.09);
    const ph = cmp.data.rows.find((x) => x.parameter === 'ph');
    assert.equal(ph.prompt_analyser, 6.6, 'comparison uses corrected value');
    const file = await call(labop, 'GET', `/api/attachments/${rep.data.files[0].id}`, undefined, { raw: true });
    assert.equal(file.status, 200); assert.equal(file.headers.get('content-type'), 'application/pdf');
  });

  await t.test('data quality and verification', async () => {
    const banas = await login('banas');
    const blocked = await call(banas, 'POST', `/api/samples/${S.sample}/verify`, {});
    assert.equal(blocked.status, 409, 'open error flag blocks verification');
    const qc = await call(root, 'POST', '/api/qc/run');
    assert.equal(qc.status, 200);
    const flags = await call(banas, 'GET', '/api/qc/flags?status=open');
    const f = flags.data.rows.find((x) => x.sample_id === S.sample && x.severity === 'error');
    assert.ok(f, 'error flag listed');
    for (const fl of flags.data.rows.filter((x) => x.sample_id === S.sample && x.severity === 'error')) {
      const res = await call(banas, 'POST', `/api/qc/flags/${fl.id}/resolve`, { status: 'resolved', note: 'Corrected value recorded and checked' });
      assert.equal(res.status, 200);
    }
    const okv = await call(banas, 'POST', `/api/samples/${S.sample}/verify`, { note: 'All readings checked' });
    assert.equal(okv.status, 200, JSON.stringify(okv.data)); assert.equal(okv.data.status, 'verified');
    const qc2 = await call(root, 'POST', '/api/qc/run');
    assert.equal(qc2.status, 200);
    const still = await call(banas, 'GET', '/api/qc/flags?status=open&rule_code=INVALID_VALUE');
    assert.equal(still.data.rows.filter((x) => x.sample_id === S.sample).length, 0, 'resolved flag not re-raised (value superseded)');
  });

  await t.test('dashboard, reports and dataset export', async () => {
    const dash = await call(root, 'GET', '/api/dashboard');
    assert.equal(dash.status, 200);
    assert.equal(dash.data.kpis.locations, 2); assert.equal(dash.data.kpis.farmers, 1); assert.equal(dash.data.kpis.animals, 2);
    assert.equal(dash.data.kpis.samples_total, 2); assert.equal(dash.data.kpis.tested, 1); assert.equal(dash.data.kpis.verified, 1);
    assert.equal(dash.data.kpis.b469_scanned_samples, 1);
    const list = await call(root, 'GET', '/api/reports');
    assert.ok(list.data.length >= 14);
    for (const key of list.data.map((x) => x.key).filter((k) => k !== 'experiment')) {
      const v = await call(root, 'GET', `/api/reports/${key}?format=view`);
      assert.equal(v.status, 200, `${key}: ${JSON.stringify(v.data)}`);
    }
    for (const [fmt, type] of [['pdf', 'application/pdf'], ['xlsx', 'spreadsheetml'], ['csv', 'text/csv']]) {
      const r = await call(root, 'GET', `/api/reports/daily?format=${fmt}`, undefined, { raw: true });
      assert.equal(r.status, 200, fmt); assert.ok(r.headers.get('content-type').includes(type), fmt);
      const buf = Buffer.from(await r.arrayBuffer());
      if (fmt === 'pdf') assert.equal(buf.subarray(0, 5).toString(), '%PDF-');
    }
    const ds = await call(await login('analyst'), 'GET', '/api/analytics/dataset?format=json&purpose=all');
    assert.equal(ds.status, 200);
    const row = ds.data.samples.find((x) => x.sample_code === S.sampleCode);
    assert.equal(row.prompt_fat, 4.3); assert.equal(row.lab_fat, 4.21); assert.equal(row.prompt_ph, 6.6);
    assert.equal(ds.data.b469_scans.length, 3); assert.equal(ds.data.b469_scans[0].raw_410nm, 412);
    assert.equal(ds.data.b469_preprocessed.length, 1);
    assert.ok(ds.data.measurements.some((m) => m.value === 66), 'original value retained in long table');
    const xl = await call(await login('analyst'), 'GET', '/api/analytics/dataset?format=xlsx', undefined, { raw: true });
    assert.equal(xl.status, 200);
    const mc = await call(root, 'GET', '/api/analytics/method-comparison?parameter=fat&method=prompt_analyser&purpose=all');
    assert.equal(mc.data.n_pairs, 1); assert.equal(mc.data.stats.bias, 0.09);
    assert.equal((await call(S.col1Token, 'GET', '/api/analytics/dataset?format=json')).status, 403, 'collector cannot export datasets');
    assert.equal((await call(await login('labop'), 'GET', '/api/b469/scans?format=csv')).status, 403);
  });

  await t.test('offline sync is idempotent and never loses data', async () => {
    const col = S.col1Token;
    const items = [
      { client_uuid: 'c-sample-1', type: 'sample', created_at: new Date().toISOString(), payload: { location_id: S.loc, animal_id: S.buffalo, sample_type: 'individual_buffalo', session: 'evening', sample_code: S.sampleCode } },
      { client_uuid: 'c-meas-1', type: 'measurements', payload: { sample_client_uuid: 'c-sample-1', source: 'prompt_analyser', readings: [{ parameter_code: 'fat', value: 7.1, unit: '%' }] } },
      { client_uuid: 'c-bad', type: 'measurements', payload: { sample_client_uuid: 'missing', source: 'prompt_analyser', readings: [{ parameter_code: 'fat', value: 7.1, unit: '%' }] } },
    ];
    const r1 = await call(col, 'POST', '/api/sync', { device_label: 'test-phone', items });
    assert.equal(r1.status, 200);
    const sRes = r1.data.results.find((x) => x.client_uuid === 'c-sample-1');
    assert.equal(sRes.status, 'conflict_resolved', 'taken sample code reassigned, record kept');
    assert.notEqual(sRes.sample_code, S.sampleCode);
    assert.equal(r1.data.results.find((x) => x.client_uuid === 'c-meas-1').status, 'applied');
    assert.equal(r1.data.results.find((x) => x.client_uuid === 'c-bad').status, 'error');
    const r2 = await call(col, 'POST', '/api/sync', { device_label: 'test-phone', items: items.slice(0, 2) });
    assert.deepEqual(r2.data.results.map((x) => x.status), ['duplicate', 'duplicate']);
    const logs = await call(col, 'GET', '/api/sync/logs');
    assert.equal(logs.data.total, 5);
  });

  await t.test('schedules, notifications, studies, audit', async () => {
    const banas = await login('banas');
    const today = new Date().toISOString().slice(0, 10);
    const sch = await call(banas, 'POST', '/api/schedules', { title: 'C1 daily', scope_type: 'animal', animal_id: S.cow, sessions: 'both', start_date: '2026-01-01', end_date: '2027-12-31' });
    assert.equal(sch.status, 201, JSON.stringify(sch.data));
    const cal = await call(banas, 'GET', `/api/schedules/calendar?from=${today}&to=${today}`);
    assert.equal(cal.status, 200);
    const gen = await call(root, 'POST', '/api/notifications/generate');
    assert.equal(gen.status, 200);
    const nots = await call(root, 'GET', '/api/notifications');
    assert.equal(nots.status, 200);

    const st = await call(root, 'POST', '/api/studies', { name: 'K2Cr2O7 stability', protocol_reference: 'SAPL-PROT-001 v1', measurement_interval_min: 60 });
    assert.equal(st.status, 201); assert.equal(st.data.study_code, 'EXP001');
    const analyst = await login('analyst');
    assert.equal((await call(analyst, 'POST', '/api/studies', { name: 'x', protocol_reference: 'y' })).status, 403, 'only authorised users create protocols');
    assert.equal((await call(analyst, 'POST', `/api/studies/${st.data.id}/samples`, { sample_code: S.sampleCode, treatment_group: 'A', treatment_status: 'untreated' })).status, 409, 'draft study is locked');
    await call(root, 'PATCH', `/api/studies/${st.data.id}`, { status: 'approved' });
    const es = await call(analyst, 'POST', `/api/studies/${st.data.id}/samples`, { new_sample: { location_id: S.loc, sample_type: 'mixed', session: 'morning', sources: [{ source_group: 'Bulk tank' }] }, treatment_group: 'T1', treatment_status: 'treated', treatment_datetime: new Date(Date.now() - 3 * 3600e3).toISOString() });
    assert.equal(es.status, 201, JSON.stringify(es.data));
    const ob = await call(analyst, 'POST', `/api/studies/${st.data.id}/observations`, { observations: [0, 1, 2].map((h) => ({ study_sample_id: es.data.id, observed_at: new Date(Date.now() - (2 - h) * 3600e3).toISOString(), temperature_c: 25, parameter_code: 'ph', value: 6.6 - h * 0.01 })) });
    assert.equal(ob.status, 201); assert.equal(ob.data.created, 3);
    const det = await call(analyst, 'GET', `/api/studies/${st.data.id}`);
    assert.equal(det.data.observations.length, 3); assert.ok(det.data.observations[0].elapsed_hours > 0.9);
    const dash = await call(root, 'GET', '/api/dashboard');
    assert.equal(dash.data.kpis.samples_total, 3, 'experimental samples excluded from routine dashboard');

    const audit = await call(root, 'GET', `/api/audit?entity_type=milk_sample&entity_id=${S.sample}`);
    assert.ok(audit.data.rows.some((x) => x.action === 'verify'));
    assert.throws(() => dbRun('DELETE FROM audit_logs'), /append-only/);
    const backup = await call(root, 'POST', '/api/backup');
    assert.equal(backup.status, 200); assert.ok(backup.data.size > 0);
  });
});

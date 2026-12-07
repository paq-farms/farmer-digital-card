// B469 portable optical analyser: acquisition (Bluetooth LE / manual / file), scan register,
// devices, calibrations and channel configurations. Raw values are stored exactly as received.
import {
  h, mount, t, icon, badge, toast, showError, busy, modal, form, callout, dataTable, filterBar, tabs, pageHead, importDialog,
  fmtDateTime, label, exporter, confirmDialog, GET, POST, PATCH, download, can, setTitle, renderChart, chartTable,
} from './common.js';
import { refreshLookups } from '../offline.js';
import { simpleTable } from './samples.js';

// ---------------------------------------------------------------- Bluetooth LE client
// Expected firmware contract (configured in Settings → B469 Bluetooth):
//   * advertises a name starting with `name_prefix`
//   * exposes `service_uuid` with a notify characteristic `spectral_characteristic_uuid` that sends one ASCII
//     line per scan: channel values in wavelength order, comma/space separated, terminated by "\n"
//   * optional write characteristic `control_characteristic_uuid` that starts a scan when sent `start_scan_command`
//   * optional standard Device Information service (firmware / hardware revision strings)
const ble = { device: null, server: null, control: null, buffer: '', onLine: null, info: {} };
const uuidOf = (u) => (/^0x[0-9a-f]{4}$/i.test(u) ? parseInt(u, 16) : String(u).toLowerCase());
const dec = new TextDecoder(); const enc = new TextEncoder();

async function bleConnect(cfg, onStatus) {
  const device = await navigator.bluetooth.requestDevice({
    filters: [{ namePrefix: cfg.name_prefix || 'B469' }],
    optionalServices: [uuidOf(cfg.service_uuid), 'device_information'],
  });
  onStatus('connecting', device.name);
  const server = await device.gatt.connect();
  ble.info = {};
  try {
    const dis = await server.getPrimaryService('device_information');
    for (const [k, c] of [['firmware_version', 'firmware_revision_string'], ['hardware_version', 'hardware_revision_string'], ['serial_number', 'serial_number_string']]) {
      try { ble.info[k] = dec.decode(await (await dis.getCharacteristic(c)).readValue()).replace(/\0/g, '').trim(); } catch { /* optional */ }
    }
  } catch { /* device information service is optional */ }
  const svc = await server.getPrimaryService(uuidOf(cfg.service_uuid));
  const ch = await svc.getCharacteristic(uuidOf(cfg.spectral_characteristic_uuid));
  ble.control = cfg.control_characteristic_uuid ? await svc.getCharacteristic(uuidOf(cfg.control_characteristic_uuid)) : null;
  await ch.startNotifications();
  ch.addEventListener('characteristicvaluechanged', (e) => {
    ble.buffer += dec.decode(e.target.value);
    let i;
    while ((i = ble.buffer.indexOf('\n')) >= 0) {
      const line = ble.buffer.slice(0, i).trim(); ble.buffer = ble.buffer.slice(i + 1);
      if (line) ble.onLine?.(line);
    }
  });
  device.addEventListener('gattserverdisconnected', () => { ble.device = null; onStatus('disconnected'); });
  Object.assign(ble, { device, server });
  onStatus('connected', device.name);
}

export async function render(el, { query }) {
  setTitle(t('B469 Scanning'));
  const lookups = await refreshLookups();
  const cfg = await GET('/api/b469/ble-config');
  const panel = h('div');
  const items = [
    can('b469.scan') ? { key: 'scan', label: 'New scan' } : null,
    { key: 'register', label: 'Scan register' },
    { key: 'devices', label: 'Devices & calibration' },
  ].filter(Boolean);
  const first = query.scan ? 'register' : items[0].key;
  const tb = tabs(items, (k) => show(k), first);
  mount(el, pageHead(t('B469 Scanning'), 'Raw spectral data from the B469 portable optical analyser, linked to Sample IDs.'), tb.el, panel);
  const show = (k) => (k === 'scan' ? scanTab(panel, lookups, cfg, query) : k === 'register' ? registerTab(panel, lookups, query) : devicesTab(panel, lookups));
  show(first);
}

// ---------------------------------------------------------------- acquisition
function scanTab(panel, lookups, cfg, query) {
  const devices = lookups.b469_devices;
  if (!devices.length) {
    mount(panel, h('section', { class: 'card' }, callout(can('b469.devices') ? 'Register a B469 device under "Devices & calibration" before recording scans.' : 'No B469 device is registered yet. Ask a SAPL administrator to register the device.', 'warn')));
    return;
  }
  const st = { values: null, mode: null, raw: null, simulated: false };
  const sampleIn = h('input', { class: 'input', placeholder: 'Sample ID', value: query.sample || '' });
  const devSel = h('select', { class: 'input' }, devices.map((d) => h('option', { value: d.id }, `${d.device_code} · ${d.name}`)));
  const device = () => devices.find((d) => d.id === Number(devSel.value));
  const config = () => lookups.channel_configs.find((c) => c.id === device().channel_config_id);
  const sampleInfo = h('div', { class: 'small muted' });
  sampleIn.addEventListener('change', async () => {
    if (!sampleIn.value.trim()) return mount(sampleInfo);
    try {
      const s = await GET(`/api/samples/by-code/${encodeURIComponent(sampleIn.value.trim())}`);
      mount(sampleInfo, `${s.sample_type.replace(/_/g, ' ')} · ${s.farmer_code || 'pooled'} ${s.animal_code || ''} · ${s.scans.length} existing scan(s)`);
    } catch (e) { mount(sampleInfo, h('span', { style: { color: 'var(--crit-ink)' } }, e.message)); }
  });
  if (query.sample) sampleIn.dispatchEvent(new Event('change'));

  // ---- connection card
  const supported = 'bluetooth' in navigator;
  const statusEl = h('span');
  const connectBtn = h('button', { class: 'btn btn-primary', disabled: !(supported && cfg.configured) }, icon('bluetooth'), 'Connect device');
  const scanBtn = h('button', { class: 'btn btn-ghost', disabled: true }, 'Start scan');
  const setStatus = (s, name) => {
    const map = { disconnected: ['plain', 'Disconnected'], connecting: ['warn', `Connecting to ${name}…`], connected: ['good', `Connected · ${name}`] };
    const [tone, text] = map[s] || map.disconnected;
    mount(statusEl, badge(tone === 'plain' ? 'inactive' : tone === 'good' ? 'completed' : 'pending', text));
    scanBtn.disabled = s !== 'connected' || !ble.control || !cfg.start_scan_command;
    connectBtn.textContent = s === 'connected' ? 'Disconnect' : 'Connect device';
  };
  setStatus(ble.device ? 'connected' : 'disconnected', ble.device?.name);
  connectBtn.addEventListener('click', () => busy(connectBtn, async () => {
    if (ble.device) { ble.device.gatt.disconnect(); return; }
    await bleConnect(cfg, setStatus);
  }));
  scanBtn.addEventListener('click', () => busy(scanBtn, async () => { await ble.control.writeValue(enc.encode(cfg.start_scan_command + '\n')); toast('Scan started on device'); }));
  ble.onLine = (line) => {
    const vals = line.split(/[,;\s]+/).filter(Boolean).map(Number);
    if (vals.length !== config().wavelengths.length || vals.some((v) => !Number.isFinite(v))) { toast(`Device sent ${vals.length} values; expected ${config().wavelengths.length}. Line kept out of the record.`, 'warn'); return; }
    capture(vals, 'ble', line);
  };
  let bleNote;
  if (!cfg.configured) bleNote = callout(h('span', null, h('b', null, 'Bluetooth: not configured. '), 'The B469 GATT profile (service and characteristic UUIDs) has not been entered yet, so the app does not attempt a connection. Use manual entry or file import until the firmware profile is available', can('settings.manage') ? ' — set it under Settings & Users → B469 Bluetooth.' : '.'), 'warn');
  else if (!supported) bleNote = callout('This browser does not support Web Bluetooth. Use Chrome or Edge on Android, Windows, macOS or ChromeOS, or use manual entry / file import.', 'warn');

  // simulated development mode — never available in production
  const simToggle = cfg.simulation_allowed ? h('label', { class: 'check' }, h('input', { type: 'checkbox', onchange: (e) => { st.simulated = e.target.checked; simBtn.classList.toggle('hidden', !st.simulated); } }), h('span', null, h('b', null, 'Simulated development mode'), ' — generates synthetic values, stored and exported as SIMULATED')) : null;
  const simBtn = h('button', { class: 'btn btn-ghost hidden', onclick: () => {
    const wl = config().wavelengths;
    capture(wl.map((w, i) => Math.round(800 + 900 * Math.exp(-(((w - 600) / 220) ** 2)) + i * 7 + Math.random() * 30)), 'simulated', 'synthetic');
  } }, 'Generate simulated scan');

  // ---- manual entry
  const manualBox = h('div');
  const drawManual = () => {
    const wl = config().wavelengths;
    const ins = wl.map((w) => h('input', { class: 'input num', inputmode: 'decimal', 'aria-label': `${w} nm` }));
    const paste = h('textarea', { class: 'input', rows: 2, placeholder: `Paste ${wl.length} values (comma, tab or space separated) in wavelength order` });
    paste.addEventListener('input', () => { const v = paste.value.trim().split(/[,;\s]+/).filter(Boolean); v.forEach((x, i) => { if (ins[i]) ins[i].value = x; }); });
    mount(manualBox,
      h('div', { class: 'field' }, h('label', null, 'Paste a row'), paste),
      h('div', { class: 'spectrum-inputs', style: { marginTop: '10px' } }, wl.map((w, i) => h('div', { class: 'field' }, h('label', null, `${w} nm`), ins[i]))),
      h('button', { class: 'btn btn-ghost', style: { marginTop: '10px' }, onclick: () => {
        const vals = ins.map((i) => i.value.trim());
        if (vals.some((v) => v === '' || !Number.isFinite(Number(v)))) return toast('Every channel needs a numeric value', 'warn');
        capture(vals.map(Number), 'manual', vals.join(','));
      } }, 'Preview'));
  };
  devSel.addEventListener('change', drawManual);
  drawManual();

  // ---- preview & save
  const preview = h('div');
  const extra = form([
    { name: 'scan_number', label: 'Scan number', type: 'number', help: 'Blank = next number for this sample and device' },
    { name: 'repeat_number', label: 'Repeat number', type: 'number', value: 1 },
    { name: 'integration_time_ms', label: 'Integration time', type: 'decimal', unit: 'ms' },
    { name: 'gain', label: 'Gain' },
    { name: 'led_mode', label: 'LED / illumination' },
    { name: 'sample_temperature_c', label: 'Sample temperature', type: 'decimal', unit: '°C' },
    { name: 'notes', label: 'Notes', type: 'textarea', full: true },
  ], { values: { repeat_number: 1 }, columns: 3 });
  function capture(values, mode, raw) {
    st.values = values; st.mode = mode; st.raw = raw;
    const wl = config().wavelengths;
    const box = h('div', { class: 'chart-box' });
    const saveBtn = h('button', { class: 'btn btn-primary btn-lg' }, icon('check'), 'Save scan to sample');
    saveBtn.addEventListener('click', () => busy(saveBtn, async () => {
      if (!sampleIn.value.trim()) { toast('Enter the Sample ID first', 'warn'); sampleIn.focus(); return; }
      const v = extra.values();
      const r = await POST('/api/b469/scans', {
        sample_code: sampleIn.value.trim(), device_id: device().id, values: st.values, acquisition_mode: st.mode,
        raw_payload: st.raw, firmware_version: ble.info.firmware_version, hardware_version: ble.info.hardware_version, ...v,
      });
      toast(`Scan #${r.scan_number} (repeat ${r.repeat_number}) saved to ${r.sample_code}`);
      mount(preview, callout(`Saved scan #${r.scan_number} repeat ${r.repeat_number} for ${r.sample_code}. Record a repeat by changing the repeat number.`, 'good'));
      extra.set('repeat_number', (Number(v.repeat_number) || 1) + 1);
      sampleIn.dispatchEvent(new Event('change'));
    }));
    mount(preview, h('section', { class: 'card' },
      h('div', { class: 'card-head' }, h('div', null, h('h2', null, 'Captured spectrum'), h('p', null, `${wl.length} channels · ${mode === 'simulated' ? 'SIMULATED' : label(mode)} · raw ${config().value_unit}`)), mode === 'simulated' ? badge('warning', 'SIMULATED — not a real measurement') : null),
      box, chartTable(wl.map((w) => `${w} nm`), [{ label: 'Raw value', data: values }], { labelHead: 'Wavelength' }),
      h('div', { class: 'divider' }), extra.el, h('div', { class: 'row', style: { marginTop: '14px' } }, saveBtn)));
    renderChart(box, { type: 'line', labels: wl.map((w) => `${w}`), series: [{ label: `Raw (${config().value_unit})`, data: values }], yTitle: `Raw ${config().value_unit}`, xTitle: 'Wavelength (nm)', yBeginAtZero: false });
  }

  const fileBox = h('div', { class: 'stack hidden' },
    callout('Backup path when Bluetooth is unavailable. CSV: one row per scan with sample_code, device_code, scan_number, repeat_number, scanned_at and one column per wavelength (nm_410 … nm_940). JSON: an array of objects with the same fields, or with "values" (array in wavelength order) / "readings" ({"410": value, …}).'),
    h('div', null, h('button', { class: 'btn btn-ghost', onclick: () => importDialog({ title: 'Import B469 scans', url: '/api/b469/scans/import', templateUrl: '/api/b469/scans/import/template', accept: '.csv,.json,.xlsx' }) }, icon('upload'), 'Import scan file')));
  const method = tabs([{ key: 'manual', label: 'Manual entry' }, { key: 'file', label: 'File import (CSV / JSON)' }], (k) => {
    manualBox.classList.toggle('hidden', k !== 'manual'); fileBox.classList.toggle('hidden', k !== 'file');
  });
  const bleBox = h('div', { class: 'stack' },
    h('h3', null, 'Bluetooth LE'),
    bleNote,
    h('div', { class: 'row' }, h('span', { class: 'small muted' }, 'Status:'), statusEl, connectBtn, scanBtn),
    ble.info.firmware_version ? h('div', { class: 'small muted' }, `Firmware ${ble.info.firmware_version} · Hardware ${ble.info.hardware_version || '—'}`) : null,
    simToggle, simBtn);

  mount(panel,
    h('section', { class: 'card' },
      h('div', { class: 'form' },
        h('div', { class: 'field' }, h('label', null, t('Sample ID'), h('span', { class: 'req' }, '*')), sampleIn, sampleInfo),
        h('div', { class: 'field' }, h('label', null, 'B469 device'), devSel)),
      h('div', { class: 'divider' }), bleBox,
      h('div', { class: 'divider' }), h('h3', { style: { marginBottom: '8px' } }, 'Without Bluetooth'), method.el, manualBox, fileBox),
    preview);
}

// ---------------------------------------------------------------- register
function registerTab(panel, lookups, query) {
  const fb = filterBar([
    { name: 'q', label: 'Search', type: 'search', placeholder: 'Sample ID or device', grow: true },
    { name: 'device_id', label: 'Device', type: 'select', options: lookups.b469_devices.map((d) => [d.id, d.device_code]) },
    { name: 'status', label: 'Status', type: 'select', options: ['completed', 'flagged', 'rejected'].map((x) => [x, label(x)]) },
    { name: 'mode', label: 'Acquisition', type: 'select', options: ['ble', 'manual', 'file_import', 'simulated'].map((x) => [x, label(x)]) },
    { name: 'date_from', label: 'From', type: 'date' }, { name: 'date_to', label: 'To', type: 'date' },
    { name: 'include_simulated', label: 'Simulated', type: 'select', all: 'Exclude', options: [['true', 'Include']] },
  ], (p) => table.setParams(p));
  const table = dataTable({
    columns: [
      { key: 'sample_code', label: 'Sample ID', render: (r) => h('span', { class: 'code' }, r.sample_code) },
      { key: 'device_code', label: 'Device' },
      { key: 'scan_number', label: 'Scan', cls: 'r' }, { key: 'repeat_number', label: 'Repeat', cls: 'r' },
      { key: 'scanned_at', label: 'Scanned', render: (r) => fmtDateTime(r.scanned_at) },
      { key: 'acquisition_mode', label: 'Mode', render: (r) => (r.is_simulated ? badge('warning', 'SIMULATED') : label(r.acquisition_mode)) },
      { key: 'firmware_version', label: 'Firmware' },
      { key: 'operator_name', label: 'Operator' },
      { key: 'status', label: 'Status', render: (r) => badge(r.status) },
    ],
    fetch: (p) => GET('/api/b469/scans', p),
    onRowClick: (r) => scanDialog(r.id, () => table.load()),
    exportFn: can('b469.raw') ? exporter('/api/b469/scans') : null,
  });
  mount(panel, h('section', { class: 'card' }, fb.el, table.el),
    h('section', { class: 'card' }, h('div', { class: 'card-head' }, h('div', null, h('h2', null, 'Repeatability'), h('p', null, 'Channel-wise mean, SD and coefficient of variation across repeated scans of one sample.'))), repeatability()));
  table.setParams({});
  if (query.scan) scanDialog(Number(query.scan), () => table.load());
}

function repeatability() {
  const inp = h('input', { class: 'input', placeholder: 'Sample ID' });
  const out = h('div');
  const go = h('button', { class: 'btn btn-ghost', onclick: (e) => busy(e.currentTarget, async () => {
    const r = await GET('/api/b469/repeatability', { sample_code: inp.value.trim() });
    if (!r.channels.length) return mount(out, callout('No completed scans for this sample.'));
    const box = h('div', { class: 'chart-box' });
    mount(out, h('p', { class: 'small muted' }, `${r.scans} scan(s) of ${r.sample_code}`), box,
      simpleTable(['Wavelength', 'n', 'Mean', 'SD', 'CV %'], r.channels.map((c) => [`${c.wavelength_nm} nm`, c.n, c.mean.toFixed(2), c.sd === null ? '—' : c.sd.toFixed(2), c.cv_percent === null ? '—' : c.cv_percent.toFixed(2)])));
    renderChart(box, { type: 'bar', labels: r.channels.map((c) => `${c.wavelength_nm}`), series: [{ label: 'CV %', data: r.channels.map((c) => (c.cv_percent === null ? null : +c.cv_percent.toFixed(3))) }], yTitle: 'Coefficient of variation (%)', xTitle: 'Wavelength (nm)' });
  }) }, 'Analyse');
  return h('div', null, h('div', { class: 'row' }, inp, go), out);
}

async function scanDialog(id, reload) {
  const sc = await GET(`/api/b469/scans/${id}`);
  const box = h('div', { class: 'chart-box' });
  const preBox = h('div', { class: 'chart-box' });
  const acts = [];
  if (can('b469.process')) {
    for (const [m, l] of [['snv', 'SNV'], ['normalize_max', 'Normalise to max'], ['reflectance', 'Reflectance (dark/white)']]) {
      acts.push(h('button', { class: 'btn btn-ghost btn-sm', onclick: (e) => busy(e.currentTarget, async () => { await POST(`/api/b469/scans/${id}/preprocess`, { method: m }); toast('Preprocessed spectrum stored separately'); dlg.close(); scanDialog(id, reload); }) }, l));
    }
  }
  if (can('b469.scan') || can('qc.flag')) {
    acts.push(h('button', { class: 'btn btn-danger btn-sm', onclick: async () => {
      const why = await confirmDialog('Flag / reject scan', 'The raw readings are kept; the scan is only marked.', { reason: 'Reason', okLabel: 'Flag' });
      if (why) { await POST(`/api/b469/scans/${id}/status`, { status: 'flagged', reason: why }).catch(showError); dlg.close(); reload(); }
    } }, '⚑ Flag'));
  }
  const dlg = modal({
    title: `Scan #${sc.scan_number}.${sc.repeat_number} · ${sc.sample_code}`, wide: true,
    body: h('div', { class: 'stack' },
      sc.is_simulated ? callout('SIMULATED development scan — synthetic values, not a measurement.', 'warn') : null,
      h('div', { class: 'kv' }, ...[['Device', sc.device_code], ['Scanned', fmtDateTime(sc.scanned_at)], ['Mode', label(sc.acquisition_mode)], ['Firmware', sc.firmware_version || '—'], ['Hardware', sc.hardware_version || '—'], ['Integration', sc.integration_time_ms ? `${sc.integration_time_ms} ms` : '—'], ['Gain', sc.gain || '—'], ['Operator', sc.operator_name || '—'], ['Status', sc.status], ['Config', sc.channel_config_code]].map(([k, v]) => h('div', null, h('span', null, k), h('b', null, v)))),
      sc.readings ? [h('h3', null, 'Raw spectrum'), box, chartTable(sc.readings.map((r) => `${r.wavelength_nm} nm`), [{ label: `Raw (${sc.value_unit})`, data: sc.readings.map((r) => r.raw_value) }], { labelHead: 'Wavelength' })] : callout('Raw spectral values are restricted to SAPL analysts.'),
      sc.preprocessed.length ? [h('h3', null, 'Preprocessed (separate records)'), preBox] : null,
      sc.predictions.length ? simpleTable(['Model', 'Version', 'Parameter', 'Predicted', 'Validation'], sc.predictions.map((p) => [p.model_name, p.model_version, p.parameter_code, `${p.predicted_value} ${p.unit}`, p.validation_ref])) : h('p', { class: 'small muted' }, 'No model predictions: none are generated without a registered, validated model.'),
      acts.length ? h('div', { class: 'row' }, acts) : null),
  });
  if (sc.readings) renderChart(box, { type: 'line', labels: sc.readings.map((r) => `${r.wavelength_nm}`), series: [{ label: `Raw (${sc.value_unit})`, data: sc.readings.map((r) => r.raw_value) }], yTitle: `Raw ${sc.value_unit}`, xTitle: 'Wavelength (nm)', yBeginAtZero: false });
  if (sc.preprocessed.length && sc.readings) renderChart(preBox, { type: 'line', labels: sc.readings.map((r) => `${r.wavelength_nm}`), series: sc.preprocessed.slice(0, 3).map((p) => ({ label: p.method, data: p.values })), yTitle: 'Preprocessed value', xTitle: 'Wavelength (nm)', yBeginAtZero: false });
}

// ---------------------------------------------------------------- devices
async function devicesTab(panel, lookups) {
  const [devices, configs] = await Promise.all([GET('/api/b469/devices'), GET('/api/b469/channel-configs')]);
  const addDevice = () => {
    const f = form([
      { name: 'device_code', label: 'Device code', required: true, placeholder: 'B469-P01' }, { name: 'name', label: 'Name', required: true },
      { name: 'channel_config_id', label: 'Channel configuration', type: 'select', required: true, options: configs.map((c) => [c.id, `${c.code} (${c.wavelengths.length} ch)`]) },
      { name: 'ble_name', label: 'Bluetooth name' }, { name: 'serial_number', label: 'Serial number' },
      { name: 'hardware_version', label: 'Hardware version' }, { name: 'firmware_version', label: 'Firmware version' },
      { name: 'notes', label: 'Notes', type: 'textarea', full: true },
    ], { values: { channel_config_id: configs[0]?.id } });
    modal({ title: 'Register B469 device', body: f.el, actions: [{ label: 'Cancel', onClick: (c) => c() }, { label: 'Register', primary: true, onClick: async (c) => { if (!f.validate()) return; try { await POST('/api/b469/devices', f.values()); c(); toast('Device registered'); devicesTab(panel, await refreshLookups()); } catch (e) { f.setErrors(e.details); showError(e); } } }] });
  };
  const addConfig = () => {
    const f = form([{ name: 'code', label: 'Code', required: true }, { name: 'name', label: 'Name', required: true }, { name: 'sensor', label: 'Sensor' }, { name: 'value_unit', label: 'Value unit', value: 'counts' },
      { name: 'wavelengths', label: 'Wavelengths (nm, in channel order)', type: 'textarea', required: true, full: true, help: 'Comma separated, e.g. 410, 435, 460 …' }], { values: { value_unit: 'counts' } });
    modal({ title: 'New channel configuration', body: f.el, actions: [{ label: 'Cancel', onClick: (c) => c() }, { label: 'Save', primary: true, onClick: async (c) => { if (!f.validate()) return; try { await POST('/api/b469/channel-configs', f.values()); c(); devicesTab(panel, lookups); } catch (e) { showError(e); } } }] });
  };
  const calib = async (d) => {
    const list = await GET(`/api/b469/devices/${d.id}/calibrations`);
    const n = configs.find((c) => c.id === d.channel_config_id)?.wavelengths.length;
    const f = form([
      { name: 'calibration_type', label: 'Type', type: 'select', required: true, options: [['dark_reference', 'Dark reference'], ['white_reference', 'White reference'], ['factory', 'Factory'], ['wavelength', 'Wavelength'], ['other', 'Other']] },
      { name: 'valid_until', label: 'Valid until', type: 'date' },
      { name: 'reference_values', label: `Reference values (${n} numbers, optional)`, type: 'textarea', full: true },
      { name: 'notes', label: 'Notes', type: 'textarea', full: true },
    ]);
    modal({ title: `Calibration · ${d.device_code}`, wide: true, body: h('div', { class: 'stack' },
      list.length ? simpleTable(['When', 'Type', 'Reference values', 'Valid until', 'Operator'], list.map((k) => [fmtDateTime(k.calibrated_at), label(k.calibration_type), k.reference_values_json ? 'stored' : '—', k.valid_until || '—', k.operator_name || '—'])) : callout('No calibration recorded yet.'),
      can('b469.scan') ? [h('h3', null, 'Record calibration'), f.el] : null),
    actions: can('b469.scan') ? [{ label: 'Close', onClick: (c) => c() }, { label: 'Save calibration', primary: true, onClick: async (c) => { if (!f.validate()) return; try { await POST(`/api/b469/devices/${d.id}/calibrations`, f.values()); c(); toast('Calibration recorded'); devicesTab(panel, lookups); } catch (e) { showError(e); } } }] : [] });
  };
  mount(panel,
    h('section', { class: 'card' }, h('div', { class: 'card-head' }, h('div', null, h('h2', null, 'Devices'), h('p', null, 'Each scan records the device, firmware and hardware version at the time of scanning.')),
      can('b469.devices') ? h('button', { class: 'btn btn-primary', onclick: addDevice }, icon('plus'), 'Register device') : null),
    devices.length ? simpleTable(['Code', 'Name', 'Config', 'Firmware', 'Hardware', 'Scans', 'Last calibration', 'Last seen', 'Status', ''], devices.map((d) => [
      h('b', null, d.device_code), d.name, `${d.channel_config_code} (${d.channels} ch)`, d.firmware_version || '—', d.hardware_version || '—', d.scans_count,
      d.last_calibration ? fmtDateTime(d.last_calibration) : badge('warning', 'none'), d.last_seen_at ? fmtDateTime(d.last_seen_at) : '—', badge(d.status),
      h('span', { class: 'row', style: { gap: '4px' } }, h('button', { class: 'btn btn-ghost btn-sm', onclick: () => calib(d) }, 'Calibration'),
        can('b469.devices') ? h('button', { class: 'btn btn-ghost btn-sm', onclick: async () => { const s = d.status === 'active' ? 'inactive' : 'active'; await PATCH(`/api/b469/devices/${d.id}`, { status: s }).catch(showError); devicesTab(panel, await refreshLookups()); } }, d.status === 'active' ? 'Deactivate' : 'Activate') : null)])) : callout('No devices registered.')),
    h('section', { class: 'card' }, h('div', { class: 'card-head' }, h('div', null, h('h2', null, 'Channel configurations'), h('p', null, 'Wavelength sets for each hardware version. New hardware gets a new configuration; existing scans keep theirs.')),
      can('b469.devices') ? h('button', { class: 'btn btn-ghost', onclick: addConfig }, icon('plus'), 'Add configuration') : null),
    simpleTable(['Code', 'Name', 'Sensor', 'Channels', 'Wavelengths (nm)', 'Unit'], configs.map((c) => [h('b', null, c.code), c.name, c.sensor || '—', c.wavelengths.length, h('span', { class: 'small' }, c.wavelengths.join(', ')), c.value_unit]))));
}

// Administration: users & assignments, parameters, instruments, laboratories, settings, audit log, backups.
import {
  h, mount, t, icon, badge, toast, showError, busy, modal, form, callout, dataTable, filterBar, tabs, pageHead,
  fmtDate, fmtDateTime, label, exporter, GET, POST, PATCH, PUT, can, setTitle, session,
} from './common.js';
import { refreshLookups } from '../offline.js';
import { simpleTable } from './samples.js';

export async function render(el, { query }) {
  setTitle(t('Settings & Users'));
  const lookups = await refreshLookups();
  const panel = h('div');
  const items = [
    can('users.manage_team') ? { key: 'users', label: 'Users' } : null,
    can('parameters.manage') ? { key: 'parameters', label: 'Parameters' } : null,
    can('instruments.manage') ? { key: 'instruments', label: 'Instruments' } : null,
    can('labs.manage') ? { key: 'laboratories', label: 'Laboratories' } : null,
    can('settings.manage') ? { key: 'settings', label: 'Settings' } : null,
    can('audit.read') ? { key: 'audit', label: 'Audit log' } : null,
    can('backup.run') ? { key: 'backups', label: 'Backups' } : null,
  ].filter(Boolean);
  if (!items.length) return mount(el, callout('Nothing to administer for your role.'));
  const first = items.find((i) => i.key === query.tab)?.key || items[0].key;
  const tb = tabs(items, (k) => show(k), first);
  mount(el, pageHead(t('Settings & Users'), 'Every change made here is recorded in the audit log.'), tb.el, panel);
  const show = (k) => ({ users, parameters, instruments, laboratories, settings, audit, backups }[k])();

  // ---------------------------------------------------------------- users
  async function users() {
    let roles = [];
    const fb = filterBar([
      { name: 'q', label: 'Search', type: 'search', placeholder: 'Name, username, code, phone', grow: true },
      { name: 'role', label: 'Role', type: 'select', options: () => roles.map((r) => [r.code, r.name]) },
      { name: 'is_active', label: 'Status', type: 'select', options: [['1', 'Active'], ['0', 'Inactive']] },
    ], (p) => table.setParams(p));
    const scopeName = (a) => {
      const [type, id] = a.split(':');
      const L = { location: lookups.locations.find((x) => String(x.id) === id)?.location_code, dcs: lookups.dcs.find((x) => String(x.id) === id)?.dcs_code, laboratory: lookups.laboratories.find((x) => String(x.id) === id)?.lab_code };
      return L[type] || `${type} ${id}`;
    };
    const table = dataTable({
      columns: [
        { key: 'user_code', label: 'Code', render: (r) => h('b', { class: 'code' }, r.user_code) },
        { key: 'full_name', label: 'Name' }, { key: 'username', label: 'Username' }, { key: 'role_name', label: 'Role' },
        { key: 'assignments', label: 'Assigned scope', render: (r) => h('span', { class: 'small' }, r.assignments ? r.assignments.split(',').map(scopeName).join(', ') : (['SUPER_ADMIN', 'DATA_ANALYST', 'PROJECT_MANAGER'].includes(r.role_code) ? 'All' : '— none —')) },
        { key: 'last_login_at', label: 'Last sign-in', render: (r) => fmtDateTime(r.last_login_at) },
        { key: 'is_active', label: 'Status', render: (r) => h('span', null, badge(r.is_active ? 'active' : 'inactive'), r.locked_until && r.locked_until > new Date().toISOString() ? badge('warning', 'locked') : null, r.must_change_password ? h('span', { class: 'tiny muted' }, ' must change password') : null) },
      ],
      fetch: async (p) => { const r = await GET('/api/users', p); roles = r.roles; return r.rows; },
      onRowClick: (r) => editUser(r),
      pageSize: 500,
    });
    const add = h('button', { class: 'btn btn-primary', onclick: () => editUser(null) }, icon('plus'), 'Add user');
    mount(panel, h('section', { class: 'card' }, h('div', { class: 'row', style: { justifyContent: 'flex-end', marginBottom: '8px' } }, add), fb.el, table.el,
      !can('users.manage') ? callout('As Banas Dairy administrator you can manage AHC/Vet, Milk Collector and DCS Operator accounts within your locations.') : null));
    await table.setParams({});
    // populate the role filter after the first load
    const sel = fb.el.querySelectorAll('select')[0];
    roles.forEach((r) => sel.appendChild(h('option', { value: r.code }, r.name)));

    function editUser(u) {
      const allowedRoles = can('users.manage') ? roles : roles.filter((r) => ['AHC_VET', 'COLLECTOR', 'DCS_OPERATOR'].includes(r.code));
      const f = form([
        { name: 'username', label: 'Username', required: true, disabled: !!u, autocomplete: 'off' },
        { name: 'full_name', label: 'Full name', required: true },
        { name: 'role_code', label: 'Role', type: 'select', required: true, options: allowedRoles.map((r) => [r.code, r.name]) },
        { name: 'phone', label: 'Phone' }, { name: 'email', label: 'Email', type: 'email' },
        { name: 'language', label: 'Language', type: 'select', placeholder: false, options: [['en', 'English'], ['gu', 'ગુજરાતી']] },
        ...(u ? [{ name: 'is_active', label: 'Active', type: 'checkbox' }] : [{ name: 'password', label: 'Initial password', type: 'password', required: true, help: 'At least 10 characters with letters and numbers. The user must change it at first sign-in.', autocomplete: 'new-password' }]),
      ], { values: u ? { ...u, is_active: !!u.is_active } : { language: 'en' } });
      // assignments
      const current = new Set((u?.assignments || '').split(',').filter(Boolean));
      const checks = (type, list, labelFn) => h('div', { class: 'chips' }, list.map((x) => {
        const key = `${type}:${x.id}`;
        const b = h('button', { type: 'button', class: `chip-btn${current.has(key) ? ' on' : ''}` }, labelFn(x));
        b.addEventListener('click', () => { current.has(key) ? current.delete(key) : current.add(key); b.classList.toggle('on'); });
        return b;
      }));
      const assignBox = u ? h('div', { class: 'stack' },
        h('h3', null, 'Assigned scope'),
        h('p', { class: 'small muted', style: { margin: 0 } }, 'Location-scoped roles see only data from assigned locations (or all locations of an assigned DCS). Laboratory operators see only samples dispatched to their laboratories.'),
        h('b', { class: 'small' }, 'Locations'), checks('location', lookups.locations, (l) => `${l.location_code} · ${l.village_name}`),
        can('users.manage') ? [h('b', { class: 'small' }, 'DCS centres'), checks('dcs', lookups.dcs, (d) => d.dcs_code), h('b', { class: 'small' }, 'Laboratories'), checks('laboratory', lookups.laboratories, (l) => l.lab_code)] : null) : null;
      const resetBtn = u ? h('button', { class: 'btn btn-ghost', onclick: () => resetPassword(u) }, 'Reset password') : null;
      modal({ title: u ? `${u.full_name} (${u.user_code})` : 'Add user', wide: true,
        body: h('div', { class: 'stack' }, f.el, assignBox),
        actions: [resetBtn, { label: 'Cancel', onClick: (c) => c() }, { label: 'Save', primary: true, onClick: async (c) => {
          if (!f.validate()) return;
          const v = f.values();
          try {
            if (u) {
              delete v.username;
              await PATCH(`/api/users/${u.id}`, v);
              await PUT(`/api/users/${u.id}/assignments`, { assignments: [...current].map((k) => { const [scope_type, scope_id] = k.split(':'); return { scope_type, scope_id: Number(scope_id) }; }) });
            } else {
              const nu = await POST('/api/users', v);
              toast(`User ${nu.user_code} created — open it again to assign locations`);
            }
            c(); toast('Saved'); table.load(); refreshLookups();
          } catch (e) { f.setErrors(e.details); showError(e); }
        } }].filter(Boolean) });
    }
    function resetPassword(u) {
      const f = form([{ name: 'password', label: 'New temporary password', type: 'password', required: true, autocomplete: 'new-password', help: 'The user signs in with this once and must then choose their own. All their sessions are signed out.' }], { columns: 1 });
      modal({ title: `Reset password · ${u.username}`, body: f.el, actions: [{ label: 'Cancel', onClick: (c) => c() }, { label: 'Reset', primary: true, onClick: async (c) => {
        if (!f.validate()) return;
        try { await POST(`/api/users/${u.id}/reset-password`, f.values()); c(); toast('Password reset'); } catch (e) { f.setErrors(e.details); showError(e); }
      } }] });
    }
  }

  // ---------------------------------------------------------------- parameters
  async function parameters() {
    const rows = await GET('/api/parameters');
    const edit = (p) => {
      const f = form([
        { name: 'code', label: 'Code', required: true, disabled: !!p, help: 'lowercase, e.g. casein' },
        { name: 'name', label: 'Name (English)', required: true }, { name: 'name_gu', label: 'Name (Gujarati)' },
        { name: 'unit', label: 'Unit', required: true, help: p ? 'Cannot change once measurements exist' : '' },
        { name: 'min_valid', label: 'Plausible minimum', type: 'decimal' }, { name: 'max_valid', label: 'Plausible maximum', type: 'decimal' },
        { name: 'decimals', label: 'Decimals', type: 'number', min: 0, max: 6 }, { name: 'display_order', label: 'Display order', type: 'number' },
        { name: 'is_active', label: 'Active (shown in entry forms)', type: 'checkbox' },
      ], { values: p ? { ...p, is_active: !!p.is_active } : { decimals: 2, display_order: 500, is_active: true } });
      modal({ title: p ? `Parameter · ${p.name}` : 'Add parameter', wide: true,
        body: h('div', { class: 'stack' }, callout('Values outside the plausible range are refused unless the user confirms; confirmed values are stored and flagged for review.'), f.el),
        actions: [{ label: 'Cancel', onClick: (c) => c() }, { label: 'Save', primary: true, onClick: async (c) => {
          if (!f.validate()) return;
          const v = f.values();
          try { p ? await PATCH(`/api/parameters/${p.id}`, v) : await POST('/api/parameters', v); c(); toast('Saved'); await refreshLookups(); parameters(); } catch (e) { f.setErrors(e.details); showError(e); }
        } }] });
    };
    mount(panel, h('section', { class: 'card' },
      h('div', { class: 'card-head' }, h('div', null, h('h2', null, 'Milk quality parameters'), h('p', null, 'The 12 standard parameters plus any additional ones. Parameters are never deleted; deactivate instead.')),
        h('button', { class: 'btn btn-primary btn-sm', onclick: () => edit(null) }, icon('plus'), 'Add parameter')),
      simpleTable(['Order', 'Code', 'Name', 'ગુજરાતી', 'Unit', 'Plausible range', 'Decimals', 'Status', ''], rows.map((p) => [p.display_order, h('span', { class: 'code' }, p.code), p.name, p.name_gu, p.unit,
        p.min_valid !== null ? `${p.min_valid} – ${p.max_valid}` : '—', p.decimals, badge(p.is_active ? 'active' : 'inactive'), h('button', { class: 'btn btn-ghost btn-sm', onclick: () => edit(p) }, 'Edit')]))));
  }

  // ---------------------------------------------------------------- instruments & laboratories (generic master)
  function masterTab(api, title, sub, columns, fields, defaults) {
    const table = dataTable({ columns, fetch: (p) => GET(api, p), exportFn: exporter(api), onRowClick: (r) => edit(r) });
    const edit = (row) => {
      const f = form(fields.filter((x) => !(row && x.createOnly)), { values: row ? { ...row } : { ...defaults } });
      modal({ title: row ? `Edit · ${row.name}` : `Add ${title.toLowerCase().replace(/s$/, '')}`, wide: true, body: f.el, actions: [{ label: 'Cancel', onClick: (c) => c() }, { label: 'Save', primary: true, onClick: async (c) => {
        if (!f.validate()) return;
        try { row ? await PATCH(`${api}/${row.id}`, f.values()) : await POST(api, f.values()); c(); toast('Saved'); table.load(); refreshLookups(); } catch (e) { f.setErrors(e.details); showError(e); }
      } }] });
    };
    mount(panel, h('section', { class: 'card' },
      h('div', { class: 'card-head' }, h('div', null, h('h2', null, title), h('p', null, sub)), h('button', { class: 'btn btn-primary btn-sm', onclick: () => edit(null) }, icon('plus'), 'Add')),
      table.el));
    table.setParams({});
  }
  function instruments() {
    masterTab('/api/instruments', 'Instruments', 'Prompt analysers at DCS centres and laboratory instruments. Readings reference the instrument used.', [
      { key: 'instrument_code', label: 'Code', render: (r) => h('b', { class: 'code' }, r.instrument_code) }, { key: 'name', label: 'Name' },
      { key: 'instrument_type', label: 'Type', render: (r) => label(r.instrument_type) }, { key: 'model', label: 'Model' }, { key: 'serial_number', label: 'Serial' },
      { key: 'dcs_name', label: 'DCS' }, { key: 'laboratory_name', label: 'Laboratory' },
      { key: 'calibration_due', label: 'Calibration due', render: (r) => fmtDate(r.calibration_due) }, { key: 'status', label: 'Status', render: (r) => badge(r.status) },
    ], [
      { name: 'instrument_code', label: 'Instrument code', required: true, createOnly: true }, { name: 'name', label: 'Name', required: true },
      { name: 'instrument_type', label: 'Type', type: 'select', required: true, options: [['prompt_analyser', 'Prompt analyser'], ['lab_instrument', 'Laboratory instrument'], ['other', 'Other']] },
      { name: 'make', label: 'Make' }, { name: 'model', label: 'Model' }, { name: 'serial_number', label: 'Serial number' },
      { name: 'dcs_id', label: 'DCS centre', type: 'select', options: lookups.dcs.map((d) => [d.id, `${d.dcs_code} · ${d.name}`]) },
      { name: 'laboratory_id', label: 'Laboratory', type: 'select', options: lookups.laboratories.map((l) => [l.id, l.name]) },
      { name: 'last_calibrated', label: 'Last calibrated', type: 'date' }, { name: 'calibration_due', label: 'Calibration due', type: 'date' },
      { name: 'status', label: 'Status', type: 'select', placeholder: false, options: [['active', 'Active'], ['maintenance', 'Maintenance'], ['inactive', 'Inactive']] },
    ], { status: 'active', instrument_type: 'prompt_analyser' });
  }
  function laboratories() {
    masterTab('/api/laboratories', 'Laboratories', 'Reference laboratories that receive samples and issue reports.', [
      { key: 'lab_code', label: 'Code', render: (r) => h('b', { class: 'code' }, r.lab_code) }, { key: 'name', label: 'Name' }, { key: 'accreditation', label: 'Accreditation' },
      { key: 'contact', label: 'Contact' }, { key: 'pending_count', label: 'Awaiting results', cls: 'r' }, { key: 'status', label: 'Status', render: (r) => badge(r.status) },
    ], [
      { name: 'lab_code', label: 'Lab code', required: true, createOnly: true }, { name: 'name', label: 'Name', required: true },
      { name: 'accreditation', label: 'Accreditation (e.g. NABL)' }, { name: 'contact', label: 'Contact' },
      { name: 'address', label: 'Address', type: 'textarea', full: true },
      { name: 'status', label: 'Status', type: 'select', placeholder: false, options: [['active', 'Active'], ['inactive', 'Inactive']] },
    ], { status: 'active' });
  }

  // ---------------------------------------------------------------- settings
  async function settings() {
    const r = await GET('/api/settings');
    const S = r.settings;
    const save = (key, value) => async (e) => busy(e.currentTarget, async () => { await PUT(`/api/settings/${key}`, { value }); toast('Settings saved'); });
    const roleCodes = ['SUPER_ADMIN', 'BANAS_ADMIN', 'AHC_VET', 'COLLECTOR', 'DCS_OPERATOR', 'LAB_OPERATOR', 'DATA_ANALYST', 'PROJECT_MANAGER'];

    const sess = form([
      { name: 'mf', label: 'Morning from', type: 'time' }, { name: 'mt', label: 'Morning to', type: 'time' },
      { name: 'ef', label: 'Evening from', type: 'time' }, { name: 'et', label: 'Evening to', type: 'time' },
    ], { columns: 3, values: { mf: S.sessions.morning.from, mt: S.sessions.morning.to, ef: S.sessions.evening.from, et: S.sessions.evening.to } });
    const thr = form([
      { name: 'analyser_pending_hours', label: 'Analyser reading pending after', type: 'number', unit: 'hours' },
      { name: 'b469_pending_hours', label: 'B469 scan pending after', type: 'number', unit: 'hours' },
      { name: 'lab_report_overdue_days', label: 'Lab report overdue after', type: 'number', unit: 'days' },
      { name: 'verification_pending_hours', label: 'Verification pending after', type: 'number', unit: 'hours' },
    ], { columns: 3, values: S.thresholds });
    const rules = form([
      { name: 'require_temperature', label: 'Sample temperature is required', type: 'checkbox' },
      { name: 'require_quantity', label: 'Sample quantity is required', type: 'checkbox' },
    ], { columns: 1, values: S.sample_rules });
    const ble = form([
      { name: 'name_prefix', label: 'Device name prefix' },
      { name: 'service_uuid', label: 'GATT service UUID', placeholder: 'xxxxxxxx-xxxx-xxxx-xxxx-xxxxxxxxxxxx' },
      { name: 'spectral_characteristic_uuid', label: 'Spectral data characteristic UUID (notify)' },
      { name: 'control_characteristic_uuid', label: 'Control characteristic UUID (write)' },
      { name: 'start_scan_command', label: 'Start-scan command', placeholder: 'e.g. SCAN' },
      { name: 'payload_format', label: 'Payload format', type: 'select', placeholder: false, options: [['csv', 'CSV text: 18 comma-separated values, newline-terminated']] },
    ], { values: S.b469_ble });
    const notif = h('div', { class: 'stack' }, Object.entries(S.notifications).map(([key, cfg]) => {
      const on = h('input', { type: 'checkbox', checked: !!cfg.enabled });
      on.addEventListener('change', () => { cfg.enabled = on.checked; });
      return h('div', { style: { borderBottom: '1px solid var(--line-2)', paddingBottom: '10px' } },
        h('label', { class: 'check' }, on, h('b', null, label(key))),
        h('div', { class: 'chips', style: { marginTop: '6px' } }, roleCodes.map((rc) => {
          const b = h('button', { type: 'button', class: `chip-btn${cfg.roles.includes(rc) ? ' on' : ''}`, style: { minHeight: '32px', padding: '4px 10px', fontSize: '.78rem' } }, label(rc.toLowerCase()));
          b.addEventListener('click', () => { cfg.roles = cfg.roles.includes(rc) ? cfg.roles.filter((x) => x !== rc) : [...cfg.roles, rc]; b.classList.toggle('on'); });
          return b;
        })));
    }));
    const block = (title, sub, body, onSave) => h('section', { class: 'card' }, h('div', { class: 'card-head' }, h('div', null, h('h2', null, title), sub ? h('p', null, sub) : null)), body,
      onSave ? h('div', { class: 'row', style: { marginTop: '12px' } }, h('button', { class: 'btn btn-primary', onclick: onSave }, 'Save')) : null);
    mount(panel,
      callout(`Environment: ${r.environment.toUpperCase()} · database file ${r.db_file}`, r.environment === 'production' ? '' : 'warn'),
      h('div', { style: { height: '12px' } }),
      block('Collection sessions', 'Used to suggest the session and to decide when a scheduled collection counts as missed.', sess.el,
        (e) => { const v = sess.values(); save('sessions', { morning: { from: v.mf, to: v.mt }, evening: { from: v.ef, to: v.et } })(e); }),
      block('Alert thresholds', 'When pending work raises a notification and a data-quality flag.', thr.el, (e) => save('thresholds', thr.values())(e)),
      block('Sample entry rules', null, rules.el, (e) => { const v = rules.values(); save('sample_rules', { require_temperature: !!v.require_temperature, require_quantity: !!v.require_quantity })(e); }),
      block('Notifications', 'Which alerts are generated and which roles receive them. Collectors and lab operators receive only alerts for their own scope.', notif, (e) => save('notifications', S.notifications)(e)),
      block('B469 Bluetooth LE profile', 'Fill these from the B469 firmware documentation. Until the service and spectral characteristic UUIDs are set, the app shows Bluetooth as “not configured” and never simulates a connection.', ble.el,
        (e) => { const v = ble.values(); for (const k of Object.keys(v)) if (v[k] === null) v[k] = ''; save('b469_ble', v)(e); }));
  }

  // ---------------------------------------------------------------- audit
  function audit() {
    const fb = filterBar([
      { name: 'q', label: 'Search', type: 'search', placeholder: 'Code, details, changed values', grow: true },
      { name: 'entity_type', label: 'Record type', type: 'select', options: ['milk_sample', 'milk_measurements', 'farmers', 'animals', 'locations', 'dcs_centres', 'lab_report', 'b469_scans', 'users', 'settings', 'parameters', 'experimental_studies', 'collection_schedules', 'dataset', 'report', 'session', 'database'].map((x) => [x, label(x)]) },
      { name: 'action', label: 'Action', type: 'select', options: ['create', 'update', 'verify', 'correct', 'status', 'dispatch', 'receive', 'flag', 'resolve_flag', 'export', 'report', 'import', 'login', 'login_failed', 'logout', 'reset_password', 'assign', 'backup', 'upload'].map((x) => [x, label(x)]) },
      { name: 'date_from', label: 'From', type: 'date' }, { name: 'date_to', label: 'To', type: 'date' },
    ], (p) => table.setParams(p));
    const fmtChanges = (r) => {
      let out = '';
      try { const c = JSON.parse(r.changes_json || 'null'); if (c) out = Object.entries(c).map(([k, v]) => `${k}: ${v.old ?? '∅'} → ${v.new ?? '∅'}`).join('; '); } catch { /* ignore */ }
      return [out, r.details].filter(Boolean).join(' · ').slice(0, 400);
    };
    const table = dataTable({
      columns: [
        { key: 'at', label: 'When', render: (r) => fmtDateTime(r.at) }, { key: 'user_name', label: 'User', render: (r) => r.user_name || r.username || 'system' },
        { key: 'action', label: 'Action', render: (r) => label(r.action) }, { key: 'entity_type', label: 'Record', render: (r) => `${label(r.entity_type)}${r.entity_code ? ' · ' + r.entity_code : r.entity_id ? ' #' + r.entity_id : ''}` },
        { key: 'changes', label: 'Changes / details', render: (r) => h('span', { class: 'small', style: { wordBreak: 'break-word' } }, fmtChanges(r) || '—') },
        { key: 'ip', label: 'IP', render: (r) => h('span', { class: 'tiny muted' }, r.ip || '') },
      ],
      fetch: (p) => GET('/api/audit', p), exportFn: exporter('/api/audit'), pageSize: 50,
    });
    mount(panel, h('section', { class: 'card' }, callout('The audit log is append-only: entries cannot be edited or deleted, by anyone.'), h('div', { style: { height: '10px' } }), fb.el, table.el));
    table.setParams({});
  }

  // ---------------------------------------------------------------- backups
  async function backups() {
    const list = await GET('/api/backups');
    const btn = h('button', { class: 'btn btn-primary' }, icon('download'), 'Create backup now');
    btn.addEventListener('click', () => busy(btn, async () => { const r = await POST('/api/backup'); toast(`Backup ${r.file} created`); backups(); }));
    mount(panel, h('section', { class: 'card' },
      h('div', { class: 'card-head' }, h('div', null, h('h2', null, 'Database backups'), h('p', null, 'Consistent snapshots of the whole database, stored on the server. Production also takes one automatically every day. Copy them to separate, encrypted storage — see the deployment guide.')), btn),
      list.length ? simpleTable(['File', 'Size', 'Created'], list.map((b) => [h('span', { class: 'code' }, b.file), `${(b.size / 1024 / 1024).toFixed(2)} MB`, fmtDateTime(b.at)])) : h('div', { class: 'empty' }, 'No backups yet')));
  }

  show(first);
}

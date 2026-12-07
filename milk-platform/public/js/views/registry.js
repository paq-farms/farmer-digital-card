// Registry: locations (L), DCS centres, farmers (F), animals (C) — list, create, edit, import/export, detail.
import {
  h, mount, t, icon, badge, toast, showError, modal, form, callout, dataTable, filterBar, tabs, pageHead, importDialog,
  fmtDate, label, exporter, todayIST, GET, POST, PATCH, can, navigate, setTitle,
} from './common.js';
import { refreshLookups } from '../offline.js';
import { simpleTable, historyList } from './samples.js';

const HEALTH = ['healthy', 'under_treatment', 'sick', 'dry', 'pregnant', 'other'];

function defs(lookups) {
  const locOpts = lookups.locations.map((l) => [l.id, `${l.location_code} · ${l.village_name}`]);
  return {
    locations: {
      title: 'Locations / DCS', one: 'Location', api: '/api/locations', perm: 'locations.write', importKey: 'locations',
      sub: 'Collection locations (L1, L2 …) under DCS centres. Codes are assigned automatically and never change.',
      filters: [
        { name: 'q', label: 'Search', type: 'search', placeholder: 'Code, village, DCS, route', grow: true },
        { name: 'dcs_id', label: 'DCS', type: 'select', options: lookups.dcs.map((d) => [d.id, `${d.dcs_code} · ${d.name}`]) },
        { name: 'status', label: 'Status', type: 'select', options: [['active', 'Active'], ['inactive', 'Inactive']] },
      ],
      columns: [
        { key: 'location_code', label: 'Code', sort: 'code', render: (r) => h('b', { class: 'code' }, r.location_code) },
        { key: 'village_name', label: 'Village', sort: 'village' }, { key: 'dcs_name', label: 'DCS', render: (r) => `${r.dcs_code} · ${r.dcs_name}` },
        { key: 'district', label: 'District', sort: 'district' }, { key: 'collection_route', label: 'Route' },
        { key: 'collector_name', label: 'Collector', render: (r) => r.collector_name || '—' },
        { key: 'farmers_count', label: 'Farmers', cls: 'r' }, { key: 'animals_count', label: 'Animals', cls: 'r' },
        { key: 'status', label: 'Status', render: (r) => badge(r.status) },
      ],
      fields: [
        { name: 'location_code', label: 'Location code', placeholder: 'Leave blank for next L-number', help: 'Auto-assigned when blank (L1, L2 …)', createOnly: true },
        { name: 'village_name', label: 'Village name', required: true },
        { name: 'dcs_id', label: 'DCS centre', type: 'select', required: true, options: lookups.dcs.map((d) => [d.id, `${d.dcs_code} · ${d.name}`]) },
        { name: 'taluka', label: 'Taluka' }, { name: 'district', label: 'District' }, { name: 'state', label: 'State' },
        { name: 'collection_route', label: 'Collection route' },
        { name: 'assigned_collector_id', label: 'Assigned collector', type: 'select', options: lookups.collectors.map((c) => [c.id, `${c.full_name} (${c.user_code})`]) },
        { name: 'gps_lat', label: 'GPS latitude', type: 'decimal' }, { name: 'gps_lng', label: 'GPS longitude', type: 'decimal' },
        { name: 'status', label: 'Status', type: 'select', placeholder: false, options: [['active', 'Active'], ['inactive', 'Inactive']] },
      ],
      defaults: { state: 'Gujarat', status: 'active' },
      code: (r) => r.location_code,
    },
    farmers: {
      title: 'Farmers', one: 'Farmer', api: '/api/farmers', perm: 'farmers.write', importKey: 'farmers',
      sub: 'Farmer IDs (F1, F2 …) are permanent. Each farmer belongs to one location.',
      filters: [
        { name: 'q', label: 'Search', type: 'search', placeholder: 'Code, name, phone, village', grow: true },
        { name: 'location_id', label: 'Location', type: 'select', options: locOpts },
        { name: 'status', label: 'Status', type: 'select', options: [['active', 'Active'], ['inactive', 'Inactive']] },
      ],
      columns: [
        { key: 'farmer_code', label: 'Code', sort: 'code', render: (r) => h('b', { class: 'code' }, r.farmer_code) },
        { key: 'full_name', label: 'Name', sort: 'name' }, { key: 'contact_number', label: 'Contact' },
        { key: 'village_name', label: 'Location', sort: 'village', render: (r) => `${r.location_code} · ${r.village_name}` },
        { key: 'dcs_member_number', label: 'DCS member no.' },
        { key: 'animals_count', label: 'Animals', cls: 'r' }, { key: 'samples_count', label: 'Samples', cls: 'r' },
        { key: 'registration_date', label: 'Registered', sort: 'registered', render: (r) => fmtDate(r.registration_date) },
        { key: 'status', label: 'Status', render: (r) => badge(r.status) },
      ],
      fields: [
        { name: 'farmer_code', label: 'Farmer code', placeholder: 'Leave blank for next F-number', help: 'Auto-assigned when blank', createOnly: true },
        { name: 'full_name', label: 'Farmer name', required: true },
        { name: 'contact_number', label: 'Contact number', type: 'tel', inputmode: 'tel' },
        { name: 'location_id', label: 'Location', type: 'select', required: true, options: locOpts },
        { name: 'dcs_member_number', label: 'DCS member number' },
        { name: 'declared_animals', label: 'Number of animals (declared)', type: 'number', min: 0 },
        { name: 'registration_date', label: 'Registration date', type: 'date' },
        { name: 'status', label: 'Status', type: 'select', placeholder: false, options: [['active', 'Active'], ['inactive', 'Inactive']] },
        { name: 'ownership_notes', label: 'Animal ownership details', type: 'textarea', full: true },
      ],
      defaults: { status: 'active', registration_date: todayIST() },
      code: (r) => r.farmer_code,
    },
    animals: {
      title: 'Animals / Cows', one: 'Animal', api: '/api/animals', perm: 'animals.write', importKey: 'animals',
      sub: 'Animal IDs (C1, C2 …) are permanent and linked to their farmer.',
      filters: [
        { name: 'q', label: 'Search', type: 'search', placeholder: 'Code, tag, breed, farmer', grow: true },
        { name: 'animal_type', label: 'Type', type: 'select', options: [['cow', t('Cow')], ['buffalo', t('Buffalo')]] },
        { name: 'location_id', label: 'Location', type: 'select', options: locOpts },
        { name: 'breed', label: 'Breed', type: 'select', options: lookups.breeds.map((b) => [b, b]) },
        { name: 'health_status', label: 'Health', type: 'select', options: HEALTH.map((x) => [x, label(x)]) },
        { name: 'status', label: 'Status', type: 'select', options: ['active', 'inactive', 'sold', 'deceased'].map((x) => [x, label(x)]) },
      ],
      columns: [
        { key: 'animal_code', label: 'Code', sort: 'code', render: (r) => h('b', { class: 'code' }, r.animal_code) },
        { key: 'animal_type', label: 'Type', render: (r) => t(label(r.animal_type)) }, { key: 'tag_number', label: 'Tag' },
        { key: 'breed', label: 'Breed', sort: 'breed' }, { key: 'farmer_code', label: 'Farmer', sort: 'farmer', render: (r) => `${r.farmer_code} · ${r.farmer_name}` },
        { key: 'location_code', label: 'Location' },
        { key: 'lactation_number', label: 'Lactation', cls: 'r' }, { key: 'days_in_milk', label: 'DIM', sort: 'dim', cls: 'r' },
        { key: 'health_status', label: 'Health', render: (r) => badge(r.health_status) },
        { key: 'samples_count', label: 'Samples', cls: 'r' },
        { key: 'status', label: 'Status', render: (r) => badge(r.status) },
      ],
      fields: [
        { name: 'animal_code', label: 'Animal code', placeholder: 'Leave blank for next C-number', help: 'Auto-assigned when blank', createOnly: true },
        { name: 'farmer_id', label: 'Farmer', type: 'select', required: true, options: lookups.farmers.map((f) => [f.id, `${f.farmer_code} · ${f.full_name}`]) },
        { name: 'animal_type', label: 'Animal type', type: 'select', required: true, options: [['cow', t('Cow')], ['buffalo', t('Buffalo')]] },
        { name: 'tag_number', label: 'Ear tag number' }, { name: 'name', label: 'Animal name' },
        { name: 'breed', label: 'Breed', attrs: { list: 'breed-list' } },
        { name: 'age_years', label: 'Age', type: 'decimal', unit: 'years' },
        { name: 'lactation_number', label: 'Lactation number', type: 'number', min: 0 },
        { name: 'days_in_milk', label: 'Days in milk', type: 'number', min: 0 },
        { name: 'last_calving_date', label: 'Last calving date', type: 'date' },
        { name: 'health_status', label: 'Health status', type: 'select', placeholder: false, options: HEALTH.map((x) => [x, label(x)]) },
        { name: 'registration_date', label: 'Registration date', type: 'date' },
        { name: 'status', label: 'Status', type: 'select', placeholder: false, options: ['active', 'inactive', 'sold', 'deceased'].map((x) => [x, label(x)]) },
        { name: 'feed_info', label: 'Feed information', type: 'textarea', full: true },
        { name: 'veterinary_observations', label: 'Veterinary observations', type: 'textarea', full: true },
      ],
      defaults: { status: 'active', health_status: 'healthy', registration_date: todayIST() },
      code: (r) => r.animal_code,
    },
    dcs: {
      title: 'DCS centres', one: 'DCS centre', api: '/api/dcs', perm: 'locations.write', importKey: 'dcs',
      filters: [{ name: 'q', label: 'Search', type: 'search', placeholder: 'Code, name, village', grow: true }],
      columns: [
        { key: 'dcs_code', label: 'Code', sort: 'code', render: (r) => h('b', { class: 'code' }, r.dcs_code) },
        { key: 'name', label: 'Name', sort: 'name' }, { key: 'village', label: 'Village' }, { key: 'taluka', label: 'Taluka' }, { key: 'district', label: 'District' },
        { key: 'contact', label: 'Contact' }, { key: 'locations_count', label: 'Locations', cls: 'r' }, { key: 'farmers_count', label: 'Farmers', cls: 'r' },
        { key: 'status', label: 'Status', render: (r) => badge(r.status) },
      ],
      fields: [
        { name: 'dcs_code', label: 'DCS code', required: true, createOnly: true }, { name: 'name', label: 'DCS name', required: true },
        { name: 'village', label: 'Village' }, { name: 'taluka', label: 'Taluka' }, { name: 'district', label: 'District' }, { name: 'state', label: 'State' },
        { name: 'contact', label: 'Contact' },
        { name: 'status', label: 'Status', type: 'select', placeholder: false, options: [['active', 'Active'], ['inactive', 'Inactive']] },
      ],
      defaults: { state: 'Gujarat', status: 'active' },
      code: (r) => r.dcs_code,
    },
  };
}

export async function render(el, { view, parts, query }) {
  const lookups = await refreshLookups();
  const D = defs(lookups);
  if (parts[1]) return detail(el, view, Number(parts[1]), D, lookups);
  const d = D[view];
  setTitle(t(d.title));
  let tbl;
  if (view !== 'locations') return mount(el, pageHead(t(d.title), d.sub, ...headActions(view, d, () => tbl.load())), (tbl = listCard(view, d, query)).el);
  // locations page also manages DCS centres
  const panel = h('div');
  const tb = tabs([{ key: 'locations', label: 'Locations' }, { key: 'dcs', label: 'DCS centres' }], (k) => show(k), query.tab || 'locations');
  const head = h('div');
  const show = (k) => { mount(head, pageHead(t(D[k].title), D[k].sub, ...headActions(k, D[k], () => tbl.load()))); tbl = listCard(k, D[k], k === view ? query : {}); mount(panel, tbl.el); };
  mount(el, head, tb.el, panel);
  show(query.tab || 'locations');
}

function headActions(key, d, reload) {
  return [
    can('import.master') && d.importKey ? h('button', { class: 'btn btn-ghost', onclick: () => importDialog({
      title: `Import ${t(d.title).toLowerCase()}`, url: `/api/import/${d.importKey}`, templateUrl: `/api/import/${d.importKey}/template`,
      note: 'Download the template, fill one row per record and upload. The file is checked first; nothing is saved until you import. Codes left blank are assigned automatically.',
      onDone: async () => { await refreshLookups(); reload(); },
    }) }, icon('upload'), 'Import') : null,
    can(d.perm) ? h('button', { class: 'btn btn-primary', onclick: () => edit(key, d, null, async () => { await refreshLookups(); reload(); }) }, icon('plus'), `Add ${t(d.one).toLowerCase()}`) : null,
  ];
}

function listCard(key, d, query) {
  const fb = filterBar(d.filters, (p) => table.setParams(p), query);
  const table = dataTable({
    columns: d.columns, fetch: (p) => GET(d.api, p), exportFn: exporter(d.api),
    onRowClick: key === 'dcs' ? (r) => edit(key, d, r, () => table.load()) : (r) => navigate(`${key}/${r.id}`),
    initialSort: { sort: 'code', dir: 'asc' },
  });
  table.setParams(fb.state);
  return { el: h('section', { class: 'card' }, fb.el, table.el), load: () => table.load() };
}

function edit(key, d, row, done) {
  const fields = d.fields.filter((f) => !(row && f.createOnly)).map((f) => ({ ...f }));
  const values = row ? { ...row } : { ...d.defaults };
  const f = form(fields, { values });
  const lookupsBreeds = h('datalist', { id: 'breed-list' });
  if (key === 'animals') refreshLookups().then((l) => l.breeds.forEach((b) => lookupsBreeds.appendChild(h('option', { value: b }))));
  modal({ title: row ? `Edit ${t(d.one).toLowerCase()} ${d.code(row)}` : `Add ${t(d.one).toLowerCase()}`, wide: true,
    body: h('div', null, row ? callout(`The code ${d.code(row)} is permanent. Every change is recorded in the audit trail.`) : null, h('div', { style: { height: row ? '12px' : 0 } }), f.el, lookupsBreeds),
    actions: [{ label: 'Cancel', onClick: (c) => c() }, { label: 'Save', primary: true, onClick: async (c) => {
      if (!f.validate()) return;
      const v = f.values();
      try {
        const res = row ? await PATCH(`${d.api}/${row.id}`, v) : await POST(d.api, v);
        c(); toast(`${t(d.one)} ${d.code(res)} saved`); done(res);
      } catch (e) { f.setErrors(e.details); showError(e); }
    } }] });
}

async function detail(el, key, id, D, lookups) {
  const d = D[key];
  const r = await GET(`${d.api}/${id}`);
  setTitle(`${t(d.one)} ${d.code(r)}`);
  const reload = () => detail(el, key, id, D, lookups);
  const kv = (k, v) => h('div', null, h('span', null, t(k)), h('b', null, v ?? '—'));
  const editBtn = can(d.perm) ? h('button', { class: 'btn btn-ghost', onclick: () => edit(key, d, r, async () => { await refreshLookups(); reload(); }) }, 'Edit') : null;
  const back = h('a', { class: 'btn btn-ghost', href: `#/${key}` }, '‹ ', t(d.title));
  let info; const extra = [];
  if (key === 'locations') {
    info = [kv('Village', r.village_name), kv('DCS', `${r.dcs_code} · ${r.dcs_name}`), kv('Taluka', r.taluka), kv('District', r.district), kv('State', r.state),
      kv('Route', r.collection_route), kv('Collector', r.collector_name ? `${r.collector_name} (${r.collector_code})` : null), kv('GPS', r.gps_lat ? `${r.gps_lat}, ${r.gps_lng}` : null),
      kv('Farmers', r.farmers_count), kv('Animals', r.animals_count), kv('Status', label(r.status))];
    extra.push(h('section', { class: 'card' }, h('div', { class: 'card-head' }, h('h2', null, t('Farmers')),
      h('div', { class: 'row' }, can('farmers.write') ? h('button', { class: 'btn btn-ghost btn-sm', onclick: () => edit('farmers', D.farmers, null, async () => { await refreshLookups(); reload(); }) }, icon('plus'), 'Add farmer') : null,
        h('a', { class: 'btn btn-ghost btn-sm', href: `#/farmers?location_id=${r.id}` }, 'Open list'))), await farmersAt(r.id)),
    h('section', { class: 'card' }, h('div', { class: 'card-head' }, h('h2', null, t('Recent samples')), h('a', { class: 'btn btn-ghost btn-sm', href: `#/samples?location_id=${r.id}` }, 'All samples')), await samplesWhere({ location_id: r.id })));
  } else if (key === 'farmers') {
    info = [kv('Name', r.full_name), kv('Contact', r.contact_number), kv('Location', `${r.location_code} · ${r.village_name}`), kv('DCS', r.dcs_name ? `${r.dcs_code} · ${r.dcs_name}` : null),
      kv('DCS member no.', r.dcs_member_number), kv('Animals (declared)', r.declared_animals), kv('Registered', fmtDate(r.registration_date)), kv('Status', label(r.status))];
    extra.push(
      r.ownership_notes ? h('section', { class: 'card' }, h('h3', null, t('Animal ownership details')), h('p', { class: 'small', style: { whiteSpace: 'pre-wrap' } }, r.ownership_notes)) : null,
      h('section', { class: 'card' }, h('div', { class: 'card-head' }, h('h2', null, `${t('Animals')} (${r.animals.length})`),
        can('animals.write') ? h('button', { class: 'btn btn-ghost btn-sm', onclick: () => { const dd = { ...D.animals, defaults: { ...D.animals.defaults, farmer_id: r.id } }; edit('animals', dd, null, async () => { await refreshLookups(); reload(); }); } }, icon('plus'), 'Add animal') : null),
      r.animals.length ? simpleTable(['Code', 'Type', 'Tag', 'Breed', 'Lactation', 'DIM', 'Health', 'Status'], r.animals.map((a) => [h('a', { class: 'code', href: `#/animals/${a.id}` }, a.animal_code), t(label(a.animal_type)), a.tag_number, a.breed, a.lactation_number, a.days_in_milk, badge(a.health_status), badge(a.status)])) : h('div', { class: 'empty' }, 'No animals registered')),
      h('section', { class: 'card' }, h('div', { class: 'card-head' }, h('h2', null, t('Recent samples')), h('a', { class: 'btn btn-ghost btn-sm', href: `#/samples?q=${encodeURIComponent(r.farmer_code)}` }, 'All samples')), recentTable(r.recent_samples)));
  } else {
    info = [kv('Type', t(label(r.animal_type))), kv('Farmer', `${r.farmer_code} · ${r.farmer_name}`), kv('Location', `${r.location_code} · ${r.village_name}`), kv('Ear tag', r.tag_number), kv('Name', r.name),
      kv('Breed', r.breed), kv('Age', r.age_years !== null ? `${r.age_years} y` : null), kv('Lactation', r.lactation_number), kv('Days in milk', r.days_in_milk), kv('Last calving', fmtDate(r.last_calving_date)),
      kv('Health', label(r.health_status)), kv('Registered', fmtDate(r.registration_date)), kv('Status', label(r.status)), kv('Last sample', fmtDate(r.last_sample_date))];
    extra.push(
      (r.feed_info || r.veterinary_observations) ? h('section', { class: 'card' }, r.feed_info ? h('div', null, h('h3', null, t('Feed information')), h('p', { class: 'small', style: { whiteSpace: 'pre-wrap' } }, r.feed_info)) : null,
        r.veterinary_observations ? h('div', null, h('h3', null, t('Veterinary observations')), h('p', { class: 'small', style: { whiteSpace: 'pre-wrap' } }, r.veterinary_observations)) : null) : null,
      h('section', { class: 'card' }, h('div', { class: 'card-head' }, h('h2', null, t('Sample history')), can('analytics.read') ? h('a', { class: 'btn btn-ghost btn-sm', href: `#/analytics?animal_id=${r.id}` }, 'Quality trend') : null), recentTable(r.recent_samples)));
  }
  mount(el,
    pageHead(`${t(d.one)} ${d.code(r)}`, key === 'animals' ? `${r.farmer_code} · ${r.farmer_name}` : key === 'farmers' ? r.full_name : r.village_name, back, editBtn,
      key === 'animals' && can('samples.create') ? h('a', { class: 'btn btn-primary', href: `#/collect?location_id=${r.location_id}&farmer_id=${r.farmer_id}&animal_id=${r.id}&sample_type=individual_${r.animal_type}` }, icon('plus'), t('New Sample')) : null),
    h('section', { class: 'card' }, h('div', { class: 'kv' }, info)),
    ...extra,
    h('section', { class: 'card' }, h('h2', { style: { marginBottom: '10px' } }, t('Change history')), historyList(r.history)));
}

function recentTable(rows) {
  if (!rows?.length) return h('div', { class: 'empty' }, 'No samples yet');
  return simpleTable(['Sample ID', 'Date', 'Session', 'Status'], rows.map((s) => [h('a', { class: 'code', href: `#/samples/${s.id}` }, s.sample_code), fmtDate(s.collection_date), t(label(s.session)), badge(s.status)]));
}
async function farmersAt(locationId) {
  const r = await GET('/api/farmers', { location_id: locationId, page_size: 100, sort: 'code', dir: 'asc' });
  if (!r.rows.length) return h('div', { class: 'empty' }, 'No farmers registered');
  return simpleTable(['Code', 'Name', 'Contact', 'Animals', 'Samples'], r.rows.map((f) => [h('a', { class: 'code', href: `#/farmers/${f.id}` }, f.farmer_code), f.full_name, f.contact_number, f.animals_count, f.samples_count]));
}
async function samplesWhere(p) {
  const r = await GET('/api/samples', { ...p, page_size: 15, sort: 'date', dir: 'desc' });
  return recentTable(r.rows);
}

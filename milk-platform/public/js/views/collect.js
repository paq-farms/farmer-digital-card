// Quick sample collection — mobile-first, minimum taps, works offline.
import {
  h, mount, t, icon, segmented, toast, showError, busy, confirmDialog, callout, todayIST, nowTimeIST, badge,
  GET, POST, UPLOAD, ApiError, NetworkError, session, can, setTitle, sampleTypeLabel, SAMPLE_TYPES,
} from './common.js';
import { refreshLookups, enqueue, uuid, offlineSampleCode } from '../offline.js';
import { readingsForm } from './readings.js';

const CONDITIONS = [['good', 'Good'], ['spilled', 'Spilled'], ['curdled', 'Curdled'], ['contaminated', 'Contaminated'], ['leaking', 'Leaking'], ['insufficient', 'Insufficient'], ['other', 'Other']];
const defaultSession = () => (Number(nowTimeIST().slice(0, 2)) < 12 ? 'morning' : 'evening');

export async function render(el, { query }) {
  setTitle(t('New Sample'));
  if (!can('samples.create')) { mount(el, h('div', { class: 'card empty' }, h('b', null, 'Sample collection is not part of your role'))); return; }
  let lookups;
  try { lookups = await refreshLookups(); } catch (e) { mount(el, h('div', { class: 'card empty' }, h('b', null, 'Reference data not available offline yet'), 'Open this page once while online so locations, farmers and animals are stored on this device.')); return; }
  if (!lookups.locations.length) { mount(el, h('div', { class: 'card empty' }, h('b', null, 'No locations assigned to you'), 'Ask your administrator to assign villages / DCS centres to your account.')); return; }

  const st = {
    date: todayIST(), session: defaultSession(), location_id: lookups.locations.length === 1 ? lookups.locations[0].id : Number(query.location_id) || null,
    sample_type: query.sample_type || 'individual_cow', farmer_ids: query.farmer_id ? [Number(query.farmer_id)] : [], animal_id: Number(query.animal_id) || null,
    quantity_litres: '', sample_temperature_c: '', container_id: '', sample_condition: 'good', observations: '', collection_time: '', gps: null, farmerQuery: '',
  };
  if (st.animal_id) {
    const a = lookups.animals.find((x) => x.id === st.animal_id);
    if (a) { st.farmer_ids = [a.farmer_id]; st.sample_type = a.animal_type === 'buffalo' ? 'individual_buffalo' : 'individual_cow'; }
  }
  if (st.farmer_ids.length && !st.location_id) st.location_id = lookups.farmers.find((f) => f.id === st.farmer_ids[0])?.location_id || null;

  const isIndividual = () => st.sample_type.startsWith('individual');
  const root = h('div', { class: 'collect' });
  mount(el, root);

  // ------------------------------------------------ schedule shortcuts
  const schedBox = h('div');
  async function loadSchedule() {
    if (!navigator.onLine) { mount(schedBox); return; }
    try {
      const params = { date: st.date, session: st.session };
      if (session.user.role === 'COLLECTOR') params.collector_id = session.user.id;
      const r = await GET('/api/schedules/day', params);
      const pending = r.items.filter((x) => x.status !== 'completed');
      const done = r.items.length - pending.length;
      if (!r.items.length) { mount(schedBox); return; }
      mount(schedBox, h('section', { class: 'card' },
        h('div', { class: 'card-head' }, h('div', null, h('h3', null, `${t("Today's schedule")} · ${t(st.session === 'morning' ? 'Morning' : 'Evening')}`), h('p', null, `${done} of ${r.items.length} ${t('Completed').toLowerCase()}`)),
          h('div', { class: 'progress', style: { width: '140px' } }, h('span', { style: { width: `${(100 * done) / r.items.length}%` } }))),
        pending.length ? h('div', { class: 'chips' }, pending.slice(0, 30).map((x) => h('button', { class: 'chip-btn', title: x.title, onclick: () => {
          st.location_id = x.location_id; st.farmer_ids = x.farmer_id ? [x.farmer_id] : []; st.animal_id = x.animal_id || null;
          if (x.animal_id) { const a = lookups.animals.find((z) => z.id === x.animal_id); if (a) st.sample_type = a.animal_type === 'buffalo' ? 'individual_buffalo' : 'individual_cow'; }
          draw();
        } }, x.animal_code || x.farmer_code || x.location_code, h('small', null, x.status === 'missed' ? `· ${t('Missed')}` : x.farmer_name ? `· ${x.farmer_name}` : '')))) : callout('All scheduled collections for this session are recorded.', 'good')));
    } catch { mount(schedBox); }
  }

  // ------------------------------------------------ form
  function draw() {
    const loc = lookups.locations.find((l) => l.id === st.location_id);
    const farmers = lookups.farmers.filter((f) => f.location_id === st.location_id);
    const q = st.farmerQuery.toLowerCase();
    const shown = farmers.filter((f) => !q || f.farmer_code.toLowerCase().includes(q) || f.full_name.toLowerCase().includes(q)).slice(0, 60);
    const wantType = st.sample_type.includes('buffalo') ? 'buffalo' : st.sample_type.includes('cow') ? 'cow' : null;
    const animals = st.farmer_ids.length === 1 ? lookups.animals.filter((a) => a.farmer_id === st.farmer_ids[0] && (!wantType || a.animal_type === wantType)) : [];

    const step = (n, title, ...body) => h('section', { class: 'card step' }, h('div', { class: 'step-title' }, h('span', { class: 'n' }, n), t(title)), ...body);
    const farmerSearch = h('input', { class: 'input', type: 'search', placeholder: `${t('Search')} — F-code / name`, value: st.farmerQuery });
    farmerSearch.addEventListener('input', () => { st.farmerQuery = farmerSearch.value; const pos = farmerSearch.selectionStart; draw(); const f = root.querySelector('input[type=search]'); f.focus(); f.setSelectionRange(pos, pos); });

    const num = (key, unit, lbl) => {
      const i = h('input', { class: 'input num', type: 'text', inputmode: 'decimal', value: st[key], autocomplete: 'off' });
      i.addEventListener('input', () => { st[key] = i.value.replace(',', '.'); });
      return h('div', { class: 'field' }, h('label', null, t(lbl)), h('div', { class: 'input-unit' }, i, h('span', { class: 'unit' }, unit)));
    };
    const txt = (key, lbl, ph) => { const i = h('input', { class: 'input', value: st[key], placeholder: ph || '' }); i.addEventListener('input', () => { st[key] = i.value; }); return h('div', { class: 'field' }, h('label', null, t(lbl)), i); };
    const obs = h('textarea', { class: 'input', rows: 2 }); obs.value = st.observations; obs.addEventListener('input', () => { st.observations = obs.value; });
    const timeIn = h('input', { class: 'input', type: 'time', value: st.collection_time || nowTimeIST() }); timeIn.addEventListener('input', () => { st.collection_time = timeIn.value; });
    const dateIn = h('input', { class: 'input', type: 'date', value: st.date, max: todayIST() }); dateIn.addEventListener('change', () => { st.date = dateIn.value; loadSchedule(); });

    const saveBtn = h('button', { class: 'btn btn-primary btn-lg btn-block', onclick: (e) => busy(e.currentTarget, save) }, icon('check'), t('Save sample'));
    // redraws must not jump the page back to the top (field users tap chips far down the form)
    const scrollers = [document.scrollingElement, el, el.closest('.main')].filter(Boolean);
    const pos = scrollers.map((s) => s.scrollTop);
    mount(root,
      h('div', { class: 'page-head' }, h('div', null, h('h1', null, t('New Sample')), h('p', null, `${session.user.full_name} · ${session.user.user_code}`)),
        segmented([['morning', 'Morning'], ['evening', 'Evening']], st.session, (v) => { st.session = v; loadSchedule(); }).el),
      schedBox,
      step(1, 'Location',
        lookups.locations.length === 1
          ? h('div', { class: 'row' }, h('b', null, `${loc.location_code} · ${loc.village_name}`), h('span', { class: 'muted small' }, loc.dcs_name || ''))
          : h('select', { class: 'input', onchange: (e) => { st.location_id = Number(e.target.value) || null; st.farmer_ids = []; st.animal_id = null; draw(); } },
            h('option', { value: '' }, t('Choose location')), lookups.locations.map((l) => h('option', { value: l.id, selected: l.id === st.location_id }, `${l.location_code} · ${l.village_name}${l.dcs_name ? ' — ' + l.dcs_name : ''}`)))),
      st.location_id ? step(2, 'Sample type', segmented(SAMPLE_TYPES, st.sample_type, (v) => {
        st.sample_type = v; st.animal_id = null;
        if (v.startsWith('individual') && st.farmer_ids.length > 1) st.farmer_ids = st.farmer_ids.slice(0, 1);
        draw();
      }, { big: true }).el, !isIndividual() ? h('p', { class: 'small muted', style: { margin: '8px 0 0' } }, t('Pooled / mixed samples are not linked to one animal.')) : null) : null,
      st.location_id ? step(3, isIndividual() ? 'Farmer' : 'Contributing farmers',
        farmers.length > 8 ? h('div', { style: { marginBottom: '10px' } }, farmerSearch) : null,
        farmers.length ? h('div', { class: 'chips' }, shown.map((f) => h('button', {
          class: `chip-btn${st.farmer_ids.includes(f.id) ? ' on' : ''}`,
          onclick: () => {
            if (isIndividual()) { st.farmer_ids = st.farmer_ids[0] === f.id ? [] : [f.id]; st.animal_id = null; }
            else st.farmer_ids = st.farmer_ids.includes(f.id) ? st.farmer_ids.filter((x) => x !== f.id) : [...st.farmer_ids, f.id];
            draw();
          },
        }, f.farmer_code, h('small', null, f.full_name)))) : callout('No farmers registered at this location yet.', 'warn'),
        !isIndividual() ? h('p', { class: 'small muted', style: { margin: '8px 0 0' } }, 'Select one farmer for that farmer\'s pooled milk, several for mixed milk, or none for a DCS bulk sample.') : null) : null,
      isIndividual() && st.farmer_ids.length === 1 ? step(4, 'Animal',
        animals.length ? h('div', { class: 'chips' }, animals.map((a) => h('button', { class: `chip-btn${st.animal_id === a.id ? ' on' : ''}`, onclick: () => { st.animal_id = a.id; draw(); } },
          a.animal_code, h('small', null, [a.breed, a.tag_number, a.name].filter(Boolean).join(' · '))))) : callout(`This farmer has no registered ${wantType}. Register the animal first, or choose a pooled sample type.`, 'warn')) : null,
      st.location_id ? step(isIndividual() ? 5 : 4, 'Sample details',
        h('div', { class: 'form' }, num('quantity_litres', 'L', 'Quantity'), num('sample_temperature_c', '°C', 'Temperature'), txt('container_id', 'Container ID', 'Bottle / vial label')),
        h('div', { class: 'field', style: { marginTop: '12px' } }, h('label', null, t('Condition')), segmented(CONDITIONS, st.sample_condition, (v) => { st.sample_condition = v; }).el),
        h('details', { style: { marginTop: '12px' } }, h('summary', { class: 'small', style: { cursor: 'pointer', fontWeight: 600 } }, t('More details')),
          h('div', { class: 'form', style: { marginTop: '10px' } },
            h('div', { class: 'field' }, h('label', null, t('Date')), dateIn),
            h('div', { class: 'field' }, h('label', null, t('Time')), timeIn),
            h('div', { class: 'field full' }, h('label', null, t('Observations')), obs),
            h('div', { class: 'field full' }, h('button', { class: 'btn btn-ghost btn-sm', onclick: captureGps }, icon('pin'), st.gps ? `GPS ${st.gps.lat.toFixed(5)}, ${st.gps.lng.toFixed(5)}` : 'Record GPS position'))))) : null,
      st.location_id ? saveBtn : null);
    scrollers.forEach((s, i) => { s.scrollTop = pos[i]; });
  }

  function captureGps() {
    if (!navigator.geolocation) return toast('GPS not available on this device', 'warn');
    navigator.geolocation.getCurrentPosition((p) => { st.gps = { lat: p.coords.latitude, lng: p.coords.longitude }; draw(); }, () => toast('Could not read GPS position', 'warn'), { enableHighAccuracy: true, timeout: 15000 });
  }

  function payload() {
    const ind = isIndividual();
    const p = {
      location_id: st.location_id, sample_type: st.sample_type, session: st.session, collection_date: st.date,
      collection_time: st.collection_time || nowTimeIST(),
      animal_id: ind ? st.animal_id : null,
      farmer_id: st.farmer_ids.length === 1 ? st.farmer_ids[0] : null,
      sources: !ind && st.farmer_ids.length > 1 ? st.farmer_ids.map((id) => ({ farmer_id: id })) : undefined,
      quantity_litres: st.quantity_litres === '' ? null : Number(st.quantity_litres),
      sample_temperature_c: st.sample_temperature_c === '' ? null : Number(st.sample_temperature_c),
      container_id: st.container_id || null, sample_condition: st.sample_condition, observations: st.observations || null,
      gps_lat: st.gps?.lat, gps_lng: st.gps?.lng,
    };
    return p;
  }

  async function save(confirmDup = false) {
    const p = payload();
    if (isIndividual() && !p.animal_id) return toast(t('Choose animal'), 'warn');
    if ([p.quantity_litres, p.sample_temperature_c].some((v) => v !== null && !Number.isFinite(v))) return toast('Quantity and temperature must be numbers', 'err');
    const client_uuid = st.pendingUuid ||= uuid(); // same key on retries → never a double submit
    const offline = async () => {
      const sample_code = offlineSampleCode(p.collection_date, p.session, session.user.user_code);
      await enqueue('sample', { ...p, sample_code }, client_uuid);
      done({ client_uuid, sample_code }, true);
    };
    if (!navigator.onLine) return offline();
    try {
      const s = await POST('/api/samples', { ...p, client_uuid, confirm_duplicate: confirmDup });
      done(s, false);
    } catch (e) {
      if (e instanceof NetworkError) return offline();
      if (e instanceof ApiError && e.details?.code === 'DUPLICATE_SAMPLE') {
        const ok = await confirmDialog('Possible duplicate', e.message, { okLabel: 'Record another sample' });
        if (ok) return save(true);
        return;
      }
      if (e instanceof ApiError && e.status === 422) showError(e); else throw e;
    }
  }

  function done(sample, offline) {
    st.pendingUuid = null;
    const keepFarmer = st.farmer_ids.slice();
    const photo = h('input', { type: 'file', accept: 'image/*', capture: 'environment', class: 'hidden' });
    photo.addEventListener('change', () => busy(photoBtn, async () => {
      const fd = new FormData(); [...photo.files].forEach((f) => fd.append('files', f));
      await UPLOAD(`/api/samples/${sample.id}/photos`, fd); toast('Photo uploaded');
    }));
    const photoBtn = h('button', { class: 'btn btn-ghost', onclick: () => photo.click() }, icon('camera'), 'Add photo');
    const readingsBox = h('div');
    const next = (sameFarmer) => {
      Object.assign(st, { animal_id: null, quantity_litres: '', sample_temperature_c: '', container_id: '', sample_condition: 'good', observations: '', collection_time: '', gps: null, farmer_ids: sameFarmer ? keepFarmer : [] });
      draw(); loadSchedule(); window.scrollTo({ top: 0 });
    };
    mount(root,
      h('section', { class: 'card success-card' },
        h('div', { style: { color: offline ? 'var(--warn-ink)' : 'var(--good-ink)' } }, icon(offline ? 'sync' : 'check')),
        h('h2', null, offline ? t('Saved offline — will sync automatically') : t('Sample saved')),
        h('div', { class: 'big-code' }, sample.sample_code),
        h('p', { class: 'muted small' }, offline ? 'Write this ID on the container. If it is already taken when syncing, the server assigns a new ID and keeps a note of this one.' : 'Write this ID on the sample container.'),
        h('div', { class: 'row', style: { justifyContent: 'center', marginTop: '12px' } },
          can('measurements.create') ? h('button', { class: 'btn btn-primary', onclick: (e) => { e.currentTarget.remove(); mount(readingsBox, h('section', { class: 'card' }, h('h2', { style: { marginBottom: '12px' } }, t('Enter analyser readings')), readingsForm({ sample, lookups, onSaved: () => mount(readingsBox, callout('Readings saved.', 'good')) }))); } }, icon('flask'), t('Enter readings')) : null,
          !offline && can('samples.photo') ? photoBtn : null, photo)),
      readingsBox,
      h('div', { class: 'grid g2', style: { marginTop: '16px' } },
        keepFarmer.length === 1 ? h('button', { class: 'btn btn-ghost btn-lg', onclick: () => next(true) }, t('Next sample, same farmer')) : null,
        h('button', { class: 'btn btn-success btn-lg', onclick: () => next(false) }, t('Next farmer'))));
    window.scrollTo({ top: 0 });
  }

  draw();
  loadSchedule();
}

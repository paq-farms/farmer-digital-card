// Collection schedule: month calendar (expected vs collected vs missed), day list, schedule management.
import {
  h, mount, t, icon, badge, toast, showError, busy, modal, form, callout, tabs, pageHead, segmented,
  fmtDate, label, todayIST, addDays, SAMPLE_TYPES, GET, POST, PATCH, can, setTitle, session,
} from './common.js';
import { refreshLookups } from '../offline.js';
import { simpleTable } from './samples.js';

const DOW = ['Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat', 'Sun'];

export async function render(el, { query }) {
  setTitle(t('Collection Schedule'));
  const lookups = await refreshLookups();
  const panel = h('div');
  const items = [{ key: 'calendar', label: 'Calendar' }, { key: 'list', label: 'Schedules' }];
  const tb = tabs(items, (k) => show(k), query.tab || 'calendar');
  mount(el, pageHead(t('Collection Schedule'), 'Planned morning and evening collections, matched automatically against recorded samples.',
    can('schedules.manage') ? h('button', { class: 'btn btn-primary', onclick: () => editSchedule(null, lookups, () => show('list')) }, icon('plus'), 'New schedule') : null),
  tb.el, panel);
  const show = (k) => (k === 'list' ? list() : calendar());

  const filt = { location_id: '', collector_id: '' };
  let month = (query.date || todayIST()).slice(0, 7);
  let selected = query.date || todayIST();

  async function calendar() {
    const locSel = h('select', { class: 'input' }, h('option', { value: '' }, 'All locations'), lookups.locations.map((l) => h('option', { value: l.id, selected: String(filt.location_id) === String(l.id) }, `${l.location_code} · ${l.village_name}`)));
    const colSel = session.user.role !== 'COLLECTOR' && lookups.collectors.length
      ? h('select', { class: 'input' }, h('option', { value: '' }, 'All collectors'), lookups.collectors.map((c) => h('option', { value: c.id, selected: String(filt.collector_id) === String(c.id) }, c.full_name))) : null;
    const grid = h('div', { class: 'cal' });
    const title = h('h2');
    const dayBox = h('div');
    locSel.addEventListener('change', () => { filt.location_id = locSel.value; draw(); });
    colSel?.addEventListener('change', () => { filt.collector_id = colSel.value; draw(); });
    const nav = (n) => { const [y, m] = month.split('-').map(Number); const d = new Date(Date.UTC(y, m - 1 + n, 1)); month = d.toISOString().slice(0, 7); draw(); };
    mount(panel, h('div', { class: 'grid', style: { gridTemplateColumns: 'minmax(0,1.6fr) minmax(0,1fr)' } },
      h('section', { class: 'card' },
        h('div', { class: 'card-head' }, h('div', { class: 'row' }, h('button', { class: 'btn btn-ghost btn-sm', 'aria-label': 'Previous month', onclick: () => nav(-1) }, '‹'), title,
          h('button', { class: 'btn btn-ghost btn-sm', 'aria-label': 'Next month', onclick: () => nav(1) }, '›'),
          h('button', { class: 'btn btn-ghost btn-sm', onclick: () => { month = todayIST().slice(0, 7); selected = todayIST(); draw(); } }, 'Today')),
        h('div', { class: 'row' }, locSel, colSel)),
        h('div', { class: 'chart-legend' }, h('span', null, h('i', { style: { background: 'var(--brand-2)' } }), 'collected / expected'), h('span', null, h('i', { style: { background: 'var(--crit)' } }), 'has missed collections')),
        grid),
      h('section', { class: 'card' }, dayBox)));
    // collapse to one column on narrow screens
    if (window.matchMedia('(max-width: 860px)').matches) panel.firstChild.style.gridTemplateColumns = '1fr';

    async function draw() {
      const first = `${month}-01`;
      const startDow = (new Date(first + 'T00:00:00Z').getUTCDay() + 6) % 7;
      const gridFrom = addDays(first, -startDow);
      const gridTo = addDays(gridFrom, 41);
      title.textContent = new Date(first + 'T00:00:00').toLocaleDateString('en-IN', { month: 'long', year: 'numeric' });
      mount(grid, DOW.map((d) => h('div', { class: 'dow' }, t(d))), h('div', { class: 'loading', style: { gridColumn: '1/-1' } }, t('Loading…')));
      try {
        const c = await GET('/api/schedules/calendar', { from: gridFrom, to: gridTo, ...filt });
        const by = Object.fromEntries(c.days.map((d) => [d.date, d]));
        const today = todayIST();
        const cells = [];
        for (let d = gridFrom; d <= gridTo; d = addDays(d, 1)) {
          const x = by[d];
          const sess = (name, s) => (s && s.expected ? h('div', { class: `sess${s.missed ? ' miss' : ''}`, title: `${t(name)}: ${s.completed}/${s.expected} collected${s.missed ? `, ${s.missed} missed` : ''}` },
            name === 'Morning' ? 'M' : 'E', h('div', { class: 'bar' }, h('span', { style: { width: `${Math.round((s.completed / s.expected) * 100)}%` } })), `${s.completed}/${s.expected}`) : null);
          const dd = d;
          cells.push(h('button', { class: `day${d.slice(0, 7) !== month ? ' out' : ''}${d === today ? ' today' : ''}${d === selected ? ' sel' : ''}`, onclick: () => { selected = dd; draw(); } },
            h('span', { class: 'd' }, Number(d.slice(8))), sess('Morning', x?.morning), sess('Evening', x?.evening)));
        }
        mount(grid, DOW.map((d) => h('div', { class: 'dow' }, t(d))), cells);
        if (!c.days.length) grid.appendChild(h('div', { style: { gridColumn: '1/-1' } }, callout(can('schedules.manage') ? 'No active schedules in this month. Create one with “New schedule”.' : 'No collections are scheduled in this month.')));
      } catch (e) { showError(e); }
      day();
    }

    async function day() {
      const sess = { v: '' };
      const listBox = h('div');
      const seg = segmented([['', 'Both'], ['morning', 'Morning'], ['evening', 'Evening']], '', (v) => { sess.v = v; load(); });
      mount(dayBox, h('div', { class: 'card-head' }, h('div', null, h('h2', null, fmtDate(selected)), h('p', null, t('Expected collections')))), seg.el, h('div', { style: { height: '10px' } }), listBox);
      async function load() {
        const r = await GET('/api/schedules/day', { date: selected, session: sess.v, ...filt });
        if (!r.items.length) return mount(listBox, h('div', { class: 'empty' }, t('No collections scheduled')));
        const missed = r.items.filter((x) => x.status === 'missed').length;
        mount(listBox, missed ? callout(`${missed} scheduled collection(s) were missed.`, 'crit') : null,
          h('div', { class: 'stack', style: { gap: '6px', marginTop: '8px' } }, r.items.map((x) => h('div', { class: 'row', style: { justifyContent: 'space-between', borderBottom: '1px solid var(--line-2)', paddingBottom: '6px' } },
            h('div', null, h('b', null, [x.location_code, x.farmer_code, x.animal_code].filter(Boolean).join(' · ')), h('div', { class: 'small muted' }, `${t(label(x.session))} · ${x.title}${x.collector_name ? ' · ' + x.collector_name : ''}`)),
            x.sample_id ? h('a', { class: 'code small', href: `#/samples/${x.sample_id}` }, x.sample_code) : null,
            badge(x.status)))));
      }
      load().catch(showError);
    }
    draw();
  }

  async function list() {
    mount(panel, h('div', { class: 'loading' }, t('Loading…')));
    const rows = await GET('/api/schedules');
    if (!rows.length) return mount(panel, h('section', { class: 'card' }, callout('No schedules yet.')));
    const days = (s) => s.split('').map((f, i) => (f === '1' ? DOW[i] : null)).filter(Boolean).join(' ');
    mount(panel, h('section', { class: 'card' }, simpleTable(['Title', 'Scope', 'Sessions', 'Days', 'Period', 'Collector', 'Status', ''], rows.map((s) => [
      h('b', null, s.title), [s.location_code, s.farmer_code, s.animal_code].filter(Boolean).join(' · ') + ` (${s.scope_type})`, t(label(s.sessions)),
      s.days_of_week === '1111111' ? 'Every day' : days(s.days_of_week), `${fmtDate(s.start_date)} – ${fmtDate(s.end_date)}`, s.collector_name || '—',
      badge(s.is_active ? 'active' : 'inactive'),
      can('schedules.manage') ? h('button', { class: 'btn btn-ghost btn-sm', onclick: () => editSchedule(s, lookups, list) }, 'Edit') : null]))));
  }

  show(query.tab || 'calendar');
}

function editSchedule(s, lookups, done) {
  const v = s ? { ...s, is_active: !!s.is_active } : { scope_type: 'location', sessions: 'both', start_date: todayIST(), end_date: addDays(todayIST(), 30), is_active: true };
  const dows = (v.days_of_week || '1111111').split('');
  const dowBox = h('div', { class: 'chips' }, DOW.map((d, i) => {
    const b = h('button', { type: 'button', class: `chip-btn${dows[i] === '1' ? ' on' : ''}`, 'aria-pressed': dows[i] === '1' ? 'true' : 'false' }, t(d));
    b.addEventListener('click', () => { dows[i] = dows[i] === '1' ? '0' : '1'; b.classList.toggle('on'); b.setAttribute('aria-pressed', dows[i] === '1' ? 'true' : 'false'); });
    return b;
  }));
  const f = form([
    { name: 'title', label: 'Title', required: true, full: true, placeholder: 'e.g. L1 daily morning & evening' },
    { name: 'scope_type', label: 'Applies to', type: 'select', required: true, placeholder: false, options: [['location', 'Whole location'], ['farmer', 'One farmer'], ['animal', 'One animal']] },
    { name: 'location_id', label: 'Location', type: 'select', required: true, options: lookups.locations.map((l) => [l.id, `${l.location_code} · ${l.village_name}`]) },
    { name: 'farmer_id', label: 'Farmer', type: 'select', show: (x) => x.scope_type !== 'location', options: (x) => lookups.farmers.filter((fm) => !x.location_id || String(fm.location_id) === String(x.location_id)).map((fm) => [fm.id, `${fm.farmer_code} · ${fm.full_name}`]) },
    { name: 'animal_id', label: 'Animal', type: 'select', show: (x) => x.scope_type === 'animal', options: (x) => lookups.animals.filter((a) => !x.farmer_id || String(a.farmer_id) === String(x.farmer_id)).map((a) => [a.id, `${a.animal_code} · ${a.animal_type}${a.tag_number ? ' · ' + a.tag_number : ''}`]) },
    { name: 'sessions', label: 'Sessions', type: 'select', placeholder: false, options: [['both', 'Morning and evening'], ['morning', 'Morning only'], ['evening', 'Evening only']] },
    { name: 'expected_sample_type', label: 'Expected sample type', type: 'select', options: SAMPLE_TYPES.map(([x, l]) => [x, t(l)]) },
    { name: 'start_date', label: 'Start date', type: 'date', required: true },
    { name: 'end_date', label: 'End date', type: 'date', required: true },
    { name: 'assigned_collector_id', label: 'Collector (default: location collector)', type: 'select', options: lookups.collectors.map((c) => [c.id, `${c.full_name} (${c.user_code})`]) },
    { name: 'is_active', label: 'Active', type: 'checkbox' },
    { name: 'notes', label: 'Notes', type: 'textarea', full: true },
  ], { values: v });
  modal({ title: s ? `Edit schedule · ${s.title}` : 'New collection schedule', wide: true,
    body: h('div', { class: 'stack' }, f.el, h('div', { class: 'field' }, h('label', null, t('Days of week')), dowBox)),
    actions: [{ label: 'Cancel', onClick: (c) => c() }, { label: 'Save', primary: true, onClick: async (c) => {
      if (!f.validate()) return;
      const body = { ...f.values(), days_of_week: dows.join('') };
      if (body.scope_type === 'location') { body.farmer_id = null; body.animal_id = null; }
      if (!body.days_of_week.includes('1')) { toast('Choose at least one day', 'warn'); return; }
      try { s ? await PATCH(`/api/schedules/${s.id}`, body) : await POST('/api/schedules', body); c(); toast('Schedule saved'); done(); } catch (e) { f.setErrors(e.details); showError(e); }
    } }] });
}

// Small UI toolkit: element builder, forms, tables, modals, toasts, badges.
import { t } from './i18n.js';
import { ApiError, NetworkError, download } from './api.js';

// ---------------------------------------------------------------- element builder
export function h(tag, attrs, ...children) {
  const el = document.createElement(tag);
  if (attrs && (typeof attrs !== 'object' || attrs instanceof Node || Array.isArray(attrs))) { children.unshift(attrs); attrs = null; }
  for (const [k, v] of Object.entries(attrs || {})) {
    if (v === undefined || v === null || v === false) continue;
    if (k === 'class') el.className = v;
    else if (k === 'style' && typeof v === 'object') Object.assign(el.style, v);
    else if (k.startsWith('on') && typeof v === 'function') el.addEventListener(k.slice(2).toLowerCase(), v);
    else if (k === 'html') el.innerHTML = v;
    else if (k === 'dataset') Object.assign(el.dataset, v);
    else if (k in el && k !== 'list' && typeof v !== 'string') el[k] = v;
    else el.setAttribute(k, v === true ? '' : v);
  }
  append(el, children);
  return el;
}
function append(el, children) {
  for (const c of children.flat(Infinity)) {
    if (c === null || c === undefined || c === false) continue;
    el.appendChild(c instanceof Node ? c : document.createTextNode(String(c)));
  }
}
export const clear = (el) => { while (el.firstChild) el.removeChild(el.firstChild); return el; };
export const mount = (el, ...children) => { clear(el); append(el, children); return el; };

// ---------------------------------------------------------------- icons
const P = {
  dashboard: 'M3 13h8V3H3v10zm0 8h8v-6H3v6zm10 0h8V11h-8v10zm0-18v6h8V3h-8z',
  plus: 'M12 5v14M5 12h14',
  flask: 'M9 3h6M10 3v6L4.5 19a1.5 1.5 0 0 0 1.3 2h12.4a1.5 1.5 0 0 0 1.3-2L14 9V3',
  list: 'M8 6h13M8 12h13M8 18h13M3 6h.01M3 12h.01M3 18h.01',
  spectrum: 'M2 20h20M4 16l3-7 3 4 3-9 3 8 2-3 2 7',
  lab: 'M6 2v6a6 6 0 1 0 12 0V2M8 2h8M7 14h10',
  calendar: 'M8 2v4M16 2v4M3 9h18M5 5h14a2 2 0 0 1 2 2v12a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2V7a2 2 0 0 1 2-2z',
  user: 'M20 21v-2a4 4 0 0 0-4-4H8a4 4 0 0 0-4 4v2M12 11a4 4 0 1 0 0-8 4 4 0 0 0 0 8z',
  cow: 'M5 8c-1-3 1-5 3-5M19 8c1-3-1-5-3-5M6 8h12v5a6 6 0 0 1-12 0V8zM10 17h4',
  pin: 'M12 21s-7-6.2-7-11a7 7 0 0 1 14 0c0 4.8-7 11-7 11zM12 12a2 2 0 1 0 0-4 2 2 0 0 0 0 4z',
  chart: 'M3 3v18h18M7 15l4-4 3 3 5-6',
  file: 'M14 2H6a2 2 0 0 0-2 2v16a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V8zM14 2v6h6M8 13h8M8 17h5',
  shield: 'M12 22s8-4 8-10V5l-8-3-8 3v7c0 6 8 10 8 10zM9 12l2 2 4-4',
  beaker: 'M4.5 3h15M6 3v5l-3 9a3 3 0 0 0 3 4h12a3 3 0 0 0 3-4l-3-9V3M6 13h12',
  settings: 'M12 15a3 3 0 1 0 0-6 3 3 0 0 0 0 6zM19.4 15a1.7 1.7 0 0 0 .3 1.8l.1.1a2 2 0 1 1-2.8 2.8l-.1-.1a1.7 1.7 0 0 0-1.8-.3 1.7 1.7 0 0 0-1 1.5V21a2 2 0 1 1-4 0v-.1a1.7 1.7 0 0 0-1.1-1.5 1.7 1.7 0 0 0-1.8.3l-.1.1a2 2 0 1 1-2.8-2.8l.1-.1a1.7 1.7 0 0 0 .3-1.8 1.7 1.7 0 0 0-1.5-1H3a2 2 0 1 1 0-4h.1a1.7 1.7 0 0 0 1.5-1.1 1.7 1.7 0 0 0-.3-1.8l-.1-.1a2 2 0 1 1 2.8-2.8l.1.1a1.7 1.7 0 0 0 1.8.3H9a1.7 1.7 0 0 0 1-1.5V3a2 2 0 1 1 4 0v.1a1.7 1.7 0 0 0 1 1.5 1.7 1.7 0 0 0 1.8-.3l.1-.1a2 2 0 1 1 2.8 2.8l-.1.1a1.7 1.7 0 0 0-.3 1.8V9a1.7 1.7 0 0 0 1.5 1H21a2 2 0 1 1 0 4h-.1a1.7 1.7 0 0 0-1.5 1z',
  bell: 'M18 8A6 6 0 0 0 6 8c0 7-3 9-3 9h18s-3-2-3-9M13.7 21a2 2 0 0 1-3.4 0',
  sync: 'M21 12a9 9 0 0 1-15.5 6.2L3 16M3 12a9 9 0 0 1 15.5-6.2L21 8M21 3v5h-5M3 21v-5h5',
  menu: 'M3 6h18M3 12h18M3 18h18',
  x: 'M18 6 6 18M6 6l12 12',
  download: 'M21 15v4a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2v-4M7 10l5 5 5-5M12 15V3',
  upload: 'M21 15v4a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2v-4M17 8l-5-5-5 5M12 3v12',
  check: 'M20 6 9 17l-5-5',
  alert: 'M12 9v4M12 17h.01M10.3 3.9 1.8 18a2 2 0 0 0 1.7 3h17a2 2 0 0 0 1.7-3L13.7 3.9a2 2 0 0 0-3.4 0z',
  info: 'M12 22a10 10 0 1 0 0-20 10 10 0 0 0 0 20zM12 16v-4M12 8h.01',
  bluetooth: 'm7 7 10 10-5 5V2l5 5L7 17',
  camera: 'M23 19a2 2 0 0 1-2 2H3a2 2 0 0 1-2-2V8a2 2 0 0 1 2-2h4l2-3h6l2 3h4a2 2 0 0 1 2 2zM12 17a4 4 0 1 0 0-8 4 4 0 0 0 0 8z',
  route: 'M6 19a2 2 0 1 0 0-4 2 2 0 0 0 0 4zM18 9a2 2 0 1 0 0-4 2 2 0 0 0 0 4zM6 15V9a4 4 0 0 1 4-4h4M18 9v6a4 4 0 0 1-4 4h-4',
};
export function icon(name) {
  const s = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
  s.setAttribute('viewBox', '0 0 24 24'); s.setAttribute('fill', 'none'); s.setAttribute('stroke', 'currentColor');
  s.setAttribute('stroke-width', '2'); s.setAttribute('stroke-linecap', 'round'); s.setAttribute('stroke-linejoin', 'round'); s.setAttribute('aria-hidden', 'true');
  const p = document.createElementNS('http://www.w3.org/2000/svg', 'path'); p.setAttribute('d', P[name] || P.info); s.appendChild(p);
  return s;
}

// ---------------------------------------------------------------- formatting
export const fmtDate = (d) => (d ? new Date(d.length === 10 ? d + 'T00:00:00' : d).toLocaleDateString('en-IN', { day: '2-digit', month: 'short', year: 'numeric' }) : '—');
export const fmtDateTime = (d) => (d ? new Date(d).toLocaleString('en-IN', { day: '2-digit', month: 'short', hour: '2-digit', minute: '2-digit', hour12: true, timeZone: 'Asia/Kolkata' }) : '—');
export const fmtNum = (v, dp) => (v === null || v === undefined || v === '' ? '—' : dp === undefined ? String(v) : Number(v).toFixed(dp));
export const todayIST = () => new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Kolkata' }).format(new Date());
export const nowTimeIST = () => new Intl.DateTimeFormat('en-GB', { timeZone: 'Asia/Kolkata', hour: '2-digit', minute: '2-digit', hour12: false }).format(new Date());
export const addDays = (d, n) => { const x = new Date(d + 'T00:00:00Z'); x.setUTCDate(x.getUTCDate() + n); return x.toISOString().slice(0, 10); };
export const label = (s) => (s ? String(s).replace(/_/g, ' ').replace(/^./, (c) => c.toUpperCase()) : '—');
export const SAMPLE_TYPES = [['individual_cow', 'Individual cow'], ['individual_buffalo', 'Individual buffalo'], ['pooled_cow', 'Pooled cow'], ['pooled_buffalo', 'Pooled buffalo'], ['mixed', 'Mixed milk']];
export const sampleTypeLabel = (v) => t((SAMPLE_TYPES.find((x) => x[0] === v) || [v, label(v)])[1]);
export const SOURCES = [['prompt_analyser', 'Prompt analyser'], ['manual', 'Manual entry'], ['other_instrument', 'Other instrument'], ['b469', 'B469'], ['reference_lab', 'Reference laboratory']];
export const sourceLabel = (v) => t((SOURCES.find((x) => x[0] === v) || [v, label(v)])[1]);

const STATUS_TONE = {
  collected: 'info', tested: 'brand', sent_to_lab: 'warn', lab_received: 'warn', lab_reported: 'brand', verified: 'good', flagged: 'serious', rejected: 'crit',
  pending: 'warn', completed: 'good', missed: 'crit', upcoming: 'plain', failed: 'crit', active: 'good', inactive: 'plain', draft: 'plain', approved: 'info', running: 'brand',
  dispatched: 'warn', received: 'info', reported: 'good', open: 'warn', resolved: 'good', dismissed: 'plain', error: 'crit', warning: 'warn', info: 'info',
  applied: 'good', duplicate: 'plain', conflict_resolved: 'warn', maintenance: 'warn', healthy: 'good', sick: 'crit', under_treatment: 'warn', cancelled: 'plain',
};
export const badge = (status, text) => h('span', { class: `badge ${STATUS_TONE[status] || ''}` }, text ?? t(label(status)));

// ---------------------------------------------------------------- toasts
let toastBox;
export function toast(msg, kind = 'ok', ms = 4200) {
  toastBox ||= document.body.appendChild(h('div', { class: 'toasts', role: 'status', 'aria-live': 'polite' }));
  const el = h('div', { class: `toast ${kind}` }, icon(kind === 'ok' ? 'check' : kind === 'err' ? 'alert' : 'info'), h('div', null, msg));
  toastBox.appendChild(el);
  setTimeout(() => el.remove(), ms);
}
export function showError(e) {
  if (e instanceof NetworkError) return toast(e.message, 'warn');
  const details = e instanceof ApiError && e.details && typeof e.details === 'object'
    ? Object.entries(e.details).filter(([k, v]) => k !== 'code' && typeof v === 'string').map(([k, v]) => `${label(k)}: ${v}`).slice(0, 4).join(' · ')
    : '';
  toast(details ? `${e.message} — ${details}` : e.message || 'Something went wrong', 'err', 7000);
}

// ---------------------------------------------------------------- modal
export function modal({ title, body, actions = [], wide = false, onClose }) {
  const close = () => { back.remove(); document.removeEventListener('keydown', esc); onClose?.(); };
  const esc = (e) => { if (e.key === 'Escape') close(); };
  const foot = actions.length ? h('div', { class: 'modal-foot' }, actions.map((a) => (a instanceof Node ? a : h('button', { class: `btn ${a.primary ? 'btn-primary' : a.danger ? 'btn-danger' : 'btn-ghost'}`, onclick: () => a.onClick(close) }, a.label)))) : null;
  const m = h('div', { class: `modal${wide ? ' wide' : ''}`, role: 'dialog', 'aria-modal': 'true', 'aria-label': title },
    h('div', { class: 'modal-head' }, h('h2', null, title), h('button', { class: 'icon-btn', 'aria-label': 'Close', onclick: close }, icon('x'))),
    h('div', { class: 'modal-body' }, body), foot);
  const back = h('div', { class: 'modal-back', onmousedown: (e) => { if (e.target === back) close(); } }, m);
  document.body.appendChild(back);
  document.addEventListener('keydown', esc);
  setTimeout(() => m.querySelector('input,select,textarea')?.focus(), 30);
  return { close, el: m };
}
export function confirmDialog(title, message, { okLabel = 'Confirm', danger = false, reason = false } = {}) {
  return new Promise((resolve) => {
    const input = reason ? h('textarea', { class: 'input', placeholder: typeof reason === 'string' ? reason : 'Reason', rows: 3 }) : null;
    let done = false;
    const m = modal({
      title, body: h('div', { class: 'stack' }, h('p', { style: { margin: 0 } }, message), input),
      actions: [
        { label: t('Cancel'), onClick: (c) => c() },
        { label: okLabel, primary: !danger, danger, onClick: (c) => {
          if (reason && !input.value.trim()) { input.focus(); input.style.borderColor = 'var(--crit)'; return; }
          done = true; c(); resolve(reason ? input.value.trim() : true);
        } },
      ],
      onClose: () => { if (!done) resolve(false); },
    });
    return m;
  });
}

// ---------------------------------------------------------------- forms
/**
 * fields: [{ name, label, type, options, required, unit, help, full, min, max, step, placeholder, value, show(values), attrs }]
 * options: array of [value, label] or { value, label } or a function(values) returning them.
 */
export function form(fields, { values = {}, columns = 2, onChange } = {}) {
  const el = h('div', { class: `form${columns === 1 ? ' one' : columns === 3 ? ' three' : ''}` });
  const refs = {};
  const state = { ...values };
  const render = () => {
    clear(el);
    for (const f of fields) {
      if (f.show && !f.show(state)) continue;
      const id = `f_${f.name}_${Math.random().toString(36).slice(2, 7)}`;
      let input;
      const common = { id, name: f.name, class: 'input', required: f.required, disabled: f.disabled, placeholder: f.placeholder, ...(f.attrs || {}) };
      const onInput = (e) => {
        const v = f.type === 'checkbox' ? e.target.checked : f.type === 'file' ? e.target.files : e.target.value;
        state[f.name] = v;
        wrap.classList.remove('invalid'); errEl.textContent = '';
        onChange?.(f.name, v, state);
        if ((f.type === 'select' || f.type === 'checkbox' || f.rerender) && e.type === 'change' && fields.some((x) => x.show || typeof x.options === 'function')) rerender(f.name);
      };
      if (f.type === 'select') {
        const opts = typeof f.options === 'function' ? f.options(state) : f.options || [];
        input = h('select', { ...common, onchange: onInput },
          f.placeholder !== false ? h('option', { value: '' }, f.placeholder || '—') : null,
          opts.map((o) => { const [v, l] = Array.isArray(o) ? o : [o.value, o.label]; return h('option', { value: v, selected: String(state[f.name] ?? '') === String(v) }, l); }));
      } else if (f.type === 'textarea') {
        input = h('textarea', { ...common, rows: f.rows || 3, oninput: onInput }); input.value = state[f.name] ?? '';
      } else if (f.type === 'checkbox') {
        input = h('input', { type: 'checkbox', id, name: f.name, checked: !!state[f.name], onchange: onInput });
      } else if (f.type === 'file') {
        input = h('input', { ...common, type: 'file', multiple: f.multiple, accept: f.accept, onchange: onInput });
      } else {
        const type = f.type === 'decimal' ? 'text' : f.type || 'text';
        input = h('input', { ...common, type, min: f.min, max: f.max, step: f.step ?? (f.type === 'number' ? 'any' : undefined), inputmode: f.type === 'decimal' || f.type === 'number' ? 'decimal' : f.inputmode, autocomplete: f.autocomplete || 'off', oninput: onInput, onchange: onInput });
        input.value = state[f.name] ?? '';
      }
      refs[f.name] = input;
      const errEl = h('span', { class: 'err' });
      const control = f.unit ? h('div', { class: 'input-unit' }, input, h('span', { class: 'unit' }, f.unit)) : input;
      const wrap = f.type === 'checkbox'
        ? h('div', { class: `field${f.full ? ' full' : ''}` }, h('label', { class: 'check', for: id }, input, h('span', null, t(f.label))), errEl)
        : h('div', { class: `field${f.full ? ' full' : ''}`, dataset: { name: f.name } },
          h('label', { for: id }, t(f.label), f.required ? h('span', { class: 'req' }, '*') : null),
          control, f.help ? h('span', { class: 'help' }, f.help) : null, errEl);
      el.appendChild(wrap);
    }
  };
  const rerender = (focusName) => {
    render();
    if (focusName && refs[focusName]) refs[focusName].focus();
  };
  render();
  return {
    el,
    values() {
      const out = {};
      for (const f of fields) {
        if (f.show && !f.show(state)) continue;
        let v = state[f.name];
        if (f.type === 'number' || f.type === 'decimal') v = v === '' || v === undefined || v === null ? null : Number(v);
        if (typeof v === 'string') v = v.trim();
        if (v === '') v = null;
        out[f.name] = v;
      }
      return out;
    },
    set(name, v) { state[name] = v; rerender(); },
    state,
    setErrors(details) {
      for (const [k, msg] of Object.entries(details || {})) {
        const w = el.querySelector(`.field[data-name="${CSS.escape(k)}"]`);
        if (w && typeof msg === 'string') { w.classList.add('invalid'); w.querySelector('.err').textContent = msg; }
      }
    },
    validate() {
      let ok = true;
      for (const f of fields) {
        if (!f.required || (f.show && !f.show(state))) continue;
        const v = state[f.name];
        if (v === undefined || v === null || v === '' || (f.type === 'file' && !v?.length)) {
          ok = false;
          const w = el.querySelector(`.field[data-name="${CSS.escape(f.name)}"]`);
          if (w) { w.classList.add('invalid'); w.querySelector('.err').textContent = 'Required'; }
        }
      }
      return ok;
    },
  };
}

/** Run an async action from a button: disables it, reports errors, prevents double submits. */
export async function busy(btn, fn) {
  if (btn.disabled) return undefined;
  const old = btn.textContent;
  btn.disabled = true;
  btn.dataset.busy = '1';
  try { return await fn(); } catch (e) { showError(e); return undefined; } finally { btn.disabled = false; delete btn.dataset.busy; if (btn.textContent !== old && !btn.childElementCount) btn.textContent = old; }
}

// ---------------------------------------------------------------- data table
/**
 * columns: [{ key, label, render(row), sort, cls }]
 * fetch(params) -> { rows, total }
 */
export function dataTable({ columns, fetch, onRowClick, pageSize = 25, exportFn, emptyText, initialSort }) {
  const state = { page: 1, sort: initialSort?.sort, dir: initialSort?.dir || 'desc', params: {} };
  const tbody = h('tbody');
  const thead = h('thead');
  const foot = h('div', { class: 'tbl-foot' });
  const wrap = h('div', null, h('div', { class: 'table-wrap' }, h('table', { class: 'tbl' }, thead, tbody)), foot);
  const renderHead = () => mount(thead, h('tr', null, columns.map((c) => h('th', {
    class: `${c.sort ? 'sortable' : ''} ${c.cls || ''}`,
    onclick: c.sort ? () => { state.dir = state.sort === c.sort && state.dir === 'desc' ? 'asc' : 'desc'; state.sort = c.sort; load(); } : null,
  }, t(c.label), c.sort && state.sort === c.sort ? (state.dir === 'asc' ? ' ↑' : ' ↓') : ''))));
  async function load() {
    renderHead();
    mount(tbody, h('tr', null, h('td', { colspan: columns.length, class: 'loading' }, t('Loading…'))));
    try {
      const res = await fetch({ ...state.params, page: state.page, page_size: pageSize, sort: state.sort, dir: state.dir });
      const rows = Array.isArray(res) ? res : res.rows;
      const total = Array.isArray(res) ? res.length : res.total;
      if (!rows.length) mount(tbody, h('tr', null, h('td', { colspan: columns.length }, h('div', { class: 'empty' }, h('b', null, t('No records found')), emptyText || ''))));
      else mount(tbody, rows.map((r) => h('tr', { class: onRowClick ? 'clickable' : '', onclick: onRowClick ? (e) => { if (!e.target.closest('button,a,input')) onRowClick(r); } : null },
        columns.map((c) => h('td', { class: c.cls || '' }, c.render ? c.render(r) : fmtNum(r[c.key]))))));
      const pages = Math.max(1, Math.ceil(total / pageSize));
      mount(foot,
        h('span', null, `${total.toLocaleString('en-IN')} record${total === 1 ? '' : 's'}`),
        exportFn ? h('span', { class: 'row' }, ['csv', 'xlsx', 'pdf'].map((f) => h('button', { class: 'btn btn-ghost btn-sm', onclick: (e) => busy(e.currentTarget, () => exportFn(f, state.params)) }, icon('download'), f.toUpperCase()))) : null,
        pages > 1 ? h('span', { class: 'row' },
          h('button', { class: 'btn btn-ghost btn-sm', disabled: state.page <= 1, onclick: () => { state.page--; load(); } }, '‹'),
          `${state.page} / ${pages}`,
          h('button', { class: 'btn btn-ghost btn-sm', disabled: state.page >= pages, onclick: () => { state.page++; load(); } }, '›')) : null);
    } catch (e) {
      mount(tbody, h('tr', null, h('td', { colspan: columns.length }, h('div', { class: 'empty' }, h('b', null, 'Could not load'), e.message))));
    }
  }
  return { el: wrap, load, setParams(p) { state.params = p; state.page = 1; return load(); }, state };
}

/** Filter bar bound to a table. fields use the same spec as form(). */
export function filterBar(fields, onApply, initial = {}) {
  const state = { ...initial };
  const el = h('div', { class: 'filters' });
  let timer;
  for (const f of fields) {
    let input;
    const fire = () => { clearTimeout(timer); timer = setTimeout(() => onApply({ ...state }), f.type === 'search' ? 300 : 0); };
    if (f.type === 'select') {
      const opts = typeof f.options === 'function' ? f.options() : f.options;
      input = h('select', { class: 'input', onchange: (e) => { state[f.name] = e.target.value; fire(); } },
        h('option', { value: '' }, f.all || 'All'), opts.map((o) => { const [v, l] = Array.isArray(o) ? o : [o.value, o.label]; return h('option', { value: v, selected: String(state[f.name] ?? '') === String(v) }, l); }));
    } else {
      input = h('input', { class: 'input', type: f.type === 'search' ? 'search' : f.type, placeholder: f.placeholder, value: state[f.name] ?? '', oninput: (e) => { state[f.name] = e.target.value; if (f.type === 'search') fire(); }, onchange: (e) => { state[f.name] = e.target.value; fire(); } });
    }
    el.appendChild(h('div', { class: `field${f.grow ? ' grow' : ''}` }, h('label', null, t(f.label)), input));
  }
  return { el, state };
}

export function tabs(items, onSelect, initial) {
  const el = h('div', { class: 'tabs', role: 'tablist' });
  let cur = initial || items[0]?.key;
  const render = () => mount(el, items.map((it) => h('button', { class: it.key === cur ? 'on' : '', role: 'tab', 'aria-selected': it.key === cur ? 'true' : 'false', onclick: () => { cur = it.key; render(); onSelect(cur); } }, t(it.label), it.count ? h('span', { class: 'badge plain' }, it.count) : null)));
  render();
  return { el, select(k) { cur = k; render(); onSelect(k); } };
}

export function segmented(options, value, onChange, { big = false } = {}) {
  const el = h('div', { class: `seg${big ? ' big' : ''}`, role: 'radiogroup' });
  let cur = value;
  const render = () => mount(el, options.map(([v, l]) => h('button', { type: 'button', class: v === cur ? 'on' : '', role: 'radio', 'aria-checked': v === cur ? 'true' : 'false', onclick: () => { cur = v; render(); onChange(v); } }, t(l))));
  render();
  return { el, get value() { return cur; }, set(v) { cur = v; render(); } };
}

export function callout(text, kind = '') {
  return h('div', { class: `callout ${kind}` }, icon(kind === 'warn' || kind === 'crit' ? 'alert' : kind === 'good' ? 'check' : 'info'), h('div', null, text));
}

export function card(title, sub, ...body) {
  return h('section', { class: 'card' }, title ? h('div', { class: 'card-head' }, h('div', null, h('h2', null, title), sub ? h('p', null, sub) : null)) : null, ...body);
}
export function cardWith(head, actions, ...body) {
  return h('section', { class: 'card' }, h('div', { class: 'card-head' }, head, h('div', { class: 'row' }, actions)), ...body);
}
export const pageHead = (title, sub, ...actions) => h('div', { class: 'page-head' }, h('div', null, h('h1', null, title), sub ? h('p', null, sub) : null), h('div', { class: 'row' }, actions));

/** Export helper: GET url with format param. */
export const exporter = (url, extra = {}) => (format, params = {}) => download(url, { ...params, ...extra, format, page: undefined, page_size: undefined }).then((n) => toast(`Downloaded ${n}`));

/** Import dialog with template download, dry-run preview and commit. */
export function importDialog({ title, url, templateUrl, accept = '.csv,.xlsx,.json', extraFields, onDone, note }) {
  const file = h('input', { type: 'file', class: 'input', accept });
  const out = h('div', { class: 'stack' });
  const extras = extraFields ? form(extraFields, { columns: 1 }) : null;
  const send = async (commit, skipInvalid) => {
    if (!file.files[0]) { toast('Choose a file first', 'warn'); return null; }
    const fd = new FormData();
    fd.append('file', file.files[0]);
    fd.append('commit', String(commit));
    fd.append('skip_invalid', String(!!skipInvalid));
    if (extras) for (const [k, v] of Object.entries(extras.values())) if (v !== null) fd.append(k, String(v));
    const { UPLOAD } = await import('./api.js');
    return UPLOAD(url, fd);
  };
  const show = (r) => {
    mount(out,
      r.committed ? callout(`Imported ${typeof r.created === 'number' ? r.created : r.created.length} record(s).${r.errors.length ? ` ${r.errors.length} row(s) skipped.` : ''}`, 'good')
        : callout(`${r.valid} of ${r.total} row(s) are valid.${r.errors.length ? ' Fix the rows below, or import only the valid rows.' : ' Nothing has been saved yet.'}`, r.errors.length ? 'warn' : ''),
      r.errors.length ? h('div', { class: 'table-wrap', style: { maxHeight: '240px' } }, h('table', { class: 'tbl' }, h('thead', null, h('tr', null, h('th', null, 'Row'), h('th', null, 'Problem'))),
        h('tbody', null, r.errors.slice(0, 200).map((e) => h('tr', null, h('td', null, e.row), h('td', null, e.error)))))) : null);
  };
  modal({
    title, wide: true,
    body: h('div', { class: 'stack' },
      note ? callout(note) : null,
      h('div', { class: 'row' }, h('span', { class: 'small muted' }, 'Template:'),
        h('button', { class: 'btn btn-ghost btn-sm', onclick: (e) => busy(e.currentTarget, () => download(templateUrl, { format: 'csv' })) }, icon('download'), 'CSV'),
        h('button', { class: 'btn btn-ghost btn-sm', onclick: (e) => busy(e.currentTarget, () => download(templateUrl, { format: 'xlsx' })) }, icon('download'), 'Excel')),
      h('div', { class: 'field' }, h('label', null, 'File (CSV, Excel .xlsx or JSON)'), file),
      extras?.el, out),
    actions: [
      h('button', { class: 'btn btn-ghost', onclick: (e) => busy(e.currentTarget, async () => { const r = await send(false); if (r) show(r); }) }, 'Check file'),
      h('button', { class: 'btn btn-ghost', onclick: (e) => busy(e.currentTarget, async () => { const r = await send(true, true); if (r) { show(r); onDone?.(); } }) }, 'Import valid rows only'),
      h('button', { class: 'btn btn-primary', onclick: (e) => busy(e.currentTarget, async () => { const r = await send(true, false); if (r) { show(r); if (r.committed) onDone?.(); } }) }, icon('upload'), 'Import all'),
    ],
  });
}

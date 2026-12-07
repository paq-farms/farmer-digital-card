// Application shell: session, role-based navigation, routing, header (network/sync/notifications).
import { GET, POST, setUnauthorizedHandler, ApiError } from './api.js';
import { h, mount, icon, toast, showError, busy, modal, form, badge } from './ui.js';
import { t, setLang, getLang } from './i18n.js';
import { startAutoSync, onSyncChange, outboxAll, setSyncUser, refreshLookups, kvGet, kvSet } from './offline.js';

export const session = { user: null, env: 'production' };
export const can = (perm) => !!session.user?.permissions.includes(perm);

// ---------------------------------------------------------------- navigation (by permission)
const NAV = [
  { group: 'Field work' },
  { path: 'dashboard', label: 'Dashboard', icon: 'dashboard', perm: 'dashboard.read' },
  { path: 'collect', label: 'New Sample', icon: 'plus', perm: 'samples.create' },
  { path: 'samples', label: 'Samples', icon: 'list', perm: 'samples.read' },
  { path: 'testing', label: 'Milk Testing', icon: 'flask', perm: 'samples.read' },
  { path: 'b469', label: 'B469 Scanning', icon: 'spectrum', perm: 'b469.read' },
  { path: 'lab', label: 'Laboratory', icon: 'lab', perm: 'labs.read' },
  { path: 'schedule', label: 'Collection Schedule', icon: 'calendar', perm: 'schedules.read' },
  { group: 'Registry' },
  { path: 'farmers', label: 'Farmers', icon: 'user', perm: 'master.read', hideFor: ['LAB_OPERATOR'] },
  { path: 'animals', label: 'Animals / Cows', icon: 'cow', perm: 'master.read', hideFor: ['LAB_OPERATOR'] },
  { path: 'locations', label: 'Locations / DCS', icon: 'pin', perm: 'master.read', hideFor: ['LAB_OPERATOR'] },
  { group: 'Analysis' },
  { path: 'analytics', label: 'Analytics', icon: 'chart', perm: 'analytics.read' },
  { path: 'reports', label: 'Reports & Export', icon: 'file', perm: 'reports.read' },
  { path: 'quality', label: 'Data Quality', icon: 'shield', perm: 'qc.read' },
  { path: 'studies', label: 'Experiments', icon: 'beaker', perm: 'studies.read' },
  { group: 'Administration' },
  { path: 'admin', label: 'Settings & Users', icon: 'settings', perm: ['users.manage_team', 'settings.manage', 'audit.read', 'parameters.manage', 'instruments.manage', 'labs.manage', 'backup.run'] },
  { path: 'sync', label: 'Offline sync', icon: 'sync', perm: null },
];

const VIEWS = {
  dashboard: () => import('./views/dashboard.js'),
  collect: () => import('./views/collect.js'),
  samples: () => import('./views/samples.js'),
  testing: () => import('./views/testing.js'),
  b469: () => import('./views/b469.js'),
  lab: () => import('./views/lab.js'),
  schedule: () => import('./views/schedule.js'),
  farmers: () => import('./views/registry.js'),
  animals: () => import('./views/registry.js'),
  locations: () => import('./views/registry.js'),
  analytics: () => import('./views/analytics.js'),
  reports: () => import('./views/reports.js'),
  quality: () => import('./views/quality.js'),
  studies: () => import('./views/studies.js'),
  admin: () => import('./views/admin.js'),
  sync: () => import('./views/sync.js'),
  account: () => import('./views/account.js'),
};

const root = document.getElementById('app');
let contentEl; let titleEl; let netEl; let bellDot; let navEl; let bottomEl;

// ---------------------------------------------------------------- branding
export function logos() {
  const banas = h('img', { class: 'logo-img logo-banas', src: '/img/banas-dairy-logo.png', alt: 'Banas Dairy' });
  const banasText = h('span', { class: 'logo-text hidden' }, 'Banas Dairy');
  banas.addEventListener('error', () => { banas.remove(); banasText.classList.remove('hidden'); });
  return h('div', { class: 'logos' }, banas, banasText, h('span', { class: 'logo-sep' }, '×'),
    h('img', { class: 'logo-img', src: '/img/sapl-logo.png', alt: 'Sah Astitva Private Limited (SAPL)' }));
}
const demoBanner = () => (session.env !== 'production' ? h('div', { class: 'demo-banner' }, `${session.env.toUpperCase()} ENVIRONMENT — demonstration data only, not project data`) : null);

// ---------------------------------------------------------------- login
function renderLogin(message) {
  const f = form([
    { name: 'username', label: 'Username', required: true, autocomplete: 'username' },
    { name: 'password', label: 'Password', type: 'password', required: true, autocomplete: 'current-password' },
  ], { columns: 1 });
  const btn = h('button', { class: 'btn btn-primary btn-lg btn-block', type: 'submit' }, t('Sign in'));
  const err = h('div');
  const submit = (e) => {
    e.preventDefault();
    if (!f.validate()) return;
    busy(btn, async () => {
      try {
        const res = await POST('/api/auth/login', f.values());
        session.user = res.user; session.env = res.environment;
        if (res.user.language) setLang(res.user.language);
        start();
      } catch (ex) {
        mount(err, h('div', { class: 'callout crit' }, icon('alert'), ex.message));
      }
    });
  };
  mount(root, h('div', { class: 'login-wrap' },
    h('form', { class: 'card login', onsubmit: submit },
      logos(),
      h('h1', null, 'Milk Data Collection & Monitoring Platform'),
      h('p', { class: 'sub' }, 'Banas Dairy Milk Quality Analysis Project'),
      message ? h('div', { class: 'callout warn', style: { marginBottom: '12px' } }, icon('info'), message) : null,
      err, f.el, h('div', { style: { height: '16px' } }), btn,
      h('div', { class: 'row', style: { justifyContent: 'center', marginTop: '14px' } },
        h('button', { type: 'button', class: 'link-btn', onclick: () => { setLang(getLang() === 'en' ? 'gu' : 'en'); renderLogin(message); } }, getLang() === 'en' ? 'ગુજરાતી' : 'English')))));
}

// ---------------------------------------------------------------- shell
function navItems() {
  return NAV.filter((n) => n.group || ((!n.perm || [].concat(n.perm).some(can)) && !(n.hideFor || []).includes(session.user.role)))
    .filter((n, i, arr) => !n.group || (arr[i + 1] && !arr[i + 1].group));
}

function renderShell() {
  const u = session.user;
  navEl = h('nav', { class: 'nav', 'aria-label': 'Main' });
  const renderNav = () => mount(navEl, navItems().map((n) => (n.group ? h('div', { class: 'nav-group' }, t(n.group))
    : h('a', { href: `#/${n.path}`, dataset: { path: n.path }, onclick: () => document.body.classList.remove('nav-open') }, icon(n.icon), h('span', null, t(n.label))))));
  renderNav();
  titleEl = h('div', { class: 'title' });
  netEl = h('a', { class: 'net', href: '#/sync' }, t('Online'));
  bellDot = h('span', { class: 'dot hidden' });
  const bell = h('button', { class: 'icon-btn', 'aria-label': t('Notifications'), onclick: toggleNotifications }, icon('bell'), bellDot);
  const userChip = h('button', { class: 'user-chip', onclick: () => { location.hash = '#/account'; } },
    h('span', { class: 'avatar' }, u.full_name.split(/\s+/).map((x) => x[0]).slice(0, 2).join('').toUpperCase()),
    h('span', { class: 'who' }, h('b', null, u.full_name), h('span', null, u.role_name)));
  contentEl = h('main', { class: 'content', id: 'content', tabindex: '-1' });

  const bottomItems = [
    can('samples.create') ? ['collect', 'Collect', 'plus'] : ['dashboard', 'Dashboard', 'dashboard'],
    ['samples', 'Samples', 'list'],
    can('samples.create') ? ['testing', 'Milk Testing', 'flask'] : ['reports', 'Reports & Export', 'file'],
    ['sync', 'Offline sync', 'sync'],
  ].filter(([p]) => p === 'sync' || navItems().some((n) => n.path === p));
  bottomEl = h('nav', { class: 'bottom-nav', 'aria-label': 'Quick' }, bottomItems.map(([p, l, i]) => h('a', { href: `#/${p}`, dataset: { path: p } }, icon(i), t(l))),
    h('a', { href: '#', onclick: (e) => { e.preventDefault(); document.body.classList.add('nav-open'); } }, icon('menu'), t('More')));

  mount(root, demoBanner(), h('div', { class: 'shell' },
    h('aside', { class: 'sidebar' },
      h('div', { class: 'brandbar' }, logos(), h('div', { class: 'app-name' }, 'Milk Data Collection & Monitoring Platform'), h('div', { class: 'app-sub' }, 'Banas Dairy Milk Quality Analysis Project')),
      navEl,
      h('div', { class: 'sidebar-foot' },
        h('div', { class: 'row' },
          h('button', { class: 'btn btn-ghost btn-sm', onclick: switchLang }, getLang() === 'en' ? 'ગુજરાતી' : 'English'),
          h('button', { class: 'btn btn-ghost btn-sm', onclick: logout }, t('Sign out'))),
        h('div', { class: 'tiny muted', style: { marginTop: '8px' } }, `${u.user_code} · ${u.username}`))),
    h('div', { class: 'main' },
      h('header', { class: 'topbar' },
        h('button', { class: 'icon-btn menu-btn', 'aria-label': 'Menu', onclick: () => document.body.classList.toggle('nav-open') }, icon('menu')),
        titleEl, netEl, bell, userChip),
      contentEl)),
  bottomEl);
  document.body.addEventListener('click', (e) => { if (document.body.classList.contains('nav-open') && !e.target.closest('.sidebar') && !e.target.closest('.bottom-nav')) document.body.classList.remove('nav-open'); });
}

async function switchLang() {
  const l = getLang() === 'en' ? 'gu' : 'en';
  setLang(l);
  POST('/api/auth/language', { language: l }).catch(() => {});
  session.user.language = l;
  renderShell();
  route();
}

async function logout() {
  const pending = await outboxAll();
  if (pending.length && !window.confirm(`${pending.length} record(s) are waiting to sync and will stay on this device until you sign in again. Sign out?`)) return;
  try { await POST('/api/auth/logout'); } catch { /* ignore */ }
  session.user = null;
  renderLogin();
}

// ---------------------------------------------------------------- network + sync indicator
async function updateNet() {
  if (!netEl) return;
  const pending = (await outboxAll()).length;
  const online = navigator.onLine;
  netEl.className = `net${!online ? ' offline' : pending ? ' pending' : ''}`;
  netEl.textContent = !online ? `${t('Offline')}${pending ? ` · ${pending}` : ''}` : pending ? `${t('Pending sync')} · ${pending}` : t('Online');
}
window.addEventListener('online', updateNet);
window.addEventListener('offline', updateNet);
onSyncChange(updateNet);

// ---------------------------------------------------------------- notifications
let notifPanel = null;
export async function refreshNotifications() {
  try {
    const r = await GET('/api/notifications');
    bellDot.textContent = r.unread > 99 ? '99+' : r.unread;
    bellDot.classList.toggle('hidden', !r.unread);
    return r;
  } catch { return null; }
}
async function toggleNotifications() {
  if (notifPanel) { notifPanel.remove(); notifPanel = null; return; }
  notifPanel = h('div', { class: 'notif-panel' }, h('div', { class: 'loading' }, t('Loading…')));
  document.body.appendChild(notifPanel);
  const close = (e) => { if (notifPanel && !notifPanel.contains(e.target) && !e.target.closest('.icon-btn')) { notifPanel.remove(); notifPanel = null; document.removeEventListener('click', close); } };
  setTimeout(() => document.addEventListener('click', close), 0);
  const r = await refreshNotifications();
  if (!notifPanel) return;
  mount(notifPanel,
    h('div', { class: 'card-head', style: { padding: '12px 14px', margin: 0, borderBottom: '1px solid var(--line-2)' } }, h('h3', null, t('Notifications')),
      h('button', { class: 'link-btn small', onclick: async () => { await POST('/api/notifications/read-all'); notifPanel?.remove(); notifPanel = null; refreshNotifications(); } }, t('Mark all read'))),
    !r?.rows.length ? h('div', { class: 'empty' }, t('No notifications'))
      : r.rows.map((n) => h('a', { class: `notif${n.read_at ? '' : ' unread'}`, href: n.link || '#/dashboard', onclick: () => { POST(`/api/notifications/${n.id}/read`).then(refreshNotifications); notifPanel?.remove(); notifPanel = null; } },
        h('span', { class: `sev ${n.severity}` }), h('div', null, h('b', null, n.title), h('p', null, n.message), h('span', { class: 'tiny muted' }, new Date(n.created_at).toLocaleString('en-IN'))))));
}

// ---------------------------------------------------------------- router
export function navigate(path) { location.hash = `#/${path}`; }
export function parseHash() {
  const raw = location.hash.replace(/^#\/?/, '');
  const [pathPart, query = ''] = raw.split('?');
  const parts = pathPart.split('/').filter(Boolean);
  return { view: parts[0] || '', parts, query: Object.fromEntries(new URLSearchParams(query)) };
}
export const setTitle = (s) => { if (titleEl) titleEl.textContent = s; document.title = `${s} · Milk Data Platform`; };

let routeToken = 0;
async function route() {
  if (!session.user) return;
  let { view, parts, query } = parseHash();
  if (!view) { view = can('dashboard.read') ? (session.user.role === 'COLLECTOR' ? 'collect' : 'dashboard') : 'samples'; history.replaceState(null, '', `#/${view}`); }
  if (session.user.must_change_password && view !== 'account') { view = 'account'; history.replaceState(null, '', '#/account'); }
  const loader = VIEWS[view];
  navEl.querySelectorAll('a').forEach((a) => a.classList.toggle('active', a.dataset.path === view));
  bottomEl.querySelectorAll('a').forEach((a) => a.classList.toggle('active', a.dataset.path === view));
  const token = ++routeToken;
  if (!loader) { mount(contentEl, h('div', { class: 'empty' }, h('b', null, 'Page not found'))); return; }
  mount(contentEl, h('div', { class: 'loading' }, t('Loading…')));
  try {
    const mod = await loader();
    if (token !== routeToken) return;
    await mod.render(contentEl, { view, parts, query });
    contentEl.focus({ preventScroll: true });
  } catch (e) {
    if (token !== routeToken) return;
    if (e instanceof ApiError && e.status === 403) mount(contentEl, h('div', { class: 'card empty' }, h('b', null, 'Not available for your role'), e.message));
    else { console.error(e); mount(contentEl, h('div', { class: 'card empty' }, h('b', null, 'This page could not be loaded'), e.message)); }
  }
}
window.addEventListener('hashchange', route);

// ---------------------------------------------------------------- boot
async function start() {
  setSyncUser(session.user.user_code);
  await kvSet('last_user', { user: session.user, env: session.env });
  renderShell();
  updateNet();
  route();
  refreshNotifications();
  setInterval(refreshNotifications, 120000);
  refreshLookups().catch(() => {});
  startAutoSync();
}

setUnauthorizedHandler(() => {
  if (session.user) { session.user = null; renderLogin('Your session has ended. Please sign in again — records saved offline are kept on this device.'); }
});

(async function boot() {
  if ('serviceWorker' in navigator) navigator.serviceWorker.register('/sw.js').catch(() => {});
  try {
    const me = await GET('/api/auth/me');
    session.user = me.user; session.env = me.environment;
    if (me.user.language) setLang(me.user.language);
    start();
  } catch (e) {
    // offline with a cached identity: allow field collection to continue locally
    const last = await kvGet('last_user').catch(() => null);
    if (!(e instanceof ApiError) && last) {
      session.user = last.user; session.env = last.env;
      toast('Working offline — records will be saved on this device and synchronised later.', 'warn', 8000);
      start();
    } else renderLogin();
  }
})();

export { badge };

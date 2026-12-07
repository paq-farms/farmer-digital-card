// Offline store (IndexedDB): an outbox of records awaiting synchronisation and a cache of
// reference data (locations, farmers, animals, parameters...) so the collection form works
// without a connection. Records are only removed from the outbox after the server confirms them.
import { POST, GET, NetworkError } from './api.js';

const DB_NAME = 'mdp-offline';
let dbp;
function db() {
  dbp ||= new Promise((resolve, reject) => {
    const req = indexedDB.open(DB_NAME, 1);
    req.onupgradeneeded = () => {
      const d = req.result;
      d.createObjectStore('outbox', { keyPath: 'client_uuid' });
      d.createObjectStore('kv');
    };
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error);
  });
  return dbp;
}
async function store(name, mode = 'readonly') { return (await db()).transaction(name, mode).objectStore(name); }
const wrap = (req) => new Promise((res, rej) => { req.onsuccess = () => res(req.result); req.onerror = () => rej(req.error); });

export async function kvGet(key) { return wrap((await store('kv')).get(key)); }
export async function kvSet(key, val) { return wrap((await store('kv', 'readwrite')).put(val, key)); }

export async function outboxAll() { return wrap((await store('outbox')).getAll()); }
async function outboxPut(item) { return wrap((await store('outbox', 'readwrite')).put(item)); }
async function outboxDel(id) { return wrap((await store('outbox', 'readwrite')).delete(id)); }
/** Remove one unsynchronised record from this device (the UI asks first and offers a copy). */
export async function outboxRemove(id) { await outboxDel(id); emit(); }

export const uuid = () => (crypto.randomUUID ? crypto.randomUUID() : 'xxxxxxxx-xxxx-4xxx-yxxx-xxxxxxxxxxxx'.replace(/[xy]/g, (c) => {
  const r = (Math.random() * 16) | 0; return (c === 'x' ? r : (r & 0x3) | 0x8).toString(16);
}));

const listeners = new Set();
export const onSyncChange = (fn) => { listeners.add(fn); return () => listeners.delete(fn); };
async function emit() { const items = await outboxAll(); listeners.forEach((fn) => fn(items)); }

export async function enqueue(type, payload, client_uuid = uuid()) {
  const item = { client_uuid, type, payload, created_at: new Date().toISOString(), status: 'pending', attempts: 0, last_error: null, user: currentUserCode };
  await outboxPut(item);
  emit();
  return item;
}

let currentUserCode = null;
export const setSyncUser = (code) => { currentUserCode = code; };

/** Device-generated sample ID, same shape as server IDs but with a random suffix. */
export function offlineSampleCode(date, session, userCode) {
  const alphabet = '23456789ABCDEFGHJKLMNPQRSTUVWXYZ';
  const rnd = Array.from(crypto.getRandomValues(new Uint8Array(3))).map((b) => alphabet[b % alphabet.length]).join('');
  return `S${date.slice(2).replace(/-/g, '')}${session === 'evening' ? 'E' : 'M'}-${userCode}-${rnd}`;
}

let syncing = false;
export async function syncNow() {
  if (syncing) return { skipped: true };
  const items = (await outboxAll()).filter((i) => !currentUserCode || !i.user || i.user === currentUserCode);
  if (!items.length) return { synced: 0 };
  syncing = true;
  try {
    let synced = 0; let failed = 0;
    for (let i = 0; i < items.length; i += 200) {
      const chunk = items.slice(i, i + 200);
      const res = await POST('/api/sync', { device_label: deviceLabel(), items: chunk.map(({ client_uuid, type, payload, created_at }) => ({ client_uuid, type, payload, created_at })) });
      for (const r of res.results) {
        const it = chunk.find((x) => x.client_uuid === r.client_uuid);
        if (!it) continue;
        if (r.status === 'error') {
          failed++;
          await outboxPut({ ...it, status: 'error', attempts: it.attempts + 1, last_error: r.message, last_attempt: new Date().toISOString() });
        } else {
          synced++;
          await outboxDel(it.client_uuid);
          const hist = (await kvGet('sync_history')) || [];
          hist.unshift({ client_uuid: it.client_uuid, type: it.type, status: r.status, sample_code: r.sample_code, message: r.message, at: new Date().toISOString() });
          await kvSet('sync_history', hist.slice(0, 100));
        }
      }
    }
    await kvSet('last_sync', new Date().toISOString());
    return { synced, failed };
  } catch (e) {
    if (e instanceof NetworkError) return { offline: true };
    throw e;
  } finally {
    syncing = false;
    emit();
  }
}

function deviceLabel() {
  let id = localStorage.getItem('mdp_device');
  if (!id) { id = 'dev-' + uuid().slice(0, 8); localStorage.setItem('mdp_device', id); }
  return `${id} ${navigator.userAgent.includes('Mobile') ? 'mobile' : 'desktop'}`;
}

/** Refresh the reference-data cache used by the offline collection form. */
export async function refreshLookups() {
  try {
    const data = await GET('/api/lookups');
    await kvSet('lookups', data);
    return data;
  } catch (e) {
    const cached = await kvGet('lookups');
    if (cached) return cached;
    throw e;
  }
}
export const cachedLookups = () => kvGet('lookups');

// automatic synchronisation when connectivity returns, and every minute while pending
export function startAutoSync() {
  window.addEventListener('online', () => syncNow().catch(() => {}));
  setInterval(async () => {
    if (navigator.onLine && (await outboxAll()).length) syncNow().catch(() => {});
  }, 60000);
  if (navigator.onLine) setTimeout(() => syncNow().catch(() => {}), 1500);
}

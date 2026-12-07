// Offline synchronisation: records waiting on this device, errors, retry, history and server log.
import {
  h, mount, t, icon, badge, toast, busy, callout, pageHead, dataTable, confirmDialog, fmtDateTime, label, GET, can, setTitle,
} from './common.js';
import { outboxAll, syncNow, kvGet, onSyncChange, outboxRemove } from '../offline.js';
import { simpleTable } from './samples.js';

export async function render(el) {
  setTitle(t('Offline sync'));
  const box = h('div');
  const btn = h('button', { class: 'btn btn-primary' }, icon('sync'), t('Sync now'));
  btn.addEventListener('click', () => busy(btn, async () => {
    if (!navigator.onLine) { toast('You are offline. Records will be sent automatically when the connection returns.', 'warn'); return; }
    const r = await syncNow();
    if (r.offline) toast('Server not reachable — will retry automatically.', 'warn');
    else if (r.skipped) toast('A synchronisation is already running.');
    else toast(`${r.synced || 0} record(s) synchronised${r.failed ? `, ${r.failed} need attention` : ''}`, r.failed ? 'warn' : 'ok');
    draw();
  }));
  const copyBtn = h('button', { class: 'btn btn-ghost' }, icon('download'), 'Save a copy (JSON)');
  copyBtn.addEventListener('click', async () => {
    const items = await outboxAll();
    const blob = new Blob([JSON.stringify({ exported_at: new Date().toISOString(), items }, null, 1)], { type: 'application/json' });
    const a = h('a', { href: URL.createObjectURL(blob), download: `offline-records-${new Date().toISOString().slice(0, 10)}.json` });
    document.body.appendChild(a); a.click(); a.remove();
  });
  const logs = dataTable({
    columns: [
      { key: 'received_at', label: 'Received', render: (r) => fmtDateTime(r.received_at) },
      { key: 'user_name', label: 'User' }, { key: 'device_label', label: 'Device', render: (r) => h('span', { class: 'tiny' }, r.device_label || '—') },
      { key: 'entity_type', label: 'Type', render: (r) => label(r.entity_type) },
      { key: 'status', label: 'Result', render: (r) => badge(r.status, label(r.status)) },
      { key: 'message', label: 'Message', render: (r) => h('span', { class: 'small' }, r.message || '—') },
      { key: 'client_created_at', label: 'Created on device', render: (r) => fmtDateTime(r.client_created_at) },
    ],
    fetch: (p) => GET('/api/sync/logs', p), pageSize: 25,
  });

  async function draw() {
    const items = await outboxAll();
    const hist = (await kvGet('sync_history')) || [];
    const last = await kvGet('last_sync');
    const errors = items.filter((i) => i.status === 'error');
    mount(box,
      h('div', { class: 'tiles' },
        h('div', { class: `tile${items.length ? ' warn' : ''}` }, h('div', { class: 'label' }, t('Waiting on this device')), h('div', { class: 'value' }, items.length)),
        h('div', { class: `tile${errors.length ? ' crit' : ''}` }, h('div', { class: 'label' }, t('Need attention')), h('div', { class: 'value' }, errors.length)),
        h('div', { class: 'tile' }, h('div', { class: 'label' }, t('Connection')), h('div', { class: 'value', style: { fontSize: '1.1rem' } }, navigator.onLine ? t('Online') : t('Offline'))),
        h('div', { class: 'tile' }, h('div', { class: 'label' }, t('Last synchronised')), h('div', { class: 'value', style: { fontSize: '1rem' } }, last ? fmtDateTime(last) : '—'))),
      errors.length ? callout('Records that need attention stay on this device until they are accepted. Read the message, correct the master data on the server if needed (e.g. a missing farmer), then Sync now. Nothing is discarded automatically.', 'warn') : null,
      h('section', { class: 'card', style: { marginTop: '12px' } },
        h('div', { class: 'card-head' }, h('h2', null, t('Records on this device')), items.length ? copyBtn : null),
        items.length ? simpleTable(['Created', 'Type', 'Sample ID', 'Status', 'Attempts', 'Message', ''], items.map((i) => [
          fmtDateTime(i.created_at), label(i.type), h('span', { class: 'code' }, i.payload?.sample_code || '—'),
          badge(i.status === 'error' ? 'error' : 'pending', label(i.status)), i.attempts, h('span', { class: 'small' }, i.last_error || '—'),
          i.status === 'error' ? h('button', { class: 'btn btn-ghost btn-sm', onclick: async () => {
            if (await confirmDialog('Remove from this device?', 'This record has not reached the server. Removing it deletes it from this device permanently. Save a copy first if you may need it.', { danger: true, okLabel: 'Remove' })) { await outboxRemove(i.client_uuid); toast('Removed from device'); draw(); }
          } }, 'Remove') : null])) : h('div', { class: 'empty' }, t('Everything is synchronised'))),
      hist.length ? h('section', { class: 'card' }, h('h2', { style: { marginBottom: '10px' } }, t('Recently synchronised from this device')),
        simpleTable(['When', 'Type', 'Sample ID', 'Result', 'Message'], hist.slice(0, 30).map((x) => [fmtDateTime(x.at), label(x.type), x.sample_code ? h('span', { class: 'code' }, x.sample_code) : '—', badge(x.status, label(x.status)), h('span', { class: 'small' }, x.message || '—')]))) : null,
      h('section', { class: 'card' }, h('div', { class: 'card-head' }, h('div', null, h('h2', null, t('Server synchronisation log')), h('p', null, can('users.manage') ? 'All users' : 'Your records'))), logs.el));
    logs.setParams({});
  }

  mount(el, pageHead(t('Offline sync'), 'Samples and readings recorded without a connection are kept on this device and sent automatically when online.', btn), box);
  const off = onSyncChange(() => { if (document.body.contains(box)) draw(); else off(); });
  window.addEventListener('online', draw, { once: true });
  draw();
}

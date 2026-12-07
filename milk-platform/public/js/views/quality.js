// Data quality: rule summary, run checks, review/resolve flags. Nothing is deleted or overwritten here.
import {
  h, mount, t, icon, badge, toast, showError, busy, callout, dataTable, filterBar, pageHead, confirmDialog,
  fmtDateTime, label, exporter, GET, POST, can, setTitle,
} from './common.js';

export async function render(el, { query }) {
  setTitle(t('Data Quality'));
  const sumBox = h('div');
  const runBtn = h('button', { class: 'btn btn-primary' }, icon('shield'), 'Run checks now');
  const fb = filterBar([
    { name: 'q', label: 'Search', type: 'search', placeholder: 'Sample ID or message', grow: true },
    { name: 'status', label: 'Status', type: 'select', all: 'Open', options: [['resolved', 'Resolved'], ['dismissed', 'Dismissed']] },
    { name: 'severity', label: 'Severity', type: 'select', options: [['error', 'Error'], ['warning', 'Warning'], ['info', 'Info']] },
    { name: 'rule_code', label: 'Rule', type: 'select', options: [] },
  ], (p) => table.setParams(p), { rule_code: query.rule || '' });
  const table = dataTable({
    columns: [
      { key: 'severity', label: 'Severity', render: (r) => badge(r.severity) },
      { key: 'rule_code', label: 'Rule', render: (r) => h('span', { class: 'small' }, r.rule_code === 'MANUAL' ? 'Flagged by user' : label(r.rule_code.toLowerCase())) },
      { key: 'sample_code', label: 'Sample', render: (r) => (r.sample_id ? h('a', { class: 'code', href: `#/samples/${r.sample_id}` }, r.sample_code) : '—') },
      { key: 'message', label: 'Issue', render: (r) => h('span', { class: 'small' }, r.message) },
      { key: 'raised_at', label: 'Raised', render: (r) => h('span', { class: 'small' }, fmtDateTime(r.raised_at), h('br'), h('span', { class: 'muted' }, r.raised_by_name || 'automatic check')) },
      { key: 'status', label: 'Status', render: (r) => h('span', null, badge(r.status), r.resolution_note ? h('div', { class: 'tiny muted' }, `${r.resolved_by_name || ''}: ${r.resolution_note}`) : null) },
      { key: 'a', label: '', render: (r) => (r.status === 'open' && can('qc.resolve') ? h('span', { class: 'row', style: { gap: '4px' } },
        h('button', { class: 'btn btn-ghost btn-sm', onclick: () => close(r, 'resolved') }, 'Resolve'),
        h('button', { class: 'btn btn-ghost btn-sm', onclick: () => close(r, 'dismissed') }, 'Dismiss')) : null) },
    ],
    fetch: async (p) => {
      const r = await GET('/api/qc/flags', p);
      const sel = fb.el.querySelectorAll('select')[2];
      if (sel && sel.options.length <= 1) Object.entries(r.rules).forEach(([k, v]) => sel.appendChild(h('option', { value: k, selected: k === fb.state.rule_code }, v.label)));
      return r;
    },
    exportFn: exporter('/api/qc/flags'),
  });

  async function close(r, status) {
    const note = await confirmDialog(status === 'resolved' ? 'Resolve flag' : 'Dismiss flag',
      status === 'resolved' ? 'Describe how the issue was corrected (e.g. reading corrected, duplicate rejected). The record itself is not changed here.' : 'Explain why this is not a real problem. Dismissed flags are not raised again for the same cause.',
      { reason: 'Note (required)', okLabel: status === 'resolved' ? 'Resolve' : 'Dismiss' });
    if (!note) return;
    try { await POST(`/api/qc/flags/${r.id}/resolve`, { status, note }); toast('Flag closed'); table.load(); summary(); } catch (e) { showError(e); }
  }

  async function summary() {
    const s = await GET('/api/qc/summary');
    mount(sumBox,
      h('div', { class: 'tiles' }, s.rules.map((r) => h('button', {
        class: `tile${r.open ? (r.severity === 'error' ? ' crit' : r.severity === 'warning' ? ' warn' : '') : ''}`, style: { textAlign: 'left', cursor: 'pointer', font: 'inherit' },
        onclick: () => { fb.state.rule_code = r.rule_code; fb.state.status = ''; const sel = fb.el.querySelectorAll('select'); sel[0].value = ''; sel[2].value = r.rule_code; table.setParams({ ...fb.state }); },
      }, h('div', { class: 'label' }, r.label), h('div', { class: 'value' }, r.open), h('div', { class: 'sub' }, `${r.severity} · open`)))),
      h('p', { class: 'small muted' }, s.last_run ? `Last automatic run ${fmtDateTime(s.last_run)}${s.last_result ? ` — ${s.last_result.added} new, ${s.last_result.cleared} cleared` : ''}. Checks also run every 10 minutes.` : 'Checks run automatically every 10 minutes.'));
  }

  runBtn.addEventListener('click', () => busy(runBtn, async () => {
    const r = await POST('/api/qc/run');
    toast(`Checks complete — ${r.result.added} new flag(s), ${r.result.cleared} cleared`);
    summary(); table.load();
  }));

  mount(el,
    pageHead(t('Data Quality'), 'Automatic checks flag duplicates, missing IDs, implausible values, overdue lab reports and more. Flags never delete or change data.', runBtn),
    callout('To fix a wrong reading, open the sample and use Correct — the original stays on record. Then resolve the flag here with a note.'),
    h('div', { style: { height: '12px' } }), sumBox,
    h('section', { class: 'card' }, fb.el, table.el));
  summary().catch(showError);
  table.setParams(fb.state);
}

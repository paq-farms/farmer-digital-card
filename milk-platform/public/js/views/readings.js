// Analyser reading entry grid — used by quick collection and by Milk Testing.
import { POST, NetworkError, ApiError } from '../api.js';
import { h, mount, t, segmented, toast, showError, confirmDialog, busy, callout, nowTimeIST, todayIST } from './common.js';
import { enqueue, uuid } from '../offline.js';

/**
 * sample: { id?, client_uuid?, sample_code }
 * lookups: cached /api/lookups payload
 */
export function readingsForm({ sample, lookups, onSaved, defaultSource = 'prompt_analyser', allowSources = ['prompt_analyser', 'manual', 'other_instrument'] }) {
  const params = lookups.parameters.filter((p) => p.is_active);
  const core = params.filter((p) => p.is_core);
  const extra = params.filter((p) => !p.is_core);
  let source = defaultSource;
  const values = {};
  const inputs = {};
  const sourceSeg = segmented(allowSources.map((s) => [s, { prompt_analyser: 'Prompt analyser', manual: 'Manual entry', other_instrument: 'Other instrument', b469: 'B469' }[s]]), source, (v) => { source = v; renderInstr(); });
  const instrSel = h('select', { class: 'input' });
  const renderInstr = () => {
    const type = source === 'prompt_analyser' ? 'prompt_analyser' : source === 'other_instrument' ? 'other' : null;
    const list = lookups.instruments.filter((i) => !type || i.instrument_type === type);
    mount(instrSel, h('option', { value: '' }, list.length ? '— choose instrument —' : '— none registered —'), list.map((i) => h('option', { value: i.id }, `${i.instrument_code} · ${i.name}`)));
    if (list.length === 1) instrSel.value = list[0].id;
  };
  renderInstr();
  const date = h('input', { class: 'input', type: 'date', value: todayIST(), max: todayIST() });
  const time = h('input', { class: 'input', type: 'time', value: nowTimeIST() });
  const method = h('input', { class: 'input', placeholder: 'e.g. Ultrasonic analyser, Gerber' });

  const cell = (p) => {
    const inp = h('input', { class: 'input num', type: 'text', inputmode: 'decimal', autocomplete: 'off', 'aria-label': `${p.name} (${p.unit})` });
    const hint = h('span', { class: 'help' }, `${p.min_valid ?? ''}–${p.max_valid ?? ''} ${p.unit}`);
    const wrap = h('div', { class: 'field' }, h('label', null, t(p.name)), h('div', { class: 'input-unit' }, inp, h('span', { class: 'unit' }, p.unit)), hint);
    inp.addEventListener('input', () => {
      const v = inp.value.replace(',', '.').trim();
      values[p.code] = v;
      const n = Number(v);
      const oor = v !== '' && (!Number.isFinite(n) || (p.min_valid !== null && n < p.min_valid) || (p.max_valid !== null && n > p.max_valid));
      wrap.classList.toggle('oor', oor);
      hint.textContent = oor ? (Number.isFinite(n) ? `Outside plausible ${p.min_valid}–${p.max_valid} — check` : 'Not a number') : `${p.min_valid ?? ''}–${p.max_valid ?? ''} ${p.unit}`;
      hint.style.color = oor ? 'var(--warn-ink)' : '';
    });
    inputs[p.code] = inp;
    return wrap;
  };
  const extraBox = h('div', { class: 'param-grid hidden', style: { marginTop: '12px' } }, extra.map(cell));
  const saveBtn = h('button', { class: 'btn btn-primary btn-lg' }, t('Save readings'));

  async function save(confirmRange = false) {
    const readings = params.filter((p) => values[p.code] !== undefined && values[p.code] !== '').map((p) => ({ parameter_code: p.code, value: Number(values[p.code]), unit: p.unit }));
    if (!readings.length) { toast('Enter at least one reading', 'warn'); return; }
    if (readings.some((r) => !Number.isFinite(r.value))) { toast('Some readings are not numbers', 'err'); return; }
    const test_datetime = new Date(`${date.value}T${time.value || '00:00'}:00+05:30`).toISOString();
    const body = { source, instrument_id: instrSel.value ? Number(instrSel.value) : null, test_datetime, method: method.value.trim() || null, readings };
    const queueOffline = async () => {
      await enqueue('measurements', { ...body, sample_id: sample.id, sample_client_uuid: sample.id ? undefined : sample.client_uuid, sample_code: sample.sample_code });
      toast(t('Saved offline — will sync automatically'), 'warn');
      onSaved?.({ offline: true, count: readings.length });
    };
    if (!sample.id || !navigator.onLine) return queueOffline();
    try {
      const r = await POST(`/api/samples/${sample.id}/measurements`, { ...body, client_uuid: undefined, confirm_out_of_range: confirmRange });
      toast(`${r.created.length} reading(s) saved${r.flagged ? ` · ${r.flagged} flagged for review` : ''}`);
      onSaved?.({ offline: false, count: r.created.length });
    } catch (e) {
      if (e instanceof NetworkError) return queueOffline();
      if (e instanceof ApiError && e.details?.code === 'OUT_OF_RANGE') {
        const list = Object.entries(e.details).filter(([k]) => k !== 'code').map(([k, v]) => `${k}: ${v}`);
        const ok = await confirmDialog('Reading outside plausible range', h('div', null, h('p', null, 'Please re-check these readings on the analyser display:'), h('ul', null, list.map((x) => h('li', { class: 'small' }, x))), h('p', { class: 'small muted' }, 'If they are correct, they will be saved exactly as entered and flagged for review.')), { okLabel: 'Save and flag' });
        if (ok) return save(true);
        return;
      }
      throw e;
    }
  }
  saveBtn.addEventListener('click', () => busy(saveBtn, () => save(false)));

  return h('div', { class: 'stack' },
    h('div', { class: 'row' }, h('span', { class: 'small muted' }, 'Sample'), h('span', { class: 'code' }, sample.sample_code), !sample.id ? h('span', { class: 'badge warn' }, 'saved on device') : null),
    h('div', { class: 'field' }, h('label', null, t('Source')), sourceSeg.el),
    h('div', { class: 'form three' },
      h('div', { class: 'field' }, h('label', null, t('Instrument')), instrSel),
      h('div', { class: 'field' }, h('label', null, 'Test date'), date),
      h('div', { class: 'field' }, h('label', null, 'Test time'), time)),
    h('div', { class: 'param-grid' }, core.map(cell)),
    extra.length ? h('button', { class: 'link-btn small', onclick: (e) => { extraBox.classList.toggle('hidden'); e.target.textContent = extraBox.classList.contains('hidden') ? `+ ${extra.length} more parameters` : '− fewer parameters'; } }, `+ ${extra.length} more parameters`) : null,
    extraBox,
    h('div', { class: 'field' }, h('label', null, 'Measurement method'), method),
    callout('Enter values exactly as shown by the instrument. Leave a parameter blank if it was not measured — missing values are never filled in automatically.'),
    h('div', { class: 'row' }, saveBtn));
}

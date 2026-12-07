import { insert } from './db.js';

/** Record an action. `before`/`after` produce a field-level diff of original vs updated values. */
export function audit(req, action, entityType, entityId, { before, after, code, details } = {}) {
  let changes = null;
  if (before || after) {
    changes = {};
    const keys = new Set([...Object.keys(before || {}), ...Object.keys(after || {})]);
    for (const k of keys) {
      if (['updated_at', 'password_hash'].includes(k)) continue;
      const o = before ? before[k] : undefined;
      const n = after ? after[k] : undefined;
      if (before && after && !(k in after)) continue;
      if (String(o ?? '') !== String(n ?? '')) changes[k] = { old: o ?? null, new: n ?? null };
    }
    if (!Object.keys(changes).length && action === 'update') return; // nothing changed
  }
  insert('audit_logs', {
    user_id: req?.user?.id ?? null,
    action,
    entity_type: entityType,
    entity_id: entityId ?? null,
    entity_code: code ?? null,
    changes_json: changes ? JSON.stringify(changes) : null,
    details: details ? (typeof details === 'string' ? details : JSON.stringify(details)) : null,
    ip: req?.ip ?? null,
  });
}

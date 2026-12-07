// Secure file storage: type checked by content (magic bytes), random stored names, SHA-256 recorded.
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import multer from 'multer';
import { config } from '../config.js';
import { HttpError } from './http.js';
import { insert } from './db.js';

export const uploader = multer({ storage: multer.memoryStorage(), limits: { fileSize: config.MAX_UPLOAD_MB * 1024 * 1024, files: 10 } });

const SIGS = [
  { mime: 'application/pdf', ext: '.pdf', test: (b) => b.subarray(0, 5).toString('latin1') === '%PDF-' },
  { mime: 'image/png', ext: '.png', test: (b) => b.subarray(0, 8).equals(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a])) },
  { mime: 'image/jpeg', ext: '.jpg', test: (b) => b[0] === 0xff && b[1] === 0xd8 && b[2] === 0xff },
  { mime: 'image/webp', ext: '.webp', test: (b) => b.subarray(0, 4).toString('latin1') === 'RIFF' && b.subarray(8, 12).toString('latin1') === 'WEBP' },
  { mime: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet', ext: '.xlsx', test: (b, n) => b[0] === 0x50 && b[1] === 0x4b && n.endsWith('.xlsx') },
  { mime: 'text/csv', ext: '.csv', test: (b, n) => n.endsWith('.csv') && !b.subarray(0, 4096).includes(0) },
];

export function detectType(file, allowed) {
  const name = (file.originalname || '').toLowerCase();
  const sig = SIGS.find((s) => s.test(file.buffer, name));
  if (!sig || (allowed && !allowed.includes(sig.mime))) {
    throw new HttpError(415, `File "${file.originalname}" is not an accepted type (${(allowed || SIGS.map((s) => s.ext)).map((m) => m.split('/').pop()).join(', ')})`);
  }
  return sig;
}

export const DOC_TYPES = ['application/pdf', 'image/png', 'image/jpeg', 'image/webp', 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet', 'text/csv'];
export const IMAGE_TYPES = ['image/png', 'image/jpeg', 'image/webp'];

export function storeAttachment(file, { kind, sample_id, lab_report_id, study_id, user_id, allowed = DOC_TYPES }) {
  const sig = detectType(file, allowed);
  const stored = `${new Date().toISOString().slice(0, 7)}/${crypto.randomUUID()}${sig.ext}`;
  const full = path.join(config.UPLOAD_DIR, stored);
  fs.mkdirSync(path.dirname(full), { recursive: true });
  fs.writeFileSync(full, file.buffer, { mode: 0o640 });
  const safeName = path.basename(file.originalname).replace(/[^\w.\- ()]/g, '_').slice(0, 150);
  return insert('sample_attachments', {
    sample_id, lab_report_id, study_id, kind, original_name: safeName, stored_name: stored,
    mime_type: sig.mime, size_bytes: file.size, sha256: crypto.createHash('sha256').update(file.buffer).digest('hex'), uploaded_by: user_id,
  });
}

export function attachmentPath(row) {
  const full = path.resolve(config.UPLOAD_DIR, row.stored_name);
  if (!full.startsWith(path.resolve(config.UPLOAD_DIR) + path.sep)) throw new HttpError(400, 'Invalid path');
  return full;
}

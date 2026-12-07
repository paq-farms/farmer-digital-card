// Import/export of tabular data: CSV, Excel (.xlsx), JSON, PDF.
import ExcelJS from 'exceljs';
import PDFDocument from 'pdfkit';
import { HttpError } from './http.js';
import { config } from '../config.js';

// ---------------- parsing ----------------
export function parseCsv(text) {
  const rows = [];
  let row = [], field = '', i = 0, q = false;
  text = text.replace(/^﻿/, '');
  while (i < text.length) {
    const c = text[i];
    if (q) {
      if (c === '"') {
        if (text[i + 1] === '"') { field += '"'; i += 2; continue; }
        q = false; i++; continue;
      }
      field += c; i++; continue;
    }
    if (c === '"') { q = true; i++; continue; }
    if (c === ',') { row.push(field); field = ''; i++; continue; }
    if (c === '\r') { i++; continue; }
    if (c === '\n') { row.push(field); rows.push(row); row = []; field = ''; i++; continue; }
    field += c; i++;
  }
  if (field !== '' || row.length) { row.push(field); rows.push(row); }
  return rows.filter((r) => r.some((x) => String(x).trim() !== ''));
}

export const normKey = (k) => String(k ?? '').trim().toLowerCase().replace(/[^a-z0-9]+/g, '_').replace(/^_|_$/g, '');

function rowsToObjects(matrix) {
  if (!matrix.length) return [];
  const header = matrix[0].map(normKey);
  return matrix.slice(1).map((r, idx) => {
    const o = { __row: idx + 2 };
    header.forEach((h, j) => { if (h) o[h] = r[j] === undefined ? '' : String(r[j]).trim(); });
    return o;
  });
}

function cellText(v) {
  if (v === null || v === undefined) return '';
  if (v instanceof Date) return v.toISOString().slice(0, 19).replace('T00:00:00', '').replace('T', ' ');
  if (typeof v === 'object') {
    if ('result' in v) return cellText(v.result);
    if ('text' in v) return String(v.text);
    if ('richText' in v) return v.richText.map((t) => t.text).join('');
  }
  return String(v);
}

/** Parse an uploaded CSV / XLSX / JSON file into an array of objects with normalised keys. */
export async function parseUpload(file) {
  if (!file) throw new HttpError(400, 'No file uploaded');
  const name = (file.originalname || '').toLowerCase();
  if (name.endsWith('.csv') || file.mimetype === 'text/csv') {
    return rowsToObjects(parseCsv(file.buffer.toString('utf8')));
  }
  if (name.endsWith('.xlsx')) {
    const wb = new ExcelJS.Workbook();
    await wb.xlsx.load(file.buffer);
    const ws = wb.worksheets[0];
    const matrix = [];
    ws.eachRow({ includeEmpty: false }, (row) => {
      const vals = [];
      for (let c = 1; c <= ws.columnCount; c++) vals.push(cellText(row.getCell(c).value));
      matrix.push(vals);
    });
    return rowsToObjects(matrix);
  }
  if (name.endsWith('.json')) {
    const data = JSON.parse(file.buffer.toString('utf8'));
    const arr = Array.isArray(data) ? data : data.rows || data.data || [data];
    return arr.map((o, i) => {
      const out = { __row: i + 1 };
      for (const [k, v] of Object.entries(o)) out[normKey(k)] = v;
      return out;
    });
  }
  throw new HttpError(415, 'Unsupported file type — use .csv, .xlsx or .json');
}

// ---------------- writing ----------------
const csvCell = (v) => {
  if (v === null || v === undefined) return '';
  const s = typeof v === 'object' ? JSON.stringify(v) : String(v);
  // neutralise spreadsheet formula injection
  const safe = /^[=+\-@\t\r]/.test(s) && !/^-?\d+(\.\d+)?$/.test(s) ? `'${s}` : s;
  return /[",\n\r]/.test(safe) ? `"${safe.replace(/"/g, '""')}"` : safe;
};

export function toCsv(columns, rows) {
  const lines = [columns.map((c) => csvCell(c.label || c.key)).join(',')];
  for (const r of rows) lines.push(columns.map((c) => csvCell(r[c.key])).join(','));
  return '﻿' + lines.join('\r\n') + '\r\n';
}

/** sheets: [{ name, columns:[{key,label,width}], rows, title? }] */
export async function toXlsx(sheets, meta = {}) {
  const wb = new ExcelJS.Workbook();
  wb.creator = 'Milk Data Collection & Monitoring Platform';
  wb.created = new Date();
  for (const sh of sheets) {
    const ws = wb.addWorksheet(sh.name.slice(0, 31));
    let start = 1;
    if (meta.title) {
      ws.getCell('A1').value = meta.title;
      ws.getCell('A1').font = { bold: true, size: 13 };
      ws.getCell('A2').value = `Generated ${new Date().toLocaleString('en-IN', { timeZone: config.TIMEZONE })}${config.IS_DEMO ? ' — DEMO ENVIRONMENT DATA' : ''}`;
      ws.getCell('A2').font = { italic: true, size: 9, color: { argb: 'FF666666' } };
      start = 4;
    }
    const header = ws.getRow(start);
    sh.columns.forEach((c, i) => {
      header.getCell(i + 1).value = c.label || c.key;
      ws.getColumn(i + 1).width = c.width || Math.min(Math.max((c.label || c.key).length + 2, 10), 40);
    });
    header.font = { bold: true, color: { argb: 'FFFFFFFF' } };
    header.fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: 'FF155E75' } };
    sh.rows.forEach((r, ri) => {
      const row = ws.getRow(start + 1 + ri);
      sh.columns.forEach((c, i) => {
        const v = r[c.key];
        row.getCell(i + 1).value = v === null || v === undefined ? null : typeof v === 'object' ? JSON.stringify(v) : v;
      });
    });
    ws.views = [{ state: 'frozen', ySplit: start }];
    if (sh.rows.length) ws.autoFilter = { from: { row: start, column: 1 }, to: { row: start, column: sh.columns.length } };
  }
  return Buffer.from(await wb.xlsx.writeBuffer());
}

/** Render a report to PDF. sections: [{ heading, summary:[[label,value]], columns, rows }] */
export function toPdf({ title, subtitle, filters, sections }) {
  return new Promise((resolve) => {
    const doc = new PDFDocument({ size: 'A4', layout: 'landscape', margin: 36, bufferPages: true, info: { Title: title } });
    const chunks = [];
    doc.on('data', (c) => chunks.push(c));
    doc.on('end', () => resolve(Buffer.concat(chunks)));

    const W = doc.page.width - 72;
    const logo = new URL('../../public/img/sapl-logo.png', import.meta.url);
    try { doc.image(logo.pathname, 36, 30, { height: 26 }); } catch { /* logo optional */ }
    doc.fontSize(9).fillColor('#555').text('Banas Dairy  ×  Sah Astitva Private Limited (SAPL)', 36, 34, { width: W, align: 'right' });
    doc.moveDown(1.6);
    doc.fillColor('#0f3b4c').fontSize(17).text(title, 36);
    if (subtitle) doc.fontSize(10).fillColor('#444').text(subtitle);
    doc.fontSize(8.5).fillColor('#666').text(
      `Generated ${new Date().toLocaleString('en-IN', { timeZone: config.TIMEZONE })} IST` +
      (filters ? `   ·   Filters: ${filters}` : '') + (config.IS_DEMO ? '   ·   DEMO ENVIRONMENT — NOT PROJECT DATA' : ''));
    doc.moveDown(0.8);

    for (const sec of sections) {
      if (doc.y > doc.page.height - 120) doc.addPage();
      if (sec.heading) { doc.moveDown(0.4).fontSize(12).fillColor('#0f3b4c').text(sec.heading, 36); doc.moveDown(0.3); }
      if (sec.summary?.length) {
        const colW = W / 4;
        let rowY = doc.y;
        sec.summary.forEach(([k, v], i) => {
          const col = i % 4;
          if (col === 0 && i > 0) rowY += 30;
          if (rowY > doc.page.height - 70) { doc.addPage(); rowY = doc.y; }
          const x = 36 + col * colW;
          doc.font('Helvetica').fontSize(8).fillColor('#666').text(String(k), x, rowY, { width: colW - 8, lineBreak: false, ellipsis: true });
          doc.font('Helvetica-Bold').fontSize(11).fillColor('#111').text(String(v ?? '—'), x, rowY + 11, { width: colW - 8, lineBreak: false, ellipsis: true });
        });
        doc.font('Helvetica');
        doc.x = 36;
        doc.y = rowY + 34;
      }
      if (sec.columns?.length) drawTable(doc, sec.columns, sec.rows || [], W);
      if (sec.note) doc.moveDown(0.3).fontSize(8).fillColor('#666').text(sec.note, 36, doc.y, { width: W });
    }

    const range = doc.bufferedPageRange();
    for (let i = 0; i < range.count; i++) {
      doc.switchToPage(i);
      doc.fontSize(7.5).fillColor('#888').text(`Milk Data Collection & Monitoring Platform  ·  page ${i + 1} of ${range.count}`,
        36, doc.page.height - 28, { width: W, align: 'center', lineBreak: false });
    }
    doc.end();
  });
}

function drawTable(doc, columns, rows, W) {
  const cols = columns.slice(0, 14);
  const colW = W / cols.length;
  const rowH = 15;
  const header = () => {
    const y = doc.y;
    doc.rect(36, y, W, rowH + 2).fill('#155e75');
    doc.fillColor('#fff').fontSize(7.5).font('Helvetica-Bold');
    cols.forEach((c, i) => doc.text(String(c.label || c.key), 38 + i * colW, y + 4, { width: colW - 4, height: rowH, ellipsis: true, lineBreak: false }));
    doc.font('Helvetica');
    doc.y = y + rowH + 2;
  };
  header();
  if (!rows.length) { doc.fillColor('#666').fontSize(8).text('No records for the selected filters.', 38, doc.y + 4); doc.moveDown(); return; }
  rows.slice(0, 2000).forEach((r, ri) => {
    if (doc.y > doc.page.height - 50) { doc.addPage(); header(); }
    const y = doc.y;
    if (ri % 2) doc.rect(36, y, W, rowH).fill('#f2f6f8');
    doc.fillColor('#222').fontSize(7.5);
    cols.forEach((c, i) => {
      const v = r[c.key];
      doc.text(v === null || v === undefined ? '' : String(typeof v === 'number' && !Number.isInteger(v) ? +v.toFixed(3) : v),
        38 + i * colW, y + 4, { width: colW - 4, height: rowH, ellipsis: true, lineBreak: false });
    });
    doc.y = y + rowH;
  });
  if (rows.length > 2000) doc.fontSize(8).fillColor('#a00').text(`Showing first 2000 of ${rows.length} rows — use Excel/CSV for the full data.`, 36);
  if (columns.length > cols.length) doc.fontSize(8).fillColor('#666').text(`${columns.length - cols.length} more columns available in the Excel/CSV export.`, 36);
  doc.x = 36;
  doc.moveDown(0.6);
}

export async function sendTable(res, format, { filename, title, columns, rows, sheets, pdfSections, subtitle, filters, json }) {
  const stamp = new Date().toISOString().slice(0, 10);
  const base = `${filename}_${stamp}${config.IS_DEMO ? '_DEMO' : ''}`;
  if (format === 'csv') {
    res.setHeader('Content-Type', 'text/csv; charset=utf-8');
    res.setHeader('Content-Disposition', `attachment; filename="${base}.csv"`);
    return res.send(toCsv(columns, rows));
  }
  if (format === 'xlsx') {
    const buf = await toXlsx(sheets || [{ name: 'Data', columns, rows }], { title });
    res.setHeader('Content-Type', 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet');
    res.setHeader('Content-Disposition', `attachment; filename="${base}.xlsx"`);
    return res.send(buf);
  }
  if (format === 'pdf') {
    const buf = await toPdf({ title, subtitle, filters, sections: pdfSections || [{ columns, rows }] });
    res.setHeader('Content-Type', 'application/pdf');
    res.setHeader('Content-Disposition', `attachment; filename="${base}.pdf"`);
    return res.send(buf);
  }
  if (format === 'json') {
    res.setHeader('Content-Type', 'application/json; charset=utf-8');
    res.setHeader('Content-Disposition', `attachment; filename="${base}.json"`);
    return res.send(JSON.stringify(json ?? { title, generated_at: new Date().toISOString(), environment: config.APP_ENV, rows }, null, 2));
  }
  throw new HttpError(400, 'format must be csv, xlsx, pdf or json');
}

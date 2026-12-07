// Chart.js wrappers following the data-viz spec: fixed categorical order, thin marks,
// one y-axis, recessive grid, hover tooltips, legend for ≥2 series, table view alongside.
/* global Chart */
import { h } from './ui.js';

export const SERIES = ['#257de0', '#f47230', '#00b894']; // categorical slots 1–3 (validated all-pairs)
const INK2 = '#666666'; const GRID = '#e7e7e7'; const AXIS = '#c2c2c2';
const instances = new WeakMap();

function base(type, single) {
  return {
    responsive: true, maintainAspectRatio: false, animation: { duration: 250 },
    interaction: type === 'line' ? { mode: 'index', intersect: false } : { mode: 'nearest', intersect: true },
    plugins: {
      legend: { display: !single, position: 'top', align: 'start', labels: { color: INK2, boxWidth: 10, boxHeight: 10, usePointStyle: true, pointStyle: 'rectRounded', font: { size: 12 } } },
      tooltip: { backgroundColor: '#14212b', padding: 10, cornerRadius: 8, titleFont: { weight: '600' }, bodyFont: { size: 12 } },
    },
    scales: {
      x: { grid: { display: false }, border: { color: AXIS }, ticks: { color: INK2, maxRotation: 0, autoSkip: true, font: { size: 11 } } },
      y: { beginAtZero: true, grid: { color: GRID }, border: { display: false }, ticks: { color: INK2, font: { size: 11 }, precision: 0 } },
    },
  };
}

export function renderChart(container, { type = 'bar', labels, series, yTitle, horizontal = false, stacked = false, yBeginAtZero = true, xTitle, scatter = false }) {
  if (typeof Chart === 'undefined') { container.textContent = 'Charts unavailable'; return null; }
  const old = instances.get(container);
  if (old) old.destroy();
  container.replaceChildren();
  const canvas = h('canvas', { role: 'img', 'aria-label': `${yTitle || 'Chart'}: ${series.map((s) => s.label).join(', ')}` });
  container.appendChild(canvas);
  const single = series.length < 2;
  const opts = base(type, single);
  if (horizontal) opts.indexAxis = 'y';
  if (stacked) { opts.scales.x.stacked = true; opts.scales.y.stacked = true; }
  if (!yBeginAtZero) opts.scales.y.beginAtZero = false;
  if (yTitle) opts.scales[horizontal ? 'x' : 'y'].title = { display: true, text: yTitle, color: INK2, font: { size: 11 } };
  if (xTitle) opts.scales[horizontal ? 'y' : 'x'].title = { display: true, text: xTitle, color: INK2, font: { size: 11 } };
  if (horizontal) { opts.scales.x.grid = { color: GRID }; opts.scales.y.grid = { display: false }; opts.scales.y.ticks.precision = undefined; }
  if (scatter) { opts.scales.x = { type: 'linear', grid: { color: GRID }, ticks: { color: INK2 }, title: { display: !!xTitle, text: xTitle, color: INK2 } }; opts.scales.y.beginAtZero = false; opts.scales.y.ticks.precision = undefined; }
  if (type === 'line') opts.scales.y.ticks.precision = undefined;
  const datasets = series.map((s, i) => {
    const color = s.color || SERIES[i % SERIES.length];
    if (type === 'line') return { label: s.label, data: s.data, borderColor: color, backgroundColor: color, borderWidth: 2, pointRadius: s.data.length > 40 ? 0 : 3, pointHoverRadius: 5, pointBorderColor: '#fff', pointBorderWidth: 2, tension: 0.25, spanGaps: true };
    if (scatter) return { label: s.label, data: s.data, backgroundColor: color, borderColor: '#fff', borderWidth: 2, pointRadius: 5, pointHoverRadius: 7 };
    return { label: s.label, data: s.data, backgroundColor: color, borderColor: '#fff', borderWidth: stacked ? { top: 2 } : 0, borderRadius: stacked ? 0 : { topLeft: 4, topRight: 4, bottomLeft: 0, bottomRight: 0 }, borderSkipped: 'start', maxBarThickness: 24, categoryPercentage: 0.7, barPercentage: 0.85 };
  });
  if (stacked && type === 'bar') datasets.forEach((d, i) => { d.borderRadius = i === datasets.length - 1 ? { topLeft: 4, topRight: 4 } : 0; });
  if (horizontal) datasets.forEach((d) => { d.borderRadius = { topRight: 4, bottomRight: 4 }; });
  const chart = new Chart(canvas, { type: scatter ? 'scatter' : type, data: { labels, datasets }, options: opts });
  instances.set(container, chart);
  return chart;
}

/** A compact table view of the same data (accessibility + exact values). */
export function chartTable(labels, series, { labelHead = '' } = {}) {
  return h('details', { class: 'small', style: { marginTop: '8px' } }, h('summary', { class: 'muted', style: { cursor: 'pointer' } }, 'Show data table'),
    h('div', { class: 'table-wrap', style: { marginTop: '8px', maxHeight: '260px' } }, h('table', { class: 'tbl' },
      h('thead', null, h('tr', null, h('th', null, labelHead), series.map((s) => h('th', { class: 'r' }, s.label)))),
      h('tbody', null, labels.map((l, i) => h('tr', null, h('td', null, l), series.map((s) => h('td', { class: 'r' }, s.data[i] ?? '—'))))))));
}

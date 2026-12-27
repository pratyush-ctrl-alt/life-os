// Shared UI pieces for the Life OS screens.

import { h, svgEl } from '../util.js';
import { WEEKDAYS, weekDays } from './dates.js';
import { METRICS, COMPONENT_LABEL } from './model.js';
import { pct } from './score.js';

export const COMPONENT_COLOR = {
  goals: 'var(--c-goals)', food: 'var(--c-food)', training: 'var(--c-training)', sleep: 'var(--c-sleep)',
  body: 'var(--c-body)', steps: 'var(--c-steps)', tasks: 'var(--c-tasks)',
};
const GOAL_COLORS = ['var(--c-goals)', 'var(--c-training)', 'var(--c-sleep)', 'var(--c-food)', 'var(--c-body)', 'var(--c-tasks)', 'var(--c-steps)'];
export const goalColor = (i) => GOAL_COLORS[i % GOAL_COLORS.length];

// Whole numbers, except small ones (7.5 h, 2.3 sessions), which keep one decimal.
const fmtN = (x) => (x === null || x === undefined ? '–' : (Math.abs(x) < 100 ? Math.round(x * 10) / 10 : Math.round(x)).toLocaleString('en-IN'));
export { fmtN, pct };

/** A plain-English summary of a target version or tracker standard. */
export function describeVersion(v, { unit = '', metric = 'manual' } = {}) {
  if (!v) return 'Not set';
  if (v.off) return 'Off';
  if (v.target !== undefined && v.zero_at !== undefined) return `Body fat at or below ${v.target}% (zero at ${v.zero_at}%)`;
  const days = Number(v.days_minimum) || 0;
  const vol = Number(v.weekly_volume) || 0;
  const thr = Number(v.day_threshold) || 1;
  const m = METRICS[v.source || metric];
  const u = unit || m?.unit || '';
  const dir = v.direction === 'at_most' ? '≤' : '≥';
  if (m?.boolean) {
    if (vol && days) return `${vol} ${u}, minimum ${days}`;
    if (days) return `${days} ${u}`;
    return `${vol} ${u}`;
  }
  if (thr <= 1 && /session/.test(u)) {
    if (vol && days) return `${vol} ${u} a week, on at least ${days} days`;
    if (vol) return `${vol} ${u} a week`;
    return `${days} days with a session`;
  }
  const parts = [];
  if (days) parts.push(`${days} ${/^sleep/.test(v.source || metric) ? 'nights' : 'days'} of ${dir}${fmtN(thr)} ${u}`);
  if (vol) parts.push(`${fmtN(vol)} ${u} a week`);
  return parts.join(' · ');
}

/** Mon..Sun circles: hit, today, missed, still to come, outside the season, no data. */
export function weekStrip(ws, result, { today, inSeason = () => true, labels = true } = {}) {
  const hits = new Map((result?.days ?? []).map((d, i) => [d.date, { hit: result.result?.hits?.[i] ?? false, value: d.value }]));
  return h('div', { class: 'wstrip', role: 'img', 'aria-label': 'Days this week' }, weekDays(ws).map((d, i) => {
    const info = hits.get(d);
    let state = 'off';
    if (inSeason(d)) {
      if (d > today) state = 'future';
      else if (info?.hit) state = 'hit';
      else if (info && info.value === null && d <= today) state = 'nodata';
      else state = d === today ? 'today' : 'miss';
    }
    if (info?.hit && d === today) state = 'hit';
    return h('div', { class: 'wday' },
      h('span', { class: `wdot ${state}${d === today ? ' is-today' : ''}`, title: d }, state === 'hit' ? check() : null),
      labels ? h('span', { class: `wlbl${d === today ? ' now' : ''}` }, WEEKDAYS[i][0]) : null);
  }));
}

export function check() {
  const s = svgEl('svg', { viewBox: '0 0 24 24', 'aria-hidden': 'true' });
  s.append(svgEl('path', { d: 'M5 12.5l4.5 4.5L19 7.5' }));
  return s;
}

/** A thin progress bar. value/target, or a share 0..1 when target is omitted. */
export function bar(value, target, color = 'var(--accent)', { cls = '' } = {}) {
  const share = target === undefined ? value : target > 0 ? value / target : 0;
  const w = Math.max(0, Math.min(100, Math.round((share ?? 0) * 100)));
  return h('div', { class: `pbar ${cls}` }, h('div', { class: 'pbar-fill', style: `width:${w}%;background:${color}` }));
}

/** The small "4 of 7 days · 360 of 420 min" line under a target. */
export function resultLine(r, unit = '') {
  if (!r) return '';
  const bits = [];
  if (r.daysMin) bits.push(`${r.daysHit} of ${r.daysMin} days`);
  if (r.volume) bits.push(`${fmtN(r.total)} of ${fmtN(r.volume)} ${unit}`.trim());
  return bits.join(' · ');
}

export function statusText(r) {
  if (!r) return '';
  if (r.status === 'met') return 'Met';
  if (r.status === 'to_go') {
    const bits = [];
    if (r.daysToGo) bits.push(`${r.daysToGo} ${r.daysToGo === 1 ? 'day' : 'days'}`);
    if (r.volumeToGo && r.volume) bits.push(`${fmtN(r.volumeToGo)} more`);
    return bits.length ? `${bits.join(', ')} to go` : 'To go';
  }
  return `${pct(r.score)}%`;
}

export const scoreText = (s) => (s === null || s === undefined ? '–' : String(pct(s)));

/** A coloured rounded square with an initial, like Rohan's quick-log tiles. */
export function iconSquare(text, color) {
  return h('span', { class: 'isq', style: `background:${color}` }, String(text ?? '?').trim().slice(0, 1).toUpperCase());
}

export function chip(text, cls = '') {
  return h('span', { class: `chip ${cls}` }, text);
}

export const componentLabel = (c) => COMPONENT_LABEL[c] ?? c;

/**
 * Line chart of weekly scores (0..100) with markers under the weeks where something changed.
 * points: [{ label, value (0..100|null), counts, current }], markers: Map(index -> [markers]).
 */
export function scoreChart(points, { markers = new Map(), onMarker, height = 150, color = 'var(--accent)' } = {}) {
  const W = 320;
  const H = height;
  const pad = { l: 26, r: 10, t: 12, b: markers.size ? 34 : 22 };
  const n = Math.max(points.length, 2);
  const x = (i) => pad.l + (i * (W - pad.l - pad.r)) / (n - 1);
  const y = (v) => pad.t + (1 - v / 100) * (H - pad.t - pad.b);
  const svg = svgEl('svg', { viewBox: `0 0 ${W} ${H}`, class: 'schart', role: 'img', 'aria-label': 'Life Score by week' });
  for (const g of [0, 50, 100]) {
    svg.append(svgEl('line', { x1: pad.l, x2: W - pad.r, y1: y(g), y2: y(g), class: 'sc-grid' }));
    svg.append(svgEl('text', { x: pad.l - 6, y: y(g) + 4, class: 'sc-axis', 'text-anchor': 'end' }, String(g)));
  }
  let d = '';
  points.forEach((p, i) => {
    if (p.value === null || p.value === undefined) return;
    d += `${d && points[i - 1]?.value !== null && points[i - 1]?.value !== undefined ? 'L' : 'M'}${x(i).toFixed(1)},${y(p.value).toFixed(1)}`;
  });
  if (d) svg.append(svgEl('path', { d, class: 'sc-line', style: `stroke:${color}` }));
  points.forEach((p, i) => {
    if (p.value === null || p.value === undefined) return;
    svg.append(svgEl('circle', { cx: x(i), cy: y(p.value), r: p.current ? 4.5 : 3.5, class: `sc-pt${p.counts ? ' counts' : ''}${p.current ? ' current' : ''}`, style: `stroke:${color};${p.counts ? `fill:${color}` : ''}` }));
  });
  points.forEach((p, i) => {
    if (points.length <= 8 || i % Math.ceil(points.length / 8) === 0 || i === points.length - 1) {
      svg.append(svgEl('text', { x: x(i), y: H - (markers.size ? 22 : 6), class: 'sc-axis', 'text-anchor': 'middle' }, p.label));
    }
  });
  for (const [i, list] of markers) {
    const g = svgEl('g', { class: 'sc-marker', tabindex: '0', role: 'button', 'aria-label': `${list.length} change${list.length > 1 ? 's' : ''}` });
    g.append(svgEl('rect', { x: x(i) - 11, y: H - 16, width: 22, height: 16, rx: 8, fill: 'transparent' }));
    g.append(svgEl('path', { d: `M${x(i)},${H - 14} l5,8 h-10 z`, class: list.some((m) => m.kind === 'checkin') && list.length === 1 ? 'mk-checkin' : 'mk-change' }));
    g.addEventListener('click', () => onMarker?.(list, i));
    svg.append(g);
  }
  return svg;
}

/** Tiny sparkline (no axes). values 0..100 or null. */
export function sparkline(values, color = 'var(--accent)', { w = 96, h = 28 } = {}) {
  const svg = svgEl('svg', { viewBox: `0 0 ${w} ${h}`, class: 'spark', 'aria-hidden': 'true' });
  const n = Math.max(values.length, 2);
  let d = '';
  values.forEach((v, i) => {
    if (v === null || v === undefined) return;
    const px = 2 + (i * (w - 4)) / (n - 1);
    const py = 2 + (1 - v / 100) * (h - 4);
    d += `${d && values[i - 1] !== null && values[i - 1] !== undefined ? 'L' : 'M'}${px.toFixed(1)},${py.toFixed(1)}`;
  });
  if (d) svg.append(svgEl('path', { d, fill: 'none', stroke: color, 'stroke-width': 2, 'stroke-linecap': 'round', 'stroke-linejoin': 'round' }));
  return svg;
}

/** Simple confirm inside a sheet. */
export function confirmBox(text, yesLabel, onYes, onNo) {
  return h('div', { class: 'confirm' }, h('p', {}, text), h('div', { class: 'row-btns' },
    h('button', { type: 'button', class: 'btn', onclick: onNo }, 'Keep'),
    h('button', { type: 'button', class: 'btn danger', onclick: onYes }, yesLabel)));
}

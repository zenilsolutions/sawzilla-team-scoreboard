// Hand-drawn SVG charts, no libraries:
//   paceGauge  the "RPM" dial Gus asked for: needle = points per hour,
//              red / yellow / green zones from the targets
//   trendBars  points per day, one bar per day, with a target line
// Every mark carries a data-tip so hovering shows the exact number.

import { esc, fmt } from './ui.js';

const STATUS = { green: '#0aac23', yellow: '#fbb315', red: '#dc3c3d' };

/** Point on a semicircle: angle 0 = left end, 1 = right end. */
function arcPoint(cx, cy, r, t) {
  const a = Math.PI * (1 - t);
  return [cx + r * Math.cos(a), cy - r * Math.sin(a)];
}

/** SVG path for an arc band between t0 and t1. */
function arcBand(cx, cy, r, w, t0, t1) {
  const [x0, y0] = arcPoint(cx, cy, r, t0);
  const [x1, y1] = arcPoint(cx, cy, r, t1);
  const [x2, y2] = arcPoint(cx, cy, r - w, t1);
  const [x3, y3] = arcPoint(cx, cy, r - w, t0);
  const large = 0; // a band on a half-dial never spans more than 180 degrees
  return `M${x0},${y0} A${r},${r} 0 ${large} 1 ${x1},${y1} L${x2},${y2} A${r - w},${r - w} 0 ${large} 0 ${x3},${y3} Z`;
}

/**
 * The pace dial. value = points per hour (or null), green/yellow = targets.
 * dark = true for the floor board.
 */
export function paceGauge(value, green, yellow, { dark = false, size = 220 } = {}) {
  const max = Math.max(green * 1.5, (value || 0) * 1.05, 1);
  const t = v => Math.max(0, Math.min(1, v / max));
  const cx = 110, cy = 108, r = 96, w = 18, gap = 0.006;
  const ink = dark ? '#e8ecee' : '#1b1f22';
  const sub = dark ? '#9fb0b8' : '#6c757b';
  const zones = [
    [0, t(yellow), 'red'], [t(yellow), t(green), 'yellow'], [t(green), 1, 'green'],
  ].map(([a, b, c]) => `<path d="${arcBand(cx, cy, r, w, a + gap, b - gap)}" fill="${STATUS[c]}" opacity="${dark ? 0.9 : 0.85}"/>`).join('');
  let needle = '';
  if (value != null) {
    const [nx, ny] = arcPoint(cx, cy, r - w - 8, t(value));
    needle = `<line x1="${cx}" y1="${cy}" x2="${nx}" y2="${ny}" stroke="${ink}" stroke-width="4" stroke-linecap="round"/>
      <circle cx="${cx}" cy="${cy}" r="8" fill="${ink}"/>`;
  }
  const label = value == null ? '—' : fmt(value, 1);
  const ticks = [[yellow, 'yellow'], [green, 'green']].map(([v]) => {
    const [x, y] = arcPoint(cx, cy, r + 9, t(v));
    return `<text x="${x}" y="${y}" fill="${sub}" font-size="11" text-anchor="middle">${fmt(v, v % 1 ? 1 : 0)}</text>`;
  }).join('');
  return `<svg viewBox="0 -6 220 150" width="${size}" role="img" aria-label="Pace ${esc(label)} points per hour; green at ${green}, yellow at ${yellow}" data-tip="Pace ${label} points per hour · green ${green}+ · yellow ${yellow}+">
    ${zones}${ticks}${needle}
    <text x="${cx}" y="${cy + 34}" fill="${ink}" font-size="30" font-weight="750" text-anchor="middle">${label}</text>
    <text x="${cx}" y="${cy + 50}" fill="${sub}" font-size="12" text-anchor="middle">points / hour</text>
  </svg>`;
}

/**
 * Bars of points per day. rows = [{day, points, packages}], label(day) for the
 * axis, target = points-per-day line (optional).
 */
export function trendBars(rows, { label = d => d.slice(5), target = null, height = 150 } = {}) {
  const W = 640, H = height, padL = 34, padB = 22, padT = 8;
  const max = Math.max(1, target || 0, ...rows.map(r => r.points)) * 1.1;
  const step = (W - padL) / Math.max(rows.length, 1);
  const bw = Math.max(3, Math.min(28, step - 2));
  const y = v => padT + (H - padT - padB) * (1 - v / max);
  const ticks = [0, max / 2, max].map(v => Math.round(v));
  const grid = ticks.map(v => `<line class="grid" x1="${padL}" x2="${W}" y1="${y(v)}" y2="${y(v)}"/><text class="axis" x="${padL - 6}" y="${y(v) + 4}" text-anchor="end">${v}</text>`).join('');
  const every = Math.ceil(rows.length / 10);
  const bars = rows.map((r, i) => {
    const x = padL + i * step + (step - bw) / 2;
    const top = y(r.points);
    const h = Math.max(0, H - padB - top);
    const tip = `${label(r.day)}: ${fmt(r.points, 1)} points · ${r.packages} packages`;
    return `<g data-tip="${esc(tip)}">
      <rect class="hit" x="${padL + i * step}" y="${padT}" width="${step}" height="${H - padT - padB}"/>
      ${h > 0 ? `<path class="bar" d="M${x},${H - padB} V${top + Math.min(4, h)} Q${x},${top} ${x + Math.min(4, bw / 2)},${top} H${x + bw - Math.min(4, bw / 2)} Q${x + bw},${top} ${x + bw},${top + Math.min(4, h)} V${H - padB} Z"/>` : ''}
      ${i % every === 0 ? `<text class="axis" x="${x + bw / 2}" y="${H - 6}" text-anchor="middle">${esc(label(r.day))}</text>` : ''}
    </g>`;
  }).join('');
  const goal = target ? `<line class="target" x1="${padL}" x2="${W}" y1="${y(target)}" y2="${y(target)}"><title>Target ${target} points a day</title></line>` : '';
  return `<div class="chart"><svg viewBox="0 0 ${W} ${H}" role="img" aria-label="Points per day">${grid}${bars}${goal}</svg></div>`;
}

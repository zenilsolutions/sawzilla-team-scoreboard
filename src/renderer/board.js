// The floor board: what the team sees on the TV. Big, dark, readable from
// across the shop. Shows today live (a pace dial per person) and every 20
// seconds flips to this week's ranking. Works in two places:
//   - inside the app (Floor board ▸): data comes from the app
//   - in any browser on the shop Wi-Fi (shop link): data comes from /api/board

import { esc, fmt, pct, hrs, clock, chip, ago } from './ui.js';
import { paceGauge } from './charts.js';

const inApp = !!window.sz;
const key = new URLSearchParams(location.search).get('k');
const root = document.getElementById('board');
let showWeek = false;
let last = null;

/** Fetch the board data from wherever we're running. */
async function getBoard() {
  if (inApp) return window.sz.board();
  const res = await fetch(`/api/board?k=${encodeURIComponent(key || '')}`, { cache: 'no-store' });
  if (!res.ok) throw new Error(res.status === 403 ? 'This link is missing its key.' : `The scoreboard computer answered ${res.status}.`);
  return res.json();
}

/** Today: one card per person with the pace dial. */
function todayView(b) {
  if (!b.rows.length) return '<p class="empty">No labels yet today.</p>';
  const n = b.rows.length;
  const cols = n <= 3 ? n : n <= 6 ? 3 : n <= 8 ? 4 : 5;
  return `<div class="people" style="grid-template-columns:repeat(${cols}, minmax(0, 1fr))">${b.rows.sort((a, c) => c.points - a.points).map((r, i) => `
    <div class="card ${r.paceLight ? `edge-${r.paceLight}` : ''}">
      <div class="card-top"><span class="rank">${i + 1}</span><span class="nm">${esc(r.name)}</span></div>
      <div class="card-mid">${paceGauge(r.pace, b.paceGreen, b.paceYellow, { dark: true, size: 230 })}
        <div class="pts"><b>${fmt(r.points, 0)}</b><span>points today</span>${chip(r.paceLight, r.paceLight ? { green: 'On pace', yellow: 'Pick it up', red: 'Behind' }[r.paceLight] : 'Not started')}</div></div>
      <div class="card-bot"><span>${r.packages} packages · ${r.units} items</span><span>${r.first ? `Started ${clock(r.first, b.timezone)}` : 'No label yet'}</span>${r.mistakes ? `<span class="mk">${r.mistakes} mistake${r.mistakes > 1 ? 's' : ''}</span>` : ''}</div>
    </div>`).join('')}</div>`;
}

/** This week: ranked bars. */
function weekView(b) {
  const rows = [...b.weekRows].filter(r => r.packages > 0 || r.points > 0).sort((a, c) => c.points - a.points);
  const max = Math.max(1, ...rows.map(r => r.points));
  return `<div class="week">${rows.map((r, i) => `
    <div class="wrow"><span class="rank">${i + 1}</span><span class="nm">${esc(r.name)}</span>
      <span class="track"><span class="fill" style="width:${(r.points / max) * 100}%"></span></span>
      <b>${fmt(r.points, 0)}</b><span class="sub">${r.packages} pkgs · ${r.pace == null ? '—' : fmt(r.pace, 1)}/h</span>${chip(r.overall)}</div>`).join('') || '<p class="empty">Nothing shipped this week yet.</p>'}</div>`;
}

/** Draw the whole board. */
function draw(b) {
  const t = b.team;
  root.innerHTML = `
    <header class="bhead">
      <div><span class="eyebrow">Sawzilla · ${showWeek ? 'This week' : 'Today'}</span>
        <h1>${new Date(b.generatedAt).toLocaleDateString('en-US', { weekday: 'long', month: 'long', day: 'numeric', timeZone: b.timezone })}</h1></div>
      <div class="bmeta"><span class="clock">${clock(Date.now(), b.timezone)}</span><span>Updated ${ago(b.generatedAt)}</span>
        ${inApp ? '<button id="exit" class="exit">Close (Esc)</button>' : ''}</div>
    </header>
    <div class="btiles">
      <div class="btile"><span>Shipped today</span><b>${fmt(t.packages)}</b></div>
      <div class="btile"><span>Same-day out</span><b>${t.sameDay.shipped}<em> / ${t.sameDay.eligible + t.sameDay.pending}</em></b><small>${t.sameDay.pending} still to go</small></div>
      <div class="btile tile-${t.backlogLight}"><span>Oldest order waiting</span><b>${hrs(t.backlog.oldestHours)}</b><small>${t.backlog.waiting} waiting · ${t.backlog.over2days} over 2 days</small></div>
      <div class="btile"><span>This week</span><b>${fmt(t.weekPackages)}</b><small>packages</small></div>
    </div>
    <main class="bmain">${showWeek ? weekView(b) : todayView(b)}</main>
    <footer class="bfoot">Points: 1 per package + more for bigger orders. Dial = points per hour: <span class="k red">red</span> under ${b.paceYellow} · <span class="k yellow">yellow</span> ${b.paceYellow}–${b.paceGreen} · <span class="k green">green</span> ${b.paceGreen}+</footer>`;
  document.getElementById('exit')?.addEventListener('click', () => window.sz.closeBoard());
}

/** Fetch and redraw; keep the last good board on screen if a fetch fails. */
async function refresh() {
  try {
    last = await getBoard();
    draw(last);
  } catch (e) {
    if (last) draw(last);
    else root.innerHTML = `<p class="empty">Can't reach the scoreboard: ${esc(e.message)}</p>`;
  }
}

document.addEventListener('keydown', e => { if (e.key === 'Escape' && inApp) window.sz.closeBoard(); });
if (inApp) window.sz.onDataChanged(refresh);
setInterval(refresh, 60_000);
setInterval(() => { showWeek = !showWeek; if (last) draw(last); }, 20_000);
setInterval(() => { const c = document.querySelector('.clock'); if (c && last) c.textContent = clock(Date.now(), last.timezone); }, 15_000);
refresh();

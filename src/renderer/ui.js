// Small helpers every screen uses: escaping, number/time formats, status
// chips, toasts and tooltips.

import { formatClock } from '../shared/time.js';

export const $ = sel => document.querySelector(sel);

/** Escape text for safe use inside HTML. */
export const esc = v => String(v ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));

/** 1234 -> "1,234"; null -> "—". */
export const fmt = (v, d = 0) => (v == null || !isFinite(v) ? '—' : Number(v).toLocaleString('en-US', { minimumFractionDigits: d, maximumFractionDigits: d }));

/** 0.953 -> "95%". */
export const pct = r => (r == null ? '—' : `${Math.round(r * 100)}%`);

/** Hours as "6.5 h" or "26 h". */
export const hrs = h => (h == null ? '—' : `${h < 10 ? h.toFixed(1) : Math.round(h)} h`);

/** Minutes after midnight -> "8:47 AM". */
export function clockFromMinutes(m) {
  if (m == null) return '—';
  const h = Math.floor(m / 60), mi = Math.round(m % 60);
  return `${h % 12 || 12}:${String(mi).padStart(2, '0')} ${h < 12 ? 'AM' : 'PM'}`;
}

/** A moment (ms or ISO) -> "8:47 AM" in the warehouse time zone. */
export const clock = (t, tz) => (t == null ? '—' : formatClock(t, tz));

/** "HH:MM" (24h) -> "8 AM" / "1:30 PM". */
export function timeLabel(t) {
  if (!t) return '';
  const [h, m] = String(t).split(':').map(Number);
  return `${h % 12 || 12}${m ? `:${String(m).padStart(2, '0')}` : ''} ${h < 12 ? 'AM' : 'PM'}`;
}

/** "Updated 4 min ago". */
export function ago(ms) {
  if (!ms) return 'never';
  const m = Math.round((Date.now() - ms) / 60000);
  if (m < 1) return 'just now';
  if (m < 60) return `${m} min ago`;
  const h = Math.round(m / 60);
  return h < 24 ? `${h} h ago` : `${Math.round(h / 24)} days ago`;
}

const LIGHT = {
  green: { icon: '✓', word: 'Green' },
  yellow: { icon: '!', word: 'Yellow' },
  red: { icon: '✕', word: 'Red' },
};

/** Status chip: icon + word + color, so color is never the only signal. */
export function chip(light, word) {
  if (!light) return '<span class="chip chip-none">No data</span>';
  return `<span class="chip chip-${light}"><i aria-hidden="true">${LIGHT[light].icon}</i>${esc(word || LIGHT[light].word)}</span>`;
}

/** A small colored dot with a text title (used next to a number that is itself the label). */
export const dot = light => `<span class="dot dot-${light || 'none'}" title="${light ? LIGHT[light].word : 'No data'}"></span>`;

/** Short date "Tue Dec 2" from "2026-12-02". */
export const shortDate = d => new Date(`${d}T12:00:00Z`).toLocaleDateString('en-US', { weekday: 'short', month: 'short', day: 'numeric', timeZone: 'UTC' });

/** Range label for a period. */
export function periodLabel(r) {
  const f = d => new Date(`${d}T12:00:00Z`).toLocaleDateString('en-US', { month: 'short', day: 'numeric', timeZone: 'UTC' });
  if (r.kind === 'day') return r.offset === 0 ? `Today · ${shortDate(r.from)}` : r.offset === -1 ? `Yesterday · ${shortDate(r.from)}` : shortDate(r.from);
  if (r.kind === 'week') return `Week of ${f(r.from)} – ${f(r.to)}`;
  return new Date(`${r.from}T12:00:00Z`).toLocaleDateString('en-US', { month: 'long', year: 'numeric', timeZone: 'UTC' });
}

/** Brief message at the bottom of the screen. */
export function toast(msg, bad = false) {
  const t = document.createElement('div');
  t.className = `toast${bad ? ' bad' : ''}`;
  t.textContent = msg;
  document.body.append(t);
  setTimeout(() => t.remove(), 3500);
}

/** Show a tooltip near the mouse for any element with data-tip. */
export function enableTips(root = document) {
  let tip = null;
  root.addEventListener('mousemove', e => {
    const el = e.target.closest('[data-tip]');
    if (!el) { tip?.remove(); tip = null; return; }
    if (!tip) { tip = document.createElement('div'); tip.className = 'tip'; document.body.append(tip); }
    tip.textContent = el.dataset.tip;
    const x = Math.min(e.clientX + 14, window.innerWidth - tip.offsetWidth - 8);
    tip.style.left = `${x}px`;
    tip.style.top = `${e.clientY + 16}px`;
  });
  root.addEventListener('mouseleave', () => { tip?.remove(); tip = null; }, true);
}

/** Show an email exactly as it will be sent, in a sandboxed frame. */
export function showEmailPreview(msg, title = 'Email preview') {
  const back = document.createElement('div');
  back.className = 'modal-back';
  back.innerHTML = `<div class="modal" role="dialog" aria-label="${esc(title)}">
    <header><div><b>${esc(title)}</b><div class="small muted">Subject: ${esc(msg.subject)}</div></div><button class="btn ghost small" id="mClose">Close ✕</button></header>
    <iframe sandbox="" title="${esc(title)}"></iframe></div>`;
  back.querySelector('iframe').srcdoc = msg.html;
  const close = () => back.remove();
  back.querySelector('#mClose').onclick = close;
  back.onclick = e => { if (e.target === back) close(); };
  document.body.append(back);
}

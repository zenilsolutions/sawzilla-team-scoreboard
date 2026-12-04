// The email reports: one for each person (their own numbers, the week and
// month so far, where they stand) and a team summary for the manager.
// Pure functions: scored data in, {subject, html, text} out. The same
// builders feed the in-app preview and the real send, so what Gus previews is
// exactly what goes out.
//
// Email HTML is old-fashioned on purpose (tables, inline styles): that's what
// phone and desktop mail apps all display the same way.

import { periodReport, scorePeople, withDefaults, EXCUSE_REASONS } from './metrics.js';
import { formatClock, weekday, addDays, mondayOf } from './time.js';
import { emailSettings } from './schedule.js';

// Status colors, always shown with an icon and a word (never color alone).
const LIGHT = {
  green: { bg: '#0aac23', ink: '#ffffff', icon: '✓', word: 'On target' },
  yellow: { bg: '#fbb315', ink: '#1d1d1d', icon: '!', word: 'Close: watch it' },
  red: { bg: '#dc3c3d', ink: '#ffffff', icon: '✕', word: 'Behind' },
};
const INK = '#1d2428', MUTED = '#5f6b72', LINE = '#e3e7ea', ACCENT = '#c8102e';
const DAY_NAMES = ['Sunday', 'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday'];

// ---------- small formatters ----------

const esc = v => String(v ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const num = (v, d = 0) => (v == null || !isFinite(v) ? '—' : Number(v).toLocaleString('en-US', { minimumFractionDigits: d, maximumFractionDigits: d }));
const dayLabel = d => new Date(`${d}T12:00:00Z`).toLocaleDateString('en-US', { weekday: 'short', month: 'short', day: 'numeric', timeZone: 'UTC' });
const monthDay = d => new Date(`${d}T12:00:00Z`).toLocaleDateString('en-US', { month: 'short', day: 'numeric', timeZone: 'UTC' });
const monthName = d => new Date(`${d}T12:00:00Z`).toLocaleDateString('en-US', { month: 'long', year: 'numeric', timeZone: 'UTC' });
const firstName = name => String(name || '').replace(/\(.*?\)/g, '').trim().split(/\s+/)[0] || 'there';
const timeLabel = t => { if (!t) return ''; const [h, m] = t.split(':').map(Number); return `${h % 12 || 12}${m ? `:${String(m).padStart(2, '0')}` : ''} ${h < 12 ? 'AM' : 'PM'}`; };

/** The colored status pill used in every email. */
function pill(light, word) {
  if (!light) return `<span style="display:inline-block;padding:4px 10px;border-radius:999px;background:${LINE};color:${MUTED};font-weight:700">No work counted</span>`;
  const l = LIGHT[light];
  return `<span style="display:inline-block;padding:4px 12px;border-radius:999px;background:${l.bg};color:${l.ink};font-weight:700">${l.icon} ${esc(word || l.word)}</span>`;
}

/** Plain-text status, for the text version and subjects. */
const plainLight = light => (light ? `${LIGHT[light].icon} ${LIGHT[light].word}` : 'No work counted');

/** The page around every email. */
function frame(title, inner, footer) {
  return `<!DOCTYPE html><html><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>${esc(title)}</title></head>
<body style="margin:0;padding:0;background:#f3f5f6;font-family:Segoe UI,Helvetica,Arial,sans-serif;color:${INK}">
<table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="background:#f3f5f6"><tr><td align="center" style="padding:16px 8px">
<table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="max-width:600px;background:#ffffff;border-radius:12px;border:1px solid ${LINE}">
<tr><td style="padding:14px 20px;border-bottom:3px solid ${ACCENT};font-size:15px;font-weight:700">Sawzilla <span style="color:${ACCENT}">Scoreboard</span></td></tr>
<tr><td style="padding:20px">${inner}</td></tr>
<tr><td style="padding:14px 20px;border-top:1px solid ${LINE};font-size:12px;color:${MUTED};line-height:1.5">${footer}</td></tr>
</table></td></tr></table></body></html>`;
}

/** A row of big numbers. cells = [[label, value, sub], ...] */
function numbers(cells) {
  return `<table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="margin:14px 0"><tr>${cells.map(([label, value, sub]) => `
    <td style="padding:10px;border:1px solid ${LINE};border-radius:8px;text-align:center;width:${Math.floor(100 / cells.length)}%">
      <div style="font-size:12px;color:${MUTED}">${esc(label)}</div>
      <div style="font-size:24px;font-weight:800;margin-top:2px">${esc(value)}</div>
      ${sub ? `<div style="font-size:11px;color:${MUTED}">${esc(sub)}</div>` : ''}</td>`).join('<td style="width:6px"></td>')}</tr></table>`;
}

/** A small table. head = [..], rows = [[..], ..] (cells are already HTML). */
function table(head, rows) {
  return `<table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="border-collapse:collapse;font-size:13px;margin:8px 0 14px">
    <tr>${head.map((h, i) => `<th style="text-align:${i ? 'right' : 'left'};padding:6px 6px;border-bottom:2px solid ${LINE};color:${MUTED};font-weight:600">${esc(h)}</th>`).join('')}</tr>
    ${rows.map(r => `<tr>${r.map((c, i) => `<td style="text-align:${i ? 'right' : 'left'};padding:6px 6px;border-bottom:1px solid ${LINE}">${c}</td>`).join('')}</tr>`).join('')}
  </table>`;
}

const h2 = t => `<h2 style="font-size:16px;margin:18px 0 4px">${esc(t)}</h2>`;
const p = (t, muted) => `<p style="margin:6px 0;font-size:14px;line-height:1.5;${muted ? `color:${MUTED}` : ''}">${t}</p>`;

// ---------- what the numbers mean, in words ----------

/** Short reasons behind a person's color, worst first. */
function reasons(row, s, kind) {
  const out = [];
  if (row.paceJudged != null) {
    const target = `green is ${num(s.paceGreen, 1)}+`;
    const setAside = row.setAsideDays?.length ? ` (slowest day set aside: ${row.setAsideDays.map(dayLabel).join(', ')})` : '';
    out.push({ light: row.paceLight, text: `Pace ${num(row.paceJudged, 1)} points an hour, ${target}${setAside}` });
  } else if (row.excusedDays) {
    out.push({ light: null, text: 'Excused by Gus, so pace isn\'t counted' });
  }
  if (row.mistakes) out.push({ light: row.mistakesLight, text: `${row.mistakes} mistake${row.mistakes > 1 ? 's' : ''}: ${row.mistakeList.map(m => `order ${m.orderNumber || '?'}`).slice(0, 3).join(', ')}` });
  else if (row.packages) out.push({ light: 'green', text: 'No mistakes' });
  if (row.person.startTime && row.avgFirstMinutes != null) {
    const first = `${Math.floor(row.avgFirstMinutes / 60) % 12 || 12}:${String(Math.round(row.avgFirstMinutes % 60)).padStart(2, '0')} ${row.avgFirstMinutes < 720 ? 'AM' : 'PM'}`;
    out.push({
      light: row.onTimeLight,
      text: kind === 'day'
        ? (row.lateDays ? `First label ${first}: later than ${timeLabel(row.person.startTime)} + ${s.startGraceMin} min` : `First label ${first}: on time`)
        : (row.lateDays ? `Late ${row.lateDays} of ${row.daysWorked} days` : 'On time every day'),
    });
  }
  const order = { red: 0, yellow: 1, green: 2, null: 3 };
  return out.sort((a, b) => order[a.light] - order[b.light]);
}

/** One person's row, rank and the report it came from, for a period. */
function personPeriod(data, personId, kind, offset, nowMs) {
  const r = periodReport(data, kind, offset, nowMs);
  const row = r.rows.find(x => x.person.id === personId) || null;
  const ranked = r.rows.filter(x => x.points > 0);
  const rank = row && row.points > 0 ? ranked.findIndex(x => x.person.id === personId) + 1 : null;
  return { r, row, rank, of: ranked.length };
}

/** Did this person do anything counted in this period? */
const worked = row => !!row && (row.packages > 0 || row.picked > 0 || row.points > 0);

const FAIRNESS_NOTE = 'How it\'s scored: every package earns points sized to the order (1 point, +0.5 for each extra part, +0.1 for each extra unit). Picker and packer split the points. Pace is points per hour, read from your label times. Over a week, your slowest day is set aside, one late day or one mistake is a heads-up, not a red. If a day wasn\'t normal (receiving, phones, training), tell Gus: he can excuse it so it doesn\'t count against your pace.';

// ---------- the person email ----------

/**
 * One person's email. kind: 'daily' (today + week and month so far),
 * 'weekly' (last week, final), 'monthly' (last month, final).
 * Returns null when they did no counted work in the period (day off).
 */
export function buildPersonEmail(data, personId, kind, nowMs = Date.now()) {
  const s = withDefaults(data.settings);
  const e = emailSettings(s);
  const period = kind === 'daily' ? 'day' : kind === 'weekly' ? 'week' : 'month';
  const offset = kind === 'daily' ? 0 : -1;
  const main = personPeriod(data, personId, period, offset, nowMs);
  if (!worked(main.row)) return null;
  const { row, r } = main;
  const who = firstName(row.person.name);
  const title = kind === 'daily' ? `${DAY_NAMES[weekday(r.from)]}, ${monthDay(r.from)}`
    : kind === 'weekly' ? `week of ${monthDay(r.from)} – ${monthDay(addDays(r.from, 6))}` : monthName(r.from);
  const subject = `${who}, your ${kind === 'daily' ? DAY_NAMES[weekday(r.from)] : title}: ${plainLight(row.overall)} · ${num(row.points, 0)} points`;

  const why = reasons(row, s, period);
  const rankLine = e.includeRank && main.rank ? `#${main.rank} of ${main.of} on work points ${kind === 'daily' ? 'today' : kind === 'weekly' ? 'that week' : 'that month'}` : '';
  let html = `${p(`Hi ${esc(who)}, here's your ${esc(title)}.`)}
    <div style="margin:12px 0">${pill(row.overall)}</div>
    <ul style="margin:6px 0 0;padding-left:18px;font-size:14px;line-height:1.6">${why.map(w => `<li>${w.light ? `<b style="color:${LIGHT[w.light].bg === '#fbb315' ? '#8a5a00' : LIGHT[w.light].bg}">${LIGHT[w.light].icon}</b> ` : ''}${esc(w.text)}</li>`).join('')}</ul>
    ${numbers([
      ['Work points', num(row.points, 0), `${num(row.packPoints, 0)} packing · ${num(row.pickPoints, 0)} picking`],
      ['Packages', num(row.packages), `${num(row.units)} items · ${num(row.picked)} picked`],
      ['Pace / hour', num(row.paceJudged ?? row.pace, 1), `green ${num(s.paceGreen, 1)}+`],
      ['Mistakes', num(row.mistakes), row.packages ? `${num(row.accuracy * 100, 1)}% right` : ''],
    ])}
    ${rankLine ? p(`<b>Where you stand:</b> ${esc(rankLine)}.`) : ''}`;
  let text = `Hi ${who}, here's your ${title}.\n\nStatus: ${plainLight(row.overall)}\n${why.map(w => `- ${w.text}`).join('\n')}\n\nWork points ${num(row.points, 0)} · Packages ${num(row.packages)} · Pace ${num(row.paceJudged ?? row.pace, 1)}/hour · Mistakes ${row.mistakes}\n${rankLine ? `Where you stand: ${rankLine}.\n` : ''}`;

  if (kind === 'daily') {
    const d = row.days[r.from];
    if (d?.read) {
      html += p(`On the clock about ${num(d.read.hours, 1)} hours (from your first label at ${formatClock(d.read.first, s.timezone)} to your last at ${formatClock(d.read.last, s.timezone)}, minus ${d.read.breaks} break${d.read.breaks === 1 ? '' : 's'} over ${s.gapMinutes} min).${d.excused ? ` <b>Excused: ${esc(EXCUSE_REASONS[d.excused] || d.excused)}</b>.` : ''}`, true);
    }
    const wk = personPeriod(data, personId, 'week', 0, nowMs);
    const mo = personPeriod(data, personId, 'month', 0, nowMs);
    html += h2('Your week so far');
    if (wk.row) {
      html += `<div style="margin:6px 0">${pill(wk.row.overall)}</div>${p(`${num(wk.row.points, 0)} points · ${num(wk.row.packages)} packages · pace ${num(wk.row.paceJudged ?? wk.row.pace, 1)} · ${wk.row.greenDays} of ${wk.row.judgedDays} days on target${e.includeRank && wk.rank ? ` · #${wk.rank} of ${wk.of}` : ''}`)}`;
      if (wk.row.setAsideDays?.length) html += p(`Your slowest day (${wk.row.setAsideDays.map(dayLabel).join(', ')}) is set aside for the week's color. One off day doesn't make a bad week.`, true);
      text += `\nWeek so far: ${plainLight(wk.row.overall)} · ${num(wk.row.points, 0)} points · ${wk.row.greenDays} of ${wk.row.judgedDays} days on target\n`;
    }
    if (mo.row) {
      html += h2(`${monthName(mo.r.from).split(' ')[0]} so far`);
      html += p(`${num(mo.row.points, 0)} points · ${num(mo.row.packages)} packages · ${mo.row.mistakes} mistake${mo.row.mistakes === 1 ? '' : 's'} · ${pill(mo.row.overall)}`);
      text += `Month so far: ${num(mo.row.points, 0)} points · ${num(mo.row.packages)} packages · ${mo.row.mistakes} mistakes\n`;
    }
  } else {
    // A day-by-day (week) or week-by-week (month) breakdown.
    const lines = kind === 'weekly'
      ? Object.keys(row.days).sort().map(day => {
          const d = row.days[day];
          const note = d.excused ? `Excused: ${EXCUSE_REASONS[d.excused] || d.excused}` : row.setAsideDays.includes(day) ? 'Set aside (slowest day)' : d.late ? 'Late start' : '';
          return [esc(dayLabel(day)), num(d.packages), num(d.points, 0), d.pace != null ? num(d.pace, 1) : '—', d.paceLight ? LIGHT[d.paceLight].icon : '', esc(note)];
        })
      : weeksOf(r).map(w => {
          const x = personPeriodFor(data, personId, w.days, nowMs);
          return x ? [esc(`Week of ${monthDay(w.from)}`), num(x.packages), num(x.points, 0), x.paceJudged != null ? num(x.paceJudged, 1) : '—', x.overall ? LIGHT[x.overall].icon : '', ''] : null;
        }).filter(Boolean);
    html += h2(kind === 'weekly' ? 'Day by day' : 'Week by week');
    html += table([kind === 'weekly' ? 'Day' : 'Week', 'Packages', 'Points', 'Pace', '', ''], lines);
    if (row.setAsideDays?.length) html += p(`Your slowest day${row.setAsideDays.length > 1 ? 's' : ''} (${row.setAsideDays.map(dayLabel).join(', ')}) ${row.setAsideDays.length > 1 ? 'are' : 'is'} set aside for the color. One off day doesn't make a bad ${kind === 'weekly' ? 'week' : 'month'}.`, true);
    html += p(`${row.greenDays} of ${row.judgedDays} days on target.`);
    text += `\n${row.greenDays} of ${row.judgedDays} days on target.\n`;
  }

  html += p(esc(FAIRNESS_NOTE), true);
  const footer = `Sent to ${esc(row.person.name)} by Sawzilla Scoreboard. Numbers come from ShipStation labels and Shopify returns. Questions about a number? Ask Gus.`;
  text += `\n${FAIRNESS_NOTE}\n\nQuestions about a number? Ask Gus.`;
  return { subject, html: frame(subject, html, footer), text };
}

/** Monday-to-Sunday weeks that overlap a month report, clipped to the month. */
function weeksOf(r) {
  const out = [];
  for (let mon = mondayOf(r.from); mon <= r.to; mon = addDays(mon, 7)) {
    const days = [];
    for (let i = 0; i < 7; i++) { const d = addDays(mon, i); if (d >= r.from && d <= r.to && d <= r.today) days.push(d); }
    if (days.length) out.push({ from: days[0], days });
  }
  return out;
}

/** A person's row for an arbitrary list of days (null if they didn't work). */
function personPeriodFor(data, personId, days, nowMs) {
  const row = scorePeople(data, days, nowMs).rows.find(x => x.person.id === personId);
  return worked(row) ? row : null;
}

// ---------- the team email (for the manager) ----------

/** The manager's team summary for the same periods as the person emails. */
export function buildTeamEmail(data, kind, nowMs = Date.now()) {
  const s = withDefaults(data.settings);
  const period = kind === 'daily' ? 'day' : kind === 'weekly' ? 'week' : 'month';
  const r = periodReport(data, period, kind === 'daily' ? 0 : -1, nowMs);
  const rows = r.rows.filter(worked);
  const count = l => rows.filter(x => x.overall === l).length;
  const title = kind === 'daily' ? dayLabel(r.from) : kind === 'weekly' ? `Week of ${monthDay(r.from)} – ${monthDay(addDays(r.from, 6))}` : monthName(r.from);
  const subject = `Team ${kind === 'daily' ? 'today' : kind === 'weekly' ? 'last week' : 'last month'} (${title}): ${num(r.team.packages)} packages · ${count('green')} green, ${count('yellow')} yellow, ${count('red')} red`;
  const html = `${p(`Team summary for <b>${esc(title)}</b>.`)}
    ${numbers([
      ['Packages', num(r.team.packages), `${num(r.team.units)} items`],
      ['Same-day', r.team.sameDay.rate == null ? '—' : `${Math.round(r.team.sameDay.rate * 100)}%`, `${r.team.sameDay.shipped} of ${r.team.sameDay.eligible}`],
      ['Mistakes', num(r.team.mistakes), ''],
    ])}
    ${table(['Name', 'Status', 'Points', 'Packages', 'Pace', 'Mistakes', 'Late'], rows.map(x => [
      `<b>${esc(x.person.name)}</b>`, x.overall ? `${LIGHT[x.overall].icon} ${esc(LIGHT[x.overall].word)}` : '—',
      num(x.points, 0), num(x.packages), x.paceJudged != null ? num(x.paceJudged, 1) : '—', num(x.mistakes),
      x.person.startTime ? num(x.lateDays) : '—',
    ]))}
    ${r.unlinked ? p(`${r.unlinked} packages were printed by ShipStation logins not on the team. Open the app → Settings to add them.`, true) : ''}
    ${p('Pace targets: green ' + num(s.paceGreen, 1) + '+ points an hour, yellow ' + num(s.paceYellow, 1) + '+. Weekly and monthly colors set aside each person\'s slowest day.', true)}`;
  const text = `Team summary for ${title}\nPackages ${num(r.team.packages)} · Mistakes ${r.team.mistakes}\n\n${rows.map(x => `${x.person.name}: ${plainLight(x.overall)} · ${num(x.points, 0)} points · ${num(x.packages)} packages · pace ${x.paceJudged != null ? num(x.paceJudged, 1) : '—'} · ${x.mistakes} mistakes`).join('\n')}`;
  return { subject, html: frame(subject, html, 'Sent by Sawzilla Scoreboard to the manager. Each person also got their own email.'), text };
}

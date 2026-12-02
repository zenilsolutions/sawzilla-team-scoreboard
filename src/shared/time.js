// Time helpers. Everything the scoreboard counts ("today", "before the
// cutoff", "late") is in the warehouse's local time zone, while the database
// stores UTC. Dates as plain strings are 'YYYY-MM-DD' in warehouse time.

const formatters = new Map();

function formatter(tz) {
  if (!formatters.has(tz)) {
    formatters.set(tz, new Intl.DateTimeFormat('en-US', {
      timeZone: tz, hourCycle: 'h23',
      year: 'numeric', month: '2-digit', day: '2-digit',
      hour: '2-digit', minute: '2-digit', second: '2-digit',
    }));
  }
  return formatters.get(tz);
}

const pad = n => String(n).padStart(2, '0');

export function parts(date, tz) {
  const o = {};
  for (const p of formatter(tz).formatToParts(new Date(date))) o[p.type] = p.value;
  return { y: +o.year, m: +o.month, d: +o.day, h: +o.hour, mi: +o.minute, s: +o.second };
}

export function localDate(date, tz) {
  const p = parts(date, tz);
  return `${p.y}-${pad(p.m)}-${pad(p.d)}`;
}

export function localMinutes(date, tz) {
  const p = parts(date, tz);
  return p.h * 60 + p.mi;
}

function offsetMs(utcMs, tz) {
  const p = parts(utcMs, tz);
  return Date.UTC(p.y, p.m - 1, p.d, p.h, p.mi, p.s) - Math.floor(utcMs / 1000) * 1000;
}

// Wall-clock time in `tz` -> the real instant.
export function zonedToUtc(y, m, d, h, mi, s, tz) {
  const guess = Date.UTC(y, m - 1, d, h, mi, s);
  let t = guess - offsetMs(guess, tz);
  t = guess - offsetMs(t, tz);
  return new Date(t);
}

export function dayStartUtc(dateStr, tz) {
  const [y, m, d] = dateStr.split('-').map(Number);
  return zonedToUtc(y, m, d, 0, 0, 0, tz);
}

export function addDays(dateStr, n) {
  const [y, m, d] = dateStr.split('-').map(Number);
  return new Date(Date.UTC(y, m - 1, d + n)).toISOString().slice(0, 10);
}

// 0 = Sunday ... 6 = Saturday
export const weekday = dateStr => new Date(dateStr + 'T00:00:00Z').getUTCDay();

export function mondayOf(dateStr) {
  const wd = weekday(dateStr);
  return addDays(dateStr, wd === 0 ? -6 : 1 - wd);
}

export function parseTime(t) {
  const [h, m] = String(t).split(':').map(Number);
  return h * 60 + (m || 0);
}

// Hours between two instants, skipping days the warehouse is closed, so an
// order paid Friday night and shipped Monday morning isn't charged the weekend.
export function businessHours(start, end, tz, workdays) {
  let s = new Date(start).getTime();
  const e = new Date(end).getTime();
  if (!(e > s)) return 0;
  let total = 0;
  let day = localDate(s, tz);
  for (let i = 0; i < 400; i++) {
    const next = dayStartUtc(addDays(day, 1), tz).getTime();
    const segEnd = Math.min(e, next);
    if (workdays.includes(weekday(day))) total += segEnd - s;
    if (e <= next) break;
    s = next;
    day = addDays(day, 1);
  }
  return total / 3.6e6;
}

export function formatClock(date, tz) {
  const p = parts(date, tz);
  const h12 = p.h % 12 || 12;
  return `${h12}:${pad(p.mi)} ${p.h < 12 ? 'AM' : 'PM'}`;
}

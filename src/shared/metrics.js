// The scoreboard's math. Pure functions: data in, numbers and colors out.
// Used by the app window, the floor board and the shop-floor share link, so
// every screen shows the same numbers. Nothing in here touches the network.
//
// How a person is scored (see README "How the numbers are made"):
//   1. Every package shipped earns WORK POINTS sized to the order:
//      1 point for the package, + extra for each extra different part (another
//      trip to the shelf) and a little for each extra unit of the same part.
//      So a guy packing big multi-part orders isn't beaten by a guy packing
//      only one-part orders.
//   2. Points are split between the PICKER (the person the order is assigned to
//      in ShipStation) and the PACKER (the person who printed the label). If
//      it's the same person, they get all of it.
//   3. PACE = points per working hour. Working hours are read from the label
//      times: first label to last label, minus breaks longer than the gap
//      limit, plus a small allowance for picking the first order.
//   4. MISTAKES = returns/reships traced back to the order + mistakes Gus logs.
//   5. ON TIME = first label of the day vs the person's start time.
//   6. FAIR TO AN OFF DAY: a day Gus excuses (receiving, phone duty, training,
//      sick) keeps its points but leaves the clock out. In a week or month the
//      color sets aside each person's slowest day (one per 5 days worked), and
//      one late day or one mistake is never worse than yellow.
//
// Data shape (built by the main process from ShipStation + Shopify):
//   settings   see DEFAULT_SETTINGS
//   people     [{id, name, active, ssUserIds:[], shopifyNames:[], startTime:'08:00'|'', workdays:[1..6]|null}]
//   shipments  [{id, orderId, orderNumber, userId, at, voided, isReturn, units, lines}]
//   orders     [{id, orderNumber, paidAt, status, assignedUserId, units, lines, tagIds:[], shipKey}]
//   mistakes   [{id, personId, orderNumber, kind, date, note, source}]   (already resolved to people)
//   excused    {'personId|YYYY-MM-DD': {reason, note}}   days Gus took off the clock

import { uid } from './ids.js';
import { localDate, localMinutes, businessHours, addDays, weekday, parseTime, mondayOf } from './time.js';

export const DEFAULT_SETTINGS = {
  timezone: 'America/Chicago',
  workdays: [1, 2, 3, 4, 5],
  cutoff: '13:00',
  weights: { base: 1, extraLine: 0.5, extraUnit: 0.1 },
  splitPickPack: true,
  paceGreen: 9,
  paceYellow: 7,
  gapMinutes: 20,
  firstPickAllowanceMin: 15,
  startGraceMin: 45,
  mistakesPer100Green: 0.5,
  mistakesPer100Yellow: 1.0,
  sameDayGreen: 0.95,
  sameDayYellow: 0.85,
  shipHoursGreen: 24,
  shipHoursYellow: 36,
  ignoreItemPattern: 'manual|diagram|bulletin',
};

const LIGHTS = ['green', 'yellow', 'red'];
export const UNLINKED = 'unlinked';

// ---------- small helpers ----------

/** The worst of several green/yellow/red lights; null lights are skipped. */
export function worst(...lights) {
  const real = lights.filter(Boolean);
  if (!real.length) return null;
  return real.reduce((a, b) => (LIGHTS.indexOf(b) > LIGHTS.indexOf(a) ? b : a));
}

/** Light for a number where higher is better (pace, same-day %). */
export const lightHigh = (v, green, yellow) =>
  v == null ? null : v >= green ? 'green' : v >= yellow ? 'yellow' : 'red';

/** Light for a number where lower is better (mistakes, hours to ship). */
export const lightLow = (v, green, yellow) =>
  v == null ? null : v <= green ? 'green' : v <= yellow ? 'yellow' : 'red';

/** Merge saved settings over the defaults (weights merged one level deep). */
export function withDefaults(settings = {}) {
  return { ...DEFAULT_SETTINGS, ...settings, weights: { ...DEFAULT_SETTINGS.weights, ...(settings.weights || {}) } };
}

/**
 * Work points for one package, sized to the order.
 * 1 part = base. Each extra different part adds extraLine; each extra unit of
 * a part already counted adds extraUnit.
 */
export function orderPoints(lines, units, w = DEFAULT_SETTINGS.weights) {
  const l = Math.max(1, lines || 1);
  const u = Math.max(l, units || l);
  return w.base + w.extraLine * (l - 1) + w.extraUnit * (u - l);
}

/** Every date string from `from` to `to`, inclusive. */
export function dateRange(from, to) {
  const out = [];
  for (let d = from; d <= to; d = addDays(d, 1)) out.push(d);
  return out;
}

/**
 * The days covered by a period.
 * kind: 'day' | 'week' | 'month'; offset 0 = current, -1 = previous, ...
 */
export function periodDays(kind, offset, todayStr) {
  if (kind === 'day') {
    const d = addDays(todayStr, offset);
    return { from: d, to: d, days: [d] };
  }
  if (kind === 'week') {
    const mon = addDays(mondayOf(todayStr), 7 * offset);
    const to = addDays(mon, 6);
    return { from: mon, to, days: dateRange(mon, to) };
  }
  const [y, m] = todayStr.split('-').map(Number);
  const first = new Date(Date.UTC(y, m - 1 + offset, 1));
  const last = new Date(Date.UTC(first.getUTCFullYear(), first.getUTCMonth() + 1, 0));
  const from = first.toISOString().slice(0, 10);
  const to = last.toISOString().slice(0, 10);
  return { from, to, days: dateRange(from, to) };
}

/** Map a ShipStation user id to the person it belongs to. */
export function personResolver(people) {
  const m = new Map();
  for (const p of people) for (const u of p.ssUserIds || []) m.set(uid(u), p.id);
  return id => (uid(id) == null ? null : m.get(uid(id)) ?? UNLINKED);
}

/** Map a Shopify staff name (from refunds / order history) to a person. */
export function shopifyResolver(people) {
  const m = new Map();
  for (const p of people) {
    for (const n of [p.name, ...(p.shopifyNames || [])]) if (n) m.set(n.trim().toLowerCase(), p.id);
  }
  return name => (name ? m.get(String(name).trim().toLowerCase()) ?? null : null);
}

const countable = s => !s.voided && !s.isReturn;

// ---------- per package credit ----------

/**
 * Turn shipments into credited packages: who packed, who picked, points.
 * Only packages whose label day is in `wanted` are returned.
 */
export function creditPackages(data, wanted) {
  const s = withDefaults(data.settings);
  const who = personResolver(data.people);
  const orders = new Map(data.orders.map(o => [o.id, o]));
  const out = [];
  for (const sh of data.shipments) {
    if (!countable(sh)) continue;
    const day = localDate(sh.at, s.timezone);
    if (wanted && !wanted.has(day)) continue;
    const o = orders.get(sh.orderId);
    const lines = sh.lines || o?.lines || 1;
    const units = sh.units || o?.units || lines;
    const points = orderPoints(lines, units, s.weights);
    const packer = who(sh.userId) ?? UNLINKED;
    const assigned = o?.assignedUserId ? who(o.assignedUserId) : null;
    const picker = assigned && assigned !== UNLINKED ? assigned : packer;
    const split = s.splitPickPack && picker !== packer;
    out.push({
      shipmentId: sh.id, orderId: sh.orderId, orderNumber: sh.orderNumber, at: sh.at, day,
      lines, units, points, packer, picker,
      packPoints: split ? points / 2 : points,
      pickPoints: split ? points / 2 : 0,
    });
  }
  return out;
}

// ---------- the working day read from label times ----------

/**
 * Read one person's day from their label times (ms, any order).
 * Returns first/last label, breaks longer than the gap limit, estimated
 * working hours, and whether labels look batch-printed.
 */
export function readDay(times, s) {
  const t = [...times].sort((a, b) => a - b);
  if (!t.length) return null;
  const limit = s.gapMinutes * 60000;
  let working = s.firstPickAllowanceMin * 60000;
  let breaks = 0, breakMs = 0, longest = 0, quick = 0;
  for (let i = 1; i < t.length; i++) {
    const g = t[i] - t[i - 1];
    if (g > limit) { breaks++; breakMs += g; } else working += g;
    if (g > longest) longest = g;
    if (g < 20000) quick++;
  }
  return {
    first: t[0], last: t[t.length - 1], labels: t.length,
    breaks, breakMinutes: breakMs / 60000, longestGapMinutes: longest / 60000,
    hours: working / 3.6e6,
    batchPrinted: t.length >= 10 && quick / (t.length - 1) > 0.5,
  };
}

// ---------- the person scorecard ----------

function emptyRow(person) {
  return {
    person, packages: 0, units: 0, picked: 0, points: 0, pickPoints: 0, packPoints: 0,
    hours: 0, pacePoints: 0, days: {}, firstMinutes: [], lateDays: 0, scheduledDays: 0,
    breaks: 0, breakMinutes: 0, batchDays: 0, excusedDays: 0, mistakes: 0, mistakeList: [],
  };
}

/** One person's numbers for one day. */
const emptyDay = () => ({ points: 0, packPoints: 0, pickPoints: 0, packages: 0 });

/** Reasons Gus can give for taking a day off the clock. */
export const EXCUSE_REASONS = {
  receiving: 'Receiving / stocking',
  phones: 'Phones / customer service',
  training: 'Training someone',
  short: 'Half day / left early',
  sick: 'Sick or hurt',
  other: 'Other',
};

/** Was this person expected at work on this day? */
function isTheirWorkday(person, day, s) {
  const days = person.workdays?.length ? person.workdays : s.workdays;
  return days.includes(weekday(day));
}

/**
 * Score everyone for a set of days. Returns rows sorted by points, plus the
 * packages that couldn't be tied to a person.
 */
export function scorePeople(data, days, nowMs = Date.now()) {
  const s = withDefaults(data.settings);
  const wanted = new Set(days);
  const today = localDate(nowMs, s.timezone);
  const excused = data.excused || {};
  const rows = new Map(data.people.map(p => [p.id, emptyRow(p)]));
  const row = id => rows.get(id);
  const labelTimes = new Map();
  let unlinked = 0;

  for (const c of creditPackages(data, wanted)) {
    const packer = row(c.packer);
    if (!packer) { unlinked++; continue; }
    packer.packages++;
    packer.units += c.units;
    packer.packPoints += c.packPoints;
    const d = (packer.days[c.day] ??= emptyDay());
    d.points += c.packPoints; d.packPoints += c.packPoints; d.packages++;
    const key = `${c.packer}|${c.day}`;
    if (!labelTimes.has(key)) labelTimes.set(key, []);
    labelTimes.get(key).push(new Date(c.at).getTime());

    const picker = row(c.picker);
    if (picker) {
      picker.picked++;
      if (c.pickPoints) {
        picker.pickPoints += c.pickPoints;
        const pd = (picker.days[c.day] ??= emptyDay());
        pd.points += c.pickPoints; pd.pickPoints += c.pickPoints;
      }
    }
  }

  // The working day of each person, from their own label times. An excused
  // day keeps its points but stays off the clock: no pace, breaks or late.
  for (const [key, times] of labelTimes) {
    const [pid, day] = key.split('|');
    const r = row(pid);
    const read = readDay(times, s);
    const dd = r.days[day];
    dd.read = read;
    const ex = excused[`${pid}|${day}`];
    if (ex) { dd.excused = ex.reason || 'other'; r.excusedDays++; continue; }
    r.hours += read.hours;
    r.pacePoints += dd.packPoints;
    r.breaks += read.breaks;
    r.breakMinutes += read.breakMinutes;
    if (read.batchPrinted) r.batchDays++;
    dd.pace = read.hours >= 0.5 ? dd.packPoints / read.hours : null;
    dd.paceLight = lightHigh(dd.pace, s.paceGreen, s.paceYellow);
    const firstMin = localMinutes(read.first, s.timezone);
    r.firstMinutes.push(firstMin);
    if (r.person.startTime && isTheirWorkday(r.person, day, s) &&
        firstMin > parseTime(r.person.startTime) + s.startGraceMin) {
      r.lateDays++;
      dd.late = true;
    }
  }
  // Days they were expected but shipped nothing (and the day is over).
  for (const r of rows.values()) {
    if (!r.person.startTime) continue;
    for (const d of days) {
      if (d >= today || !isTheirWorkday(r.person, d, s)) continue;
      r.scheduledDays++;
    }
  }

  for (const m of data.mistakes || []) {
    if (!wanted.has(m.date)) continue;
    const r = row(m.personId);
    if (!r) continue;
    r.mistakes++;
    r.mistakeList.push(m);
  }

  const multiDay = days.length > 1;
  const out = [...rows.values()].filter(r => r.person.active !== false).map(r => finishRow(r, s, multiDay));
  out.sort((a, b) => b.points - a.points || b.packages - a.packages);
  return { rows: out, unlinked };
}

/**
 * Pace with the slowest off day(s) set aside, so one off day doesn't color a
 * whole week. Up to one day per 5 days worked is set aside (a week: 1, a
 * month: about 4), only days that weren't green themselves, and only when at
 * least 3 days count. Returns {pace, setAside: [days]}.
 */
export function forgivingPace(r) {
  const judged = Object.entries(r.days)
    .filter(([, d]) => d.read && !d.excused && d.read.hours >= 1 && d.packPoints > 0)
    .map(([day, d]) => ({ day, pts: d.packPoints, hrs: d.read.hours, off: d.paceLight !== 'green' }));
  if (judged.length < 3) return { pace: r.pace, setAside: [] };
  judged.sort((a, b) => a.pts / a.hrs - b.pts / b.hrs);
  const n = judged.slice(0, Math.max(1, Math.floor(judged.length / 5))).filter(d => d.off).length;
  if (!n) return { pace: r.pace, setAside: [] };
  const kept = judged.slice(n);
  const hrs = kept.reduce((a, d) => a + d.hrs, 0);
  const pace = hrs >= 0.5 ? kept.reduce((a, d) => a + d.pts, 0) / hrs : r.pace;
  if (r.pace == null || pace <= r.pace) return { pace: r.pace, setAside: [] };
  return { pace, setAside: judged.slice(0, n).map(d => d.day) };
}

/** Totals, rates and lights for one person's row. */
function finishRow(r, s, multiDay = false) {
  r.points = r.packPoints + r.pickPoints;
  r.daysWorked = Object.keys(r.days).filter(d => r.days[d].packages > 0 || r.days[d].points > 0).length;
  r.pace = r.hours >= 0.5 ? r.pacePoints / r.hours : null;
  r.pointsPerDay = r.daysWorked ? r.points / r.daysWorked : null;
  r.avgFirstMinutes = r.firstMinutes.length
    ? r.firstMinutes.reduce((a, b) => a + b, 0) / r.firstMinutes.length : null;
  r.mistakesPer100 = r.packages ? (r.mistakes / r.packages) * 100 : (r.mistakes ? Infinity : null);
  r.accuracy = r.packages ? Math.max(0, 1 - r.mistakes / r.packages) : null;

  // Days on target: of the days on the clock, how many were green on pace.
  const clocked = Object.values(r.days).filter(d => d.paceLight);
  r.judgedDays = clocked.length;
  r.greenDays = clocked.filter(d => d.paceLight === 'green').length;

  // A week or month is judged with the slowest day set aside (see forgivingPace).
  const fair = multiDay ? forgivingPace(r) : { pace: r.pace, setAside: [] };
  r.paceJudged = fair.pace;
  r.setAsideDays = fair.setAside;

  r.paceLight = r.paceJudged != null
    ? lightHigh(r.paceJudged, s.paceGreen, s.paceYellow)
    : r.pickPoints > 0 && !r.excusedDays ? lightHigh(r.pointsPerDay / 8, s.paceGreen, s.paceYellow) : null;
  // Mistakes are judged as a rate per 100 packages, but one mistake alone is
  // never worse than yellow: on a short day the rate would be harsh.
  const rateLight = lightLow(r.mistakesPer100, s.mistakesPer100Green, s.mistakesPer100Yellow);
  r.mistakesLight = !(r.packages || r.mistakes) ? null
    : r.mistakes === 0 ? 'green'
    : r.mistakes === 1 && rateLight === 'red' ? 'yellow'
    : rateLight;
  // Late: on a single day, late is red. Over a week or month, one late day per
  // 5 worked is a heads-up (yellow), more than that is red.
  const lateAllowed = multiDay ? Math.max(1, Math.floor(r.daysWorked / 5)) : 0;
  r.onTimeLight = r.person.startTime && r.daysWorked
    ? (r.lateDays === 0 ? 'green' : r.lateDays <= lateAllowed ? 'yellow' : 'red')
    : null;
  r.overall = worst(r.paceLight, r.mistakesLight, r.onTimeLight);
  return r;
}

// ---------- team numbers ----------

/** First label time (ms) for every order, ignoring voids and return labels. */
export function firstShipByOrder(shipments) {
  const m = new Map();
  for (const s of shipments) {
    if (!countable(s)) continue;
    const t = new Date(s.at).getTime();
    const cur = m.get(s.orderId);
    if (cur == null || t < cur) m.set(s.orderId, t);
  }
  return m;
}

/**
 * Same-day shipping: of orders paid on a workday before the cutoff, how many
 * got a label that same day. Today's unshipped ones are "still to go".
 */
export function sameDay(data, days, nowMs = Date.now()) {
  const s = withDefaults(data.settings);
  const cut = parseTime(s.cutoff);
  const first = firstShipByOrder(data.shipments);
  const wanted = new Set(days);
  const today = localDate(nowMs, s.timezone);
  let eligible = 0, shipped = 0, pending = 0;
  for (const o of data.orders) {
    if (!o.paidAt || o.status === 'cancelled' || o.status === 'awaiting_payment' || o.status === 'on_hold') continue;
    const d = localDate(o.paidAt, s.timezone);
    if (!wanted.has(d) || !s.workdays.includes(weekday(d))) continue;
    if (localMinutes(o.paidAt, s.timezone) >= cut) continue;
    const f = first.get(o.id);
    if (f == null && o.status === 'shipped') continue; // shipped outside ShipStation labels
    const onTime = f != null && localDate(f, s.timezone) === d;
    if (!onTime && d === today) { pending++; continue; }
    eligible++;
    if (onTime) shipped++;
  }
  return { eligible, shipped, pending, rate: eligible ? shipped / eligible : null };
}

/** Business hours from payment to first label, for orders shipped in `days`. */
export function timeToShip(data, days) {
  const s = withDefaults(data.settings);
  const first = firstShipByOrder(data.shipments);
  const wanted = new Set(days);
  const hours = [];
  for (const o of data.orders) {
    const f = first.get(o.id);
    if (f == null || !o.paidAt || !wanted.has(localDate(f, s.timezone))) continue;
    hours.push(businessHours(o.paidAt, f, s.timezone, s.workdays));
  }
  if (!hours.length) return { n: 0, avg: null, median: null };
  hours.sort((a, b) => a - b);
  const mid = hours.length >> 1;
  return {
    n: hours.length,
    avg: hours.reduce((a, b) => a + b, 0) / hours.length,
    median: hours.length % 2 ? hours[mid] : (hours[mid - 1] + hours[mid]) / 2,
  };
}

/** Orders waiting to ship right now, and how old the oldest is (business hours). */
export function backlog(data, nowMs = Date.now()) {
  const s = withDefaults(data.settings);
  let waiting = 0, over2days = 0, oldest = 0;
  for (const o of data.orders) {
    if (o.status !== 'awaiting_shipment' || !o.paidAt) continue;
    const age = businessHours(o.paidAt, nowMs, s.timezone, s.workdays);
    waiting++;
    if (age > 48) over2days++;
    if (age > oldest) oldest = age;
  }
  return { waiting, over2days, oldestHours: waiting ? oldest : null };
}

// ---------- screens ----------

/** Everything the dashboard shows for one period. */
export function periodReport(data, kind, offset, nowMs = Date.now()) {
  const s = withDefaults(data.settings);
  const today = localDate(nowMs, s.timezone);
  const p = periodDays(kind, offset, today);
  const scored = scorePeople(data, p.days, nowMs);
  const sd = sameDay(data, p.days, nowMs);
  const tts = timeToShip(data, p.days);
  const rows = scored.rows;
  return {
    kind, offset, ...p, today, rows, unlinked: scored.unlinked,
    team: {
      packages: rows.reduce((a, r) => a + r.packages, 0) + scored.unlinked,
      points: rows.reduce((a, r) => a + r.packPoints, 0),
      units: rows.reduce((a, r) => a + r.units, 0),
      mistakes: rows.reduce((a, r) => a + r.mistakes, 0),
      sameDay: sd,
      sameDayLight: lightHigh(sd.rate, s.sameDayGreen, s.sameDayYellow),
      timeToShip: tts,
      timeToShipLight: lightLow(tts.avg, s.shipHoursGreen, s.shipHoursYellow),
    },
  };
}

/** The floor board: today, live, plus the week so far for the dot. */
export function boardReport(data, nowMs = Date.now()) {
  const s = withDefaults(data.settings);
  const day = periodReport(data, 'day', 0, nowMs);
  const week = periodReport(data, 'week', 0, nowMs);
  const weekBy = new Map(week.rows.map(r => [r.person.id, r]));
  const bl = backlog(data, nowMs);
  const rows = day.rows
    .filter(r => r.packages > 0 || r.picked > 0 || (r.person.startTime && isTheirWorkday(r.person, day.from, s)))
    .map(r => ({
      id: r.person.id, name: r.person.name,
      points: r.points, packages: r.packages, units: r.units, pace: r.pace,
      paceLight: r.paceLight, mistakes: r.mistakes,
      first: r.days[day.from]?.read?.first ?? null,
      last: r.days[day.from]?.read?.last ?? null,
      weekPoints: weekBy.get(r.person.id)?.points ?? 0,
      weekLight: weekBy.get(r.person.id)?.overall ?? null,
    }));
  return {
    generatedAt: nowMs, timezone: s.timezone, today: day.from,
    paceGreen: s.paceGreen, paceYellow: s.paceYellow,
    rows,
    weekRows: week.rows.map(r => ({ id: r.person.id, name: r.person.name, points: r.points, packages: r.packages, pace: r.pace, overall: r.overall, mistakes: r.mistakes })),
    team: {
      packages: day.team.packages, points: day.team.points,
      sameDay: day.team.sameDay, sameDayLight: day.team.sameDayLight,
      backlog: bl, backlogLight: lightLow(bl.oldestHours ?? 0, 48, 72),
      weekPackages: week.team.packages,
    },
  };
}

/** Points per day for one person across a range, for the trend sparkline. */
export function dailyTrend(data, personId, days) {
  const scored = scorePeople(data, days);
  const r = scored.rows.find(x => x.person.id === personId);
  return days.map(d => ({ day: d, points: r?.days[d]?.points ?? 0, packages: r?.days[d]?.packages ?? 0 }));
}

/**
 * Suggest pace targets from the team's own last weeks: green at the team's
 * median pace, yellow at 80% of it. Returns null with too little data.
 */
export function suggestTargets(data, nowMs = Date.now()) {
  const s = withDefaults(data.settings);
  const today = localDate(nowMs, s.timezone);
  const days = dateRange(addDays(today, -28), addDays(today, -1));
  const { rows } = scorePeople(data, days, nowMs);
  const paces = rows.filter(r => r.pace != null && r.hours >= 8).map(r => r.pace).sort((a, b) => a - b);
  if (paces.length < 2) return null;
  const median = paces[Math.floor(paces.length / 2)];
  const green = Math.round(median * 2) / 2;
  return { paceGreen: green, paceYellow: Math.round(green * 0.8 * 2) / 2, basedOn: paces.length };
}

// Tests for the fairness rules (one off day, one late day, excused days),
// ShipStation login ids in mixed case, the email reports and their schedule.
// Run: npm test
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { scorePeople, periodReport, DEFAULT_SETTINGS } from '../src/shared/metrics.js';
import { buildPersonEmail, buildTeamEmail } from '../src/shared/emails.js';
import { dueReports } from '../src/shared/schedule.js';
import { uid } from '../src/shared/ids.js';
import { zonedToUtc } from '../src/shared/time.js';

const TZ = 'America/Chicago';
const at = (day, h, m = 0) => { const [y, mo, d] = day.split('-').map(Number); return zonedToUtc(y, mo, d, h, m, 0, TZ).toISOString(); };
const WEEK = ['2026-11-30', '2026-12-01', '2026-12-02', '2026-12-03', '2026-12-04'];
const FRI_EVENING = new Date(at('2026-12-04', 18)).getTime();

/**
 * Alex: 40 one-part packages a day, one every 6 minutes (about 9.6 points an
 * hour: green), except Friday: 12 packages, one every 15 minutes (4 an hour).
 * Wednesday his first label is at 9:00 (late for an 8:00 start).
 * His ShipStation id is stored in upper case on the team list and lower case on labels.
 */
function week() {
  const people = [
    { id: 'a', name: 'Alex Sample', active: true, ssUserIds: ['ABCD-1234-EF'], startTime: '08:00', email: 'alex@example.com' },
    { id: 'b', name: 'Blake Sample', active: true, ssUserIds: ['u2'], startTime: '', email: 'blake@example.com' },
  ];
  const orders = [], shipments = [];
  let id = 1;
  for (const day of WEEK) {
    const slow = day === '2026-12-04';
    const n = slow ? 12 : 40, every = slow ? 15 : 6;
    const startMin = day === '2026-12-02' ? 60 : 5;
    for (let i = 0; i < n; i++) {
      const t = 8 * 60 + startMin + i * every;
      orders.push({ id, orderNumber: String(5000 + id), paidAt: at(day, 7), status: 'shipped', assignedUserId: null, lines: 1, units: 1, tagIds: [] });
      shipments.push({ id: 900 + id, orderId: id, orderNumber: String(5000 + id), userId: 'abcd-1234-ef', at: at(day, Math.floor(t / 60), t % 60), voided: false, isReturn: false, lines: 1, units: 1 });
      id++;
    }
  }
  return { settings: { ...DEFAULT_SETTINGS }, people, orders, shipments, mistakes: [], excused: {} };
}

test('login ids match whatever their upper/lower case', () => {
  assert.equal(uid(' ABCD-1234-EF '), 'abcd-1234-ef');
  const { rows, unlinked } = scorePeople(week(), WEEK, FRI_EVENING);
  assert.equal(unlinked, 0);
  assert.equal(rows.find(r => r.person.id === 'a').packages, 172);
});

test('one slow day does not color the week: the slowest day is set aside', () => {
  const r = scorePeople(week(), WEEK, FRI_EVENING).rows.find(x => x.person.id === 'a');
  assert.ok(r.pace < DEFAULT_SETTINGS.paceGreen, `pace with every day is below green (${r.pace})`);
  assert.ok(r.paceJudged >= DEFAULT_SETTINGS.paceGreen, `pace with Friday set aside is green (${r.paceJudged})`);
  assert.deepEqual(r.setAsideDays, ['2026-12-04']);
  assert.equal(r.paceLight, 'green');
  assert.equal(r.greenDays, 4);
  assert.equal(r.judgedDays, 5);
  // The day itself still shows as it was.
  const fri = scorePeople(week(), ['2026-12-04'], FRI_EVENING).rows.find(x => x.person.id === 'a');
  assert.equal(fri.paceLight, 'red');
});

test('one late day is a heads-up for the week, red only on that day', () => {
  const wk = scorePeople(week(), WEEK, FRI_EVENING).rows.find(x => x.person.id === 'a');
  assert.equal(wk.lateDays, 1);
  assert.equal(wk.onTimeLight, 'yellow');
  assert.equal(wk.overall, 'yellow');
  const wed = scorePeople(week(), ['2026-12-02'], FRI_EVENING).rows.find(x => x.person.id === 'a');
  assert.equal(wed.onTimeLight, 'red');
});

test('an excused day keeps its points but leaves the clock', () => {
  const data = week();
  data.excused = { 'a|2026-12-04': { reason: 'receiving' }, 'a|2026-12-02': { reason: 'phones' } };
  const r = scorePeople(data, WEEK, FRI_EVENING).rows.find(x => x.person.id === 'a');
  assert.equal(r.points, 172);              // every package still counts
  assert.equal(r.excusedDays, 2);
  assert.equal(r.lateDays, 0);              // Wednesday's late start was excused
  assert.equal(r.paceLight, 'green');
  assert.equal(r.days['2026-12-04'].excused, 'receiving');
  assert.equal(r.overall, 'green');
});

test('the daily email shows the day, the week so far and the set-aside day', () => {
  const msg = buildPersonEmail(week(), 'a', 'daily', FRI_EVENING);
  assert.match(msg.subject, /^Alex, your Friday: ✕ Behind/);
  assert.match(msg.html, /Your week so far/);
  assert.match(msg.html, /set aside for the week/);
  assert.match(msg.text, /days on target/);
  assert.equal(buildPersonEmail(week(), 'b', 'daily', FRI_EVENING), null); // no work, no email
});

test('the weekly email is last week, final, with a day-by-day table', () => {
  const monday = new Date(at('2026-12-07', 8)).getTime();
  const msg = buildPersonEmail(week(), 'a', 'weekly', monday);
  assert.match(msg.subject, /week of Nov 30/);
  assert.match(msg.html, /Day by day/);
  assert.match(msg.html, /Set aside \(slowest day\)/);
  const team = buildTeamEmail(week(), 'weekly', monday);
  assert.match(team.html, /Alex Sample/);
});

test('email schedule: daily after the time on work days, recaps once, nothing before email was on', () => {
  const s = { ...DEFAULT_SETTINGS, email: { enabled: true, enabledAt: new Date(at('2026-11-01', 9)).getTime() } };
  const when = (day, h, m = 0) => new Date(at(day, h, m)).getTime();
  const novSent = { 'monthly:2026-11': { done: true } };   // the November recap went out on Dec 1
  assert.deepEqual(dueReports(s, novSent, when('2026-12-07', 7)).map(j => j.key), []);
  assert.deepEqual(dueReports(s, novSent, when('2026-12-07', 7, 45)).map(j => j.key), ['weekly:2026-11-30']);
  assert.deepEqual(dueReports(s, novSent, when('2026-12-07', 17, 45)).map(j => j.key), ['daily:2026-12-07', 'weekly:2026-11-30']);
  assert.deepEqual(dueReports(s, { ...novSent, 'weekly:2026-11-30': { done: true } }, when('2026-12-08', 9)).map(j => j.key), []);
  assert.deepEqual(dueReports(s, {}, when('2026-12-07', 9)).map(j => j.key), ['weekly:2026-11-30', 'monthly:2026-11']); // computer was off Dec 1–6
  assert.deepEqual(dueReports(s, {}, when('2026-12-14', 9)).map(j => j.key), ['weekly:2026-12-07']); // too late for November's
  assert.deepEqual(dueReports(s, {}, when('2026-12-05', 18)).map(j => j.key).filter(k => k.startsWith('daily')), []); // Saturday
  assert.ok(dueReports(s, {}, when('2026-12-01', 8)).some(j => j.key === 'monthly:2026-11'));
  const late = { ...s, email: { ...s.email, enabledAt: when('2026-12-07', 10) } };
  assert.deepEqual(dueReports(late, novSent, when('2026-12-07', 17, 45)).map(j => j.key), ['daily:2026-12-07']);
  assert.deepEqual(dueReports({ ...s, email: { enabled: false } }, {}, when('2026-12-07', 18)), []);
});

test('period report rows carry the fairness fields for the screens', () => {
  const r = periodReport(week(), 'week', 0, FRI_EVENING);
  const a = r.rows.find(x => x.person.id === 'a');
  assert.ok('paceJudged' in a && 'setAsideDays' in a && 'greenDays' in a);
});

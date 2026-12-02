// Tests for the scoreboard math. Run: npm test
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { orderPoints, readDay, scorePeople, periodDays, sameDay, worst, suggestTargets, boardReport, DEFAULT_SETTINGS } from '../src/shared/metrics.js';
import { buildReviewItems, mistakesFrom, autoVerdict, orderKey, lookupOrder } from '../src/shared/returns.js';
import { assemble, officeWork } from '../src/shared/assemble.js';
import { zonedToUtc } from '../src/shared/time.js';
import { normalizeShopDomain, actorFrom } from '../src/main/shopify.js';
import { sizeOf, shipKey } from '../src/main/shipstation.js';
import { lockSetup, unlockSetup } from '../src/main/setupfile.js';
import { compareVersions } from '../src/main/updates.js';

const TZ = 'America/Chicago';
/** A Chicago wall-clock time on 2026-12-01 (a Tuesday) as an ISO string. */
const at = (h, m = 0, day = 1) => zonedToUtc(2026, 12, day, h, m, 0, TZ).toISOString();
const NOW = new Date(at(17)).getTime();

function fixture() {
  const people = [
    { id: 'a', name: 'Alex', active: true, ssUserIds: ['u1'], shopifyNames: ['Alex'], startTime: '08:00' },
    { id: 'b', name: 'Blake', active: true, ssUserIds: ['u2', 'u2b'], shopifyNames: ['Blake'], startTime: '08:00' },
  ];
  const orders = [], shipments = [];
  // Alex: 10 single-part orders, 8:05 to 9:35 every 10 min. Blake: 3 orders of 3 parts each, late start.
  for (let i = 0; i < 10; i++) {
    orders.push({ id: i, orderNumber: String(1000 + i), paidAt: at(7, 0), status: 'shipped', assignedUserId: null, lines: 1, units: 1, tagIds: [], shipKey: `k${i}` });
    shipments.push({ id: 100 + i, orderId: i, orderNumber: String(1000 + i), userId: 'u1', at: at(8, 5 + i * 10), voided: false, isReturn: false, lines: 1, units: 1 });
  }
  for (let i = 0; i < 3; i++) {
    const id = 50 + i;
    orders.push({ id, orderNumber: String(2000 + i), paidAt: at(7, 30), status: 'shipped', assignedUserId: 'u1', lines: 3, units: 4, tagIds: [], shipKey: `kb${i}` });
    shipments.push({ id: 200 + i, orderId: id, orderNumber: String(2000 + i), userId: i === 2 ? 'u2b' : 'u2', at: at(9, i * 50), voided: false, isReturn: false, lines: 3, units: 4 });
  }
  // A voided label must not count.
  shipments.push({ id: 999, orderId: 1, orderNumber: '1001', userId: 'u2', at: at(10), voided: true, isReturn: false, lines: 1, units: 1 });
  return { settings: { ...DEFAULT_SETTINGS }, people, orders, shipments, mistakes: [] };
}

test('order points grow with order size', () => {
  assert.equal(orderPoints(1, 1), 1);
  assert.equal(orderPoints(3, 3), 2);          // 1 + 0.5*2
  assert.equal(orderPoints(3, 4), 2.1);        // + one extra unit
  assert.equal(orderPoints(0, 0), 1);          // missing data counts as one part
});

test('a working day is read from label times, long gaps are breaks', () => {
  const s = { ...DEFAULT_SETTINGS };
  const t0 = Date.UTC(2026, 11, 1, 14, 0);
  const times = [t0, t0 + 10 * 60000, t0 + 20 * 60000, t0 + 80 * 60000];
  const d = readDay(times, s);
  assert.equal(d.breaks, 1);
  assert.equal(Math.round(d.breakMinutes), 60);
  assert.equal(Math.round(d.hours * 60), 15 + 20);  // allowance + the two short gaps
  assert.equal(d.batchPrinted, false);
});

test('packing credit, picking split, voids ignored, two logins one person', () => {
  const data = fixture();
  const { rows, unlinked } = scorePeople(data, ['2026-12-01'], NOW);
  const alex = rows.find(r => r.person.id === 'a');
  const blake = rows.find(r => r.person.id === 'b');
  assert.equal(unlinked, 0);
  assert.equal(alex.packages, 10);
  assert.equal(blake.packages, 3);                 // u2 + u2b, void skipped
  assert.equal(blake.units, 12);
  // Blake's orders were assigned to Alex: half of 2.1 points each to the picker.
  assert.equal(Math.round(blake.packPoints * 100) / 100, 3.15);
  assert.equal(Math.round(alex.pickPoints * 100) / 100, 3.15);
  assert.equal(alex.picked, 13);                   // his own 10 + 3 assigned
  assert.equal(Math.round(alex.points * 100) / 100, 13.15);
  assert.equal(rows[0].person.id, 'a');            // ranked by points
});

test('late start is flagged against start time + allowance', () => {
  const data = fixture();
  const { rows } = scorePeople(data, ['2026-12-01'], NOW);
  assert.equal(rows.find(r => r.person.id === 'a').lateDays, 0);   // 8:05
  assert.equal(rows.find(r => r.person.id === 'b').lateDays, 1);   // 9:00 > 8:45
  assert.equal(rows.find(r => r.person.id === 'b').onTimeLight, 'red');
});

test('periods: week starts Monday, month covers the calendar month', () => {
  const w = periodDays('week', 0, '2026-12-02');
  assert.equal(w.from, '2026-11-30');
  assert.equal(w.days.length, 7);
  const m = periodDays('month', -1, '2026-12-02');
  assert.equal(m.from, '2026-11-01');
  assert.equal(m.to, '2026-11-30');
});

test('same-day shipping counts orders paid before the cutoff', () => {
  const data = fixture();
  const sd = sameDay(data, ['2026-12-01'], NOW);
  assert.equal(sd.eligible, 13);
  assert.equal(sd.shipped, 13);
  assert.equal(sd.rate, 1);
});

test('worst light wins', () => {
  assert.equal(worst('green', null, 'yellow'), 'yellow');
  assert.equal(worst('green', 'red', 'yellow'), 'red');
  assert.equal(worst(null), null);
});

test('returns: refund before shipping is nobody\'s fault, wrong item charges the picker', () => {
  const data = fixture();
  const refunds = [
    { id: 'r1', orderName: '#2000', createdAt: at(12, 0, 3), items: [{ title: 'Coil', qty: 1 }], returnReasons: ['WRONG_ITEM'], returnNotes: [] },
    { id: 'r2', orderName: '#1003', createdAt: at(7, 10), items: [], returnReasons: [], returnNotes: [] },   // before label
    { id: 'r3', orderName: '#1004', createdAt: at(12, 0, 4), items: [], returnReasons: [], returnNotes: [] }, // needs review
  ];
  const items = buildReviewItems({ refunds, orders: data.orders, shipments: data.shipments, people: data.people, timezone: TZ });
  const by = Object.fromEntries(items.map(i => [i.key, i]));
  assert.equal(by['refund:r1'].verdict, 'packer');
  assert.equal(by['refund:r1'].packer, 'b');
  assert.equal(by['refund:r1'].chargedTo, 'a');          // wrong part -> the picker (assigned) Alex
  assert.equal(by['refund:r2'].kind, 'not_shipped');
  assert.equal(by['refund:r3'].verdict, 'review');
  const m = mistakesFrom(items, [{ id: 'x', personId: 'b', kind: 'missing_item', date: '2026-12-01' }]);
  assert.equal(m.length, 2);
  assert.equal(m[0].date, '2026-12-01');                 // counted on the ship day
});

test('a saved decision overrides the automatic one', () => {
  const data = fixture();
  const refunds = [{ id: 'r3', orderName: '1004', createdAt: at(12, 0, 4), items: [], returnReasons: [], returnNotes: [] }];
  const reviews = { 'refund:r3': { verdict: 'packer', kind: 'missing_item', personId: 'a' } };
  const [i] = buildReviewItems({ refunds, orders: data.orders, shipments: data.shipments, people: data.people, reviews, timezone: TZ });
  assert.equal(i.chargedTo, 'a');
  assert.equal(i.decided, true);
});

test('reships point back to the customer\'s earlier order', () => {
  const data = fixture();
  data.orders.push({ id: 77, orderNumber: '3000', paidAt: at(10, 0, 5), status: 'shipped', assignedUserId: null, lines: 1, units: 1, tagIds: [42], shipKey: 'k3' });
  const items = buildReviewItems({ refunds: [], orders: data.orders, shipments: data.shipments, people: data.people, resendTagIds: [42], timezone: TZ });
  assert.equal(items.length, 1);
  assert.equal(items[0].orderNumber, '1003');
  assert.equal(items[0].packer, 'a');
});

test('assemble turns decisions into mistakes and scores them', () => {
  const data = fixture();
  const ds = { ...data, refunds: [{ id: 'r1', orderName: '#1002', createdAt: at(12, 0, 3), items: [], returnReasons: ['WRONG_ITEM'], returnNotes: [], staffName: 'Blake', amount: 10 }], drafts: [], tags: [], reviews: {} };
  const a = assemble(ds);
  const { rows } = scorePeople(a, ['2026-12-01'], NOW);
  assert.equal(rows.find(r => r.person.id === 'a').mistakes, 1);
  const ow = officeWork(a, ['2026-12-03']);
  assert.equal(ow.byPerson.get('b').refunds, 1);
});

test('board report has today and the week', () => {
  const a = assemble({ ...fixture(), refunds: [], drafts: [], tags: [], reviews: {} });
  const b = boardReport(a, NOW);
  assert.equal(b.today, '2026-12-01');
  assert.equal(b.rows.length, 2);
  assert.ok(b.weekRows.length >= 2);
});

test('order number matching ignores # and spaces', () => {
  assert.equal(orderKey('#115473'), '115473');
  const data = fixture();
  const hit = lookupOrder('#1002', { ...data, timezone: TZ });
  assert.equal(hit.packer, 'a');
  assert.equal(autoVerdict({ createdAt: at(7) }, null).kind, 'not_shipped');
});

test('target suggestion needs enough history', () => {
  assert.equal(suggestTargets(fixture(), NOW), null);
});

test('shop domain from anything Gus might paste', () => {
  assert.equal(normalizeShopDomain('your-store-1a2b'), 'your-store-1a2b.myshopify.com');
  assert.equal(normalizeShopDomain('https://admin.shopify.com/store/your-store-1a2b/orders'), 'your-store-1a2b.myshopify.com');
  assert.equal(normalizeShopDomain('x.myshopify.com'), 'x.myshopify.com');
});

test('staff name from order history', () => {
  assert.equal(actorFrom([{ message: 'Gus Alejandro refunded $12.00 USD on the Visa ending in 4242.' }], 'refunded'), 'Gus Alejandro');
  assert.equal(actorFrom([{ message: 'Shopify refunded $1.00' }], 'refunded'), null);
});

test('order size from ShipStation items skips fees and free manuals', () => {
  const size = sizeOf([
    { sku: 'A', quantity: 2, unitPrice: 5 }, { sku: 'B', quantity: 1, unitPrice: 3 },
    { name: 'Shipping protection', quantity: 1, adjustment: true },
    { name: 'MS 250 Parts Diagram', quantity: 1, unitPrice: 0 },
  ], 'manual|diagram');
  assert.deepEqual(size, { lines: 2, units: 3 });
  assert.equal(shipKey({ name: ' Ann Lee ', postalCode: '78539-1234' }), shipKey({ name: 'ann lee', postalCode: '78539' }));
});

test('setup file round trip and wrong passphrase', () => {
  const text = lockSetup({ secrets: { a: 1 } }, 'correct horse');
  assert.deepEqual(unlockSetup(text, 'correct horse'), { secrets: { a: 1 } });
  assert.throws(() => unlockSetup(text, 'nope!!'), /Wrong passphrase/);
});

test('version compare', () => {
  assert.ok(compareVersions('0.2.0', '0.1.9') > 0);
  assert.equal(compareVersions('v1.0.0', '1.0.0'), 0);
});

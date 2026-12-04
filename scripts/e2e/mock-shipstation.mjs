// A stand-in for ShipStation's v1 API, for the end-to-end test only.
// Serves made-up logins, labels and orders shaped like the real thing:
//   - login ids in UPPER case on /users and lower case on labels and orders
//     (real ShipStation doesn't promise one case; the app must cope)
//   - dates as Pacific wall-clock time with no offset, like ShipStation
//   - pages of up to 500, Basic auth with key "e2e-key" / secret "e2e-secret"
// Usage: node scripts/e2e/mock-shipstation.mjs <port>

import http from 'node:http';
import { utcToPacificParam } from '../../src/shared/shipstation-time.js';
import { localDate, addDays, weekday, zonedToUtc } from '../../src/shared/time.js';

const port = Number(process.argv[2] || 4811);
const TZ = 'America/Chicago';
const AUTH = 'Basic ' + Buffer.from('e2e-key:e2e-secret').toString('base64');
const now = Date.now();
const today = localDate(now, TZ);

/** Seeded random numbers so every run serves the same data. */
let seed = 7;
const rand = () => ((seed = (seed * 1664525 + 1013904223) >>> 0) / 2 ** 32);
const pacific = ms => `${utcToPacificParam(ms).replace(' ', 'T')}.0000000`;
const guid = i => `0C0FFEE${i}-ABCD-4EF0-9A8B-00000000000${i}`;

const PEOPLE = ['Alex Sample', 'Blake Sample', 'Casey Sample', 'Drew Sample'];
const users = [
  ...PEOPLE.map((name, i) => ({ userId: guid(i), userName: `sample${i}`, name })),
  { userId: guid(7), userName: 'office@example.com', name: 'Office Sample' },  // never prints labels
];
const shipments = [], orders = [];
let id = 1000;

/** One label (and its order) at `ms`, printed by person i, picked by person j. */
function label(ms, i, j) {
  const lines = rand() < 0.7 ? 1 : 2 + Math.floor(rand() * 3);
  const items = Array.from({ length: lines }, (_, k) => ({ sku: `SKU-${(id + k) % 97}`, name: `Part ${k}`, quantity: rand() < 0.15 ? 2 : 1, unitPrice: 19.95, adjustment: false }));
  const oid = ++id;
  orders.push({
    orderId: oid, orderNumber: String(200000 + oid), orderStatus: 'shipped',
    orderDate: pacific(ms - 5 * 3.6e6), paymentDate: pacific(ms - 4 * 3.6e6), modifyDate: pacific(ms),
    userId: guid(j).toLowerCase(), tagIds: [], items,
    shipTo: { name: `Customer ${oid}`, postalCode: '78501' }, advancedOptions: { storeId: 1 },
  });
  shipments.push({
    shipmentId: 50000 + oid, orderId: oid, orderNumber: String(200000 + oid),
    userId: guid(i).toLowerCase(), createDate: pacific(ms), voided: false, isReturnLabel: false,
    shipmentItems: items,
  });
}

// 30 days of normal work days, 8:30 AM to about 4 PM Chicago time.
for (let d = addDays(today, -30); d < today; d = addDays(d, 1)) {
  if (![1, 2, 3, 4, 5].includes(weekday(d))) continue;
  PEOPLE.forEach((_, i) => {
    const [y, m, dd] = d.split('-').map(Number);
    let t = zonedToUtc(y, m, dd, 8, 30 + Math.floor(rand() * 20), 0, TZ).getTime();
    const end = zonedToUtc(y, m, dd, 15 + i % 2, 30, 0, TZ).getTime();
    while (t < end) {
      label(t, i, rand() < 0.5 ? i : (i + 1) % PEOPLE.length);
      t += (2 + rand() * (2 + i)) * 60000 + (rand() < 0.02 ? 35 * 60000 : 0);
    }
  });
}
// Today: the last three hours, so the daily email always has something to say.
PEOPLE.forEach((_, i) => { for (let t = now - 3 * 3.6e6 + i * 60000; t < now - 60000; t += (3 + i) * 60000) label(t, i, i); });
// Orders still waiting to ship.
for (let k = 0; k < 12; k++) orders.push({ orderId: ++id, orderNumber: String(200000 + id), orderStatus: 'awaiting_shipment', orderDate: pacific(now - 3.6e6 * k), paymentDate: pacific(now - 3.6e6 * k), modifyDate: pacific(now), userId: null, tagIds: [], items: [{ sku: 'X', quantity: 1, unitPrice: 5 }], shipTo: { name: 'Someone', postalCode: '78501' } });

/** One page of a list. */
function page(list, q, key) {
  const size = Math.min(500, Number(q.get('pageSize') || 100));
  const p = Number(q.get('page') || 1);
  return { [key]: list.slice((p - 1) * size, p * size), total: list.length, page: p, pages: Math.max(1, Math.ceil(list.length / size)) };
}

http.createServer((req, res) => {
  const u = new URL(req.url, 'http://x');
  const send = (code, body) => { res.writeHead(code, { 'Content-Type': 'application/json', 'X-Rate-Limit-Remaining': '39', 'X-Rate-Limit-Reset': '30' }); res.end(JSON.stringify(body)); };
  if (req.headers.authorization !== AUTH) return send(401, { Message: 'Unauthorized' });
  if (u.pathname === '/users') return send(200, users);
  if (u.pathname === '/accounts/listtags') return send(200, [{ tagId: 1, name: 'Resend Shipment' }]);
  if (u.pathname === '/shipments') return send(200, page(shipments, u.searchParams, 'shipments'));
  if (u.pathname === '/orders') {
    const status = u.searchParams.get('orderStatus');
    return send(200, page(status ? orders.filter(o => o.orderStatus === status) : orders, u.searchParams, 'orders'));
  }
  send(404, { Message: 'Not found' });
}).listen(port, '127.0.0.1', () => console.log(`mock ShipStation on ${port}: ${shipments.length} labels, ${users.length} logins`));

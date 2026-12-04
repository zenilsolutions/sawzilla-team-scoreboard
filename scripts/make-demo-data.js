// Writes a made-up data folder so the app can be tried without ShipStation:
//   node scripts/make-demo-data.js /tmp/scoreboard-demo
//   SCOREBOARD_DATA_DIR=/tmp/scoreboard-demo npx electron .
// Names are fake ("Alex (sample)"). No keys are written; the app opens straight
// to the dashboard because setup is marked done. Sync will fail (no keys): expected.

import fs from 'node:fs';
import path from 'node:path';
import { localDate, addDays, weekday, zonedToUtc } from '../src/shared/time.js';

const out = process.argv[2];
if (!out) { console.error('Usage: node scripts/make-demo-data.js <folder>'); process.exit(1); }
const TZ = 'America/Chicago';
const now = Date.now();
const today = localDate(now, TZ);

/** Seeded random numbers so the demo looks the same every time. */
function rng(seed) { let x = seed >>> 0; return () => ((x = (x * 1664525 + 1013904223) >>> 0) / 2 ** 32); }
const rand = rng(20261202);
const at = (d, minutes) => { const [y, m, dd] = d.split('-').map(Number); return zonedToUtc(y, m, dd, Math.floor(minutes / 60), Math.floor(minutes % 60), Math.floor((minutes % 1) * 60), TZ).getTime(); };

const PEOPLE = [
  { name: 'Alex (sample)', perHour: 13, start: 8 * 60, late: 0 },
  { name: 'Blake (sample)', perHour: 8, start: 8 * 60, late: 0.1 },
  { name: 'Casey (sample)', perHour: 9.5, start: 8 * 60, late: 0 },
  { name: 'Drew (sample)', perHour: 6, start: 8 * 60, late: 0.6 },
  { name: 'Emery (sample)', perHour: 7.5, start: 12 * 60, late: 0, hours: 4.5 },
];
const people = PEOPLE.map((p, i) => ({ id: `p${i}`, name: p.name, active: true, ssUserIds: [`u${i}`], shopifyNames: [p.name], email: `${p.name.split(' ')[0].toLowerCase()}@example.com`, startTime: `${String(Math.floor(p.start / 60)).padStart(2, '0')}:00`, workdays: null }));
const ssusers = PEOPLE.map((p, i) => ({ userId: `u${i}`, name: p.name, userName: `user${i}` }));
const shipments = [], orders = [], refunds = [];
let oid = 1;
for (let d = addDays(today, -40); d <= today; d = addDays(d, 1)) {
  if (![1, 2, 3, 4, 5].includes(weekday(d))) continue;
  PEOPLE.forEach((p, i) => {
    if (rand() < 0.05) return; // day off
    const lateMin = rand() < p.late ? 30 + rand() * 50 : rand() * 25;
    let t = p.start + 20 + lateMin;
    const end = p.start + (p.hours || 8.5) * 60;
    while (t < end) {
      const when = at(d, t);
      if (when > now) break;
      const lines = rand() < 0.7 ? 1 : rand() < 0.7 ? 2 : 3 + Math.floor(rand() * 3);
      const units = lines + (rand() < 0.2 ? Math.floor(rand() * 3) : 0);
      const id = oid++;
      const assignedTo = rand() < 0.15 ? `u${(i + 1) % PEOPLE.length}` : `u${i}`;
      orders.push({ id, orderNumber: String(115000 + id), paidAt: new Date(when - (1 + rand() * 20) * 3.6e6).toISOString(), status: 'shipped', assignedUserId: assignedTo, tagIds: [], lines, units, shipKey: `c${id}`, modifiedAt: new Date(when).toISOString() });
      shipments.push({ id: 900000 + id, orderId: id, orderNumber: String(115000 + id), userId: `u${i}`, at: new Date(when).toISOString(), voided: false, isReturn: false, lines, units });
      if (rand() < 0.012) refunds.push({ id: `r${id}`, orderName: `#${115000 + id}`, createdAt: new Date(when + 6 * 864e5).toISOString(), note: rand() < 0.5 ? 'Customer says wrong coil' : '', amount: 12 + Math.round(rand() * 40), staffName: 'Alex (sample)', items: [{ title: 'Ignition coil (sample)', sku: 'X', qty: 1 }], returnReasons: rand() < 0.4 ? ['WRONG_ITEM'] : [], returnNotes: [] });
      const gap = 60 / p.perHour * (0.5 + rand()) * (lines > 2 ? 1.6 : 1);
      t += gap + (rand() < 0.03 ? 25 + rand() * 30 : 0);
    }
  });
}
for (let k = 0; k < 45; k++) orders.push({ id: oid++, orderNumber: String(115000 + oid), paidAt: new Date(now - rand() * 30 * 3.6e6).toISOString(), status: 'awaiting_shipment', assignedUserId: null, tagIds: [], lines: 1, units: 1, shipKey: null });

const data = path.join(out, 'data');
fs.mkdirSync(data, { recursive: true });
const w = (n, v) => fs.writeFileSync(path.join(data, `${n}.json`), JSON.stringify(v));
w('people', people); w('ssusers', ssusers); w('shipments', shipments); w('orders', orders);
w('refunds', refunds); w('drafts', []); w('sstags', []); w('reviews', {}); w('mistakes', []);
w('settings', { setupDone: true, paceGreen: 9, paceYellow: 7 });
w('meta', { shipmentsSyncedAt: now, lastSyncAt: now, lastSyncOk: true });
fs.writeFileSync(path.join(out, 'secrets.bin'), 'PLN:' + JSON.stringify({ shipstation: { key: 'demo', secret: 'demo' } }));
console.log(`Demo data: ${shipments.length} labels, ${refunds.length} refunds -> ${out}`);

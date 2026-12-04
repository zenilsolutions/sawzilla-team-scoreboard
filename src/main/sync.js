// Copies ShipStation and Shopify data onto this computer.
// First run: the last 62 days (enough for this month and last month).
// After that: every 10 minutes, only what changed, re-reading the last two
// days of labels so voided labels drop off. Keeps 120 days.

import crypto from 'node:crypto';
import { read, write, readSecrets } from './storage.js';
import { shipstation, toShipment, toOrder } from './shipstation.js';
import { shopify, fetchRefunds, fetchDraftOrders } from './shopify.js';
import { withDefaults } from '../shared/metrics.js';
import { uid } from '../shared/ids.js';

const DAY = 864e5;
const KEEP_DAYS = 120;
const FIRST_RUN_DAYS = 62;

let running = null;

/** Is a sync running right now? */
export const isSyncing = () => !!running;

/** Run a sync (or join the one already running). report(stage, pct) shows progress. */
export function runSync(opts = {}, report = () => {}) {
  if (!running) {
    running = doSync(opts, report).finally(() => { running = null; });
  }
  return running;
}

/** Merge rows into a list by id (new rows replace old ones). */
function mergeById(oldRows, newRows) {
  const m = new Map(oldRows.map(r => [r.id, r]));
  for (const r of newRows) m.set(r.id, r);
  return [...m.values()];
}

/** The actual sync. Records the outcome in meta.json either way. */
async function doSync({ days } = {}, report) {
  const meta = read('meta', {});
  const secrets = readSecrets();
  const settings = withDefaults(read('settings', {}));
  const started = Date.now();
  try {
    if (!secrets.shipstation?.key) throw new Error('ShipStation is not connected yet.');
    if (secrets.shipstation.key === 'demo') { report('Demo data: nothing to sync', 100); return { ok: true }; }
    const fullDays = days ?? (meta.shipmentsSyncedAt ? null : FIRST_RUN_DAYS);
    try {
      await syncShipStation(secrets.shipstation, settings, meta, fullDays, started, report);
    } finally {
      // Even if a later step fails, whoever printed the labels already read
      // gets onto the team, so names always show.
      addNewPeople(meta);
      meta.diag = diagnose();
    }
    if (secrets.shopify?.clientId) {
      await syncShopify(secrets.shopify, meta, fullDays, started, report);
    }
    Object.assign(meta, { lastSyncAt: Date.now(), lastSyncOk: true, lastError: null });
    write('meta', meta);
    report('Done', 100);
    return { ok: true };
  } catch (e) {
    console.error('[sync]', e);
    Object.assign(meta, { lastSyncAt: Date.now(), lastSyncOk: false, lastError: e.message });
    write('meta', meta);
    return { ok: false, error: e.message };
  }
}

/** Users, tags, labels and orders from ShipStation. */
async function syncShipStation(keys, settings, meta, fullDays, now, report) {
  const ss = shipstation(keys);
  report('Reading ShipStation logins', 2);
  const users = await ss.users();
  write('ssusers', users.map(u => ({ userId: u.userId, name: u.name, userName: u.userName })));
  const tags = await ss.tags().catch(() => []);
  write('sstags', tags.map(t => ({ tagId: t.tagId, name: t.name })));

  const shipFrom = fullDays ? now - fullDays * DAY : Math.min(meta.shipmentsSyncedAt - 2 * DAY, now - 2 * DAY);
  const fresh = await ss.shipmentsSince(shipFrom, (p, n) => report(`Reading labels (page ${p} of ${n})`, 5 + 45 * p / n));
  const shipments = mergeById(read('shipments', []), fresh.map(s => toShipment(s, settings.ignoreItemPattern)).filter(s => s.at));
  const keepFrom = new Date(now - KEEP_DAYS * DAY).toISOString();
  write('shipments', shipments.filter(s => s.at >= keepFrom));
  meta.shipmentsSyncedAt = now;

  const orderFrom = fullDays ? now - (fullDays + 14) * DAY : Math.min(meta.ordersSyncedAt - 6 * 3.6e6, now - DAY);
  const changed = await ss.ordersModifiedSince(orderFrom, (p, n) => report(`Reading orders (page ${p} of ${n})`, 50 + 25 * p / n));
  const waiting = await ss.ordersAwaiting((p, n) => report(`Reading orders waiting to ship (page ${p} of ${n})`, 75 + 10 * p / n));
  let orders = mergeById(read('orders', []), [...changed, ...waiting].map(o => toOrder(o, settings.ignoreItemPattern)));
  // An order that left the waiting list without us seeing the change is re-read next full sync;
  // meanwhile only the current waiting list counts as waiting.
  const waitingIds = new Set(waiting.map(o => o.orderId));
  orders = orders.map(o => (o.status === 'awaiting_shipment' && !waitingIds.has(o.id) ? { ...o, status: 'unknown' } : o));
  write('orders', orders.filter(o => o.status === 'awaiting_shipment' || (o.paidAt || o.modifiedAt || '') >= keepFrom));
  meta.ordersSyncedAt = now;
}

/** Refunds, returns and phone orders from Shopify. A Shopify problem doesn't stop the ShipStation numbers. */
async function syncShopify(keys, meta, fullDays, now, report) {
  try {
    const client = shopify(keys);
    const since = new Date(fullDays || !meta.shopifySyncedAt ? now - Math.max(fullDays || 0, 60) * DAY : meta.shopifySyncedAt - DAY).toISOString();
    report('Reading Shopify refunds and returns', 88);
    const { refunds, partsUsed } = await fetchRefunds(client, since);
    write('refunds', mergeById(read('refunds', []), refunds).filter(r => r.createdAt >= new Date(now - KEEP_DAYS * DAY).toISOString()));
    report('Reading Shopify phone orders', 94);
    const drafts = await fetchDraftOrders(client, since);
    write('drafts', mergeById(read('drafts', []), drafts).filter(r => r.createdAt >= new Date(now - KEEP_DAYS * DAY).toISOString()));
    Object.assign(meta, { shopifySyncedAt: now, shopifyParts: partsUsed, shopifyError: null });
  } catch (e) {
    console.error('[sync] shopify', e);
    meta.shopifyError = e.message;
  }
}

/**
 * Anyone who printed a label but isn't on the team list yet gets added, so the
 * board fills itself. Gus can hide or merge them in Settings. A label whose
 * login isn't in ShipStation's user list still gets a person ("ShipStation
 * login 1a2b3c"), so the work is never lost from the board.
 */
export function addNewPeople(meta) {
  const people = read('people', []);
  const users = read('ssusers', []);
  const linked = new Set(people.flatMap(p => p.ssUserIds || []).map(uid));
  const ignored = new Set((meta.ignoredUserIds || []).map(uid));
  const counts = new Map();
  for (const s of read('shipments', [])) {
    const id = uid(s.userId);
    if (id && !s.voided) counts.set(id, (counts.get(id) || 0) + 1);
  }
  const byId = new Map(users.map(u => [uid(u.userId), u]));
  let changed = false;
  for (const [id] of [...counts].sort((a, b) => b[1] - a[1])) {
    if (linked.has(id) || ignored.has(id)) continue;
    const u = byId.get(id);
    const name = (u?.name || u?.userName || `ShipStation login ${id.slice(0, 6)}`).trim();
    people.push({
      id: crypto.randomUUID(), name, active: true, ssUserIds: [id], shopifyNames: [name],
      email: /@/.test(u?.userName || '') ? u.userName.trim() : '', startTime: '', workdays: null,
    });
    linked.add(id);
    changed = true;
  }
  if (changed) write('people', people);
}

/**
 * A plain health check of what ShipStation sent, shown in Settings and in the
 * support report: how many labels name who printed them, and whether those
 * logins match ShipStation's user list and the team.
 */
export function diagnose() {
  const shipments = read('shipments', []).filter(s => !s.voided);
  const users = new Set(read('ssusers', []).map(u => uid(u.userId)));
  const team = new Set(read('people', []).filter(p => p.active !== false).flatMap(p => p.ssUserIds || []).map(uid));
  const logins = new Set();
  let withLogin = 0, knownLogin = 0, onTeam = 0;
  for (const s of shipments) {
    const id = uid(s.userId);
    if (!id) continue;
    withLogin++;
    logins.add(id);
    if (users.has(id)) knownLogin++;
    if (team.has(id)) onTeam++;
  }
  return {
    at: Date.now(), labels: shipments.length, withLogin, knownLogin, onTeam,
    logins: logins.size, users: users.size, orders: read('orders', []).length,
  };
}

/**
 * Older versions stored login ids exactly as ShipStation sent them. Bring every
 * stored id to the one comparable form (see shared/ids.js). Safe to run often.
 */
export function normalizeStoredIds() {
  const meta = read('meta', {});
  if (meta.idsVersion === 2) return false;
  const fix = (name, f) => { const v = read(name, null); if (v) write(name, f(v)); };
  fix('ssusers', list => list.map(u => ({ ...u, userId: uid(u.userId) })));
  fix('shipments', list => list.map(x => ({ ...x, userId: uid(x.userId) })));
  fix('orders', list => list.map(o => ({ ...o, assignedUserId: uid(o.assignedUserId) })));
  fix('people', list => list.map(p => ({ ...p, ssUserIds: [...new Set((p.ssUserIds || []).map(uid).filter(Boolean))] })));
  meta.ignoredUserIds = (meta.ignoredUserIds || []).map(uid).filter(Boolean);
  meta.idsVersion = 2;
  write('meta', meta);
  return true;
}

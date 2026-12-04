// ShipStation v1 API (https://ssapi.shipstation.com): users, shipments
// (labels, with who printed them), orders (with who they're assigned to) and
// tags. Read-only. ShipStation allows 40 requests a minute, so every call
// watches the rate-limit headers and waits when needed.

import { pacificToUtcIso, utcToPacificParam } from '../shared/shipstation-time.js';
import { uid } from '../shared/ids.js';
import crypto from 'node:crypto';

// SCOREBOARD_SS_BASE points the app at a stand-in ShipStation for the
// automated end-to-end test (scripts/e2e). Real use never sets it.
const BASE = process.env.SCOREBOARD_SS_BASE || 'https://ssapi.shipstation.com';
const TIMEOUT_MS = 120000;
const sleep = ms => new Promise(r => setTimeout(r, ms));

/** A small client bound to one API key + secret. */
export function shipstation({ key, secret }) {
  const auth = 'Basic ' + Buffer.from(`${key}:${secret}`).toString('base64');

  /** GET a path, retrying on rate limits and brief network trouble. */
  async function get(pathAndQuery) {
    let lastErr;
    for (let attempt = 0; attempt < 6; attempt++) {
      let res;
      try {
        // A request that hangs (bad Wi-Fi, a proxy) is given up on and retried
        // instead of freezing the sync.
        res = await fetch(BASE + pathAndQuery, {
          headers: { Authorization: auth, Accept: 'application/json' },
          signal: AbortSignal.timeout(TIMEOUT_MS),
        });
      } catch (e) {
        lastErr = e.name === 'TimeoutError' ? new Error('ShipStation took too long to answer. Check the internet connection.') : e;
        await sleep(2000 * (attempt + 1));
        continue;
      }
      const reset = Number(res.headers.get('X-Rate-Limit-Reset') ?? 30);
      if (res.status === 429) { lastErr = new Error('ShipStation is busy (too many requests). It will try again on the next sync.'); await sleep((reset + 1) * 1000); continue; }
      if (res.status === 401) throw new Error('ShipStation said the API key or secret is wrong (401).');
      if (res.status >= 500) { lastErr = new Error(`ShipStation error ${res.status}`); await sleep(3000 * (attempt + 1)); continue; }
      if (!res.ok) throw new Error(`ShipStation ${res.status} on ${pathAndQuery.split('?')[0]}: ${(await res.text()).slice(0, 200)}`);
      if (Number(res.headers.get('X-Rate-Limit-Remaining') ?? 40) < 2) await sleep((reset + 1) * 1000);
      return res.json();
    }
    throw lastErr || new Error('ShipStation kept rate-limiting.');
  }

  /** GET every page of a list endpoint. onPage(done, total) reports progress. */
  async function allPages(pathAndQuery, listKey, onPage) {
    const out = [];
    for (let page = 1, pages = 1; page <= pages; page++) {
      const body = await get(`${pathAndQuery}&page=${page}&pageSize=500`);
      out.push(...(body[listKey] ?? []));
      pages = body.pages || 1;
      onPage?.(page, pages);
    }
    return out;
  }

  return {
    /** Every login on the account, including inactive ones (ids in lower case). */
    users: async () => {
      const list = await get('/users?showInactive=true');
      return (Array.isArray(list) ? list : list?.users || []).map(u => ({ ...u, userId: uid(u.userId) }));
    },
    /** Order tags (so we can find the RESEND tag by name). */
    tags: () => get('/accounts/listtags'),
    /** Labels created since a moment (ms), with their items. */
    shipmentsSince: (sinceMs, onPage) => allPages(
      `/shipments?createDateStart=${encodeURIComponent(utcToPacificParam(sinceMs))}&includeShipmentItems=true&sortBy=CreateDate`,
      'shipments', onPage),
    /** Orders changed since a moment (ms). */
    ordersModifiedSince: (sinceMs, onPage) => allPages(
      `/orders?modifyDateStart=${encodeURIComponent(utcToPacificParam(sinceMs))}`, 'orders', onPage),
    /** Every order waiting to ship, however old. */
    ordersAwaiting: onPage => allPages('/orders?orderStatus=awaiting_shipment', 'orders', onPage),
  };
}

/** Free digital extras (manuals, diagrams) aren't physically packed. */
function physicalItems(items, ignorePattern) {
  const ignore = ignorePattern ? new RegExp(ignorePattern, 'i') : null;
  return (items || []).filter(i =>
    !i.adjustment && (i.quantity || 0) > 0 &&
    !(ignore && Number(i.unitPrice || 0) === 0 && ignore.test(i.name || '')));
}

/** Count different parts (lines) and total units in a list of items. */
export function sizeOf(items, ignorePattern) {
  const real = physicalItems(items, ignorePattern);
  const skus = new Set(real.map(i => (i.sku || i.name || '').trim().toLowerCase()));
  return { lines: skus.size || (real.length ? 1 : 0), units: real.reduce((a, i) => a + (i.quantity || 0), 0) };
}

/**
 * A privacy-safe "same customer" key for matching a reship to the earlier
 * order: a hash of ship-to name + ZIP. The name itself is never stored.
 */
export function shipKey(shipTo) {
  if (!shipTo?.name) return null;
  const raw = `${shipTo.name.trim().toLowerCase()}|${String(shipTo.postalCode || '').slice(0, 5)}`;
  return crypto.createHash('sha256').update(raw).digest('hex').slice(0, 16);
}

/** ShipStation shipment -> the compact row the app stores. */
export function toShipment(s, ignorePattern) {
  const size = s.shipmentItems ? sizeOf(s.shipmentItems, ignorePattern) : { lines: 0, units: 0 };
  return {
    id: s.shipmentId, orderId: s.orderId, orderNumber: s.orderNumber,
    userId: uid(s.userId), at: pacificToUtcIso(s.createDate),
    voided: !!s.voided, isReturn: !!s.isReturnLabel,
    lines: size.lines, units: size.units,
  };
}

/** ShipStation order -> the compact row the app stores. */
export function toOrder(o, ignorePattern) {
  const size = sizeOf(o.items, ignorePattern);
  return {
    id: o.orderId, orderNumber: o.orderNumber,
    paidAt: pacificToUtcIso(o.paymentDate ?? o.orderDate),
    status: o.orderStatus, assignedUserId: uid(o.userId),
    tagIds: o.tagIds || [], lines: size.lines, units: size.units,
    storeId: o.advancedOptions?.storeId ?? null,
    shipKey: shipKey(o.shipTo),
    modifiedAt: pacificToUtcIso(o.modifyDate),
  };
}

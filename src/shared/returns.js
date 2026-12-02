// The feedback loop: every refund, return and reship is traced back to the
// order, then to the people who picked and packed it. Some cases are decided
// automatically (refunded before it shipped = nobody's packing mistake; return
// reason "wrong item" = packing mistake). The rest wait for Gus to decide in
// the Returns screen. Decisions turn into mistakes on the person's report.
//
// Inputs:
//   refunds   from Shopify  [{id, orderName, createdAt, note, amount, staffName,
//                             items:[{title, sku, qty}], returnReasons:[], returnNotes:[]}]
//   orders/shipments        from ShipStation (see metrics.js)
//   resendTagIds            ShipStation tag ids that mark a reship (e.g. "RESEND")
//   reviews   saved decisions {key: {verdict, kind, personId, note, decidedAt}}

import { personResolver, firstShipByOrder, UNLINKED } from './metrics.js';
import { localDate } from './time.js';

export const KINDS = {
  wrong_part: 'Wrong part sent',
  wrong_qty: 'Wrong quantity',
  missing_item: 'Missing item',
  damaged_packing: 'Damaged (bad packing)',
  wrong_address: 'Wrong label / address',
};
export const NOT_PACKING = {
  not_shipped: 'Refunded before it shipped (out of stock / cancelled)',
  fitment: "Didn't fit / customer ordered wrong",
  defective: 'Defective part',
  carrier: 'Lost or late in the mail',
  changed_mind: 'Customer changed their mind',
  other: 'Other / not a packing problem',
};

/** Order numbers from Shopify ("#115473") and ShipStation ("115473") match on digits. */
export const orderKey = n => String(n ?? '').replace(/\D/g, '');

/** Shopify return reasons that are, on their face, a packing mistake. */
const PACKING_REASONS = new Set(['WRONG_ITEM']);
const REASON_TO_KIND = {
  DEFECTIVE: 'defective', NOT_AS_DESCRIBED: 'fitment', SIZE_TOO_SMALL: 'fitment', SIZE_TOO_LARGE: 'fitment',
  UNWANTED: 'changed_mind', STYLE: 'changed_mind', COLOR: 'changed_mind',
};

/** Index ShipStation orders and their first label, keyed by order number digits. */
function indexOrders(orders, shipments) {
  const first = firstShipByOrder(shipments);
  const firstShipment = new Map();
  for (const s of shipments) {
    if (s.voided || s.isReturn) continue;
    const cur = firstShipment.get(s.orderId);
    if (!cur || new Date(s.at) < new Date(cur.at)) firstShipment.set(s.orderId, s);
  }
  const byKey = new Map();
  for (const o of orders) {
    const k = orderKey(o.orderNumber);
    if (k) byKey.set(k, { order: o, shipment: firstShipment.get(o.id) || null, shippedAt: first.get(o.id) ?? null });
  }
  return byKey;
}

/** Who picked and who packed an order, as people ids (or null). */
function whoHandled(entry, resolve) {
  if (!entry?.shipment) return { packer: null, picker: null };
  const packer = resolve(entry.shipment.userId);
  const assigned = entry.order.assignedUserId ? resolve(entry.order.assignedUserId) : null;
  return {
    packer: packer === UNLINKED ? null : packer,
    picker: assigned && assigned !== UNLINKED ? assigned : (packer === UNLINKED ? null : packer),
  };
}

/** Suggest a verdict for a refund before anyone looks at it. */
export function autoVerdict(refund, entry) {
  const shippedAt = entry?.shippedAt;
  if (!entry || shippedAt == null || new Date(refund.createdAt).getTime() < shippedAt) {
    return { verdict: 'none', kind: 'not_shipped', auto: true };
  }
  const reasons = refund.returnReasons || [];
  if (reasons.some(r => PACKING_REASONS.has(r))) return { verdict: 'packer', kind: 'wrong_part', auto: true };
  const notPacking = reasons.map(r => REASON_TO_KIND[r]).find(Boolean);
  if (notPacking) return { verdict: 'none', kind: notPacking, auto: true };
  return { verdict: 'review', kind: null, auto: true };
}

/**
 * Build the review list: one item per refund and per reship, with who
 * handled the original order and the current decision (saved or automatic).
 */
export function buildReviewItems({ refunds = [], orders = [], shipments = [], people = [], resendTagIds = [], reviews = {}, timezone }) {
  const resolve = personResolver(people);
  const byKey = indexOrders(orders, shipments);
  const items = [];

  for (const r of refunds) {
    const entry = byKey.get(orderKey(r.orderName)) || null;
    const handled = whoHandled(entry, resolve);
    const key = `refund:${r.id}`;
    const auto = autoVerdict(r, entry);
    items.push(finishItem({
      key, type: 'refund', at: r.createdAt, orderNumber: r.orderName,
      shippedAt: entry?.shippedAt ?? null, ...handled,
      detail: r.items?.map(i => `${i.qty}× ${i.title}`).join(', ') || '',
      note: [r.note, ...(r.returnNotes || [])].filter(Boolean).join(' · '),
      reasons: r.returnReasons || [], amount: r.amount, staffName: r.staffName || null,
    }, auto, reviews[key], timezone));
  }

  // Reships: an order tagged RESEND points back at the customer's earlier order.
  const resend = new Set(resendTagIds.map(String));
  if (resend.size) {
    const byCustomer = new Map();
    for (const e of byKey.values()) {
      if (!e.order.shipKey || e.shippedAt == null) continue;
      if (!byCustomer.has(e.order.shipKey)) byCustomer.set(e.order.shipKey, []);
      byCustomer.get(e.order.shipKey).push(e);
    }
    for (const e of byKey.values()) {
      if (!(e.order.tagIds || []).some(t => resend.has(String(t)))) continue;
      const paid = new Date(e.order.paidAt || 0).getTime();
      const earlier = (byCustomer.get(e.order.shipKey) || [])
        .filter(x => x.order.id !== e.order.id && x.shippedAt < paid && paid - x.shippedAt < 60 * 864e5)
        .sort((a, b) => b.shippedAt - a.shippedAt)[0] || null;
      const handled = whoHandled(earlier, resolve);
      const key = `resend:${e.order.id}`;
      items.push(finishItem({
        key, type: 'resend', at: e.order.paidAt, orderNumber: earlier ? earlier.order.orderNumber : null,
        resendNumber: e.order.orderNumber, shippedAt: earlier?.shippedAt ?? null, ...handled,
        detail: earlier ? `Reship of order ${earlier.order.orderNumber}` : 'Reship: original order not found',
        note: '', reasons: [], amount: null, staffName: null,
      }, { verdict: 'review', kind: null, auto: true }, reviews[key], timezone));
    }
  }
  items.sort((a, b) => String(b.at).localeCompare(String(a.at)));
  return items;
}

/** Apply a saved decision over the automatic one and work out who is charged. */
function finishItem(item, auto, saved, timezone) {
  const d = saved || auto;
  const chargedTo = d.verdict === 'packer'
    ? (d.personId || (d.kind === 'wrong_part' || d.kind === 'wrong_qty' ? item.picker : item.packer) || item.packer)
    : null;
  return {
    ...item,
    verdict: d.verdict, kind: d.kind, decided: !!saved, auto: !saved,
    chargedTo,
    shipDay: item.shippedAt != null ? localDate(item.shippedAt, timezone) : null,
    decisionNote: saved?.note || '',
  };
}

/**
 * Mistakes for the scorecard: every review item charged to someone (counted
 * on the day the original order shipped) plus mistakes logged by hand.
 */
export function mistakesFrom(items, manual = []) {
  const out = [];
  for (const i of items) {
    if (i.verdict !== 'packer' || !i.chargedTo || !i.shipDay) continue;
    out.push({ id: i.key, personId: i.chargedTo, orderNumber: i.orderNumber, kind: i.kind, date: i.shipDay, note: i.note, source: i.type });
  }
  for (const m of manual) out.push({ ...m, source: 'manual' });
  return out;
}

/** Look up an order number: who picked it, who packed it, when. For the "log a mistake" box. */
export function lookupOrder(number, { orders, shipments, people, timezone }) {
  const entry = indexOrders(orders, shipments).get(orderKey(number));
  if (!entry) return null;
  const resolve = personResolver(people);
  const handled = whoHandled(entry, resolve);
  return {
    orderNumber: entry.order.orderNumber, shippedAt: entry.shippedAt,
    shipDay: entry.shippedAt != null ? localDate(entry.shippedAt, timezone) : null,
    units: entry.order.units, lines: entry.order.lines, ...handled,
  };
}

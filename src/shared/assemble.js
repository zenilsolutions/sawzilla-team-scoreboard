// Turns the raw synced files into the one object every screen scores from:
// review decisions become mistakes, and Shopify office work (refunds handled,
// phone orders entered) is tied to people. Shared by the app window and the
// shop-floor share link so both always agree.

import { withDefaults, shopifyResolver } from './metrics.js';
import { buildReviewItems, mistakesFrom } from './returns.js';
import { localDate } from './time.js';

/** ShipStation tags whose name says "resend"/"reship" mark reshipped orders. */
export function resendTagIds(tags = []) {
  return tags.filter(t => /resend|reship/i.test(t.name || '')).map(t => t.tagId);
}

/**
 * ds = {settings, people, shipments, orders, mistakes (logged by hand), reviews,
 *       refunds, drafts, tags, excused}
 */
export function assemble(ds) {
  const settings = withDefaults(ds.settings);
  const people = ds.people || [];
  const items = buildReviewItems({
    refunds: ds.refunds || [], orders: ds.orders || [], shipments: ds.shipments || [], people,
    resendTagIds: resendTagIds(ds.tags), reviews: ds.reviews || {}, timezone: settings.timezone,
  });
  return {
    settings, people,
    shipments: ds.shipments || [], orders: ds.orders || [],
    mistakes: mistakesFrom(items, ds.mistakes || []),
    manualMistakes: ds.mistakes || [],
    reviewItems: items,
    refunds: ds.refunds || [], drafts: ds.drafts || [],
    excused: ds.excused || {},
  };
}

/**
 * Shopify office work per person for a set of days: refunds they processed
 * and phone/draft orders they entered. Only counts what Shopify attributes
 * to a named staff member.
 */
export function officeWork(data, days) {
  const wanted = new Set(days);
  const tz = data.settings.timezone;
  const who = shopifyResolver(data.people);
  const out = new Map();
  const get = id => out.get(id) ?? out.set(id, { refunds: 0, refundAmount: 0, phoneOrders: 0 }).get(id);
  let unattributedRefunds = 0;
  for (const r of data.refunds) {
    if (!wanted.has(localDate(r.createdAt, tz))) continue;
    const id = who(r.staffName);
    if (!id) { unattributedRefunds++; continue; }
    const w = get(id);
    w.refunds++;
    w.refundAmount += r.amount || 0;
  }
  for (const d of data.drafts) {
    if (!wanted.has(localDate(d.createdAt, tz))) continue;
    const id = who(d.staffName);
    if (id) get(id).phoneOrders++;
  }
  return { byPerson: out, unattributedRefunds };
}

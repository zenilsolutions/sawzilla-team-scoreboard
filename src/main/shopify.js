// Shopify Admin GraphQL API, read-only, through an app made in the Shopify
// Dev Dashboard. The app's Client ID + Client secret are traded for an access
// token that lasts 24 hours ("client credentials" grant); we fetch a fresh one
// whenever it's close to running out, so nobody ever handles a token.
//
// What we read: refunds (what, when, why, by which staff member), returns and
// their reasons, and phone/draft orders with who created them. No customer
// names, emails or addresses are requested.

const API_VERSION = '2026-10';
const sleep = ms => new Promise(r => setTimeout(r, ms));

/** Turn whatever was typed ("your-store-1a2b", an admin link, "x.myshopify.com") into x.myshopify.com. */
export function normalizeShopDomain(input) {
  const s = String(input || '').trim().toLowerCase().replace(/^https?:\/\//, '');
  const admin = /admin\.shopify\.com\/store\/([a-z0-9-]+)/.exec(s);
  if (admin) return `${admin[1]}.myshopify.com`;
  const host = s.split('/')[0];
  if (host.endsWith('.myshopify.com')) return host;
  if (/^[a-z0-9-]+$/.test(host)) return `${host}.myshopify.com`;
  return host; // a custom domain; the token request will explain if it fails
}

/** A client for one store. */
export function shopify({ domain, clientId, clientSecret }) {
  const shop = normalizeShopDomain(domain);
  let token = null;
  let tokenExpires = 0;

  /** Get (or reuse) a 24-hour access token. */
  async function accessToken() {
    if (token && Date.now() < tokenExpires - 5 * 60000) return token;
    const res = await fetch(`https://${shop}/admin/oauth/access_token`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Accept: 'application/json' },
      body: JSON.stringify({ client_id: clientId, client_secret: clientSecret, grant_type: 'client_credentials' }),
    });
    const text = await res.text();
    if (!res.ok) {
      if (/shop_not_permitted/.test(text)) throw new Error('Shopify refused: this app must be created in the same Shopify organization that owns the store.');
      if (res.status === 400 || res.status === 401) throw new Error('Shopify said the Client ID or Client secret is wrong, or the app is not installed on this store.');
      throw new Error(`Shopify token request failed (${res.status}): ${text.slice(0, 200)}`);
    }
    const body = JSON.parse(text);
    token = body.access_token;
    tokenExpires = Date.now() + (Number(body.expires_in) || 86399) * 1000;
    return token;
  }

  /** Run one GraphQL query; retries when Shopify asks us to slow down. */
  async function gql(query, variables = {}) {
    for (let attempt = 0; attempt < 5; attempt++) {
      const res = await fetch(`https://${shop}/admin/api/${API_VERSION}/graphql.json`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', 'X-Shopify-Access-Token': await accessToken() },
        body: JSON.stringify({ query, variables }),
      });
      if (res.status === 429 || res.status >= 500) { await sleep(2000 * (attempt + 1)); continue; }
      if (res.status === 401) { token = null; continue; }
      const body = await res.json();
      const throttled = body.errors?.some(e => e.extensions?.code === 'THROTTLED');
      if (throttled) { await sleep(2000 * (attempt + 1)); continue; }
      if (body.errors?.length) {
        const err = new Error(body.errors.map(e => e.message).join('; '));
        err.graphql = true;
        throw err;
      }
      return body.data;
    }
    throw new Error('Shopify kept asking us to slow down. Try again in a minute.');
  }

  return { shop, gql, accessToken };
}

// ---------- queries ----------
// Optional parts are dropped one by one if this store's access doesn't allow
// them (for example staff names need extra permission on some plans).

// Sizes are kept small because Shopify refuses any single query that would
// cost more than 1,000 points; pageOrders halves the page size if it still does.
const PARTS = {
  staff: 'staffMember { name }',
  returns: `returns(first: 3) { nodes { createdAt returnLineItems(first: 10) { nodes {
    ... on ReturnLineItem { quantity returnReasonNote customerNote returnReasonDefinition { handle name } } } } } }`,
  events: 'events(first: 15, sortKey: CREATED_AT, reverse: true) { nodes { createdAt message } }',
};

/** Build the refunded-orders query with only the parts that work. */
function refundQuery(parts) {
  return `query ($q: String!, $after: String, $n: Int!) {
    orders(first: $n, after: $after, query: $q, sortKey: UPDATED_AT) {
      pageInfo { hasNextPage endCursor }
      nodes {
        id name createdAt
        refunds(first: 5) {
          id createdAt note ${parts.includes('staff') ? PARTS.staff : ''}
          totalRefundedSet { shopMoney { amount } }
          refundLineItems(first: 10) { nodes { quantity lineItem { title sku } } }
        }
        ${parts.includes('returns') ? PARTS.returns : ''}
        ${parts.includes('events') ? PARTS.events : ''}
      }
    }
  }`;
}

/** Build the phone/draft orders query. */
function draftOrderQuery(withEvents) {
  return `query ($q: String!, $after: String, $n: Int!) {
    orders(first: $n, after: $after, query: $q, sortKey: CREATED_AT) {
      pageInfo { hasNextPage endCursor }
      nodes { id name createdAt sourceName ${withEvents ? PARTS.events : ''} }
    }
  }`;
}

const tooCostly = e => /max cost|exceeds the single query|MAX_COST_EXCEEDED/i.test(e.message);

/** Page through an orders query, shrinking the page if Shopify says it costs too much. */
async function pageOrders(client, query, q, pageSize = 10) {
  const out = [];
  let after = null;
  let n = pageSize;
  for (let i = 0; i < 500; i++) {
    let data;
    try {
      data = await client.gql(query, { q, after, n });
    } catch (e) {
      if (e.graphql && tooCostly(e) && n > 1) { n = Math.max(1, Math.floor(n / 2)); i--; continue; }
      throw e;
    }
    out.push(...data.orders.nodes);
    if (!data.orders.pageInfo.hasNextPage) break;
    after = data.orders.pageInfo.endCursor;
  }
  return out;
}

/** Try a query with every optional part, dropping parts Shopify refuses. */
async function withFallback(run, parts) {
  let use = [...parts];
  for (;;) {
    try {
      return { result: await run(use), parts: use };
    } catch (e) {
      if (!e.graphql || !use.length) throw e;
      const bad = use.find(p => new RegExp(p === 'staff' ? 'staff' : p === 'returns' ? 'return' : 'event', 'i').test(e.message)) || use[use.length - 1];
      console.warn(`[shopify] dropping "${bad}" from the query: ${e.message}`);
      use = use.filter(p => p !== bad);
    }
  }
}

/** Find who did something from an order-history message like "Gus Alejandro refunded $12.00". */
export function actorFrom(events, verb) {
  for (const ev of events || []) {
    const m = new RegExp(`^(.+?) (${verb})\\b`, 'i').exec(ev.message || '');
    if (m && !/^(shopify|the customer|customer|an app|system)/i.test(m[1])) return m[1].replace(/<[^>]+>/g, '').trim();
  }
  return null;
}

/** Map Shopify's return reason handles ("wrong-item") to the old enum names. */
function reasonCode(def) {
  const h = String(def?.handle || def?.name || '').toUpperCase().replace(/[^A-Z]+/g, '_').replace(/^_|_$/g, '');
  return h || null;
}

/**
 * Refunds created since `sinceIso`, flattened to one row per refund.
 * Returns {refunds, partsUsed}.
 */
export async function fetchRefunds(client, sinceIso) {
  const day = sinceIso.slice(0, 10);
  const q = `updated_at:>=${day} AND (financial_status:refunded OR financial_status:partially_refunded)`;
  const { result: orders, parts } = await withFallback(
    use => pageOrders(client, refundQuery(use), q, 8), ['staff', 'returns', 'events']);
  const refunds = [];
  for (const o of orders) {
    const reasons = [], notes = [];
    for (const r of o.returns?.nodes || []) {
      for (const li of r.returnLineItems?.nodes || []) {
        const code = reasonCode(li.returnReasonDefinition);
        if (code) reasons.push(code);
        if (li.returnReasonNote) notes.push(li.returnReasonNote);
        if (li.customerNote) notes.push(li.customerNote);
      }
    }
    const refundActor = actorFrom(o.events?.nodes, 'refunded');
    for (const r of o.refunds || []) {
      if (r.createdAt < sinceIso) continue;
      refunds.push({
        id: r.id.split('/').pop(), orderName: o.name, createdAt: r.createdAt, note: r.note || '',
        amount: Number(r.totalRefundedSet?.shopMoney?.amount || 0),
        staffName: r.staffMember?.name || refundActor || null,
        items: (r.refundLineItems?.nodes || []).map(n => ({ title: n.lineItem?.title || '', sku: n.lineItem?.sku || '', qty: n.quantity })),
        returnReasons: reasons, returnNotes: notes,
      });
    }
  }
  return { refunds, partsUsed: parts };
}

/** Phone/draft orders created since `sinceIso`, with who entered them when Shopify says. */
export async function fetchDraftOrders(client, sinceIso) {
  const q = `created_at:>=${sinceIso.slice(0, 10)} AND source_name:shopify_draft_order`;
  const { result } = await withFallback(use => pageOrders(client, draftOrderQuery(use.includes('events')), q, 25), ['events']);
  return result.map(o => ({
    id: o.id.split('/').pop(), name: o.name, createdAt: o.createdAt,
    staffName: actorFrom(o.events?.nodes, 'created this order|created an order|placed this order'),
  }));
}

/** Check the connection: store name and domain. */
export async function testShopify(client) {
  const data = await client.gql('{ shop { name myshopifyDomain } }');
  return { name: data.shop.name, domain: data.shop.myshopifyDomain };
}

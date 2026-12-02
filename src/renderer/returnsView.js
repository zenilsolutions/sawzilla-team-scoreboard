// Returns & mistakes: the feedback loop. Every Shopify refund/return and every
// RESEND order shows who picked and packed the original order. Gus decides
// "packing mistake" (charged to that person's report) or "not packing".
// Clear cases are decided automatically and can be changed. He can also log a
// mistake by order number.

import { app, reload } from './app.js';
import { KINDS, NOT_PACKING, lookupOrder } from '../shared/returns.js';
import { esc, fmt, shortDate, toast } from './ui.js';
import { localDate } from '../shared/time.js';

let tab = 'review';

/** Draw the screen into `el`. */
export async function renderReturns(el) {
  const items = app.data.reviewItems;
  const people = app.data.people.filter(p => p.active !== false);
  const name = id => app.data.people.find(p => p.id === id)?.name || null;
  const tz = app.data.settings.timezone;
  const groups = {
    review: items.filter(i => i.verdict === 'review'),
    charged: items.filter(i => i.verdict === 'packer'),
    clear: items.filter(i => i.verdict === 'none'),
  };
  const manual = [...app.data.manualMistakes].sort((a, b) => String(b.date).localeCompare(String(a.date)));
  const tabs = [['review', `Needs a decision (${groups.review.length})`], ['charged', `Packing mistakes (${groups.charged.length})`], ['clear', `Not packing related (${groups.clear.length})`], ['log', 'Log a mistake']];

  el.innerHTML = `<div class="page">
    <div class="row spread"><h1>Returns &amp; mistakes</h1>
      <p class="muted small">Refunds and returns come from Shopify (last 60–120 days); reships are ShipStation orders tagged RESEND.</p></div>
    <div class="seg">${tabs.map(([k, t]) => `<button data-tab="${k}" class="${tab === k ? 'on' : ''}">${t}</button>`).join('')}</div>
    <div id="body"></div>
  </div>`;
  el.querySelectorAll('[data-tab]').forEach(b => b.onclick = () => { tab = b.dataset.tab; renderReturns(el); });
  const body = el.querySelector('#body');
  if (tab === 'log') return renderLog(body, people, manual, name, tz, el);
  const list = groups[tab];
  body.innerHTML = list.length ? `<div class="cards">${list.slice(0, 300).map(i => card(i, people, name)).join('')}</div>`
    : `<div class="panel"><p class="muted">${{ review: 'Nothing waiting. Every refund and reship has a decision.', charged: 'No packing mistakes recorded.', clear: 'None yet.' }[tab]}</p></div>`;
  wireCards(body, el);
}

/** One review card. */
function card(i, people, name) {
  const packer = name(i.packer), picker = name(i.picker);
  const status = i.verdict === 'packer'
    ? `<span class="tag charged">Packing mistake · ${esc(KINDS[i.kind] || i.kind)} · charged to ${esc(name(i.chargedTo) || '?')}</span>`
    : i.verdict === 'none' ? `<span class="tag clear">${esc(NOT_PACKING[i.kind] || 'Not packing related')}</span>` : '<span class="tag">Waiting for a decision</span>';
  const opts = people.map(p => `<option value="${esc(p.id)}" ${p.id === (i.chargedTo || i.packer) ? 'selected' : ''}>${esc(p.name)}</option>`).join('');
  return `<div class="rcard" data-key="${esc(i.key)}">
    <div class="head">
      <b>${i.type === 'resend' ? `Reship ${esc(i.resendNumber || '')}` : `Refund on order ${esc(i.orderNumber)}`}</b>
      <span class="muted small">${i.at ? esc(shortDate(String(i.at).slice(0, 10))) : ''}${i.amount ? ` · $${fmt(i.amount, 2)}` : ''}${i.staffName ? ` · by ${esc(i.staffName)}` : ''}</span>
      ${status}${i.auto && i.verdict !== 'review' ? '<span class="muted small">(decided automatically)</span>' : ''}
    </div>
    ${i.detail ? `<div>${esc(i.detail)}</div>` : ''}
    ${i.reasons.length ? `<div class="small">Return reason: <b>${esc(i.reasons.join(', ').toLowerCase().replace(/_/g, ' '))}</b></div>` : ''}
    ${i.note ? `<div class="small muted">“${esc(i.note)}”</div>` : ''}
    <div class="who">
      <span>Packed by <b>${esc(packer || '—')}</b></span>
      <span>Picked by <b>${esc(picker || '—')}</b></span>
      <span class="muted">${i.shipDay ? `shipped ${esc(shortDate(i.shipDay))}` : 'never shipped'}</span>
    </div>
    <div class="actions">
      <select class="kind" aria-label="What went wrong">
        ${i.verdict === 'review' ? '<option value="" selected disabled>Choose what happened…</option>' : ''}
        <optgroup label="Packing mistake">${Object.entries(KINDS).map(([k, t]) => `<option value="p:${k}" ${i.verdict === 'packer' && i.kind === k ? 'selected' : ''}>${esc(t)}</option>`).join('')}</optgroup>
        <optgroup label="Not a packing mistake">${Object.entries(NOT_PACKING).map(([k, t]) => `<option value="n:${k}" ${i.verdict === 'none' && i.kind === k ? 'selected' : ''}>${esc(t)}</option>`).join('')}</optgroup>
      </select>
      <label class="small">Charge to <select class="person">${opts}</select></label>
      <button class="btn small save">Save decision</button>
      ${i.decided ? '<button class="btn ghost small undo">Undo</button>' : ''}
    </div>
  </div>`;
}

/** Buttons on the cards. */
function wireCards(body, el) {
  body.querySelectorAll('.rcard').forEach(c => {
    const key = c.dataset.key;
    c.querySelector('.save').onclick = async () => {
      if (!c.querySelector('.kind').value) return toast('Choose what happened first.', true);
      const [v, kind] = c.querySelector('.kind').value.split(':');
      const decision = v === 'p' ? { verdict: 'packer', kind, personId: c.querySelector('.person').value } : { verdict: 'none', kind };
      await window.sz.saveReview(key, decision);
      await reload();
      toast(v === 'p' ? 'Charged as a packing mistake' : 'Marked as not a packing mistake');
      renderReturns(el);
    };
    c.querySelector('.undo')?.addEventListener('click', async () => {
      await window.sz.saveReview(key, null);
      await reload();
      renderReturns(el);
    });
  });
}

/** The "log a mistake" tab: type an order number, see who handled it, charge it. */
function renderLog(body, people, manual, name, tz, el) {
  const today = localDate(Date.now(), tz);
  body.innerHTML = `<div class="grid2">
    <form class="panel" id="logForm">
      <h2>Log a mistake</h2>
      <p class="muted small">For a complaint, a wrong part caught at the bench, or anything that didn't come through Shopify.</p>
      <label class="field">Order number<input id="ord" placeholder="e.g. 115473" autocomplete="off"></label>
      <div id="found" class="note">Type an order number to see who picked and packed it.</div>
      <label class="field">What went wrong<select id="kind">${Object.entries(KINDS).map(([k, t]) => `<option value="${k}">${esc(t)}</option>`).join('')}</select></label>
      <label class="field">Charge to<select id="who">${people.map(p => `<option value="${esc(p.id)}">${esc(p.name)}</option>`).join('')}</select></label>
      <label class="field">Day it shipped<input id="day" type="date" value="${today}" max="${today}"></label>
      <label class="field">Note (optional)<input id="note" maxlength="200"></label>
      <button class="btn" type="submit">Save mistake</button>
    </form>
    <div class="panel">
      <h2>Logged by hand</h2>
      ${manual.length ? `<div class="cards">${manual.slice(0, 200).map(m => `<div class="row spread small"><span><b>${esc(name(m.personId) || '?')}</b> · ${esc(KINDS[m.kind] || m.kind)}${m.orderNumber ? ` · order ${esc(m.orderNumber)}` : ''}${m.note ? ` · ${esc(m.note)}` : ''} <span class="muted">· ${esc(shortDate(m.date))}</span></span><button class="btn ghost small" data-del="${esc(m.id)}">Remove</button></div>`).join('')}</div>` : '<p class="muted">None yet.</p>'}
    </div>
  </div>`;
  const ord = body.querySelector('#ord');
  ord.oninput = () => {
    const hit = lookupOrder(ord.value, { orders: app.data.orders, shipments: app.data.shipments, people: app.data.people, timezone: tz });
    const found = body.querySelector('#found');
    if (!ord.value.trim()) { found.textContent = 'Type an order number to see who picked and packed it.'; return; }
    if (!hit) { found.textContent = 'Not found in the synced orders (last 120 days).'; return; }
    found.innerHTML = `Order ${esc(hit.orderNumber)}: packed by <b>${esc(name(hit.packer) || '—')}</b>, picked by <b>${esc(name(hit.picker) || '—')}</b>${hit.shipDay ? `, shipped ${esc(shortDate(hit.shipDay))}` : ', not shipped yet'} · ${hit.lines} part(s), ${hit.units} item(s)`;
    if (hit.packer) body.querySelector('#who').value = hit.packer;
    if (hit.shipDay) body.querySelector('#day').value = hit.shipDay;
  };
  body.querySelector('#logForm').onsubmit = async ev => {
    ev.preventDefault();
    await window.sz.addMistake({
      orderNumber: ord.value.trim(), kind: body.querySelector('#kind').value,
      personId: body.querySelector('#who').value, date: body.querySelector('#day').value,
      note: body.querySelector('#note').value.trim(),
    });
    await reload();
    toast('Mistake saved');
    renderReturns(el);
  };
  body.querySelectorAll('[data-del]').forEach(b => b.onclick = async () => {
    await window.sz.deleteMistake(b.dataset.del);
    await reload();
    renderReturns(el);
  });
}

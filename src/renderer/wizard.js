// First-run setup wizard. Two roads:
//   A. "I have a setup file": pick the file, type the passphrase, done.
//   B. From scratch: ShipStation keys -> Shopify app keys (optional).
// Both then: first sync (62 days) -> who's on the team (+ their emails) ->
// email reports (optional) -> targets -> dashboard.

import { app, reload, route } from './app.js';
import { suggestTargets, withDefaults } from '../shared/metrics.js';
import { assemble } from '../shared/assemble.js';
import { uid } from '../shared/ids.js';
import { localDate, localMinutes } from '../shared/time.js';
import { esc, toast, clockFromMinutes } from './ui.js';
import { emailFormHtml, wireEmailForm } from './emailView.js';

const STEPS = ['welcome', 'shipstation', 'shopify', 'sync', 'team', 'email', 'targets'];
let step = 'welcome';

/** Start the wizard at a given step (Settings → "Change keys" starts at ShipStation). */
export function wizardStart(name) { step = name; }

/** Draw the current wizard step into `root`. */
export async function renderWizard(root) {
  if (step === 'welcome' && app.state.shipstation) step = app.state.meta.shipmentsSyncedAt ? 'team' : 'sync';
  const i = STEPS.indexOf(step);
  root.innerHTML = `<div class="wizard">
    <div class="row spread"><span class="brand" style="font-size:20px">Sawzilla <b style="color:var(--accent)">Scoreboard</b></span><span class="muted small">Setup · step ${i + 1} of ${STEPS.length}</span></div>
    <div class="steps">${STEPS.map((_, j) => `<span class="${j <= i ? 'done' : ''}"></span>`).join('')}</div>
    <div id="step"></div>
  </div>`;
  const el = root.querySelector('#step');
  ({ welcome, shipstation, shopify, sync, team, email, targets })[step](el, root);
}

/** Move to another step and redraw. */
const go = (name, root) => { step = name; renderWizard(root); };

/** Step 1: welcome. */
function welcome(el, root) {
  el.innerHTML = `<div class="panel">
    <h1>Welcome, let's set up your scoreboard</h1>
    <p>This app reads ShipStation and Shopify and shows, for every person on the team, how much they picked and packed, how fast, how accurately, and when they started. Today, this week, this month. It takes about 5 minutes.</p>
    <p class="muted">Nothing is changed in ShipStation or Shopify. The app only reads.</p>
  </div>
  <div class="grid2">
    <div class="panel"><h2>I have a setup file</h2><p class="muted">Whoever set this up sent you a file ending in <b>.sawzilla</b> and a passphrase.</p>
      <div id="fileBox" class="hidden"><p class="small" id="fileName"></p><label class="field">Passphrase<input type="password" id="pass" autocomplete="off"></label></div>
      <p id="impErr" class="err hidden"></p>
      <div class="row"><button class="btn" id="pick">Choose the file…</button><button class="btn hidden" id="unlock">Unlock and continue</button></div></div>
    <div class="panel"><h2>Set up from scratch</h2><p class="muted">You'll copy two keys from ShipStation and (optional) two from Shopify. Each step shows you exactly where to click.</p>
      <div><button class="btn dark" id="scratch">Start</button></div></div>
  </div>`;
  let filePath = null;
  el.querySelector('#scratch').onclick = () => go('shipstation', root);
  el.querySelector('#pick').onclick = async () => {
    filePath = await window.sz.pickSetupFile();
    if (!filePath) return;
    el.querySelector('#fileName').textContent = `File: ${filePath.split(/[\\/]/).pop()}`;
    el.querySelector('#fileBox').classList.remove('hidden');
    el.querySelector('#unlock').classList.remove('hidden');
    el.querySelector('#pass').focus();
  };
  const unlock = async () => {
    const r = await window.sz.importSetup(filePath, el.querySelector('#pass').value);
    const err = el.querySelector('#impErr');
    if (!r.ok) { err.textContent = r.error; err.classList.remove('hidden'); return; }
    await reload();
    toast(`Setup loaded: ${r.people} people${r.shopify ? ', Shopify connected' : ''}`);
    go('sync', root);
  };
  el.querySelector('#unlock').onclick = unlock;
  el.querySelector('#pass').onkeydown = e => { if (e.key === 'Enter') unlock(); };
}

/** Step 2: ShipStation API key + secret. */
function shipstation(el, root) {
  el.innerHTML = `<div class="panel">
    <h1>Connect ShipStation</h1>
    <p>ShipStation records who printed every label and who each order is assigned to. That's where the picking and packing numbers come from.</p>
    <ol class="howto">
      <li>Click <b>Open ShipStation API settings</b> below and sign in with the main ShipStation account.</li>
      <li>Under <b>Select API Version</b>, keep <b>V1 API</b>.</li>
      <li>Click <b>Generate API Key</b> (ShipStation may ask for your password). If the button is grey, delete a key marked <b>Expired</b> first.</li>
      <li>Copy the <b>API Key</b> and the <b>API Secret</b> it shows and paste them below. ShipStation only shows the secret once.</li>
    </ol>
    <div><button class="btn ghost" id="openSS">Open ShipStation API settings ↗</button></div>
    <div class="fields">
      <label class="field">API Key<input id="ssKey" autocomplete="off" spellcheck="false"></label>
      <label class="field">API Secret<input id="ssSecret" type="password" autocomplete="off" spellcheck="false"></label>
    </div>
    <p id="ssMsg" class="hidden"></p>
    <div class="row"><button class="btn ghost" id="back">← Back</button><button class="btn" id="test">Test and continue</button></div>
  </div>`;
  el.querySelector('#openSS').onclick = () => window.sz.open('https://ship.shipstation.com/settings/api');
  el.querySelector('#back').onclick = () => go('welcome', root);
  el.querySelector('#test').onclick = async () => {
    const key = el.querySelector('#ssKey').value.trim(), secret = el.querySelector('#ssSecret').value.trim();
    const msg = el.querySelector('#ssMsg');
    if (!key || !secret) { msg.className = 'err'; msg.textContent = 'Paste both the API Key and the API Secret.'; return; }
    el.querySelector('#test').disabled = true;
    msg.className = 'note'; msg.textContent = 'Checking with ShipStation…';
    const r = await window.sz.testShipStation({ key, secret });
    el.querySelector('#test').disabled = false;
    if (!r.ok) { msg.className = 'err'; msg.textContent = r.error; return; }
    await window.sz.saveConnections({ shipstation: { key, secret } });
    await reload();
    toast(`ShipStation connected: ${r.users.length} logins found`);
    go('shopify', root);
  };
}

/** Step 3: Shopify app (optional). */
function shopify(el, root) {
  el.innerHTML = `<div class="panel">
    <h1>Connect Shopify <span class="muted" style="font-size:16px;font-weight:500">(optional, recommended)</span></h1>
    <p>Shopify adds the returns side: refunds and returns get traced back to whoever picked and packed the order. It also shows which staff member processed refunds and entered phone orders.</p>
    <ol class="howto">
      <li>Click <b>Open Shopify Dev Dashboard</b> and sign in as the store owner.</li>
      <li><b>Apps → Create app → Create app manually</b>. Name: <b>Sawzilla Scoreboard</b>. Untick <b>Embed app in Shopify admin</b>. In <b>Scopes</b> type <code>read_orders,read_returns</code>. Click <b>Create app</b>, then <b>Release</b>.</li>
      <li>Back on the <b>Apps</b> list, click <b>⋮</b> next to it → <b>Install app</b> → pick your store → <b>Install</b>.</li>
      <li>Open the app → <b>Settings</b>. Copy the <b>Client ID</b> and the <b>Client secret</b> (click the eye) into the boxes below.</li>
      <li><b>Store</b>: your Shopify admin link, or just the part after <code>/store/</code>.</li>
    </ol>
    <div><button class="btn ghost" id="openShop">Open Shopify Dev Dashboard ↗</button></div>
    <div class="fields">
      <label class="field">Store<input id="shDomain" placeholder="e.g. your-store-1a2b" autocomplete="off" spellcheck="false" value="${esc(app.state.shopify?.domain || '')}"></label>
      <label class="field">Client ID<input id="shId" autocomplete="off" spellcheck="false"></label>
      <label class="field">Client secret<input id="shSecret" type="password" autocomplete="off" spellcheck="false"></label>
    </div>
    <p id="shMsg" class="hidden"></p>
    <div class="row"><button class="btn ghost" id="back">← Back</button><button class="btn" id="test">Test and continue</button><button class="btn ghost" id="skip">Skip for now</button></div>
  </div>`;
  el.querySelector('#openShop').onclick = () => window.sz.open('https://dev.shopify.com/dashboard');
  el.querySelector('#back').onclick = () => go('shipstation', root);
  el.querySelector('#skip').onclick = () => go('sync', root);
  el.querySelector('#test').onclick = async () => {
    const domain = el.querySelector('#shDomain').value.trim(), clientId = el.querySelector('#shId').value.trim(), clientSecret = el.querySelector('#shSecret').value.trim();
    const msg = el.querySelector('#shMsg');
    if (!domain || !clientId || !clientSecret) { msg.className = 'err'; msg.textContent = 'Fill in the store, Client ID and Client secret, or skip this step.'; return; }
    el.querySelector('#test').disabled = true;
    msg.className = 'note'; msg.textContent = 'Checking with Shopify…';
    const r = await window.sz.testShopify({ domain, clientId, clientSecret });
    el.querySelector('#test').disabled = false;
    if (!r.ok) { msg.className = 'err'; msg.textContent = r.error; return; }
    await window.sz.saveConnections({ shopify: { domain, clientId, clientSecret } });
    await reload();
    toast(`Shopify connected: ${r.name}`);
    go('sync', root);
  };
}

/** Step 4: first sync, with a progress bar. */
async function sync(el, root) {
  el.innerHTML = `<div class="panel">
    <h1>Reading the last two months</h1>
    <p>Copying labels, orders${app.state.shopify ? ', refunds and returns' : ''} onto this computer. This takes a few minutes the first time; after that it updates by itself every 10 minutes.</p>
    <div class="progress"><div id="bar" style="width:2%"></div></div>
    <p class="muted" id="stage">Starting…</p>
    <p id="syncErr" class="err hidden"></p>
    <div class="row hidden" id="retryRow"><button class="btn ghost" id="backKeys">← Check the keys</button><button class="btn" id="retry">Try again</button></div>
  </div>`;
  const onP = e => {
    const bar = el.querySelector('#bar'); if (!bar) return;
    bar.style.width = `${Math.max(2, e.detail.pct)}%`;
    el.querySelector('#stage').textContent = e.detail.stage;
  };
  window.addEventListener('sync-progress', onP);
  const r = await window.sz.sync();
  window.removeEventListener('sync-progress', onP);
  if (!r.ok) {
    el.querySelector('#syncErr').textContent = `Couldn't finish: ${r.error}`;
    el.querySelector('#syncErr').classList.remove('hidden');
    el.querySelector('#retryRow').classList.remove('hidden');
    el.querySelector('#retry').onclick = () => go('sync', root);
    el.querySelector('#backKeys').onclick = () => go('shipstation', root);
    return;
  }
  await reload();
  go('team', root);
}

/**
 * Labels in the last two months and the usual first-label time (median, in
 * minutes after midnight) for each ShipStation login.
 */
function loginStats() {
  const tz = withDefaults(app.raw.settings).timezone;
  const byLogin = new Map();
  for (const s of app.raw.shipments) {
    const id = uid(s.userId);
    if (!id || s.voided) continue;
    const st = byLogin.get(id) ?? byLogin.set(id, { labels: 0, firstByDay: new Map() }).get(id);
    st.labels++;
    const day = localDate(s.at, tz), t = new Date(s.at).getTime();
    if (!st.firstByDay.has(day) || t < st.firstByDay.get(day)) st.firstByDay.set(day, t);
  }
  const out = new Map();
  for (const [id, st] of byLogin) {
    const mins = [...st.firstByDay.values()].map(t => localMinutes(t, tz)).sort((a, b) => a - b);
    out.set(id, { labels: st.labels, usualFirst: mins.length ? mins[Math.floor(mins.length / 2)] : null });
  }
  return out;
}

/** Step 5: who is on the team, and the email each person's report goes to. */
function team(el, root) {
  const stats = loginStats();
  const ignored = new Set((app.state.meta.ignoredUserIds || []).map(uid));
  const linked = new Set(app.raw.people.flatMap(p => p.ssUserIds || []).map(uid));
  // Everyone already on the list, then any other active ShipStation login.
  const rows = [
    ...app.raw.people.map(p => ({ person: p, logins: (p.ssUserIds || []).map(uid) })),
    ...app.raw.ssUsers.filter(u => !linked.has(uid(u.userId)) && !ignored.has(uid(u.userId)) && u.active !== false)
      .map(u => ({ login: u, logins: [uid(u.userId)] })),
  ].map(r => {
    const st = r.logins.map(id => stats.get(id)).filter(Boolean);
    const labels = st.reduce((a, x) => a + x.labels, 0);
    const usual = st.find(x => x.usualFirst != null)?.usualFirst ?? null;
    const name = r.person?.name || r.login?.name || r.login?.userName || 'New person';
    const email = r.person?.email ?? (/@/.test(r.login?.userName || '') ? r.login.userName : '');
    return { ...r, labels, usual, name, email, on: r.person ? r.person.active !== false : labels > 0 };
  }).sort((a, b) => b.labels - a.labels);

  el.innerHTML = `<div class="panel">
    <h1>Who's on the team?</h1>
    <p>These are the ShipStation logins. The ones that printed labels in the last two months are ticked. Untick anyone who shouldn't be on the board (an office login, someone who left).</p>
    <p><b>Email</b>: where that person's own report goes (only their numbers). Leave it blank for anyone who shouldn't get one. <b>Start time</b> is optional: it's used to flag a late start, so pick the time their first label should be printed by.</p>
    <div class="tablewrap"><table class="lb teamtable">
      <thead><tr><th>On board</th><th>Name</th><th>Email for their report</th><th>Start time</th><th>From ShipStation</th></tr></thead>
      <tbody>${rows.map((r, i) => `<tr data-i="${i}" style="cursor:default">
        <td><input type="checkbox" class="on" ${r.on ? 'checked' : ''} aria-label="On the board"></td>
        <td><input type="text" class="nm" value="${esc(r.name)}" aria-label="Name" style="border:1px solid #c8cdcb;border-radius:6px;padding:5px 7px;width:100%"></td>
        <td><input type="email" class="em" value="${esc(r.email || '')}" placeholder="name@gmail.com" aria-label="Email for ${esc(r.name)}"></td>
        <td><input type="time" class="st" value="${esc(r.person?.startTime || '')}" aria-label="Start time"></td>
        <td class="small muted">${r.labels ? `${r.labels.toLocaleString()} labels in 2 months${r.usual != null ? ` · first label usually ${clockFromMinutes(r.usual)}` : ''}` : 'No labels in 2 months'}</td>
      </tr>`).join('') || '<tr><td colspan="5" class="muted">ShipStation didn\'t list any logins. Check the keys, or add people later in Settings.</td></tr>'}</tbody>
    </table></div>
    <p class="muted small">Later, in Settings, you can merge two logins into one person and set work days.</p>
    <div class="row"><button class="btn" id="next">Save and continue</button></div>
  </div>`;
  el.querySelector('#next').onclick = async () => {
    const list = [];
    rows.forEach((r, i) => {
      const tr = el.querySelector(`tr[data-i="${i}"]`);
      const on = tr.querySelector('.on').checked;
      const name = tr.querySelector('.nm').value.trim() || r.name;
      const fields = { name, active: on, email: tr.querySelector('.em').value.trim(), startTime: tr.querySelector('.st').value };
      if (r.person) list.push({ ...r.person, ...fields, shopifyNames: [...new Set([name, ...(r.person.shopifyNames || [])])] });
      else if (on) list.push({ id: crypto.randomUUID(), ...fields, ssUserIds: r.logins, shopifyNames: [name], workdays: null });
    });
    const bad = list.find(p => p.email && !/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(p.email));
    if (bad) return toast(`Check ${bad.name}'s email address.`, true);
    await window.sz.savePeople(list);
    await reload();
    go('email', root);
  };
}

/** Step 6: email reports (optional). */
function email(el, root) {
  const withEmail = app.raw.people.filter(p => p.active !== false && p.email).length;
  el.innerHTML = `<div class="panel">
    <h1>Email everyone their numbers <span class="muted" style="font-size:16px;font-weight:500">(optional, recommended)</span></h1>
    <p>Every work day at the time below, each person gets <b>their own</b> numbers by email: their day, their week so far, and where they stand. Monday morning they get last week's final numbers, and on the first work day of the month, last month's. The team summary goes to you.</p>
    <p class="muted">${withEmail ? `${withEmail} people have an email address.` : 'Nobody has an email address yet: go back a step to add them, or add them later in Settings.'} Emails are sent from an email account you own. A Gmail account is easiest.</p>
    ${emailFormHtml()}
    <div class="row"><button class="btn ghost" id="back">← Back</button><button class="btn" id="save">Send a test and continue</button><button class="btn ghost" id="skip">Skip for now</button></div>
  </div>`;
  const form = wireEmailForm(el);
  el.querySelector('#back').onclick = () => go('team', root);
  el.querySelector('#skip').onclick = () => go('targets', root);
  el.querySelector('#save').onclick = async () => {
    el.querySelector('#save').disabled = true;
    const ok = await form.save();
    el.querySelector('#save').disabled = false;
    if (ok) { await reload(); go('targets', root); }
  };
}

/** Step 7: targets, suggested from the team's own recent pace. */
function targets(el, root) {
  const s = withDefaults(app.raw.settings);
  const t = suggestTargets(assemble(app.raw)) || { paceGreen: s.paceGreen, paceYellow: s.paceYellow, basedOn: 0 };
  el.innerHTML = `<div class="panel">
    <h1>Set the targets</h1>
    <p>Everyone is scored in <b>work points</b>: 1 point per package, plus extra for bigger orders (each extra different part +${s.weights.extraLine}, each extra unit +${s.weights.extraUnit}). That way the guy packing big multi-part orders isn't beaten by the guy packing only single parts.</p>
    <p>${t.basedOn ? `From the last 4 weeks, the team's typical pace is about <b>${t.paceGreen} points an hour</b>. We suggest:` : 'Not enough history to suggest a number yet, so here are starting targets:'}</p>
    <div class="fields">
      <label class="field">Green: points per hour<input type="number" step="0.5" id="pg" value="${t.paceGreen}"><span class="hint">At or above this = green</span></label>
      <label class="field">Yellow starts at<input type="number" step="0.5" id="py" value="${t.paceYellow}"><span class="hint">Below this = red</span></label>
      <label class="field">Same-day cutoff<input type="time" id="cut" value="${esc(s.cutoff)}"><span class="hint">Orders paid before this should ship today</span></label>
    </div>
    <p class="muted small">Mistakes, start times and every other target can be changed any time in Settings.</p>
    <div class="row"><button class="btn big" id="finish">Finish and open the dashboard</button></div>
  </div>`;
  el.querySelector('#finish').onclick = async () => {
    const pg = Number(el.querySelector('#pg').value), py = Number(el.querySelector('#py').value);
    if (!(pg > 0) || !(py > 0) || py > pg) return toast('Yellow must be a number lower than green.', true);
    await window.sz.saveSettings({ paceGreen: pg, paceYellow: py, cutoff: el.querySelector('#cut').value || s.cutoff, setupDone: true, targetsFromData: !!t.basedOn });
    step = 'welcome';
    await reload();
    location.hash = '#/dashboard';
    route();
  };
}

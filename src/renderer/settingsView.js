// Settings: the team list, targets, connections, shop-floor sharing, moving
// the setup to another computer, and data.

import { app, reload, route } from './app.js';
import { withDefaults, DEFAULT_SETTINGS } from '../shared/metrics.js';
import { emailSettings } from '../shared/schedule.js';
import { uid } from '../shared/ids.js';
import { esc, toast, ago, fmt, showEmailPreview } from './ui.js';
import { wizardStart } from './wizard.js';
import { emailFormHtml, wireEmailForm } from './emailView.js';

const DAYS = [[1, 'M'], [2, 'T'], [3, 'W'], [4, 'T'], [5, 'F'], [6, 'S'], [0, 'S']];

/** Draw Settings into `el`. */
export async function renderSettings(el) {
  const s = withDefaults(app.data.settings);
  const st = app.state;
  const people = app.raw.people;
  const users = app.raw.ssUsers;
  const linked = new Set(people.flatMap(p => p.ssUserIds || []).map(uid));
  const ignored = new Set((st.meta.ignoredUserIds || []).map(uid));
  const shippers = new Set(app.raw.shipments.map(x => uid(x.userId)));
  const loose = users.filter(u => !linked.has(uid(u.userId)) && shippers.has(uid(u.userId)));
  const userName = id => users.find(u => uid(u.userId) === uid(id))?.name || `Login ${String(id).slice(0, 6)}`;
  const e = emailSettings(s);
  const diag = st.meta.diag;
  const log = Object.entries(app.raw.emailLog || {}).sort((a, b) => (b[1].at || 0) - (a[1].at || 0)).slice(0, 6);

  el.innerHTML = `<div class="page">
    <h1>Settings</h1>

    <section class="panel">
      <div class="row spread"><h2>The team</h2><button class="btn ghost small" id="addPerson">+ Add a person</button></div>
      <p class="muted small">Who shows on the scoreboard. Each person can have more than one ShipStation login. Start time is when their first label should be printed by (plus the ${s.startGraceMin}-minute allowance). Leave it blank to skip the on-time check.</p>
      <div class="tablewrap"><table class="lb teamtable">
        <thead><tr><th>On board</th><th>Name</th><th>Email for their report</th><th title="Untick to stop this person's emails without deleting the address">Emails</th><th>ShipStation logins</th><th>Shopify name (if different)</th><th>Start time</th><th>Work days</th></tr></thead>
        <tbody>${people.map((p, i) => `<tr data-i="${i}" style="cursor:default">
          <td><input type="checkbox" class="p-active" ${p.active !== false ? 'checked' : ''} aria-label="Show ${esc(p.name)} on the scoreboard"></td>
          <td><input type="text" class="p-name" value="${esc(p.name)}" aria-label="Name"></td>
          <td><input type="email" class="p-email" value="${esc(p.email || '')}" placeholder="name@gmail.com" aria-label="Email for ${esc(p.name)}"></td>
          <td><input type="checkbox" class="p-reports" ${p.emailReports !== false ? 'checked' : ''} aria-label="Send ${esc(p.name)} the email reports"></td>
          <td><div class="loginchips">${(p.ssUserIds || []).map(u => `<span>${esc(userName(u))} <a href="#" data-unlink="${esc(u)}" title="Remove this login from ${esc(p.name)}">✕</a></span>`).join('')}
            <select class="p-addlogin" aria-label="Add a login"><option value="">+ login</option>${users.filter(u => !linked.has(uid(u.userId))).map(u => `<option value="${esc(u.userId)}">${esc(u.name)}</option>`).join('')}</select></div></td>
          <td><input type="text" class="p-shopify" value="${esc((p.shopifyNames || []).filter(n => n !== p.name).join(', '))}" placeholder="same as name"></td>
          <td><input type="time" class="p-start" value="${esc(p.startTime || '')}"></td>
          <td><div class="wd">${DAYS.map(([d, l]) => `<label>${l}<input type="checkbox" class="p-wd" value="${d}" ${(p.workdays || s.workdays).includes(d) ? 'checked' : ''}></label>`).join('')}</div></td>
        </tr>`).join('')}</tbody>
      </table></div>
      <div class="row"><button class="btn" id="saveTeam">Save team</button><span class="muted small">Unticked people stay in the records but leave the board.</span></div>
      ${loose.length ? `<div class="note"><b>ShipStation logins that printed labels but aren't on the team:</b>
        <div class="cards" style="margin-top:8px">${loose.map(u => `<div class="row"><span>${esc(u.name)}${ignored.has(uid(u.userId)) ? ' <span class="muted">(ignored)</span>' : ''}</span>
          <button class="btn small" data-adduser="${esc(u.userId)}">Add as a person</button>
          ${ignored.has(uid(u.userId)) ? '' : `<button class="btn ghost small" data-ignore="${esc(u.userId)}">Ignore</button>`}</div>`).join('')}</div></div>` : ''}
    </section>

    <section class="panel" id="emailPanel">
      <div class="row spread"><h2>Email reports</h2><span>${e.enabled && st.email ? `<span class="chip chip-green"><i aria-hidden="true">✓</i>On · sending from ${esc(st.email.user)}</span>` : '<span class="chip chip-none">Off</span>'}</span></div>
      <p class="muted small">Each person with an email (team list above) gets only their own numbers. Weekly and monthly colors set aside each person's slowest day, so one off day doesn't make a bad week.</p>
      ${emailFormHtml()}
      <div class="row">
        <button class="btn" id="emSave">${e.enabled ? 'Save (sends a test)' : 'Turn on (sends a test first)'}</button>
        ${e.enabled ? '<button class="btn ghost" id="emSaveSched">Save schedule only</button><button class="btn ghost" id="emOff">Turn off</button>' : ''}
      </div>
      <h3>Preview or send now</h3>
      <div class="row">
        <select id="pvWho" aria-label="Whose email"><option value="team">Team summary (Gus)</option>${people.filter(p => p.active !== false).map(p => `<option value="${esc(p.id)}">${esc(p.name)}${p.email ? '' : ' (no email yet)'}</option>`).join('')}</select>
        <select id="pvKind" aria-label="Which email"><option value="daily">Daily (today)</option><option value="weekly">Weekly (last week)</option><option value="monthly">Monthly (last month)</option></select>
        <button class="btn ghost" id="pvShow">Preview</button>
        ${st.email ? '<button class="btn ghost" id="sendNow">Send this kind to everyone now…</button>' : ''}
      </div>
      ${log.length ? `<div class="small muted"><b>Recently sent:</b><br>${log.map(([k, v]) => `${esc(k.replace(/^manual:/, 'by hand: ').replace(/:\d{10,}$/, ''))} · ${v.at ? new Date(v.at).toLocaleString() : ''} · ${v.done ? 'sent ✓' : esc(v.error || 'not finished')}`).join('<br>')}</div>` : ''}
    </section>

    ${st.platform === 'win32' ? `<section class="panel">
      <h2>Keep it running</h2>
      <p class="muted small">The emails and the shop link only work while the app is running. These keep it going without anyone opening it.</p>
      <label class="check"><input type="checkbox" id="bgRun" ${st.runInBackground ? 'checked' : ''}> When the window is closed, keep running next to the clock (tray)</label>
      <label class="check"><input type="checkbox" id="bgLogin" ${st.startAtLogin ? 'checked' : ''}> Start when Windows starts</label>
    </section>` : ''}

    <section class="panel">
      <h2>Targets</h2>
      <div class="fields">
        ${num('paceGreen', 'Green pace: points per hour', s, 0.5)}
        ${num('paceYellow', 'Yellow pace starts at', s, 0.5)}
        ${num('gapMinutes', 'Gap that counts as a break (minutes)', s, 1)}
        ${num('startGraceMin', 'Minutes after start time for the first label', s, 1)}
        ${num('mistakesPer100Green', 'Mistakes per 100 packages: green up to', s, 0.1)}
        ${num('mistakesPer100Yellow', 'Mistakes per 100 packages: yellow up to', s, 0.1)}
        <label class="field">Same-day cutoff<input type="time" id="cutoff" value="${esc(s.cutoff)}"></label>
        ${num('sameDayGreen', 'Same-day green (0.95 = 95%)', s, 0.01)}
        ${num('shipHoursGreen', 'Time to ship green: under (hours)', s, 1)}
      </div>
      <h3>Order size points</h3>
      <div class="fields">
        ${num('base', 'Points per package', s.weights, 0.1, 'w')}
        ${num('extraLine', 'Each extra different part', s.weights, 0.1, 'w')}
        ${num('extraUnit', 'Each extra unit of a part', s.weights, 0.05, 'w')}
        <label class="field">Split picking / packing<select id="splitPickPack"><option value="1" ${s.splitPickPack ? 'selected' : ''}>Half to the picker, half to the packer</option><option value="0" ${!s.splitPickPack ? 'selected' : ''}>All to whoever prints the label</option></select>
          <span class="hint">The picker is the person the order is assigned to in ShipStation.</span></label>
      </div>
      <h3>Warehouse days</h3>
      <div class="wd" id="teamDays">${DAYS.map(([d, l]) => `<label>${l}<input type="checkbox" value="${d}" ${s.workdays.includes(d) ? 'checked' : ''}></label>`).join('')}</div>
      <div class="row"><button class="btn" id="saveTargets">Save targets</button><button class="btn ghost" id="suggest">Suggest pace from the last 4 weeks</button><button class="btn ghost" id="resetTargets">Back to defaults</button></div>
    </section>

    <section class="panel" id="sharePanel">
      <h2>Show it on the shop floor</h2>
      <p>Two ways: <b>Floor board ▸</b> (top right) opens the board full screen on this computer or on a TV plugged into it. Or turn on the <b>shop link</b> so any TV, tablet or phone on the shop Wi-Fi can open the live board in its web browser.</p>
      <label class="check"><input type="checkbox" id="shareOn" ${st.shareEnabled ? 'checked' : ''}> Shop link on</label>
      <div id="shareInfo">${shareInfo(st.share)}</div>
      <p class="muted small">The link only works on the same Wi-Fi as this computer, and only while this app is open. Windows may ask to allow network access the first time: choose <b>Private networks</b>.</p>
    </section>

    <section class="panel">
      <h2>Connections</h2>
      <p>ShipStation: <b>${st.shipstation ? 'Connected ✓' : 'Not connected'}</b> · Shopify: <b>${st.shopify ? `Connected to ${esc(st.shopify.domain)} ✓` : 'Not connected'}</b>${st.meta.shopifyParts && st.shopify ? ` <span class="muted small">(reading: refunds${st.meta.shopifyParts.includes('staff') ? ', staff names' : ''}${st.meta.shopifyParts.includes('returns') ? ', return reasons' : ''}${st.meta.shopifyParts.includes('events') ? ', order history' : ''})</span>` : ''}</p>
      <p class="muted small">Last sync ${ago(st.meta.lastSyncAt)}${st.meta.lastError ? ` · <span style="color:var(--bad-ink)">${esc(st.meta.lastError)}</span>` : ''}${st.meta.shopifyError ? ` · Shopify: <span style="color:var(--bad-ink)">${esc(st.meta.shopifyError)}</span>` : ''}. Keys are ${st.secretsEncrypted ? 'locked by this computer\'s password system' : '<b>stored without OS encryption on this computer</b>'}.</p>
      ${diag ? `<p class="small"><b>Data check:</b> ${fmt(diag.labels)} labels on this computer · ${fmt(diag.withLogin)} say who printed them · ${fmt(diag.onTeam)} belong to someone on the team · ${fmt(diag.logins)} logins printed labels · ${fmt(diag.users)} ShipStation logins in all.
        ${diag.labels && diag.onTeam < diag.withLogin ? ' <b>Some labels aren\'t credited to anyone on the team</b> (see the logins list above).' : ''}</p>` : ''}
      <div class="row"><button class="btn ghost" id="reconnect">Change keys (setup wizard)</button><button class="btn ghost" id="resync">Re-read the last 90 days</button><button class="btn ghost" id="copyReport">Copy a support report</button></div>
    </section>

    <section class="panel">
      <h2>Set up another computer</h2>
      <p>Makes one locked file with the keys, team and targets. On the other computer, install the app and choose <b>“I have a setup file”</b>. Send the passphrase separately (text it, don't put it in the same email).</p>
      <div class="fields"><label class="field">Passphrase<input type="password" id="pass1" autocomplete="new-password"></label><label class="field">Same passphrase again<input type="password" id="pass2" autocomplete="new-password"></label></div>
      <div class="row"><button class="btn" id="export">Save setup file</button></div>
    </section>

    <section class="panel">
      <h2>About</h2>
      <p class="small">Version ${esc(st.version)} · Data folder: <span class="linkbox" style="display:inline">${esc(st.dataFolder)}</span></p>
      <div class="row"><button class="btn ghost small" id="checkUpd">Check for a new version</button><button class="btn ghost small" id="erase">Erase everything on this computer…</button></div>
    </section>
  </div>`;
  wire(el, s, people);
}

/** A number field bound to a settings key. */
function num(key, label, obj, step, group = 's') {
  return `<label class="field">${esc(label)}<input type="number" data-${group}="${key}" step="${step}" value="${esc(obj[key])}"></label>`;
}

/** Link + QR code for the shop link. */
function shareInfo(share) {
  if (!share) return '';
  return `<div class="row" style="align-items:flex-start"><img class="qr" src="${share.qr}" alt="QR code for the board link">
    <div style="display:grid;gap:8px;max-width:440px"><b>Open this on the shop TV or tablet:</b><div class="linkbox">${esc(share.link)}</div>
    <span class="muted small">Or scan the code with a phone camera. Bookmark it or set it as the TV browser's home page.</span></div></div>`;
}

/** Read the team table back into people objects. */
function readTeam(el, people) {
  return [...el.querySelectorAll('.teamtable tbody tr')].map(tr => {
    const p = people[Number(tr.dataset.i)];
    const name = tr.querySelector('.p-name').value.trim() || p.name;
    const extra = tr.querySelector('.p-shopify').value.split(',').map(x => x.trim()).filter(Boolean);
    const add = tr.querySelector('.p-addlogin').value;
    const wd = [...tr.querySelectorAll('.p-wd:checked')].map(c => Number(c.value));
    return {
      ...p, name, active: tr.querySelector('.p-active').checked,
      email: tr.querySelector('.p-email').value.trim(),
      emailReports: tr.querySelector('.p-reports').checked,
      shopifyNames: [name, ...extra],
      startTime: tr.querySelector('.p-start').value,
      workdays: wd.length ? wd : null,
      ssUserIds: add ? [...(p.ssUserIds || []), add] : (p.ssUserIds || []),
    };
  });
}

/** Buttons and fields. */
function wire(el, s, people) {
  const saveTeam = async (list, msg = 'Team saved') => { await window.sz.savePeople(list); await reload(); toast(msg); route(); };
  el.querySelector('#saveTeam').onclick = () => {
    const list = readTeam(el, people);
    const bad = list.find(p => p.email && !/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(p.email));
    if (bad) return toast(`Check ${bad.name}'s email address.`, true);
    saveTeam(list);
  };
  el.querySelectorAll('.p-addlogin').forEach(sel => sel.onchange = () => saveTeam(readTeam(el, people), 'Login added'));
  el.querySelectorAll('[data-unlink]').forEach(a => a.onclick = ev => {
    ev.preventDefault();
    const list = readTeam(el, people).map(p => ({ ...p, ssUserIds: (p.ssUserIds || []).filter(u => String(u) !== a.dataset.unlink) }));
    saveTeam(list, 'Login removed');
  });
  el.querySelector('#addPerson').onclick = () => saveTeam([...readTeam(el, people), { id: crypto.randomUUID(), name: 'New person', active: true, ssUserIds: [], shopifyNames: [], startTime: '', workdays: null }], 'Added. Type their name and pick their login.');
  el.querySelectorAll('[data-adduser]').forEach(b => b.onclick = () => {
    const u = app.raw.ssUsers.find(x => uid(x.userId) === uid(b.dataset.adduser));
    saveTeam([...readTeam(el, people), { id: crypto.randomUUID(), name: u?.name || 'New person', active: true, ssUserIds: [b.dataset.adduser], shopifyNames: [u?.name].filter(Boolean), startTime: '', workdays: null }]);
  });
  el.querySelectorAll('[data-ignore]').forEach(b => b.onclick = async () => { await window.sz.ignoreUser(b.dataset.ignore); await reload(); route(); });

  const form = wireEmailForm(el);
  el.querySelector('#emSave').onclick = async () => { if (await form.save()) { await reload(); route(); } };
  el.querySelector('#emSaveSched')?.addEventListener('click', async () => { await form.saveSchedule(true); await reload(); route(); });
  el.querySelector('#emOff')?.addEventListener('click', async () => { await form.saveSchedule(false); await reload(); route(); });
  el.querySelector('#pvShow').onclick = async () => {
    const who = el.querySelector('#pvWho').value, kind = el.querySelector('#pvKind').value;
    const msg = await window.sz.previewEmail(who, kind);
    if (!msg) return toast('No counted work in that period for this person, so no email would go out.', true);
    showEmailPreview(msg, who === 'team' ? 'Team summary' : `${people.find(p => p.id === who)?.name}'s ${kind} email`);
  };
  el.querySelector('#sendNow')?.addEventListener('click', async ev => {
    const kind = el.querySelector('#pvKind').value;
    if (ev.target.dataset.armed !== '1') { ev.target.dataset.armed = '1'; ev.target.textContent = `Click again to email everyone the ${kind} report now`; return; }
    ev.target.disabled = true; ev.target.textContent = 'Sending…';
    const r = await window.sz.sendReportsNow(kind);
    toast(r.ok ? `Sent ${r.sent} email${r.sent === 1 ? '' : 's'}${r.skipped ? ` (${r.skipped} skipped: no work in that period)` : ''}${r.failed.length ? `. Failed: ${r.failed.map(f => f.to).join(', ')}` : ''}` : r.error, !r.ok || r.failed?.length);
    await reload(); route();
  });
  el.querySelector('#bgRun')?.addEventListener('change', async ev => { app.state = await window.sz.setBackground({ runInBackground: ev.target.checked }); toast('Saved'); });
  el.querySelector('#bgLogin')?.addEventListener('change', async ev => { app.state = await window.sz.setBackground({ startAtLogin: ev.target.checked }); toast('Saved'); });
  el.querySelector('#copyReport').onclick = async () => { await navigator.clipboard.writeText(await window.sz.supportReport()); toast('Copied. Paste it into a text or email to Erasto.'); };

  el.querySelector('#saveTargets').onclick = async () => {
    const patch = { weights: { ...s.weights } };
    el.querySelectorAll('[data-s]').forEach(i => { patch[i.dataset.s] = Number(i.value); });
    el.querySelectorAll('[data-w]').forEach(i => { patch.weights[i.dataset.w] = Number(i.value); });
    patch.cutoff = el.querySelector('#cutoff').value || s.cutoff;
    patch.splitPickPack = el.querySelector('#splitPickPack').value === '1';
    const wd = [...el.querySelectorAll('#teamDays input:checked')].map(c => Number(c.value));
    if (wd.length) patch.workdays = wd;
    if (patch.paceYellow > patch.paceGreen) return toast('Yellow pace must be lower than green.', true);
    patch.targetsFromData = true;
    await window.sz.saveSettings(patch); await reload(); toast('Targets saved'); route();
  };
  el.querySelector('#suggest').onclick = async () => {
    const t = await window.sz.suggestTargets();
    if (!t) return toast('Not enough history yet (needs a few people with 8+ hours in the last 4 weeks).', true);
    el.querySelector('[data-s="paceGreen"]').value = t.paceGreen;
    el.querySelector('[data-s="paceYellow"]').value = t.paceYellow;
    toast(`Suggested from ${t.basedOn} people: green ${t.paceGreen}, yellow ${t.paceYellow}. Press Save targets to keep.`);
  };
  el.querySelector('#resetTargets').onclick = async () => {
    const { timezone, workdays, ...defaults } = DEFAULT_SETTINGS;
    await window.sz.saveSettings(defaults); await reload(); toast('Targets reset'); route();
  };

  el.querySelector('#shareOn').onchange = async ev => {
    const r = await window.sz.setShare(ev.target.checked);
    if (!r.ok) { toast(`Couldn't start the shop link: ${r.error}`, true); ev.target.checked = false; return; }
    el.querySelector('#shareInfo').innerHTML = shareInfo(r.share);
    app.state = await window.sz.state();
  };

  el.querySelector('#reconnect').onclick = async () => { wizardStart('shipstation'); await window.sz.saveSettings({ setupDone: false }); await reload(); route(); };
  el.querySelector('#resync').onclick = async () => { toast('Re-reading 90 days. This takes a few minutes.'); const r = await window.sz.sync({ days: 90 }); toast(r.ok ? 'Done' : `Sync failed: ${r.error}`, !r.ok); };
  el.querySelector('#export').onclick = async () => {
    const a = el.querySelector('#pass1').value, b = el.querySelector('#pass2').value;
    if (a.length < 6) return toast('Use a passphrase of at least 6 characters.', true);
    if (a !== b) return toast("The two passphrases don't match.", true);
    try { const f = await window.sz.exportSetup(a); if (f) toast('Setup file saved'); } catch (e) { toast(e.message, true); }
  };
  el.querySelector('#checkUpd').onclick = async () => {
    const u = await window.sz.checkUpdate();
    app.update = u;
    toast(u.newer ? `Version ${u.version} is available. See the banner at the top.` : "You're on the newest version.");
    if (u.newer) route();
  };
  el.querySelector('#erase').onclick = async ev => {
    if (ev.target.dataset.armed !== '1') { ev.target.dataset.armed = '1'; ev.target.textContent = 'Click again to erase keys, team, decisions and data'; return; }
    await window.sz.erase(); await reload(); route();
  };
}

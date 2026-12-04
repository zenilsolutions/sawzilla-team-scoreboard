// The email-reports form, shared by the setup wizard and Settings: which
// account sends (Gmail with an app password is the easy road), when the
// reports go out, and who gets the team summary.

import { app } from './app.js';
import { PROVIDERS, emailSettings } from '../shared/schedule.js';
import { esc, toast } from './ui.js';

/** The form's HTML. */
export function emailFormHtml() {
  const st = app.state;
  const e = emailSettings(app.data.settings);
  const conn = st.email || {};
  const provider = conn.provider || 'gmail';
  return `
    <div class="fields">
      <label class="field">Email service<select id="emProvider">${Object.entries(PROVIDERS).map(([k, v]) => `<option value="${k}" ${k === provider ? 'selected' : ''}>${esc(v.label)}</option>`).join('')}</select></label>
      <label class="field">Send from (email address)<input id="emUser" type="email" autocomplete="off" spellcheck="false" placeholder="you@gmail.com" value="${esc(conn.user || '')}"></label>
      <label class="field">App password<input id="emPass" type="password" autocomplete="new-password" spellcheck="false" placeholder="${conn.user ? 'saved (type a new one to change it)' : '16 letters from Google'}"></label>
      <label class="field">Sender name<input id="emFrom" value="${esc(conn.fromName || 'Sawzilla Scoreboard')}"></label>
      <label class="field emCustom">SMTP server<input id="emHost" value="${esc(conn.host || '')}" placeholder="smtp.example.com"></label>
      <label class="field emCustom">Port<input id="emPort" type="number" value="${esc(conn.port || 587)}"></label>
    </div>
    <div class="note" id="emHelp">
      <b>Gmail: how to get the app password (2 minutes)</b>
      <ol class="steps-list">
        <li>Click <b>Open Google app passwords</b> and sign in to the Gmail account that will send the reports.</li>
        <li>If Google says app passwords aren't available, turn on <b>2-Step Verification</b> for that account first, then come back.</li>
        <li>Type the name <b>Sawzilla Scoreboard</b> and click <b>Create</b>.</li>
        <li>Copy the 16 letters Google shows and paste them into <b>App password</b> above. Spaces don't matter.</li>
      </ol>
      <div><button class="btn ghost small" id="emOpenHelp">Open Google app passwords ↗</button></div>
    </div>
    <div class="fields">
      <label class="field">Team summary goes to (Gus)<input id="emManager" type="email" placeholder="gus@…" value="${esc(e.managerEmail)}"><span class="hint">Gets everyone's numbers in one email</span></label>
      <label class="field">Daily email time<input id="emDaily" type="time" value="${esc(e.dailyTime)}"><span class="hint">Every work day: that day + the week so far</span></label>
      <label class="field">Weekly and monthly recap time<input id="emRecap" type="time" value="${esc(e.recapTime)}"><span class="hint">Monday: last week · 1st work day: last month</span></label>
    </div>
    <div class="row">
      <label class="check"><input type="checkbox" id="emDailyOn" ${e.daily ? 'checked' : ''}> Daily</label>
      <label class="check"><input type="checkbox" id="emWeeklyOn" ${e.weekly ? 'checked' : ''}> Weekly recap</label>
      <label class="check"><input type="checkbox" id="emMonthlyOn" ${e.monthly ? 'checked' : ''}> Monthly recap</label>
      <label class="check"><input type="checkbox" id="emRank" ${e.includeRank ? 'checked' : ''}> Show each person where they rank</label>
    </div>
    <p id="emMsg" class="hidden"></p>`;
}

/** Read the connection part of the form. */
function connection(el) {
  const provider = el.querySelector('#emProvider').value;
  return {
    provider,
    user: el.querySelector('#emUser').value.trim(),
    pass: el.querySelector('#emPass').value.replace(/\s+/g, ''),
    fromName: el.querySelector('#emFrom').value.trim() || 'Sawzilla Scoreboard',
    host: provider === 'custom' ? el.querySelector('#emHost').value.trim() : undefined,
    port: provider === 'custom' ? Number(el.querySelector('#emPort').value) || 587 : undefined,
  };
}

/** Read the schedule part of the form. */
function schedule(el, enabled) {
  return {
    enabled,
    managerEmail: el.querySelector('#emManager').value.trim(),
    dailyTime: el.querySelector('#emDaily').value || '17:30',
    recapTime: el.querySelector('#emRecap').value || '07:30',
    daily: el.querySelector('#emDailyOn').checked,
    weekly: el.querySelector('#emWeeklyOn').checked,
    monthly: el.querySelector('#emMonthlyOn').checked,
    includeRank: el.querySelector('#emRank').checked,
  };
}

/** Show a message under the form. */
function say(el, text, bad) {
  const m = el.querySelector('#emMsg');
  m.className = bad ? 'err' : 'note';
  m.textContent = text;
}

/**
 * Wire the form. save() checks the account by sending a test email to the
 * sending address, then saves and turns the reports on. Returns {save, test}.
 */
export function wireEmailForm(el) {
  const sync = () => {
    const custom = el.querySelector('#emProvider').value === 'custom';
    el.querySelectorAll('.emCustom').forEach(f => f.classList.toggle('hidden', !custom));
    el.querySelector('#emHelp').classList.toggle('hidden', el.querySelector('#emProvider').value !== 'gmail');
  };
  el.querySelector('#emProvider').onchange = sync;
  sync();
  el.querySelector('#emOpenHelp').onclick = () => window.sz.open('https://myaccount.google.com/apppasswords');

  const test = async () => {
    const c = connection(el);
    if (!c.user || (!c.pass && !app.state.email)) { say(el, 'Type the email address and the app password first.', true); return false; }
    say(el, `Sending a test email to ${c.user}…`);
    const r = await window.sz.testEmail(c, c.user);
    if (!r.ok) { say(el, r.error, true); return false; }
    say(el, `Test email sent to ${c.user}. Check that inbox.`);
    return true;
  };
  const save = async () => {
    if (!(await test())) return false;
    await window.sz.saveEmail(connection(el), schedule(el, true));
    toast('Email reports are on');
    return true;
  };
  const saveSchedule = async enabled => {
    await window.sz.saveEmail(null, schedule(el, enabled));
    toast(enabled ? 'Email schedule saved' : 'Email reports turned off');
  };
  return { save, test, saveSchedule };
}

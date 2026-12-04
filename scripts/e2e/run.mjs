// End-to-end test: the real app, set up from scratch through the wizard
// against a stand-in ShipStation and mail server, then restarted.
// It checks that:
//   1. the wizard connects, syncs and lists every person who printed labels
//      (login ids in mixed case, like the real ShipStation),
//   2. every label is credited to someone on the team,
//   3. the email step sends a test, and "send now" emails each person + Gus,
//   4. after a restart the app is still set up (keys decrypted by the OS),
//   5. an install like Gus's first one (version 0.1.0: empty team list, login
//      ids stored in mixed case) fills the team in by itself on first launch.
// Screenshots of every step land in the output folder.
//
// Usage:
//   node scripts/e2e/run.mjs <out folder> [app command...]
// With no app command it runs this checkout with Electron (npx electron .).
// On the Windows test machine it runs the installed .exe.

import { spawn } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.join(HERE, '..', '..');
const out = path.resolve(process.argv[2] || 'e2e-out');
const appCmd = process.argv.slice(3);
const SS_PORT = 4811, SMTP_PORT = 2526;
const dataDir = path.join(out, 'appdata');
const mailDir = path.join(out, 'mail');
fs.rmSync(out, { recursive: true, force: true });
fs.mkdirSync(out, { recursive: true });

/** Start a helper script and wait until it says it's listening. */
function helper(script, args) {
  return new Promise((resolve, reject) => {
    const p = spawn(process.execPath, [path.join(HERE, script), ...args], { stdio: ['ignore', 'pipe', 'inherit'] });
    p.stdout.on('data', d => { process.stdout.write(d); if (/ on \d+/.test(String(d))) resolve(p); });
    p.on('exit', code => reject(new Error(`${script} exited ${code}`)));
  });
}

/** Run the app once with a list of scripted steps; resolve when it quits. */
function runApp(name, steps) {
  const stepsFile = path.join(out, `${name}.steps.json`);
  fs.writeFileSync(stepsFile, JSON.stringify(steps, null, 1));
  const [cmd, ...args] = appCmd.length ? appCmd : [process.platform === 'win32' ? 'npx.cmd' : 'npx', 'electron', '.'];
  const env = {
    ...process.env,
    SCOREBOARD_DATA_DIR: dataDir,
    SCOREBOARD_SS_BASE: `http://127.0.0.1:${SS_PORT}`,
    SCOREBOARD_SHOTS: `@${stepsFile}`,
    SCOREBOARD_SHOT_DIR: out,
    SCOREBOARD_DEBUG: '1',
  };
  return new Promise((resolve, reject) => {
    const p = spawn(cmd, args, { cwd: ROOT, env, stdio: 'inherit', shell: process.platform === 'win32' && !appCmd.length });
    const timer = setTimeout(() => { p.kill(); reject(new Error(`${name}: app didn't finish in 8 minutes`)); }, 8 * 60000);
    p.on('exit', code => { clearTimeout(timer); resolve(code); });
  });
}

const q = s => JSON.stringify(s);
const setValue = (sel, v) => `(() => { const el = document.querySelector(${q(sel)}); el.value = ${q(v)}; el.dispatchEvent(new Event('change')); })()`;
const click = sel => `document.querySelector(${q(sel)}).click()`;
const has = sel => `!!document.querySelector(${q(sel)})`;

const firstRun = [
  { until: has('#scratch'), timeout: 30000 },
  { shot: '01-welcome' },
  { js: click('#scratch') },
  { until: has('#ssKey') },
  { js: `${setValue('#ssKey', 'e2e-key')}; ${setValue('#ssSecret', 'e2e-secret')}` },
  { shot: '02-shipstation' },
  { js: click('#test') },
  { until: has('#shId'), timeout: 30000 },
  { js: click('#skip') },
  { until: has('.teamtable'), timeout: 300000 },
  { shot: '03-team' },
  // Give everyone ticked an email address, then save.
  { js: `document.querySelectorAll('.teamtable tbody tr').forEach((tr, i) => { const em = tr.querySelector('.em'); if (tr.querySelector('.on').checked && !em.value) em.value = 'person' + i + '@example.com'; })` },
  { shot: '04-team-emails' },
  { js: click('#next') },
  { until: has('#emProvider') },
  { js: `${setValue('#emProvider', 'custom')}; ${setValue('#emHost', '127.0.0.1')}; ${setValue('#emPort', String(SMTP_PORT))}; ${setValue('#emUser', 'reports@example.com')}; ${setValue('#emPass', 'test-password')}; ${setValue('#emManager', 'gus@example.com')}` },
  { shot: '05-email' },
  { js: click('#save') },
  { until: has('#finish'), timeout: 60000 },
  { shot: '06-targets' },
  { js: click('#finish') },
  { until: has('table.lb tbody tr[data-id]'), timeout: 30000 },
  { wait: 800 },
  { shot: '07-dashboard-day' },
  { js: click('[data-kind=week]') },
  { wait: 1000 },
  { shot: '08-dashboard-week' },
  { js: click('tbody tr[data-id]') },
  { wait: 1200 },
  { shot: '09-person' },
  { js: click('#preview') },
  { until: has('.modal iframe') },
  { wait: 1200 },
  { shot: '10-email-preview' },
  { js: `${click('#mClose')}; ${click('#close')}; location.hash = '#/settings'` },
  { wait: 1500 },
  { shot: '11-settings' },
  { js: `window.sz.sendReportsNow('daily').then(r => { window.__sent = r; })` },
  { until: '!!window.__sent', timeout: 120000 },
  { js: 'document.body.dataset.sent = JSON.stringify(window.__sent)' },
  { board: '12-floor-board' },
  { state: path.join(out, 'state-1.json') },
];
const secondRun = [
  { until: has('table.lb tbody tr[data-id]'), timeout: 30000 },
  { shot: '13-after-restart' },
  { state: path.join(out, 'state-2.json') },
];
const upgradeRun = [
  { until: has('table.lb tbody tr[data-id]'), timeout: 30000 },
  { wait: 800 },
  { shot: '14-upgraded-from-0.1.0' },
  { state: path.join(out, 'state-3.json') },
];

/** Turn the data folder back into what version 0.1.0 left on Gus's laptop. */
function makeItLikeVersion010() {
  const f = n => path.join(dataDir, 'data', `${n}.json`);
  const j = n => JSON.parse(fs.readFileSync(f(n), 'utf8'));
  fs.rmSync(f('people'));
  fs.writeFileSync(f('ssusers'), JSON.stringify(j('ssusers').map(u => ({ ...u, userId: String(u.userId).toUpperCase() }))));
  const meta = j('meta'); delete meta.idsVersion; delete meta.diag; fs.writeFileSync(f('meta'), JSON.stringify(meta));
  const settings = j('settings'); delete settings.targetsFromData; settings.paceGreen = 9; settings.paceYellow = 7; delete settings.email;
  fs.writeFileSync(f('settings'), JSON.stringify(settings));
}

const results = [];
const check = (ok, what) => { results.push({ ok: !!ok, what }); console.log(`${ok ? 'PASS' : 'FAIL'}  ${what}`); };

const ss = await helper('mock-shipstation.mjs', [String(SS_PORT)]);
const smtp = await helper('mock-smtp.mjs', [String(SMTP_PORT), mailDir]);
try {
  await runApp('first-run', firstRun);
  await runApp('second-run', secondRun);
  makeItLikeVersion010();
  await runApp('upgrade-run', upgradeRun);
} finally {
  ss.kill(); smtp.kill();
}

const read = f => { try { return JSON.parse(fs.readFileSync(path.join(out, f), 'utf8')); } catch { return null; } };
const s1 = read('state-1.json'), s2 = read('state-2.json'), s3 = read('state-3.json');
const mail = fs.existsSync(path.join(mailDir, 'index.jsonl'))
  ? fs.readFileSync(path.join(mailDir, 'index.jsonl'), 'utf8').trim().split('\n').filter(Boolean).map(l => JSON.parse(l)) : [];
const errors = fs.existsSync(path.join(out, 'errors.txt')) ? fs.readFileSync(path.join(out, 'errors.txt'), 'utf8').trim() : '';

check(s1?.configured, 'set up through the wizard');
check(s1?.people >= 4, `people on the team after the first sync (${s1?.people})`);
check(s1?.diag?.labels > 0 && s1.diag.onTeam === s1.diag.withLogin, `every label credited to someone on the team (${s1?.diag?.onTeam}/${s1?.diag?.withLogin} of ${s1?.diag?.labels})`);
check(mail.some(m => /test email/i.test(m.subject)), 'test email sent from the email step');
const personal = mail.filter(m => /your /i.test(m.subject) && !/test email/i.test(m.subject));
check(personal.length >= 4, `daily emails to each person (${personal.length})`);
check(mail.some(m => m.to.includes('gus@example.com') && /^Team/.test(m.subject)), 'team summary to the manager');
check(s2?.configured, 'still set up after a restart (keys unlocked by the OS)');
check(s3?.people >= 4 && s3?.diag?.onTeam === s3?.diag?.withLogin, `an install like Gus's (empty team, mixed-case ids) fills the team in by itself (${s3?.people} people, ${s3?.diag?.onTeam}/${s3?.diag?.withLogin} labels credited)`);
check(!errors, `no failed steps${errors ? `:\n${errors}` : ''}`);

fs.writeFileSync(path.join(out, 'summary.json'), JSON.stringify({ platform: process.platform, results, mail, s1: s1 && { ...s1, meta: undefined }, s2: s2 && { configured: s2.configured, people: s2.people } }, null, 1));
const failed = results.filter(r => !r.ok).length;
console.log(failed ? `\n${failed} check(s) failed` : '\nAll checks passed');
process.exit(failed ? 1 : 0);

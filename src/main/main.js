// Sawzilla Scoreboard: the desktop app's main process.
// Opens the window, keeps the data in sync every 10 minutes, sends the email
// reports on schedule, runs the shop-floor share link, and answers the
// screens' requests (IPC).
//
// On Windows the app keeps running in the tray (next to the clock) when the
// window is closed, and starts with Windows, so the emails go out even when
// nobody has the scoreboard open. It also updates itself from GitHub.

import { app, BrowserWindow, ipcMain, dialog, shell, screen, Menu, Tray, nativeImage } from 'electron';
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { fileURLToPath } from 'node:url';
import * as store from './storage.js';
import { runSync, isSyncing, addNewPeople, diagnose, normalizeStoredIds } from './sync.js';
import { shipstation } from './shipstation.js';
import { shopify, testShopify, normalizeShopDomain } from './shopify.js';
import { lockSetup, unlockSetup } from './setupfile.js';
import { startShare, stopShare, shareStatus, newShareKey } from './share.js';
import { assemble } from '../shared/assemble.js';
import { boardReport, withDefaults, suggestTargets } from '../shared/metrics.js';
import { emailSettings } from '../shared/schedule.js';
import { buildPersonEmail, buildTeamEmail } from '../shared/emails.js';
import { sendTest, sendReport, runDueReports, recipients, explainMailError } from './mailer.js';
import { checkForUpdate, startAutoUpdates } from './updates.js';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const RENDERER = path.join(HERE, '..', 'renderer');
const ASSETS = path.join(HERE, '..', 'assets');
const SYNC_EVERY_MS = 10 * 60 * 1000;
const EMAIL_CHECK_MS = 60 * 1000;
const SHARE_PORT = 4810;
const WINDOWS = process.platform === 'win32';

// For testing and demos: SCOREBOARD_DATA_DIR=/some/folder keeps data apart from the real setup.
if (process.env.SCOREBOARD_DATA_DIR) app.setPath('userData', process.env.SCOREBOARD_DATA_DIR);

let win = null;
let boardWin = null;
let tray = null;
let quitting = false;
let updater = null;
let updateReady = null;
let syncTimer = null;
let dataVersion = 0;
let assembledCache = { version: -1, value: null };
const startHidden = process.argv.includes('--hidden');

// ---------- data helpers ----------

/** Everything the screens need, straight from the files on this computer. */
function dataset() {
  return {
    settings: withDefaults(store.read('settings', {})),
    people: store.read('people', []),
    shipments: store.read('shipments', []),
    orders: store.read('orders', []),
    mistakes: store.read('mistakes', []),
    reviews: store.read('reviews', {}),
    refunds: store.read('refunds', []),
    drafts: store.read('drafts', []),
    tags: store.read('sstags', []),
    ssUsers: store.read('ssusers', []),
    excused: store.read('excused', {}),
    emailLog: store.read('emailsent', {}),
    meta: store.read('meta', {}),
  };
}

/** The scored dataset, rebuilt only after data changes (the share link polls often). */
function assembled() {
  if (assembledCache.version !== dataVersion) assembledCache = { version: dataVersion, value: assemble(dataset()) };
  return assembledCache.value;
}

/** Tell every open window the data changed so it redraws. */
function dataChanged() {
  dataVersion++;
  for (const w of BrowserWindow.getAllWindows()) w.webContents.send('data:changed');
}

/** Settings with the app's own defaults for running in the background. */
function appSettings() {
  const s = withDefaults(store.read('settings', {}));
  return { ...s, runInBackground: s.runInBackground ?? WINDOWS, startAtLogin: s.startAtLogin ?? WINDOWS };
}

/** What the app knows about its own setup. */
function state() {
  const secrets = store.readSecrets();
  const meta = store.read('meta', {});
  const settings = appSettings();
  return {
    version: app.getVersion(),
    configured: !!secrets.shipstation?.key && !!meta.shipmentsSyncedAt && !!settings.setupDone,
    shipstation: !!secrets.shipstation?.key,
    shopify: secrets.shopify?.clientId ? { domain: secrets.shopify.domain } : null,
    email: secrets.email?.user ? { user: secrets.email.user, provider: secrets.email.provider, host: secrets.email.host, port: secrets.email.port, fromName: secrets.email.fromName } : null,
    secretsEncrypted: store.secretsEncrypted(),
    dataFolder: store.dataFolder(),
    syncing: isSyncing(),
    meta,
    share: shareStatus(),
    shareEnabled: !!settings.shareEnabled,
    platform: process.platform,
    runInBackground: settings.runInBackground,
    startAtLogin: settings.startAtLogin,
    updateReady,
    autoUpdates: WINDOWS && app.isPackaged,
  };
}

/** A support report with no keys, names or customer data, for when something looks wrong. */
function supportReport() {
  const meta = store.read('meta', {});
  const s = appSettings();
  const people = store.read('people', []);
  return [
    `Sawzilla Scoreboard ${app.getVersion()} on ${process.platform} ${process.getSystemVersion?.() || ''}`,
    `Configured: ${state().configured} · ShipStation: ${!!store.readSecrets().shipstation?.key} · Shopify: ${!!store.readSecrets().shopify?.clientId} · Email: ${!!store.readSecrets().email?.pass}`,
    `Last sync: ${meta.lastSyncAt ? new Date(meta.lastSyncAt).toISOString() : 'never'} ok=${meta.lastSyncOk} error=${meta.lastError || '-'}`,
    `Shopify: ${meta.shopifyError || 'ok'} parts=${(meta.shopifyParts || []).join(',')}`,
    `Data check: ${JSON.stringify(meta.diag || diagnose())}`,
    `Team: ${people.length} people, ${people.filter(p => p.active !== false).length} on the board, ${people.filter(p => (p.ssUserIds || []).length).length} with a login, ${people.filter(p => p.email).length} with an email`,
    `Targets: green ${s.paceGreen} yellow ${s.paceYellow} gap ${s.gapMinutes} tz ${s.timezone} fromData=${!!s.targetsFromData}`,
    `Email: ${JSON.stringify({ ...emailSettings(s), managerEmail: emailSettings(s).managerEmail ? 'set' : '' })}`,
  ].join('\n');
}

// ---------- sync ----------

/** Run a sync, sending progress to the windows, then redraw. */
async function syncNow(opts = {}) {
  const send = (stage, pct) => win?.webContents.send('sync:progress', { stage, pct: Math.round(pct) });
  const result = await runSync(opts, send);
  dataChanged();
  return result;
}

/** Sync every 10 minutes while the app is running and set up. */
function scheduleSync() {
  clearInterval(syncTimer);
  syncTimer = setInterval(() => {
    if (store.readSecrets().shipstation?.key) syncNow().catch(e => console.error(e));
  }, SYNC_EVERY_MS);
}

// ---------- email reports ----------

/** Check once a minute whether a report is due, and send it. */
function scheduleEmails() {
  const tick = () => runDueReports({
    getData: assembled,
    // Fresh numbers first, unless a sync ran in the last 10 minutes.
    beforeSend: async () => {
      const meta = store.read('meta', {});
      if (store.readSecrets().shipstation?.key && Date.now() - (meta.lastSyncAt || 0) > SYNC_EVERY_MS) await syncNow();
    },
    onSent: () => dataChanged(),
  }).catch(e => console.error('[email]', e));
  setInterval(tick, EMAIL_CHECK_MS);
  setTimeout(tick, 15000);
}

// ---------- sharing ----------

/** Turn the shop-floor link on or off (and remember the choice). */
async function setShare(enabled) {
  const settings = store.read('settings', {});
  if (!enabled) {
    await stopShare();
    store.write('settings', { ...settings, shareEnabled: false });
    return null;
  }
  const key = settings.shareKey || newShareKey();
  store.write('settings', { ...settings, shareEnabled: true, shareKey: key });
  return startShare({ port: SHARE_PORT, key, getBoard: () => boardReport(assembled()) });
}

// ---------- windows, tray, start-up with Windows ----------

/** The main window. Closing it on Windows keeps the app in the tray (if set). */
function createWindow({ show = true } = {}) {
  win = new BrowserWindow({
    width: 1320, height: 860, minWidth: 980, minHeight: 640, show,
    title: 'Sawzilla Scoreboard',
    icon: path.join(ASSETS, 'icon.png'),
    backgroundColor: '#14181b',
    webPreferences: { preload: path.join(HERE, 'preload.cjs'), contextIsolation: true, sandbox: true },
  });
  win.loadFile(path.join(RENDERER, 'index.html'));
  if (process.env.SCOREBOARD_DEBUG) {
    win.webContents.on('console-message', e => console.log(`[renderer] ${e.message}`));
    win.webContents.on('preload-error', (_e, p, err) => console.log(`[preload] ${p}: ${err}`));
  }
  win.on('close', e => {
    if (quitting || !tray || !appSettings().runInBackground) return;
    e.preventDefault();
    win.hide();
    if (!store.read('meta', {}).trayHintShown) {
      tray.displayBalloon?.({ title: 'Sawzilla Scoreboard is still running', content: 'It keeps syncing and sends the email reports. Right-click this icon to open it or to quit.', iconType: 'info' });
      const meta = store.read('meta', {}); meta.trayHintShown = true; store.write('meta', meta);
    }
  });
  win.on('closed', () => { win = null; });
  win.webContents.setWindowOpenHandler(({ url }) => { openSafe(url); return { action: 'deny' }; });
}

/** Bring the main window back (from the tray or a second launch). */
function showMain() {
  if (!win) createWindow();
  if (win.isMinimized()) win.restore();
  win.show();
  win.focus();
}

/** The tray icon next to the Windows clock: open, floor board, sync, quit. */
function createTray() {
  if (!WINDOWS || tray) return;
  tray = new Tray(nativeImage.createFromPath(path.join(ASSETS, 'tray.png')).resize({ width: 16, height: 16 }));
  tray.setToolTip('Sawzilla Scoreboard');
  tray.setContextMenu(Menu.buildFromTemplate([
    { label: 'Open Sawzilla Scoreboard', click: showMain },
    { label: 'Floor board', click: () => openBoard() },
    { label: 'Sync now', click: () => syncNow().catch(() => {}) },
    { type: 'separator' },
    { label: 'Quit (stops the emails)', click: () => { quitting = true; app.quit(); } },
  ]));
  tray.on('click', showMain);
}

/** Start with Windows (quietly, in the tray) when the setting is on. Installed app only. */
function applyLoginItem() {
  if (!app.isPackaged || !WINDOWS) return;
  app.setLoginItemSettings({ openAtLogin: !!appSettings().startAtLogin, args: ['--hidden'] });
}

/**
 * The floor board in its own window: full screen on a second screen (a TV)
 * if one is plugged in, otherwise full screen on this one. Esc closes it.
 */
function openBoard() {
  if (boardWin) { boardWin.focus(); return; }
  const displays = screen.getAllDisplays();
  const primary = screen.getPrimaryDisplay();
  const target = displays.find(d => d.id !== primary.id) || primary;
  boardWin = new BrowserWindow({
    x: target.bounds.x, y: target.bounds.y, width: target.bounds.width, height: target.bounds.height,
    fullscreen: true, autoHideMenuBar: true, backgroundColor: '#0d1114', title: 'Sawzilla Scoreboard · Floor board',
    icon: path.join(ASSETS, 'icon.png'),
    webPreferences: { preload: path.join(HERE, 'preload.cjs'), contextIsolation: true, sandbox: true },
  });
  boardWin.loadFile(path.join(RENDERER, 'board.html'));
  boardWin.on('closed', () => { boardWin = null; });
}

/** Open a web link in the normal browser, only for the sites the app points to. */
function openSafe(url) {
  try {
    const u = new URL(url);
    const ok = u.protocol === 'https:' && /(^|\.)(shipstation\.com|shopify\.com|shopify\.dev|github\.com|myaccount\.google\.com|support\.google\.com)$/.test(u.hostname);
    if (ok) shell.openExternal(url);
  } catch { /* ignore bad links */ }
}

/** Save the current window as a PDF or PNG, asking where. */
async function saveCapture(kind, sender) {
  const w = BrowserWindow.fromWebContents(sender);
  const stamp = new Date().toISOString().slice(0, 10);
  const { canceled, filePath } = await dialog.showSaveDialog(w, {
    defaultPath: path.join(app.getPath('documents'), `Sawzilla scoreboard ${stamp}.${kind}`),
    filters: [{ name: kind.toUpperCase(), extensions: [kind] }],
  });
  if (canceled || !filePath) return null;
  if (kind === 'pdf') {
    fs.writeFileSync(filePath, await sender.printToPDF({ landscape: true, printBackground: true, pageSize: 'Letter' }));
  } else {
    fs.writeFileSync(filePath, (await w.capturePage()).toPNG());
  }
  shell.showItemInFolder(filePath);
  return filePath;
}

// ---------- IPC: what the screens can ask for ----------

function registerIpc() {
  ipcMain.handle('state:get', () => state());
  ipcMain.handle('data:get', () => dataset());
  ipcMain.handle('board:get', () => boardReport(assembled()));
  ipcMain.handle('board:open', () => openBoard());
  ipcMain.handle('board:close', e => BrowserWindow.fromWebContents(e.sender)?.close());
  ipcMain.handle('sync:run', (_e, opts) => syncNow(opts || {}));
  ipcMain.handle('open:external', (_e, url) => openSafe(url));
  ipcMain.handle('report:save', (e, kind) => saveCapture(kind === 'png' ? 'png' : 'pdf', e.sender));
  ipcMain.handle('update:check', () => checkForUpdate(app.getVersion()));
  ipcMain.handle('update:install', () => updater?.install(false));
  ipcMain.handle('targets:suggest', () => suggestTargets(assembled()));
  ipcMain.handle('support:report', () => supportReport());

  ipcMain.handle('ss:test', async (_e, { key, secret }) => {
    try {
      const users = await shipstation({ key: key.trim(), secret: secret.trim() }).users();
      return { ok: true, users: users.filter(u => u.active !== false).map(u => ({ userId: u.userId, name: u.name })) };
    } catch (e) { return { ok: false, error: e.message }; }
  });
  ipcMain.handle('shopify:test', async (_e, { domain, clientId, clientSecret }) => {
    try {
      const shop = await testShopify(shopify({ domain, clientId: clientId.trim(), clientSecret: clientSecret.trim() }));
      return { ok: true, ...shop };
    } catch (e) { return { ok: false, error: e.message }; }
  });
  ipcMain.handle('connections:save', async (_e, c) => {
    const secrets = store.readSecrets();
    if (c.shipstation) secrets.shipstation = { key: c.shipstation.key.trim(), secret: c.shipstation.secret.trim() };
    if (c.shopify) secrets.shopify = { domain: normalizeShopDomain(c.shopify.domain), clientId: c.shopify.clientId.trim(), clientSecret: c.shopify.clientSecret.trim() };
    if (c.removeShopify) delete secrets.shopify;
    await store.writeSecrets(secrets);
    scheduleSync();
    return state();
  });

  ipcMain.handle('people:save', (_e, people) => { store.write('people', people); dataChanged(); });
  ipcMain.handle('people:addFromLogins', () => {
    const meta = store.read('meta', {});
    addNewPeople(meta);
    meta.diag = diagnose();
    store.write('meta', meta);
    dataChanged();
    return store.read('people', []).length;
  });
  ipcMain.handle('people:ignoreUser', (_e, userId) => {
    const meta = store.read('meta', {});
    meta.ignoredUserIds = [...new Set([...(meta.ignoredUserIds || []), String(userId).toLowerCase()])];
    store.write('meta', meta);
  });
  ipcMain.handle('settings:save', (_e, patch) => {
    store.write('settings', { ...store.read('settings', {}), ...patch });
    if ('startAtLogin' in patch) applyLoginItem();
    dataChanged();
    return withDefaults(store.read('settings', {}));
  });
  ipcMain.handle('review:save', (_e, { key, decision }) => {
    const reviews = { ...store.read('reviews', {}) };
    if (decision) reviews[key] = { ...decision, decidedAt: new Date().toISOString() };
    else delete reviews[key];
    store.write('reviews', reviews);
    dataChanged();
  });
  ipcMain.handle('mistake:add', (_e, m) => {
    store.write('mistakes', [...store.read('mistakes', []), { ...m, id: crypto.randomUUID(), loggedAt: new Date().toISOString() }]);
    dataChanged();
  });
  ipcMain.handle('mistake:delete', (_e, id) => {
    store.write('mistakes', store.read('mistakes', []).filter(m => m.id !== id));
    dataChanged();
  });
  // Take a person's day off the clock (or put it back with reason = null).
  ipcMain.handle('excuse:set', (_e, { personId, day, reason, note }) => {
    const excused = { ...store.read('excused', {}) };
    const key = `${personId}|${day}`;
    if (reason) excused[key] = { reason, note: note || '', at: new Date().toISOString() };
    else delete excused[key];
    store.write('excused', excused);
    dataChanged();
  });

  // ----- email -----
  ipcMain.handle('email:save', async (_e, { connection, schedule }) => {
    if (connection) {
      const secrets = store.readSecrets();
      const keepPass = !connection.pass && secrets.email?.pass;
      secrets.email = { ...connection, pass: keepPass ? secrets.email.pass : connection.pass };
      if (connection.remove) delete secrets.email;
      await store.writeSecrets(secrets);
    }
    if (schedule) {
      const settings = store.read('settings', {});
      const prev = emailSettings(settings);
      const next = { ...prev, ...schedule };
      if (next.enabled && !prev.enabled) next.enabledAt = Date.now();
      store.write('settings', { ...settings, email: next });
    }
    dataChanged();
    return state();
  });
  ipcMain.handle('email:test', async (_e, { connection, to }) => {
    const saved = store.readSecrets().email || {};
    return sendTest({ ...saved, ...connection, pass: connection?.pass || saved.pass }, to);
  });
  ipcMain.handle('email:preview', (_e, { personId, kind }) => {
    const data = assembled();
    const msg = personId === 'team' ? buildTeamEmail(data, kind) : buildPersonEmail(data, personId, kind);
    return msg ? { subject: msg.subject, html: msg.html } : null;
  });
  ipcMain.handle('email:sendNow', async (_e, kind) => {
    try {
      if (!store.readSecrets().email?.pass) return { ok: false, error: 'Set up the email account first.' };
      if (!recipients(store.read('people', [])).length && !emailSettings(store.read('settings', {})).managerEmail) return { ok: false, error: 'Nobody has an email address yet. Add them in the team list.' };
      if (store.readSecrets().shipstation?.key) await syncNow().catch(() => {});
      const entry = { attempts: 1, at: Date.now(), manual: true };
      const res = await sendReport(assembled(), kind, Date.now(), entry);
      entry.done = !res.failed.length;
      entry.error = res.failed.map(f => `${f.to}: ${f.error}`).join('; ') || null;
      const log = store.read('emailsent', {});
      log[`manual:${kind}:${Date.now()}`] = entry;
      store.write('emailsent', log);
      dataChanged();
      return { ok: true, ...res };
    } catch (e) { return { ok: false, error: explainMailError(e) }; }
  });

  ipcMain.handle('share:set', (_e, enabled) => setShare(!!enabled).then(s => ({ ok: true, share: s })).catch(e => ({ ok: false, error: e.message })));

  ipcMain.handle('setup:export', async (e, passphrase) => {
    const setup = {
      secrets: store.readSecrets(),
      people: store.read('people', []),
      settings: { ...store.read('settings', {}), shareEnabled: false, shareKey: undefined },
      ignoredUserIds: store.read('meta', {}).ignoredUserIds || [],
      excused: store.read('excused', {}),
    };
    const text = lockSetup(setup, passphrase);
    const { canceled, filePath } = await dialog.showSaveDialog(BrowserWindow.fromWebContents(e.sender), {
      defaultPath: path.join(app.getPath('desktop'), 'Sawzilla Scoreboard setup.sawzilla'),
      filters: [{ name: 'Scoreboard setup', extensions: ['sawzilla'] }],
    });
    if (canceled || !filePath) return null;
    fs.writeFileSync(filePath, text, { mode: 0o600 });
    shell.showItemInFolder(filePath);
    return filePath;
  });
  ipcMain.handle('setup:pick', async e => {
    const { canceled, filePaths } = await dialog.showOpenDialog(BrowserWindow.fromWebContents(e.sender), {
      filters: [{ name: 'Scoreboard setup', extensions: ['sawzilla'] }], properties: ['openFile'],
    });
    return canceled ? null : filePaths[0];
  });
  ipcMain.handle('setup:import', async (_e, { filePath, passphrase }) => {
    try {
      const setup = unlockSetup(fs.readFileSync(filePath, 'utf8'), passphrase);
      await store.writeSecrets(setup.secrets || {});
      if (setup.people) store.write('people', setup.people);
      if (setup.settings) store.write('settings', { ...setup.settings, setupDone: false });
      if (setup.excused) store.write('excused', setup.excused);
      const meta = store.read('meta', {});
      meta.ignoredUserIds = setup.ignoredUserIds || [];
      store.write('meta', meta);
      normalizeStoredIds();
      scheduleSync();
      return { ok: true, people: (setup.people || []).length, shopify: !!setup.secrets?.shopify, email: !!setup.secrets?.email };
    } catch (e) { return { ok: false, error: e.message }; }
  });
  ipcMain.handle('app:setBackground', (_e, patch) => {
    store.write('settings', { ...store.read('settings', {}), ...patch });
    applyLoginItem();
    return state();
  });
  ipcMain.handle('app:erase', () => { store.eraseAll(); dataChanged(); return state(); });
}

// ---------- automated test run (screenshots and scripted clicks) ----------

/**
 * Used to check the screens without clicking through them by hand, on this
 * computer and on the Windows test machine (scripts/e2e):
 *   SCOREBOARD_SHOTS=dashboard,returns,settings,board,person  (screen names)
 *   SCOREBOARD_SHOTS=@steps.json  (a list of {wait}, {js}, {until}, {shot}, {board}, {state})
 * with SCOREBOARD_SHOT_DIR=/folder for the pictures. The app quits at the end.
 */
async function takeShots() {
  const dir = process.env.SCOREBOARD_SHOT_DIR;
  const spec = process.env.SCOREBOARD_SHOTS;
  const wait = ms => new Promise(r => setTimeout(r, ms));
  const js = code => win.webContents.executeJavaScript(code);
  const shot = async (name, w = win) => fs.writeFileSync(path.join(dir, `${name}.png`), (await w.capturePage()).toPNG());
  const steps = spec.startsWith('@')
    ? JSON.parse(fs.readFileSync(spec.slice(1), 'utf8'))
    : spec.split(',').flatMap(name => name === 'board' ? [{ board: 'board' }]
      : name.startsWith('js:') ? [{ js: name.slice(3) }, { wait: 1200 }]
      : name === 'person' ? [{ js: "document.querySelector('tbody tr[data-id]')?.click()" }, { wait: 1500 }, { shot: 'person' }]
      : [{ js: `location.hash = '#/${name}'` }, { wait: 1500 }, { shot: name }]);
  if (!win.isVisible()) win.show();
  win.setSize(1440, 900);
  await wait(2500);
  for (const step of steps) {
    try {
      if (step.wait) await wait(step.wait);
      if (step.js) await js(step.js);
      if (step.until) {
        const until = Date.now() + (step.timeout || 60000);
        while (!(await js(step.until))) { if (Date.now() > until) throw new Error(`timed out waiting for ${step.until}`); await wait(500); }
      }
      if (step.shot) await shot(step.shot);
      if (step.board) {
        openBoard();
        boardWin.setFullScreen(false);
        boardWin.setSize(1920, 1080);
        await wait(3000);
        await shot(step.board, boardWin);
        boardWin.close();
      }
      if (step.state) {
        fs.writeFileSync(step.state, JSON.stringify({ ...state(), people: store.read('people', []).length, emailsLogged: Object.keys(store.read('emailsent', {})).length, diag: diagnose() }, null, 1));
      }
    } catch (e) {
      console.error('[shots] step failed', JSON.stringify(step).slice(0, 200), e.message);
      fs.appendFileSync(path.join(dir, 'errors.txt'), `${JSON.stringify(step).slice(0, 300)} -> ${e.message}\n`);
    }
  }
  quitting = true;
  app.quit();
}

// ---------- start-up ----------

if (!app.requestSingleInstanceLock()) {
  app.quit();
} else {
  app.on('second-instance', () => showMain());
  app.on('before-quit', () => { quitting = true; });
  app.whenReady().then(async () => {
    await store.loadSecrets();
    // Bring data saved by older versions up to date, and make sure anyone who
    // printed labels is on the team (fixes setups where names never showed).
    normalizeStoredIds();
    if (store.read('shipments', []).length) {
      const meta = store.read('meta', {});
      addNewPeople(meta);
      meta.diag = diagnose();
      store.write('meta', meta);
    }
    if (process.platform !== 'darwin') Menu.setApplicationMenu(null);
    registerIpc();
    const testing = !!(process.env.SCOREBOARD_SHOTS && process.env.SCOREBOARD_SHOT_DIR);
    createWindow({ show: !startHidden || testing });
    if (!testing) {
      createTray();
      applyLoginItem();
      if (WINDOWS && app.isPackaged) {
        startAutoUpdates(version => {
          updateReady = version;
          for (const w of BrowserWindow.getAllWindows()) w.webContents.send('data:changed');
        }).then(u => {
          updater = u;
          // Sitting in the tray overnight: install the update quietly.
          setInterval(() => {
            const h = new Date().getHours();
            if (updater.ready() && (!win || !win.isVisible()) && h >= 1 && h < 5) updater.install(true);
          }, 15 * 60000);
        }).catch(e => console.warn('[update]', e.message));
      }
    }
    scheduleSync();
    scheduleEmails();
    const settings = store.read('settings', {});
    if (settings.shareEnabled) setShare(true).catch(e => console.error('[share]', e.message));
    if (store.readSecrets().shipstation?.key && store.readSecrets().shipstation.key !== 'demo') syncNow().catch(e => console.error(e));
    if (testing) takeShots().catch(e => { console.error(e); app.quit(); });
    app.on('activate', () => showMain());
  });
  app.on('window-all-closed', () => { if (process.platform !== 'darwin' && !tray) app.quit(); });
}

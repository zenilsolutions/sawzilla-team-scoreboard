// Sawzilla Scoreboard: the desktop app's main process.
// Opens the window, keeps the data in sync every 10 minutes, runs the
// shop-floor share link, and answers the screens' requests (IPC).

import { app, BrowserWindow, ipcMain, dialog, shell, screen, Menu } from 'electron';
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { fileURLToPath } from 'node:url';
import * as store from './storage.js';
import { runSync, isSyncing } from './sync.js';
import { shipstation } from './shipstation.js';
import { shopify, testShopify, normalizeShopDomain } from './shopify.js';
import { lockSetup, unlockSetup } from './setupfile.js';
import { startShare, stopShare, shareStatus, newShareKey } from './share.js';
import { assemble } from '../shared/assemble.js';
import { boardReport, withDefaults, suggestTargets } from '../shared/metrics.js';
import { checkForUpdate } from './updates.js';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const RENDERER = path.join(HERE, '..', 'renderer');
const SYNC_EVERY_MS = 10 * 60 * 1000;
const SHARE_PORT = 4810;

// For testing and demos: SCOREBOARD_DATA_DIR=/some/folder keeps data apart from the real setup.
if (process.env.SCOREBOARD_DATA_DIR) app.setPath('userData', process.env.SCOREBOARD_DATA_DIR);

let win = null;
let boardWin = null;
let syncTimer = null;
let dataVersion = 0;
let assembledCache = { version: -1, value: null };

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

/** What the app knows about its own setup. */
function state() {
  const secrets = store.readSecrets();
  const meta = store.read('meta', {});
  const settings = withDefaults(store.read('settings', {}));
  return {
    version: app.getVersion(),
    configured: !!secrets.shipstation?.key && !!meta.shipmentsSyncedAt && !!settings.setupDone,
    shipstation: !!secrets.shipstation?.key,
    shopify: secrets.shopify?.clientId ? { domain: secrets.shopify.domain } : null,
    secretsEncrypted: store.secretsEncrypted(),
    dataFolder: store.dataFolder(),
    syncing: isSyncing(),
    meta,
    share: shareStatus(),
    shareEnabled: !!settings.shareEnabled,
    platform: process.platform,
  };
}

// ---------- sync ----------

/** Run a sync, sending progress to the windows, then redraw. */
async function syncNow(opts = {}) {
  const send = (stage, pct) => win?.webContents.send('sync:progress', { stage, pct: Math.round(pct) });
  const result = await runSync(opts, send);
  dataChanged();
  return result;
}

/** Sync every 10 minutes while the app is open and set up. */
function scheduleSync() {
  clearInterval(syncTimer);
  syncTimer = setInterval(() => {
    if (store.readSecrets().shipstation?.key) syncNow().catch(e => console.error(e));
  }, SYNC_EVERY_MS);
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

// ---------- windows ----------

/** The main window. */
function createWindow() {
  win = new BrowserWindow({
    width: 1320, height: 860, minWidth: 980, minHeight: 640,
    title: 'Sawzilla Scoreboard',
    backgroundColor: '#14181b',
    webPreferences: { preload: path.join(HERE, 'preload.cjs'), contextIsolation: true, sandbox: true },
  });
  win.loadFile(path.join(RENDERER, 'index.html'));
  if (process.env.SCOREBOARD_DEBUG) {
    win.webContents.on('console-message', e => console.log(`[renderer] ${e.message}`));
    win.webContents.on('preload-error', (_e, p, err) => console.log(`[preload] ${p}: ${err}`));
  }
  win.on('closed', () => { win = null; });
  win.webContents.setWindowOpenHandler(({ url }) => { openSafe(url); return { action: 'deny' }; });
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
    webPreferences: { preload: path.join(HERE, 'preload.cjs'), contextIsolation: true, sandbox: true },
  });
  boardWin.loadFile(path.join(RENDERER, 'board.html'));
  boardWin.on('closed', () => { boardWin = null; });
}

/** Open a web link in the normal browser, only for the sites the app points to. */
function openSafe(url) {
  try {
    const u = new URL(url);
    const ok = u.protocol === 'https:' && /(^|\.)(shipstation\.com|shopify\.com|shopify\.dev|github\.com)$/.test(u.hostname);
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
  ipcMain.handle('targets:suggest', () => suggestTargets(assembled()));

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
  ipcMain.handle('people:ignoreUser', (_e, userId) => {
    const meta = store.read('meta', {});
    meta.ignoredUserIds = [...new Set([...(meta.ignoredUserIds || []), String(userId)])];
    store.write('meta', meta);
  });
  ipcMain.handle('settings:save', (_e, patch) => {
    store.write('settings', { ...store.read('settings', {}), ...patch });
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

  ipcMain.handle('share:set', (_e, enabled) => setShare(!!enabled).then(s => ({ ok: true, share: s })).catch(e => ({ ok: false, error: e.message })));

  ipcMain.handle('setup:export', async (e, passphrase) => {
    const setup = {
      secrets: store.readSecrets(),
      people: store.read('people', []),
      settings: { ...store.read('settings', {}), shareEnabled: false, shareKey: undefined },
      ignoredUserIds: store.read('meta', {}).ignoredUserIds || [],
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
      const meta = store.read('meta', {});
      meta.ignoredUserIds = setup.ignoredUserIds || [];
      store.write('meta', meta);
      scheduleSync();
      return { ok: true, people: (setup.people || []).length, shopify: !!setup.secrets?.shopify };
    } catch (e) { return { ok: false, error: e.message }; }
  });
  ipcMain.handle('app:erase', () => { store.eraseAll(); dataChanged(); return state(); });
}

// ---------- test-only screenshots ----------

/**
 * SCOREBOARD_SHOTS=dashboard,returns,settings,board,person with
 * SCOREBOARD_SHOT_DIR=/folder saves a PNG of each screen, then quits.
 * Used to check the screens without clicking through them by hand.
 */
async function takeShots() {
  const dir = process.env.SCOREBOARD_SHOT_DIR;
  const names = process.env.SCOREBOARD_SHOTS.split(',');
  const wait = ms => new Promise(r => setTimeout(r, ms));
  win.setSize(1440, 900);
  await wait(2500);
  for (const name of names) {
    if (name === 'board') {
      openBoard();
      boardWin.setFullScreen(false);
      boardWin.setSize(1920, 1080);
      await wait(3000);
      fs.writeFileSync(path.join(dir, 'board.png'), (await boardWin.capturePage()).toPNG());
      boardWin.close();
      continue;
    }
    if (name.startsWith('js:')) { await win.webContents.executeJavaScript(name.slice(3)); await wait(1200); continue; }
    if (name === 'person') {
      await win.webContents.executeJavaScript("document.querySelector('tbody tr[data-id]')?.click()");
    } else {
      await win.webContents.executeJavaScript(`location.hash = '#/${name}'`);
    }
    await wait(1500);
    fs.writeFileSync(path.join(dir, `${name}.png`), (await win.capturePage()).toPNG());
  }
  app.quit();
}

// ---------- start-up ----------

if (!app.requestSingleInstanceLock()) {
  app.quit();
} else {
  app.on('second-instance', () => { if (win) { if (win.isMinimized()) win.restore(); win.focus(); } });
  app.whenReady().then(async () => {
    await store.loadSecrets();
    if (process.platform !== 'darwin') Menu.setApplicationMenu(null);
    registerIpc();
    createWindow();
    scheduleSync();
    const settings = store.read('settings', {});
    if (settings.shareEnabled) setShare(true).catch(e => console.error('[share]', e.message));
    if (store.readSecrets().shipstation?.key) syncNow().catch(e => console.error(e));
    if (process.env.SCOREBOARD_SHOTS && process.env.SCOREBOARD_SHOT_DIR) takeShots().catch(e => { console.error(e); app.quit(); });
    app.on('activate', () => { if (!BrowserWindow.getAllWindows().length) createWindow(); });
  });
  app.on('window-all-closed', () => { if (process.platform !== 'darwin') app.quit(); });
}

// The app window: top bar, routing between screens, and the shared state
// (synced data scored by ../shared). Each screen lives in its own file.

import { assemble } from '../shared/assemble.js';
import { esc, ago, toast, enableTips } from './ui.js';
import { renderDashboard } from './dashboard.js';
import { renderReturns } from './returnsView.js';
import { renderSettings } from './settingsView.js';
import { renderWizard } from './wizard.js';

/** Shared state every screen reads. */
export const app = {
  state: null,   // what main says about setup, sync, sharing
  raw: null,     // the synced files
  data: null,    // assembled + scored input (see shared/assemble.js)
  period: { kind: 'day', offset: 0 },
  update: null,
};

const root = document.getElementById('root');

/** Reload state + data from the main process. */
export async function reload() {
  // Fetch both first, then swap them in together, so a screen drawing in the
  // middle never sees new state with missing data.
  const [state, raw] = await Promise.all([window.sz.state(), window.sz.data()]);
  app.raw = raw;
  app.data = assemble(raw);
  app.state = state;
}

/** The top bar with navigation and sync status. */
function topBar(active) {
  const s = app.state;
  const needs = app.data.reviewItems.filter(i => i.verdict === 'review').length;
  const link = (r, t, extra = '') => `<a href="#/${r}" class="${active === r ? 'on' : ''}">${t}${extra}</a>`;
  const meta = s.meta || {};
  const syncText = s.syncing ? 'Syncing…'
    : meta.lastSyncOk === false ? `<span class="bad">Sync problem: ${esc(meta.lastError || '')}</span>`
    : `Updated ${ago(meta.lastSyncAt)}`;
  return `
    <header class="top noprint">
      <span class="brand">Sawzilla <b>Scoreboard</b></span>
      <nav class="nav">
        ${link('dashboard', 'Dashboard')}
        ${link('returns', 'Returns &amp; mistakes', needs ? ` <span class="badge" title="Waiting for a decision">${needs}</span>` : '')}
        ${link('settings', 'Settings')}
      </nav>
      <div class="syncbox">
        <span id="syncText">${syncText}</span>
        <button class="btn ghost small" id="syncBtn" ${s.syncing ? 'disabled' : ''}>Sync now</button>
        <button class="btn small" id="boardBtn" title="Open the floor board full screen (on the TV if one is connected)">Floor board ▸</button>
      </div>
    </header>
    ${s.updateReady ? `<div class="banner noprint">Version ${esc(s.updateReady)} is downloaded. <button class="btn small" id="installBtn">Restart to update</button><span class="small">(or it installs by itself tonight)</span></div>`
      : app.update?.newer && s.autoUpdates ? `<div class="banner noprint">A new version (${esc(app.update.version)}) is downloading by itself. You'll get a "Restart to update" button here.</div>`
      : app.update?.newer ? `<div class="banner noprint">A new version (${esc(app.update.version)}) is ready. <button class="btn small" id="updBtn">Download it</button></div>` : ''}
    ${app.state.meta?.shopifyError ? `<div class="banner noprint">Shopify couldn't be read: ${esc(app.state.meta.shopifyError)} · <a href="#/settings">Check the connection</a></div>` : ''}`;
}

/** Wire the top bar buttons. */
function wireTop() {
  document.getElementById('syncBtn')?.addEventListener('click', async () => {
    document.getElementById('syncBtn').disabled = true;
    document.getElementById('syncText').textContent = 'Syncing…';
    const r = await window.sz.sync();
    if (!r.ok) toast(`Sync failed: ${r.error}`, true);
  });
  document.getElementById('boardBtn')?.addEventListener('click', () => window.sz.openBoard());
  document.getElementById('updBtn')?.addEventListener('click', () => window.sz.open(app.update.url));
  document.getElementById('installBtn')?.addEventListener('click', () => window.sz.installUpdate());
}

/** Draw the screen named in the address (#/dashboard, #/returns, #/settings). */
export async function route() {
  if (!app.state) await reload();
  if (!app.state.configured) {
    document.body.dataset.route = 'wizard';
    return renderWizard(root);
  }
  const name = location.hash.replace(/^#\/?/, '') || 'dashboard';
  document.body.dataset.route = name;
  const screens = { dashboard: renderDashboard, returns: renderReturns, settings: renderSettings };
  const screen = screens[name] || renderDashboard;
  root.innerHTML = `${topBar(name)}<main id="main"></main>`;
  wireTop();
  await screen(document.getElementById('main'));
}

// Live updates: progress while syncing, redraw when data changes.
window.sz.onProgress(p => {
  const el = document.getElementById('syncText');
  if (el) el.textContent = `Syncing… ${p.stage}`;
  window.dispatchEvent(new CustomEvent('sync-progress', { detail: p }));
});
window.sz.onDataChanged(async () => {
  if (document.body.dataset.route === 'wizard' || document.querySelector('.drawer') || document.activeElement?.matches('input, select, textarea')) {
    await reload();
    window.dispatchEvent(new Event('data-reloaded'));
    return;
  }
  await reload();
  route();
});
window.addEventListener('hashchange', () => route());
enableTips();
window.sz.checkUpdate().then(u => { app.update = u; if (u?.newer) route(); });
route();

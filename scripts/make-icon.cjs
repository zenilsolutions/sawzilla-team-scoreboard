// Draws the app icon (a dial with red/yellow/green zones and a needle) and saves
// build/icon.png at 1024x1024. electron-builder turns it into the Mac .icns
// and the Windows .ico. Run: npx electron scripts/make-icon.cjs
const { app, BrowserWindow } = require('electron');
const fs = require('node:fs');
const path = require('node:path');

const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="1024" height="1024" viewBox="0 0 1024 1024">
  <defs><linearGradient id="bg" x1="0" y1="0" x2="0" y2="1"><stop offset="0" stop-color="#2c353b"/><stop offset="1" stop-color="#151a1d"/></linearGradient></defs>
  <rect x="64" y="64" width="896" height="896" rx="200" fill="url(#bg)"/>
  <g fill="none" stroke-width="92" stroke-linecap="butt">
    <path d="M232 640 A280 280 0 0 1 330 427" stroke="#dc3c3d"/>
    <path d="M345 413 A280 280 0 0 1 560 364" stroke="#fbb315"/>
    <path d="M578 368 A280 280 0 0 1 792 640" stroke="#0aac23"/>
  </g>
  <line x1="512" y1="640" x2="700" y2="470" stroke="#ffffff" stroke-width="40" stroke-linecap="round"/>
  <circle cx="512" cy="640" r="52" fill="#ffffff"/>
  <rect x="300" y="760" width="424" height="40" rx="20" fill="#d9540f"/>
</svg>`;

app.whenReady().then(async () => {
  const win = new BrowserWindow({ width: 1024, height: 1024, show: false, transparent: true, frame: false, webPreferences: { offscreen: true } });
  await win.loadURL(`data:text/html,<html><body style="margin:0;background:transparent">${encodeURIComponent(svg)}</body></html>`);
  await new Promise(r => setTimeout(r, 500));
  const img = await win.webContents.capturePage({ x: 0, y: 0, width: 1024, height: 1024 });
  const out = path.join(__dirname, '..', 'build', 'icon.png');
  fs.writeFileSync(out, img.resize({ width: 1024, height: 1024 }).toPNG());
  console.log('wrote', out);
  app.quit();
});

// Shop-floor sharing: a tiny web server on this computer so any TV, tablet or
// phone on the shop's Wi-Fi can open the live board in a browser. The link
// carries a secret key; without it the server answers nothing. Off until Gus
// turns it on. Only the board (names, counts, colors) is shared: no keys, no
// order details.

import http from 'node:http';
import os from 'node:os';
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { fileURLToPath } from 'node:url';
import QRCode from 'qrcode';

const SRC = path.join(path.dirname(fileURLToPath(import.meta.url)), '..');
const TYPES = { '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8', '.css': 'text/css; charset=utf-8', '.svg': 'image/svg+xml', '.png': 'image/png' };
let server = null;
let current = null;

/** This computer's address on the local network (e.g. 192.168.1.20). */
export function lanAddress() {
  const all = Object.values(os.networkInterfaces()).flat().filter(i => i && i.family === 'IPv4' && !i.internal);
  const pick = all.find(i => /^192\.168\./.test(i.address)) || all.find(i => /^10\./.test(i.address)) || all.find(i => /^172\.(1[6-9]|2\d|3[01])\./.test(i.address)) || all[0];
  return pick?.address || '127.0.0.1';
}

/** A new random key for the share link. */
export const newShareKey = () => crypto.randomBytes(9).toString('base64url');

/** Serve a file from src/renderer or src/shared only. */
function serveStatic(res, urlPath) {
  const rel = decodeURIComponent(urlPath).replace(/^\/+/, '');
  if (!/^(renderer|shared)\/[\w./-]+$/.test(rel) || rel.includes('..')) return notFound(res);
  const full = path.join(SRC, rel);
  fs.readFile(full, (err, buf) => {
    if (err) return notFound(res);
    res.writeHead(200, { 'Content-Type': TYPES[path.extname(full)] || 'application/octet-stream', 'Cache-Control': 'no-cache' });
    res.end(buf);
  });
}

function notFound(res) {
  res.writeHead(404, { 'Content-Type': 'text/plain' });
  res.end('Not found');
}

/**
 * Start sharing. getBoard() returns the board JSON. Resolves with the link and
 * a QR code picture for it.
 */
export async function startShare({ port, key, getBoard }) {
  await stopShare();
  server = http.createServer((req, res) => {
    const url = new URL(req.url, 'http://x');
    const okKey = url.searchParams.get('k') === key;
    if (url.pathname.startsWith('/renderer/') || url.pathname.startsWith('/shared/')) return serveStatic(res, url.pathname);
    if (!okKey) { res.writeHead(403, { 'Content-Type': 'text/plain' }); return res.end('This link needs its key. Ask Gus for the board link.'); }
    if (url.pathname === '/' || url.pathname === '/board') {
      res.writeHead(302, { Location: `/renderer/board.html?k=${encodeURIComponent(key)}` });
      return res.end();
    }
    if (url.pathname === '/api/board') {
      try {
        res.writeHead(200, { 'Content-Type': 'application/json', 'Cache-Control': 'no-store' });
        return res.end(JSON.stringify(getBoard()));
      } catch (e) {
        res.writeHead(500, { 'Content-Type': 'application/json' });
        return res.end(JSON.stringify({ error: e.message }));
      }
    }
    return notFound(res);
  });
  await new Promise((resolve, reject) => {
    server.once('error', reject);
    server.listen(port, '0.0.0.0', resolve);
  });
  const link = `http://${lanAddress()}:${port}/renderer/board.html?k=${key}`;
  current = { link, qr: await QRCode.toDataURL(link, { margin: 1, width: 320 }) };
  return current;
}

/** Stop sharing. */
export async function stopShare() {
  if (!server) return;
  await new Promise(r => server.close(() => r()));
  server = null;
  current = null;
}

/** The current link + QR code, or null when not sharing. */
export const shareStatus = () => current;

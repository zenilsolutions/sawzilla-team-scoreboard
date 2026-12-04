// Everything the app keeps on this computer. Nothing is sent anywhere except
// the ShipStation and Shopify APIs themselves.
//
//   <userData>/data/*.json   synced copies of ShipStation/Shopify data, people,
//                            settings, review decisions, logged mistakes
//   <userData>/secrets.bin   API keys, encrypted by the operating system
//                            (Keychain on Mac, DPAPI on Windows)
//
// <userData> is ~/Library/Application Support/Sawzilla Scoreboard on Mac and
// %APPDATA%\Sawzilla Scoreboard on Windows.

import { app, safeStorage } from 'electron';
import fs from 'node:fs';
import path from 'node:path';

const dir = () => path.join(app.getPath('userData'), 'data');
const file = name => path.join(dir(), `${name}.json`);
const secretsFile = () => path.join(app.getPath('userData'), 'secrets.bin');
const cache = new Map();

/** Make sure the data folder exists. */
function ensureDir() {
  fs.mkdirSync(dir(), { recursive: true });
}

/**
 * Read a JSON data file, or `fallback` when it doesn't exist yet. Files are
 * cached in memory once read; a missing file isn't, so each caller gets its
 * own fallback until the file is written.
 */
export function read(name, fallback) {
  if (cache.has(name)) return cache.get(name);
  try {
    const value = JSON.parse(fs.readFileSync(file(name), 'utf8'));
    cache.set(name, value);
    return value;
  } catch (e) {
    if (e.code !== 'ENOENT') console.error(`[storage] couldn't read ${name}:`, e.message);
    return fallback;
  }
}

/** Write a JSON data file safely: write a temp file, then swap it in. */
export function write(name, value) {
  ensureDir();
  const tmp = `${file(name)}.tmp`;
  fs.writeFileSync(tmp, JSON.stringify(value));
  swapIn(tmp, file(name));
  cache.set(name, value);
}

/**
 * Replace `dest` with `tmp`. On Windows an antivirus scan or the search indexer
 * can hold the old file for a moment and the swap fails with EPERM/EBUSY, so
 * wait a little and retry, and as a last resort copy over it.
 */
function swapIn(tmp, dest) {
  const busy = e => ['EPERM', 'EBUSY', 'EACCES'].includes(e.code);
  for (let attempt = 0; ; attempt++) {
    try { fs.renameSync(tmp, dest); return; } catch (e) {
      if (!busy(e)) throw e;
      if (attempt >= 6) { fs.copyFileSync(tmp, dest); fs.rmSync(tmp, { force: true }); return; }
      Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 40 * (attempt + 1));
    }
  }
}

// API keys are loaded once at start-up (loadSecrets) and kept in memory, so
// the rest of the app can read them without waiting.
let secrets = {};
let encryption = false;

/** Load and decrypt the saved API keys. Call once before anything else. */
export async function loadSecrets() {
  encryption = await safeStorage.isAsyncEncryptionAvailable().catch(() => false);
  try {
    const buf = fs.readFileSync(secretsFile());
    if (buf.subarray(0, 4).toString() === 'PLN:') {
      secrets = JSON.parse(buf.subarray(4).toString());
    } else {
      const { result, shouldReEncrypt } = await safeStorage.decryptStringAsync(buf);
      secrets = JSON.parse(result);
      if (shouldReEncrypt) await writeSecrets(secrets);
    }
  } catch (e) {
    if (e.code !== 'ENOENT') console.error('[storage] couldn\'t read secrets:', e.message);
    secrets = {};
  }
  return secrets;
}

/** The saved API keys (a copy), or {} if none saved. */
export const readSecrets = () => JSON.parse(JSON.stringify(secrets));

/**
 * Save API keys, encrypted by the OS. If the OS offers no encryption (rare
 * Linux setups) they're stored plainly and the Settings page says so.
 */
export async function writeSecrets(next) {
  secrets = JSON.parse(JSON.stringify(next));
  fs.mkdirSync(app.getPath('userData'), { recursive: true });
  const text = JSON.stringify(secrets);
  const buf = encryption
    ? await safeStorage.encryptStringAsync(text)
    : Buffer.concat([Buffer.from('PLN:'), Buffer.from(text)]);
  fs.writeFileSync(secretsFile(), buf, { mode: 0o600 });
}

/** True when keys are protected by the operating system. */
export const secretsEncrypted = () => encryption;

/** Where the data lives, for the Settings page and support. */
export const dataFolder = () => app.getPath('userData');

/** Erase all synced data and settings on this computer (keys too). */
export function eraseAll() {
  cache.clear();
  secrets = {};
  fs.rmSync(dir(), { recursive: true, force: true });
  fs.rmSync(secretsFile(), { force: true });
}

// A "setup file" moves a finished setup to another computer in one step:
// API keys, the team list and the targets, locked with a passphrase
// (AES-256-GCM, key stretched with scrypt). Without the passphrase the file
// is useless, so send the file and the passphrase separately.

import crypto from 'node:crypto';

const MAGIC = 'SAWZILLA-SCOREBOARD-SETUP-1';

/** Lock a setup object with a passphrase. Returns the file text. */
export function lockSetup(setup, passphrase) {
  if (!passphrase || passphrase.length < 6) throw new Error('Use a passphrase of at least 6 characters.');
  const salt = crypto.randomBytes(16);
  const iv = crypto.randomBytes(12);
  const key = crypto.scryptSync(passphrase, salt, 32);
  const cipher = crypto.createCipheriv('aes-256-gcm', key, iv);
  const data = Buffer.concat([cipher.update(JSON.stringify(setup), 'utf8'), cipher.final()]);
  return JSON.stringify({
    magic: MAGIC, salt: salt.toString('base64'), iv: iv.toString('base64'),
    tag: cipher.getAuthTag().toString('base64'), data: data.toString('base64'),
  });
}

/** Unlock a setup file. Throws a plain-English error on a wrong passphrase or wrong file. */
export function unlockSetup(text, passphrase) {
  let f;
  try { f = JSON.parse(text); } catch { throw new Error("That isn't a Sawzilla Scoreboard setup file."); }
  if (f.magic !== MAGIC) throw new Error("That isn't a Sawzilla Scoreboard setup file.");
  try {
    const key = crypto.scryptSync(passphrase, Buffer.from(f.salt, 'base64'), 32);
    const decipher = crypto.createDecipheriv('aes-256-gcm', key, Buffer.from(f.iv, 'base64'));
    decipher.setAuthTag(Buffer.from(f.tag, 'base64'));
    const out = Buffer.concat([decipher.update(Buffer.from(f.data, 'base64')), decipher.final()]);
    return JSON.parse(out.toString('utf8'));
  } catch {
    throw new Error('Wrong passphrase. Check it with the person who sent the file.');
  }
}

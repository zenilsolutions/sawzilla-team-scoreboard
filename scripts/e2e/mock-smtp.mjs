// A tiny stand-in mail server for the end-to-end test only. Accepts any login,
// and saves every message it receives to <folder>/NNN.eml plus one line in
// <folder>/index.jsonl ({to, subject}). No encryption: it only listens on
// this computer (127.0.0.1).
// Usage: node scripts/e2e/mock-smtp.mjs <port> <folder>

import net from 'node:net';
import fs from 'node:fs';
import path from 'node:path';

const port = Number(process.argv[2] || 2526);
const out = process.argv[3];
fs.mkdirSync(out, { recursive: true });
let count = 0;

/** Pull the decoded Subject line out of a raw message (RFC 2047 =?UTF-8?Q|B?...?= words). */
function subjectOf(raw) {
  const m = /^Subject: (.*(?:\r?\n[ \t].*)*)/m.exec(raw);
  if (!m) return '';
  // Adjacent encoded words are one string split anywhere (even inside a character):
  // decode each to bytes, join the bytes, then read them as UTF-8.
  const header = m[1].replace(/\?=\s+=\?/g, '?==?');
  return header.replace(/(?:=\?utf-8\?[bq]\?[^?]*\?=)+/gi, run => {
    const bytes = [...run.matchAll(/=\?utf-8\?([bq])\?([^?]*)\?=/gi)].map(([, enc, text]) => enc.toLowerCase() === 'b'
      ? Buffer.from(text, 'base64')
      : Buffer.from(text.replace(/_/g, ' ').replace(/=([0-9a-f]{2})/gi, (_, h) => String.fromCharCode(parseInt(h, 16))), 'latin1'));
    return Buffer.concat(bytes).toString('utf8');
  }).replace(/\s+/g, ' ').trim();
}

net.createServer(sock => {
  let buf = '', inData = false, rcpt = [], authStep = 0;
  const say = line => sock.write(`${line}\r\n`);
  say('220 localhost mock SMTP');
  sock.on('data', chunk => {
    buf += chunk.toString('utf8');
    for (;;) {
      if (inData) {
        const end = buf.indexOf('\r\n.\r\n');
        if (end < 0) return;
        const raw = buf.slice(0, end).replace(/\r\n\.\./g, '\r\n.');
        buf = buf.slice(end + 5);
        inData = false;
        const n = String(++count).padStart(3, '0');
        fs.writeFileSync(path.join(out, `${n}.eml`), raw);
        fs.appendFileSync(path.join(out, 'index.jsonl'), JSON.stringify({ to: rcpt, subject: subjectOf(raw) }) + '\n');
        rcpt = [];
        say('250 OK queued');
        continue;
      }
      const nl = buf.indexOf('\r\n');
      if (nl < 0) return;
      const line = buf.slice(0, nl);
      buf = buf.slice(nl + 2);
      if (authStep === 1) { authStep = 2; say('334 UGFzc3dvcmQ6'); continue; }
      if (authStep === 2) { authStep = 0; say('235 Authenticated'); continue; }
      const cmd = line.split(' ')[0].toUpperCase();
      if (cmd === 'EHLO') { say('250-localhost'); say('250-AUTH PLAIN LOGIN'); say('250 8BITMIME'); }
      else if (cmd === 'HELO') say('250 localhost');
      else if (cmd === 'AUTH') { if (/^AUTH LOGIN/i.test(line)) { authStep = 1; say('334 VXNlcm5hbWU6'); } else say('235 Authenticated'); }
      else if (cmd === 'MAIL') say('250 OK');
      else if (cmd === 'RCPT') { rcpt.push(/<([^>]+)>/.exec(line)?.[1] || line); say('250 OK'); }
      else if (cmd === 'DATA') { inData = true; say('354 End with <CRLF>.<CRLF>'); }
      else if (cmd === 'QUIT') { say('221 Bye'); sock.end(); return; }
      else say('250 OK');
    }
  });
  sock.on('error', () => {});
}).listen(port, '127.0.0.1', () => console.log(`mock SMTP on ${port} -> ${out}`));

// Sends the email reports through Gus's own email account (SMTP). Gmail and
// Google Workspace need an "app password" (Google's 16-letter password for
// one app), which the setup screen walks him through. The password is kept
// with the other keys, locked by the operating system.
//
// The schedule itself is in ../shared/schedule.js; the email content in
// ../shared/emails.js. This file connects, sends, and keeps a log so the same
// report never goes out twice.

import nodemailer from 'nodemailer';
import { read, write, readSecrets } from './storage.js';
import { PROVIDERS, dueReports, emailSettings } from '../shared/schedule.js';
import { buildPersonEmail, buildTeamEmail } from '../shared/emails.js';

const MAX_ATTEMPTS = 5;

/** The SMTP server settings for a saved email connection. */
function serverFor(cfg) {
  const preset = PROVIDERS[cfg.provider] || PROVIDERS.custom;
  const host = (preset.host || cfg.host || '').trim();
  const port = Number(preset.port || cfg.port || 587);
  const secure = preset.host ? preset.secure : port === 465;
  // Only the local stand-in mail server of the automated test runs without encryption.
  const local = /^(127\.0\.0\.1|localhost)$/.test(host);
  return { host, port, secure, requireTLS: !secure && !local, ignoreTLS: local, connectionTimeout: 20000, greetingTimeout: 20000, socketTimeout: 60000 };
}

/** A connection to the mail server for a saved (or about to be saved) email setup. */
export function transport(cfg) {
  if (!cfg?.user || !cfg?.pass) throw new Error('Email is not set up yet.');
  return nodemailer.createTransport({ ...serverFor(cfg), auth: { user: cfg.user.trim(), pass: cfg.pass.replace(/\s+/g, '') } });
}

/** Explain a mail error in words Gus can act on. */
export function explainMailError(e) {
  const m = String(e?.message || e);
  if (/535|534|Invalid login|Username and Password not accepted|authentication failed|AUTH/i.test(m)) {
    return 'The email or app password was refused. For Gmail, use an app password (16 letters), not your normal password.';
  }
  if (/ENOTFOUND|EAI_AGAIN|ECONNREFUSED|ETIMEDOUT|timeout/i.test(m)) return 'Couldn\'t reach the email server. Check the internet connection (or the server name).';
  if (/SmtpClientAuthentication is disabled|basic authentication is disabled/i.test(m)) return 'This Microsoft account doesn\'t allow apps to send email with a password. Use a Gmail account instead.';
  return m.slice(0, 240);
}

/** Send one message. */
async function sendOne(tx, cfg, to, msg) {
  await tx.sendMail({
    from: { name: cfg.fromName || 'Sawzilla Scoreboard', address: cfg.user.trim() },
    to, subject: msg.subject, html: msg.html, text: msg.text,
  });
}

/** Check a connection and send a short test message to `to` (default: the sending address). */
export async function sendTest(cfg, to) {
  try {
    const tx = transport(cfg);
    await tx.verify();
    await sendOne(tx, cfg, to || cfg.user, {
      subject: 'Sawzilla Scoreboard: test email',
      text: 'It works. The scoreboard can send the daily, weekly and monthly reports from this address.',
      html: '<p style="font-family:Segoe UI,Arial,sans-serif;font-size:15px">It works. The scoreboard can send the daily, weekly and monthly reports from this address.</p>',
    });
    return { ok: true };
  } catch (e) {
    return { ok: false, error: explainMailError(e) };
  }
}

/** Who gets a person email: on the team, has an address, didn't opt out. */
export const recipients = people => people.filter(p => p.active !== false && p.email && /@/.test(p.email) && p.emailReports !== false);

/**
 * Build and send one report (kind = daily | weekly | monthly) to everyone it
 * applies to, plus the manager's team summary. `log` is the sent-log entry to
 * fill in. Returns {sent, skipped, failed: [{to, error}]}.
 */
export async function sendReport(data, kind, nowMs, log = {}) {
  const cfg = readSecrets().email;
  const e = emailSettings(data.settings);
  const tx = transport(cfg);
  const out = { sent: 0, skipped: 0, failed: [] };
  log.results ??= {};
  for (const person of recipients(data.people)) {
    if (log.results[person.id] === 'ok' || log.results[person.id] === 'skipped') continue;
    const msg = buildPersonEmail(data, person.id, kind, nowMs);
    if (!msg) { log.results[person.id] = 'skipped'; out.skipped++; continue; } // a day off: no email
    try {
      await sendOne(tx, cfg, person.email.trim(), msg);
      log.results[person.id] = 'ok';
      out.sent++;
    } catch (err) {
      log.results[person.id] = explainMailError(err);
      out.failed.push({ to: person.name, error: log.results[person.id] });
    }
  }
  if (e.managerEmail && /@/.test(e.managerEmail) && log.results.manager !== 'ok') {
    try {
      await sendOne(tx, cfg, e.managerEmail.trim(), buildTeamEmail(data, kind, nowMs));
      log.results.manager = 'ok';
      out.sent++;
    } catch (err) {
      log.results.manager = explainMailError(err);
      out.failed.push({ to: 'Manager', error: log.results.manager });
    }
  }
  return out;
}

let busy = false;

/**
 * Send whatever reports are due (see shared/schedule.js), once each.
 * getData() returns the scored dataset; beforeSend() refreshes it (a sync).
 * Failed sends are retried on the next check, up to MAX_ATTEMPTS.
 */
export async function runDueReports({ getData, beforeSend, nowMs = Date.now(), onSent = () => {} }) {
  if (busy || !readSecrets().email?.pass) return [];
  busy = true;
  try {
    const sentLog = read('emailsent', {});
    const due = dueReports(getData().settings, sentLog, nowMs);
    const done = [];
    for (const job of due) {
      const entry = sentLog[job.key] ?? { attempts: 0 };
      if (entry.attempts >= MAX_ATTEMPTS) continue;
      if (beforeSend) await beforeSend().catch(() => {});
      entry.attempts++;
      entry.at = Date.now();
      try {
        const res = await sendReport(getData(), job.kind, nowMs, entry);
        entry.done = res.failed.length === 0;
        entry.error = res.failed.map(f => `${f.to}: ${f.error}`).join('; ') || null;
        done.push({ ...job, ...res });
      } catch (err) {
        entry.error = explainMailError(err);
      }
      sentLog[job.key] = entry;
      write('emailsent', trimLog(sentLog));
      onSent(job, entry);
    }
    return done;
  } finally {
    busy = false;
  }
}

/** Keep the last 400 log entries. */
function trimLog(log) {
  const keys = Object.keys(log).sort((a, b) => (log[b].at || 0) - (log[a].at || 0));
  return Object.fromEntries(keys.slice(0, 400).map(k => [k, log[k]]));
}

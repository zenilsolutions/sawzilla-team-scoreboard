// When the email reports go out, and which email services the app knows how
// to send through. Pure functions, so the timing rules have tests.
//
//   Daily   every work day at the daily time (default 5:30 PM): that day,
//           plus the week and month so far.
//   Weekly  the first work day of a week, at the recap time (default 7:30 AM):
//           last week, final numbers.
//   Monthly the first work day of a month, at the recap time: last month.
//
// If the computer was off at send time, a daily goes out later that same day,
// a weekly any time that week, a monthly within the first 10 days. Nothing is
// sent for a time before email was turned on.

import { localDate, localMinutes, addDays, weekday, mondayOf, parseTime } from './time.js';

export const EMAIL_DEFAULTS = {
  enabled: false,
  daily: true,
  dailyTime: '17:30',
  weekly: true,
  monthly: true,
  recapTime: '07:30',
  managerEmail: '',
  includeRank: true,
  enabledAt: 0,
};

/** Email services with their server settings. `help` is where to make an app password. */
export const PROVIDERS = {
  gmail: { label: 'Gmail or Google Workspace', host: 'smtp.gmail.com', port: 465, secure: true, help: 'https://myaccount.google.com/apppasswords' },
  outlook: { label: 'Outlook.com / Hotmail', host: 'smtp-mail.outlook.com', port: 587, secure: false },
  office365: { label: 'Microsoft 365 (work email)', host: 'smtp.office365.com', port: 587, secure: false },
  yahoo: { label: 'Yahoo Mail', host: 'smtp.mail.yahoo.com', port: 465, secure: true },
  custom: { label: 'Other (enter the SMTP server)' },
};

/** Email settings merged over the defaults. */
export const emailSettings = settings => ({ ...EMAIL_DEFAULTS, ...(settings?.email || {}) });

/** The first team work day on or after `day` (within 7 days). */
function firstWorkdayFrom(day, workdays) {
  for (let i = 0; i < 7; i++) {
    const d = addDays(day, i);
    if (workdays.includes(weekday(d))) return d;
  }
  return day;
}

/** "2026-11" for the month before the one containing `day`. */
function previousMonth(day) {
  const [y, m] = day.split('-').map(Number);
  const d = new Date(Date.UTC(y, m - 2, 1));
  return d.toISOString().slice(0, 7);
}

/**
 * Reports that should go out now and haven't yet.
 * s = full settings (timezone, workdays, email); sent = {key: {...}} log.
 * Returns [{kind: 'daily'|'weekly'|'monthly', key, offset}] where offset is the
 * period to report (0 = today / this period, -1 = the one before).
 */
export function dueReports(s, sent, nowMs) {
  const e = emailSettings(s);
  if (!e.enabled) return [];
  const tz = s.timezone;
  const today = localDate(nowMs, tz);
  const mins = localMinutes(nowMs, tz);
  const after = (day, time) => day < today || (day === today && mins >= parseTime(time));
  // A send moment (day + time) must not be before email was turned on.
  const enabledDay = e.enabledAt ? localDate(e.enabledAt, tz) : '0000-00-00';
  const enabledMin = e.enabledAt ? localMinutes(e.enabledAt, tz) : 0;
  const notBeforeEnabled = (day, time) => day > enabledDay || (day === enabledDay && parseTime(time) >= enabledMin);
  const out = [];

  if (e.daily && s.workdays.includes(weekday(today)) && after(today, e.dailyTime) && notBeforeEnabled(today, e.dailyTime)) {
    const key = `daily:${today}`;
    if (!sent[key]?.done) out.push({ kind: 'daily', key, offset: 0 });
  }
  if (e.weekly) {
    const sendDay = firstWorkdayFrom(mondayOf(today), s.workdays);
    const key = `weekly:${addDays(mondayOf(today), -7)}`;
    if (after(sendDay, e.recapTime) && notBeforeEnabled(sendDay, e.recapTime) && !sent[key]?.done) out.push({ kind: 'weekly', key, offset: -1 });
  }
  if (e.monthly) {
    const first = `${today.slice(0, 7)}-01`;
    const sendDay = firstWorkdayFrom(first, s.workdays);
    const key = `monthly:${previousMonth(today)}`;
    if (today <= addDays(first, 9) && after(sendDay, e.recapTime) && notBeforeEnabled(sendDay, e.recapTime) && !sent[key]?.done) {
      out.push({ kind: 'monthly', key, offset: -1 });
    }
  }
  return out;
}

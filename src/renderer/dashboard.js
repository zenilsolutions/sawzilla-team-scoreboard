// Dashboard: Gus's main screen. Pick Today / Week / Month, see the team
// numbers and every person ranked by work points, click a person for their
// day-by-day record.

import { app, reload, route } from './app.js';
import { periodReport, dailyTrend, withDefaults, suggestTargets, EXCUSE_REASONS } from '../shared/metrics.js';
import { officeWork } from '../shared/assemble.js';
import { KINDS, NOT_PACKING } from '../shared/returns.js';
import { addDays } from '../shared/time.js';
import { esc, fmt, pct, hrs, chip, dot, clockFromMinutes, clock, timeLabel, shortDate, periodLabel, toast, showEmailPreview } from './ui.js';
import { trendBars, paceGauge } from './charts.js';

/** Column help shown on hover, so nobody has to guess what a number means. */
const HELP = {
  points: 'Work points: 1 per package, +0.5 for each extra different part, +0.1 for each extra unit. Bigger orders earn more. Split half/half when one person picked and another packed.',
  packages: 'Labels this person printed in ShipStation (voids and return labels not counted).',
  items: 'Total units in the packages they packed.',
  picked: 'Orders assigned to them in ShipStation that shipped (their picking).',
  pace: 'Points per working hour. Working hours = first label to last label, minus breaks longer than the gap limit. For a week or month the color sets aside each person\'s slowest day (marked †).',
  onTarget: 'Days their pace was green, out of the days on the clock (excused days don\'t count).',
  hours: 'Working hours read from label times (an estimate, not a time clock).',
  started: 'Average time of their first label of the day.',
  late: 'Days the first label came later than their start time + the allowance in Settings.',
  breaks: 'Gaps longer than the gap limit between two of their labels. Could be a break, a phone call, receiving, or goofing off. Ask.',
  mistakes: 'Returns/reships traced back to an order they handled, plus mistakes logged by hand. Counted on the day the order shipped.',
  office: 'Shopify: refunds they processed / phone orders they entered (only when Shopify names the staff member).',
};

/** Draw the dashboard into `el`. */
export async function renderDashboard(el) {
  const { kind, offset } = app.period;
  const r = periodReport(app.data, kind, offset);
  const s = withDefaults(app.data.settings);
  const office = officeWork(app.data, r.days);
  const workdays = r.days.filter(d => d <= r.today && s.workdays.includes(new Date(`${d}T12:00:00Z`).getUTCDay())).length || 1;
  const goalPerDay = s.paceGreen * 8;
  const goal = goalPerDay * (kind === 'day' ? 1 : workdays);
  const maxPts = Math.max(goal * 1.2, ...r.rows.map(x => x.points), 1);

  el.innerHTML = `<div class="page">
    <div class="row spread">
      <div class="row">
        <div class="seg" role="tablist">
          ${['day', 'week', 'month'].map(k => `<button data-kind="${k}" class="${kind === k ? 'on' : ''}">${{ day: 'Day', week: 'Week', month: 'Month' }[k]}</button>`).join('')}
        </div>
        <button class="btn ghost small" id="prev" title="Earlier">◀</button>
        <h1 style="font-size:22px">${esc(periodLabel(r))}</h1>
        <button class="btn ghost small" id="next" ${offset >= 0 ? 'disabled' : ''} title="Later">▶</button>
        ${offset < 0 ? '<button class="btn ghost small" id="now">Back to now</button>' : ''}
      </div>
      <div class="row noprint">
        <button class="btn ghost small" id="pdf">Save PDF</button>
        <button class="btn ghost small" id="png">Save picture</button>
      </div>
    </div>

    ${healthCallouts(r)}

    <div class="tiles">
      <div class="tile"><span>Packages shipped</span><b class="num">${fmt(r.team.packages)}</b><small>${fmt(r.team.units)} items</small></div>
      <div class="tile"><span>Work points</span><b class="num">${fmt(r.team.points, 0)}</b><small>Sized to the orders</small></div>
      <div class="tile"><span>Same-day shipping</span><b>${pct(r.team.sameDay.rate)}</b>${chip(r.team.sameDayLight)}<small>${r.team.sameDay.shipped} of ${r.team.sameDay.eligible} paid before ${timeLabel(s.cutoff)}${r.team.sameDay.pending ? ` · ${r.team.sameDay.pending} still to go` : ''}</small></div>
      <div class="tile"><span>Avg time to ship</span><b>${hrs(r.team.timeToShip.avg)}</b>${chip(r.team.timeToShipLight)}<small>Paid → label, business hours</small></div>
      <div class="tile"><span>Mistakes</span><b class="num">${r.team.mistakes}</b><small>${r.team.packages ? `${fmt(r.team.mistakes / r.team.packages * 100, 2)} per 100 packages` : '—'}</small></div>
    </div>

    <div class="tablewrap">
      <table class="lb">
        <thead><tr>
          <th></th><th>Name</th><th>Status</th>
          <th title="${esc(HELP.points)}">Work points</th>
          <th class="n" title="${esc(HELP.packages)}">Packages</th>
          <th class="n" title="${esc(HELP.items)}">Items</th>
          <th class="n" title="${esc(HELP.picked)}">Picked</th>
          <th class="n" title="${esc(HELP.pace)}">Pace</th>
          ${kind !== 'day' ? `<th class="n" title="${esc(HELP.onTarget)}">On target</th>` : ''}
          <th class="n" title="${esc(HELP.hours)}">Hours</th>
          <th class="n" title="${esc(HELP.started)}">Started</th>
          <th class="n" title="${esc(HELP.late)}">Late</th>
          <th class="n" title="${esc(HELP.breaks)}">Breaks</th>
          <th class="n" title="${esc(HELP.mistakes)}">Mistakes</th>
          <th class="n" title="${esc(HELP.office)}">Refunds / phone</th>
        </tr></thead>
        <tbody>
          ${r.rows.map((x, i) => {
            const o = office.byPerson.get(x.person.id);
            return `<tr data-id="${esc(x.person.id)}">
              <td class="rank">${i + 1}</td>
              <td class="name">${esc(x.person.name)}</td>
              <td>${chip(x.overall)}</td>
              <td><div class="ptsbar" data-tip="${esc(`${x.person.name}: ${fmt(x.points, 1)} points (${fmt(x.packPoints, 1)} packing + ${fmt(x.pickPoints, 1)} picking)`)}">
                <span class="track"><span class="fill" style="width:${(x.points / maxPts) * 100}%"></span><span class="goal" style="left:${(goal / maxPts) * 100}%"></span></span>
                <b>${fmt(x.points, 0)}</b></div></td>
              <td class="n">${fmt(x.packages)}</td>
              <td class="n">${fmt(x.units)}</td>
              <td class="n">${fmt(x.picked)}</td>
              <td class="n" ${x.setAsideDays?.length ? `data-tip="${esc(`${fmt(x.pace, 1)} with every day. ${fmt(x.paceJudged, 1)} with the slowest day (${x.setAsideDays.map(shortDate).join(', ')}) set aside: that's what the color uses.`)}"` : ''}>${dot(x.paceLight)}${fmt(x.paceJudged ?? x.pace, 1)}${x.setAsideDays?.length ? '†' : ''}</td>
              ${kind !== 'day' ? `<td class="n">${x.judgedDays ? `${x.greenDays}/${x.judgedDays}` : '—'}</td>` : ''}
              <td class="n">${x.hours ? fmt(x.hours, 1) : '—'}</td>
              <td class="n">${clockFromMinutes(x.avgFirstMinutes)}</td>
              <td class="n">${x.person.startTime ? `${dot(x.onTimeLight)}${x.lateDays}` : '<span class="muted" title="Set a start time in Settings">—</span>'}</td>
              <td class="n">${x.breaks}${x.batchDays ? ' <span class="muted" title="Labels printed in batches on some days, so gaps mean less">*</span>' : ''}</td>
              <td class="n">${dot(x.mistakesLight)}${x.mistakes}</td>
              <td class="n">${o ? `${o.refunds} / ${o.phoneOrders}` : '—'}</td>
            </tr>`;
          }).join('') || `<tr><td colspan="15" class="muted" style="padding:20px">${app.data.people.length ? 'Nobody shipped anything in this period yet.' : 'Nobody is on the team list yet (see above).'}</td></tr>`}
        </tbody>
      </table>
    </div>
    <p class="small muted">Dashed line = the green goal for this period (${fmt(goalPerDay)} points a day: ${s.paceGreen} an hour × 8 hours). Pace dot: ${chip('green')} ${s.paceGreen}+ an hour · ${chip('yellow')} ${s.paceYellow}+ · ${chip('red')} below. Hover a column name to see how it's counted.
      ${r.unlinked && app.data.people.length ? `<br><b>${r.unlinked} packages</b> were printed by ShipStation logins that aren't on the team list. <a href="#" id="addLogins">Add them to the team</a> or ignore them in <a href="#/settings">Settings</a>.` : ''}
      ${office.unattributedRefunds ? `<br>${office.unattributedRefunds} refunds in this period don't name a staff member in Shopify.` : ''}</p>
  </div>`;

  el.querySelectorAll('[data-kind]').forEach(b => b.onclick = () => { app.period = { kind: b.dataset.kind, offset: 0 }; renderDashboard(el); });
  el.querySelector('#prev').onclick = () => { app.period.offset--; renderDashboard(el); };
  el.querySelector('#next').onclick = () => { app.period.offset = Math.min(0, app.period.offset + 1); renderDashboard(el); };
  el.querySelector('#now')?.addEventListener('click', () => { app.period.offset = 0; renderDashboard(el); });
  el.querySelector('#pdf').onclick = () => window.sz.saveReport('pdf');
  el.querySelector('#png').onclick = () => window.sz.saveReport('png');
  el.querySelectorAll('tbody tr[data-id]').forEach(tr => tr.onclick = () => openPerson(tr.dataset.id, r));
  wireCallouts(el);
}

/**
 * Problems with the setup itself, shown above the numbers with a one-click fix:
 * nobody on the team, ShipStation not naming who printed labels, or targets
 * that are still the starting guesses.
 */
function healthCallouts(r) {
  const out = [];
  const diag = app.state.meta?.diag;
  const active = app.data.people.filter(p => p.active !== false);
  if (diag && diag.labels > 0 && diag.withLogin === 0) {
    out.push(`<div class="callout bad"><h3>ShipStation isn't saying who printed the labels</h3>
      <p>${fmt(diag.labels)} labels were read, but none of them name a ShipStation login, so nobody can be credited. Copy the support report and send it to Erasto.</p>
      <div class="row"><button class="btn" id="copyReport">Copy the support report</button></div></div>`);
  } else if (!active.length && app.data.shipments.length) {
    out.push(`<div class="callout warn"><h3>Nobody is on the team list yet</h3>
      <p>${fmt(diag?.logins || 0)} ShipStation logins printed labels. Add them and every person's numbers show up here.</p>
      <div class="row"><button class="btn" id="addAll">Add everyone who printed labels</button><a href="#/settings">or set up the team by hand</a></div></div>`);
  }
  const s = withDefaults(app.data.settings);
  if (active.length && !s.targetsFromData) {
    const t = suggestTargets(app.data);
    if (t && Math.abs(t.paceGreen - s.paceGreen) >= 1) {
      out.push(`<div class="callout info"><h3>Set the pace targets from your team's real numbers</h3>
        <p>The targets are still the starting guess (green at ${fmt(s.paceGreen, 1)} points an hour). Over the last 4 weeks your team's typical pace was about <b>${fmt(t.paceGreen, 1)}</b>. Suggested: green at ${fmt(t.paceGreen, 1)}+, yellow at ${fmt(t.paceYellow, 1)}+.</p>
        <div class="row"><button class="btn" id="useTargets" data-g="${t.paceGreen}" data-y="${t.paceYellow}">Use these targets</button><a href="#/settings">or set them in Settings</a></div></div>`);
    }
  }
  return out.join('');
}

/** The one-click fixes in the callouts. */
function wireCallouts(el) {
  const add = async ev => {
    ev?.preventDefault();
    const n = await window.sz.addPeopleFromLogins();
    await reload(); route();
    toast(`${n} people on the team. Add their emails in Settings so they get their reports.`);
  };
  el.querySelector('#addAll')?.addEventListener('click', add);
  el.querySelector('#addLogins')?.addEventListener('click', add);
  el.querySelector('#copyReport')?.addEventListener('click', async () => {
    await navigator.clipboard.writeText(await window.sz.supportReport());
    toast('Copied. Paste it into a text or email to Erasto.');
  });
  el.querySelector('#useTargets')?.addEventListener('click', async ev => {
    await window.sz.saveSettings({ paceGreen: Number(ev.target.dataset.g), paceYellow: Number(ev.target.dataset.y), targetsFromData: true });
    await reload(); route();
    toast('Targets set from the last 4 weeks.');
  });
}

/** The side drawer with one person's record for the selected period. */
function openPerson(personId, r) {
  const s = withDefaults(app.data.settings);
  const x = r.rows.find(row => row.person.id === personId);
  if (!x) return;
  // A single day shows the two weeks leading up to it; a week or month shows its own days.
  const trendDays = r.kind === 'day'
    ? Array.from({ length: 14 }, (_, i) => addDays(r.from, i - 13))
    : r.days.filter(d => d <= r.today);
  const trend = dailyTrend(app.data, personId, trendDays);
  const days = Object.keys(x.days).sort().reverse();
  const mistakes = x.mistakeList;

  const back = document.createElement('div');
  back.className = 'drawer-back';
  const d = document.createElement('aside');
  d.className = 'drawer';
  d.innerHTML = `<div class="page">
    <div class="row spread">
      <div class="row"><h1>${esc(x.person.name)}</h1>${chip(x.overall)}</div>
      <div class="row"><button class="btn ghost small" id="preview" title="What ${esc(x.person.name)} gets by email">Preview their email</button><button class="btn ghost" id="close">Close ✕</button></div>
    </div>
    <p class="muted">${esc(periodLabel(r))}${x.person.startTime ? ` · starts ${timeLabel(x.person.startTime)}` : ' · no start time set'}${x.person.email ? ` · reports go to ${esc(x.person.email)}` : ' · no email yet'}</p>
    ${x.setAsideDays?.length ? `<p class="note">Fair to an off day: the color uses pace ${fmt(x.paceJudged, 1)}, with the slowest day (${x.setAsideDays.map(shortDate).join(', ')}) set aside. With every day it's ${fmt(x.pace, 1)}.</p>` : ''}
    <div class="grid2">
      <div class="panel" style="justify-items:center">${paceGauge(x.paceJudged ?? x.pace, s.paceGreen, s.paceYellow)}
        <p class="small muted">${chip(x.paceLight, x.paceLight ? `Pace ${({ green: 'on target', yellow: 'a bit slow', red: 'behind' })[x.paceLight]}` : 'No pace yet')}</p></div>
      <div class="tiles" style="grid-template-columns:1fr 1fr">
        <div class="tile"><span>Work points</span><b>${fmt(x.points, 0)}</b><small>${fmt(x.packPoints, 0)} packing · ${fmt(x.pickPoints, 0)} picking</small></div>
        <div class="tile"><span>Packages / items</span><b>${fmt(x.packages)}</b><small>${fmt(x.units)} items · ${fmt(x.picked)} picked</small></div>
        <div class="tile"><span>Accuracy</span><b>${x.accuracy == null ? '—' : `${(x.accuracy * 100).toFixed(1)}%`}</b>${chip(x.mistakesLight)}<small>${x.mistakes} mistakes</small></div>
        <div class="tile"><span>On time</span><b>${x.person.startTime ? `${x.daysWorked - x.lateDays}/${x.daysWorked}` : '—'}</b>${chip(x.onTimeLight)}<small>avg first label ${clockFromMinutes(x.avgFirstMinutes)}</small></div>
      </div>
    </div>
    <div class="panel"><h3>Points per day</h3>${trendBars(trend, { label: dd => shortDate(dd).replace(/^\w+ /, ''), target: s.paceGreen * 8 })}</div>
    <div class="tablewrap"><table class="days">
      <thead><tr><th>Day</th><th>First label</th><th>Last label</th><th>Packages</th><th>Points</th><th>Hours</th><th>Pace</th><th>Breaks</th><th>Longest gap</th><th title="A day that wasn't normal (receiving, phones, training, sick) can be taken off the clock: its points still count, its pace and start time don't.">Off the clock?</th></tr></thead>
      <tbody>${days.map(day => {
        const dd = x.days[day];
        const rd = dd.read;
        const late = rd && x.person.startTime && (new Date(rd.first).getTime()) && lateBy(rd.first, x.person.startTime, s);
        return `<tr><td>${esc(shortDate(day))}</td>
          <td class="${late ? 'late' : ''}" title="${late ? `${late} min after start + allowance` : ''}">${rd ? clock(rd.first, s.timezone) : '—'}</td>
          <td>${rd ? clock(rd.last, s.timezone) : '—'}</td>
          <td>${dd.packages || 0}</td><td>${fmt(dd.points, 1)}</td>
          <td>${rd ? fmt(rd.hours, 1) : '—'}</td>
          <td>${dd.pace != null ? `${dot(dd.paceLight)}${fmt(dd.pace, 1)}` : '—'}${x.setAsideDays?.includes(day) ? ' <span class="tag" title="Slowest day, set aside for the period\'s color">set aside</span>' : ''}</td>
          <td>${rd ? `${rd.breaks} (${Math.round(rd.breakMinutes)} min)` : '—'}${rd?.batchPrinted ? ' *' : ''}</td>
          <td>${rd ? `${Math.round(rd.longestGapMinutes)} min` : '—'}</td>
          <td>${dd.excused
            ? `<span class="tag ex">${esc(EXCUSE_REASONS[dd.excused] || dd.excused)}</span> <a href="#" data-unexcuse="${esc(day)}">undo</a>`
            : rd ? `<span class="excuse"><select data-excuse="${esc(day)}" aria-label="Take ${esc(shortDate(day))} off the clock"><option value="">Normal day</option>${Object.entries(EXCUSE_REASONS).map(([k, v]) => `<option value="${k}">${esc(v)}</option>`).join('')}</select></span>` : ''}</td></tr>`;
      }).join('') || '<tr><td colspan="10" class="muted">No labels in this period.</td></tr>'}</tbody>
    </table></div>
    ${x.batchDays ? '<p class="small muted">* labels printed in batches that day, so gaps and pace say less.</p>' : ''}
    <div class="panel"><h3>Mistakes in this period</h3>
      ${mistakes.length ? `<ul style="margin:0;padding-left:18px">${mistakes.map(m => `<li>Order ${esc(m.orderNumber || '?')} · ${esc(KINDS[m.kind] || NOT_PACKING[m.kind] || m.kind)} · shipped ${esc(shortDate(m.date))} <span class="muted">(${esc({ refund: 'from a refund', resend: 'from a reship', manual: 'logged by hand' }[m.source] || '')})</span></li>`).join('')}</ul>` : '<p class="muted">None.</p>'}
      <a href="#/returns">Review returns or log a mistake →</a>
    </div>
  </div>`;
  const close = () => { back.remove(); d.remove(); };
  back.onclick = close;
  document.body.append(back, d);
  d.querySelector('#close').onclick = close;
  d.querySelectorAll('a[href^="#/"]').forEach(a => a.addEventListener('click', close));
  // Excuse a day (or undo it): points stay, the clock doesn't count that day.
  const excuse = async (day, reason) => {
    await window.sz.excuseDay(personId, day, reason || null);
    await reload();
    close();
    const again = periodReport(app.data, r.kind, r.offset);
    openPerson(personId, again);
    toast(reason ? `${shortDate(day)} is off the clock for ${x.person.name}. Points still count.` : `${shortDate(day)} counts normally again.`);
  };
  d.querySelectorAll('[data-excuse]').forEach(sel => sel.onchange = () => sel.value && excuse(sel.dataset.excuse, sel.value));
  d.querySelectorAll('[data-unexcuse]').forEach(a => a.onclick = ev => { ev.preventDefault(); excuse(a.dataset.unexcuse, null); });
  d.querySelector('#preview').onclick = async () => {
    const kind = r.kind === 'day' ? 'daily' : r.kind === 'week' ? 'weekly' : 'monthly';
    const msg = await window.sz.previewEmail(personId, kind);
    if (!msg) return toast(`${x.person.name} has no counted work in that period, so no email would go out.`, true);
    showEmailPreview(msg, `${x.person.name}'s ${kind} email`);
  };
}

/** Minutes a first label came after start + allowance (0 or null if on time). */
function lateBy(firstMs, startTime, s) {
  const local = new Date(firstMs).toLocaleTimeString('en-US', { timeZone: s.timezone, hour12: false, hour: '2-digit', minute: '2-digit' });
  const [h, m] = local.split(':').map(Number);
  const [sh, sm] = startTime.split(':').map(Number);
  const over = h * 60 + m - (sh * 60 + sm + s.startGraceMin);
  return over > 0 ? over : 0;
}

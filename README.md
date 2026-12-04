# Sawzilla Scoreboard

A desktop app (Windows and Mac) that keeps the warehouse team accountable.
It reads **ShipStation** and **Shopify** and shows, for every person, how much
they picked and packed, how fast, how accurately and when they started. It
covers **today, this week and this month**. It puts the same numbers on a
**floor board** for the shop TV, and **emails each person their own numbers**
every work day (plus a weekly and monthly recap, and a team summary for Gus).

- **Install:** see [docs/INSTALL.md](docs/INSTALL.md). Download the installer from the
  [Releases page](https://github.com/zenilsolutions/sawzilla-team-scoreboard/releases/latest).
- **Read-only:** the app never changes an order, a label or a setting in ShipStation or Shopify.
- **Private:** everything stays on the computer it's installed on. API keys are
  locked by the operating system (Keychain on Mac, DPAPI on Windows). This repository
  holds code only: no names, keys or store data.

## Screens

| Screen | What it's for |
|---|---|
| **Dashboard** | Day / Week / Month. Team tiles (packages, work points, same-day %, time to ship, mistakes) and every person ranked by work points. Click a person for their day-by-day record: first and last label, breaks, pace, and their mistakes. Save as PDF or picture. |
| **Returns & mistakes** | Every Shopify refund/return and every ShipStation `RESEND` order, traced back to who picked and packed it. Gus decides "packing mistake" (charged to that person) or "not packing". Clear cases are decided automatically. He can also log a mistake by order number. |
| **Floor board ▸** | Full screen, dark, readable from across the shop. A pace dial per person, today's points, and every 20 s this week's ranking. Opens on a TV if one is plugged into the computer. |
| **Shop link** (Settings) | Turns on a link + QR code so any TV, tablet or phone on the shop Wi-Fi can open the live board in a browser. |
| **Email reports** (Settings) | Each person gets only their own numbers: every work day at 5:30 PM (that day + week so far + where they rank), Monday morning (last week, final), first work day of the month (last month). Gus gets the team summary. Sent from Gus's own email account (Gmail app password). Preview any person's email before it goes out. |
| **Settings** | The team (names, emails, ShipStation logins, start times, work days), targets, connections, a data check with a "copy support report" button, and a locked setup file to set up another computer in one step. |

## How the numbers are made

All the math is in [`src/shared/metrics.js`](src/shared/metrics.js) and
[`src/shared/returns.js`](src/shared/returns.js), as plain functions with tests.

1. **Work points.** Each package earns points sized to the order: **1** for the package,
   **+0.5** for each extra *different* part (another trip to the shelf), and **+0.1** for each
   extra unit of a part already counted. A 1-part order = 1 point and a 3-part order = 2 points,
   so packing big orders isn't punished. The weights can be changed in Settings.
2. **Picking vs packing.** The *picker* is the person the order is **assigned to** in
   ShipStation (the per-person order tabs). The *packer* is whoever **printed the label**.
   When they differ, each gets half the points. When they're the same person, that person gets all of it.
3. **Pace** = packing points ÷ working hours. Working hours are read from that person's label
   times: first label to last label, minus breaks longer than the gap limit (20 min), plus 15 min
   for picking the first order. It's an estimate from ShipStation, not a time clock. If labels were
   batch-printed that day, the day is marked `*`.
4. **Started / Late.** The first label of the day vs the person's start time + 45 min allowance
   (both set in Settings). No start time means no late check.
5. **Breaks.** Gaps longer than the gap limit between two of a person's labels. It could be lunch,
   receiving, a phone call or goofing off. It's a prompt to ask, not proof.
6. **Mistakes.** A refund on an order refunded **before** it shipped is nobody's packing mistake.
   A Shopify return reason of **wrong item** is charged automatically, to the picker. Everything else
   waits for a decision. A mistake counts on the day the original order **shipped**, as a rate per
   100 packages. One mistake alone is never worse than yellow.
7. **Colors.** Green / yellow / red for pace, mistakes and on-time. A person's status is the worst
   of the three. Colors always come with an icon and a word.
8. **Fair to an off day.** A bad day doesn't make a bad week:
   - **Excused days.** Gus can take a day off the clock (receiving, phones, training, half day,
     sick) from that person's record. The points still count, the pace and start time don't.
   - **Slowest day set aside.** A week or month is colored by pace with the slowest *off* day set
     aside (one per 5 days worked, only a day that wasn't green itself, only with 3+ days counted).
     The table marks it `†` and shows both numbers.
   - **One late day** in a week, or **one mistake**, is a yellow heads-up, never a red.
   - **Days on target** (week/month): how many days were green, e.g. `4/5`.
   - **Targets come from the team's own pace.** The setup suggests them from the last 4 weeks, and
     the dashboard offers to update them if they're still the starting guess.
9. **Team.** Same-day % (orders paid before the cutoff that shipped that day), average business
   hours from payment to label, and orders waiting.

ShipStation login ids are compared ignoring upper/lower case (different ShipStation endpoints
don't agree on case). Anyone who printed labels is added to the team automatically.

## Where the data comes from

| Source | What | How |
|---|---|---|
| ShipStation v1 API | logins, labels (who printed, when, items), orders (assigned to, paid, status, tags) | API key + secret, read-only. 40 requests/min, handled. |
| Shopify Admin GraphQL | refunds, return reasons, who processed refunds, phone/draft orders | Dev Dashboard app with `read_orders, read_returns`. The client ID + secret are traded for a 24-hour token automatically. |

The first sync reads 62 days. After that it syncs every 10 minutes while the app is open,
re-reading the last 2 days of labels so voids drop off. It keeps 120 days. Files live in:

- Mac: `~/Library/Application Support/Sawzilla Scoreboard/`
- Windows: `%APPDATA%\Sawzilla Scoreboard\`

## Code map

```
src/main/        Electron main process (Node)
  main.js        windows, tray, start with Windows, 10-minute sync, email timer, IPC
  sync.js        ShipStation + Shopify -> local JSON files, adds new people, data check
  mailer.js      sends the email reports (SMTP via nodemailer), never twice
  shipstation.js / shopify.js   API clients (read-only)
  storage.js     data files + OS-encrypted keys
  share.js       shop-floor link (tiny web server, key in the link)
  setupfile.js   passphrase-locked setup file (AES-256-GCM)
  updates.js     Windows: downloads and installs new releases by itself; Mac: banner
  preload.cjs    the only functions the screens can call
src/shared/      the math, shared by the app and the shop link
  metrics.js     scoring and fairness rules     emails.js   the email reports
  schedule.js    when emails go out             ids.js      login id matching
src/renderer/    the screens (plain HTML/JS/CSS, no framework, no build step)
tests/           npm test
scripts/         demo data, app icon
scripts/e2e/     end-to-end test: stand-in ShipStation + mail server, scripted setup
```

## Developing

Needs Node 22+.

```sh
npm install
npm test                                    # the math
npm start                                   # run the app
node scripts/make-demo-data.js /tmp/demo    # made-up data to try it without keys
SCOREBOARD_DATA_DIR=/tmp/demo npm start
```

`SCOREBOARD_DEBUG=1` prints screen errors to the terminal. `SCOREBOARD_SHOTS=dashboard,board`
with `SCOREBOARD_SHOT_DIR=/folder` saves a screenshot of each screen and quits.

`npm run e2e` runs the whole app end to end: the setup wizard against a stand-in ShipStation
(login ids in mixed case, like the real one), the email step and "send now" against a stand-in
mail server, a restart, and an upgrade from a 0.1.0-style data folder. Screenshots of every step
go to `e2e-out/`. GitHub runs the same test on Windows against the installed `.exe` on every push
(`.github/workflows/check.yml`).

## Releasing a new version

1. Bump `version` in `package.json`, commit.
2. Check that the Windows end-to-end test passed for that commit (Actions → Check).
3. `git tag v0.2.1 && git push --tags`
4. GitHub Actions runs the tests, then builds the Windows installer (`.exe`) and Mac disk images
   (`.dmg`, Apple silicon + Intel), and attaches them to a release.
5. Windows apps download it by themselves and install it on the next restart (or overnight while
   in the tray). Macs show a "new version" banner with a download link.

The installers aren't code-signed (that needs a paid Apple developer account and a Windows
certificate). Windows shows "Windows protected your PC": click **More info → Run anyway**. Mac:
see the install guide.

## When something breaks

- **No names on the dashboard.** Version 0.2.0 fixes this by itself (login ids in different
  case). If it still happens: Settings → **Copy a support report** and send it. The "Data check"
  line says how many labels name who printed them.
- **Emails don't arrive.** Settings → Email reports → **Turn on (sends a test first)**. For Gmail
  the password must be an *app password* (Google account → Security → 2-Step Verification → App
  passwords). Check the "Recently sent" list under the form. The app must be running at send time:
  on Windows it keeps running in the tray and starts with Windows.

- **"Sync problem" in the top bar.** The message says why. *401* = wrong ShipStation key or it expired
  (ShipStation keys expire after a year): Settings → Change keys.
- **A Shopify banner.** Same idea. Settings shows which Shopify parts are being read.
- **Someone's packages show up as "not on the team".** Settings → the login list → Add as a person,
  or add the login to an existing person.
- **Numbers look wrong for one order.** Returns & mistakes → Log a mistake → type the order number to
  see who picked and packed it and when.

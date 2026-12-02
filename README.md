# Sawzilla Scoreboard

A desktop app (Windows and Mac) that keeps the warehouse team accountable.
It reads **ShipStation** and **Shopify** and shows, for every person, how much
they picked and packed, how fast, how accurately and when they started. It
covers **today, this week and this month**. It puts the same numbers on a
**floor board** for the shop TV.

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
| **Settings** | The team (names, ShipStation logins, start times, work days), targets, connections, and a locked setup file to set up another computer in one step. |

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
8. **Team.** Same-day % (orders paid before the cutoff that shipped that day), average business
   hours from payment to label, and orders waiting.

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
  main.js        windows, 10-minute sync timer, IPC handlers
  sync.js        ShipStation + Shopify -> local JSON files
  shipstation.js / shopify.js   API clients (read-only)
  storage.js     data files + OS-encrypted keys
  share.js       shop-floor link (tiny web server, key in the link)
  setupfile.js   passphrase-locked setup file (AES-256-GCM)
  updates.js     checks GitHub for a newer release
  preload.cjs    the only functions the screens can call
src/shared/      the math, shared by the app and the shop link
src/renderer/    the screens (plain HTML/JS/CSS, no framework, no build step)
tests/           npm test
scripts/         demo data, app icon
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

## Releasing a new version

1. Bump `version` in `package.json`, commit.
2. `git tag v0.1.1 && git push --tags`
3. GitHub Actions runs the tests, then builds the Windows installer (`.exe`) and Mac disk images
   (`.dmg`, Apple silicon + Intel), and attaches them to a release.
4. Installed apps show a "new version" banner with a download link.

The installers aren't code-signed (that needs a paid Apple developer account and a Windows
certificate). Windows shows "Windows protected your PC": click **More info → Run anyway**. Mac:
see the install guide.

## When something breaks

- **"Sync problem" in the top bar.** The message says why. *401* = wrong ShipStation key or it expired
  (ShipStation keys expire after a year): Settings → Change keys.
- **A Shopify banner.** Same idea. Settings shows which Shopify parts are being read.
- **Someone's packages show up as "not on the team".** Settings → the login list → Add as a person,
  or add the login to an existing person.
- **Numbers look wrong for one order.** Returns & mistakes → Log a mistake → type the order number to
  see who picked and packed it and when.

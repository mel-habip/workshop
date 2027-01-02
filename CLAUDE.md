# Mel's Workshop

A self-hosted personal app with one user (Mel). It runs 24/7 on a weak, dedicated laptop at home
(Fedora Linux, terminal only, since Dec 2026; the Windows installer is kept), is reached from an Android phone over Tailscale, and is installed on the phone as a PWA.

## What it does

1. **Food tracker** (built): log meals by typing, photo or barcode. Claude Haiku estimates calories,
   protein, carbs, fat, fibre, sugar and a 1-10 healthiness score; generic foods take their numbers from the USDA list
   shipped with the app. Barcodes use the free Open Food
   Facts API (no AI cost).
2. **Gym tracker** (built): log every workout as sets of weight x reps (or minutes/distance for cardio).
3. **Habit tracker**: wanted, but explicitly out of scope until Mel decides what it should be.
4. **Paper trading bot** (first piece built): a simulated stock account run by a Haiku "worker" on a schedule, with its own
   $40/month budget and a Trade tab showing everything it does. See "Paper trading bot" at the end of this file.

## Constraints Mel set (do not trade these away)

- **AI cost under $10 per year.** The API is called only when Mel taps something (food analysis, a message
  to Pip, Pip's weekly recap, gym "Say sets", Coach review, routine builder), always through `askModel` in
  `server/ai.js`, on Haiku at low effort. The one
  exception (Mel, 2026-12-30): food analysis runs at medium effort, then may make one more low-effort call to pick database entries. Never
  add AI calls to page loads or background jobs. Re-logging a past food must not call the AI.
  The paper trading bot is the one exception Mel asked for (2026-12-30): it has a separate $40/month budget and ledger and never
  touches this one. The $10/year limit covers food, gym and Pip only.
- **No technical chores for Mel.** One installer script (`install.sh` on Fedora, `install.bat` on Windows) does everything on the laptop.
  Anything new that needs setup goes into that script, not into a list of commands.
- **Weak laptop.** No build step, no Docker, no heavy frameworks, no native modules that need compiling.
- **Single user, no login.** Access control is the network: the server listens on 127.0.0.1 and
  Tailscale Serve is the only way in. Do not bind to 0.0.0.0 or expose it publicly.
- Keep the repo clean and keep these notes current. Work on a branch; commit in sensible units.
- Mel wants Fable to act as project manager and delegate the building to Sonnet/Opus/Haiku subagents.

## Stack

- Node.js 24+, ES modules, **no framework**. `node:http` for the server, `node:sqlite` for storage.
- Only two npm dependencies: `@anthropic-ai/sdk` and `zod` (structured output schema).
- Frontend: plain HTML/CSS/JS modules served from `public/`. No bundler, no TypeScript.
- Data: one SQLite file at `data/workshop.db` (gitignored). Back up = copy that file.
- Secrets: `.env` (gitignored), loaded with `process.loadEnvFile`. See `.env.example`.

## Layout

```
server/index.js      HTTP server: static files + JSON API router (the contract below)
server/food.js       Food API handlers (entries, analysis, food memory, favourites, barcode, history);
                     index.js calls registerFoodRoutes(route, helpers)
server/fasting.js    Fast timer API, and fastSpans(): stretches without food, from timed fasts and marked days
server/gym.js        Gym API handlers (exercises, workouts, sets, routines, PRs, overview, body weight);
                     index.js calls registerGymRoutes(route, helpers), which also registers gym-ai.js
server/gym-ai.js     Gym AI (on tap only): parse spoken/typed sets, Coach review (8-week digest), routine drafts
server/usda.js       The food database step: search of server/usda-foods.tsv.gz and the sums (see "Food database")
server/food-search.js  The search box in "Add manually": typos, half-typed words, other names (no AI)
server/progression.js  Progression rules (no AI, pure functions; the rules are documented at the top of the file)
server/db.js         Schema + in-place migrations, seeding, settings helpers. Exports `db`, `getSettings`, `saveSettings`
server/ai.js         analyzeFood({text, image, answers, usuals}) -> { items, questions }, pickReferences(list); records token cost in ai_usage; enforces the monthly budget
server/update.js     The "Update now" button: leaves a request file for systemd, reads the updater's status (see "Update button")
server/admin.js      Settings-tab backend: usage analytics, data overview, daily backups, exports, clean-up, about
server/assistant.js  Pip, the chat assistant: persona (top of file), data digest, pattern detection, tools (read + log),
                     undo, memory notes, weekly recap; registerAssistantRoutes(route, helpers)
public/js/assistant.js, public/css/assistant.css   The Pip tab (#chat)
public/css/settings.css  Settings screen styles (collapsible sections, stats, month bars)
server/exercises.js  Seed exercise library
server/notify.js     Phone notifications: reminder rules (top of file), scheduler, preferences, subscriptions, badge pushes
server/push.js       Web Push without a library: encryption (RFC 8291) and the VAPID header
public/js/notify.js  Notification permission, subscription, the Notifications section in Settings
server/fun.js        Gamification: badges, levels/XP, weekly rhythm, celebration "moments"; registerFunRoutes(route, helpers)
public/js/fun/       Gamification client (see "Fun / gamification"); public/css/fun.css its styles
public/index.html    App shell: #view container + bottom tab bar
public/css/app.css   Design tokens and shared components (see "Frontend conventions")
public/css/food.css, gym.css   Feature-specific styles only
public/js/core.js    Shared helpers (api, esc, toast, sheets, dates, settings cache)
public/js/main.js    Hash router
public/js/food.js, gym.js, settings.js   One module per screen group
public/js/food/amount.js   Reads, scales and compares food amounts (pure functions, imported by the server too)
public/js/food/check.js    "Do the numbers add up?" warnings (pure function, no AI) for the review sheet and food form
public/js/food/manual.js   "Add manually": search Mel's foods and the USDA list, pick a portion, or type the numbers
public/js/food/health.js   The health score rubric (pure, imported by the server too; see "Health score"); health-sheet.js shows it on tap
public/js/food/pending.js  The estimate waiting to be logged, kept on the phone
public/js/gym/plates.js    Plate calculator maths in the gym unit (pure functions); plate-sheet.js is its sheet
public/js/gym/superset.js  Superset grouping, moving and rest rules (pure functions, imported by the server too)
public/js/food/      Food parts: common.js (formatters, item normalising, the food form), review.js (AI review sheet:
                     fixes, "your usual" tags, clarifying questions), favorites.js (favourites, Quick log manage sheet),
                     fasting.js (fast timer card, Fasting sheet, stages and their copy)
public/js/gym/       Gym screens: home.js, workout.js, exercises.js (library + one exercise), routines.js,
                     rest.js (rest timer bar), charts.js (inline SVG), common.js (formatting, time, picker),
                     voice.js ("Say sets" + past-workout logging with the review sheet), coach.js (Coach sheet).
                     gym.js only re-exports their render functions for main.js.
public/js/dictate.js Shared Web Speech dictation helper (wireMic, startDictation). food.js still has its own copy.
public/manifest.webmanifest, sw.js, icons/   PWA install support. Logo: "Curls" (Mel's pick, 2026-12-23), source `icons/curls.svg`; the PNGs are
                     browser renders of it (192 and 512 with 22% rounded corners, maskable full-bleed). Chrome only notices a
                     changed icon when its file name changes, so a new logo needs new file names.
scripts/             Installer helpers, demo data, checks, health-check.mjs (run by the updater) and build-food-db.mjs (refreshes the USDA list)
install.sh, update.sh   Fedora installer / updater (shared functions in scripts/fedora-common.sh)
install.bat, update.bat Windows installer / updater (scripts/*.ps1)
```

## Status and known gaps (update this as things change)

- 2026-12-17: first build. Food, gym and settings screens tested in a desktop browser at phone
  width against the real server with demo data.
- **Never exercised yet:** a successful AI food analysis (no API key on the dev PC), live barcode
  scanning with the phone camera, `install.bat` / `update.bat` on a real machine, PWA install on
  Android. Expect first-run fixes in those areas.
- 2026-12-17: gym expanded: routines (start from one, ghost sets prefilled from last time, one tap to
  log), rest timer bar, workout clock with editable start/duration, PRs (computed on read), warm-up
  sets, finish summary with comparison, home overview (week vs goal, streak, 12-week grid, weekly
  volume, last workout, next routine, recent PRs, sets per muscle), exercise library (edit, note,
  per-exercise rest, archive), body weight log, reorder/remove exercises in a workout. Tested in the
  in-app browser at 360 px against a scratch server with demo data, and the schema migration was run
  against a database created by the previous schema (no rows lost).
- Reopening a finished workout: within 2 h of finishing it really reopens (clock runs, finishing again
  stamps a new end); older workouts open in an "Editing" mode on the client only, so their recorded times
  are kept. Correct times through the time sheet (tap the date/time line).
- `node scripts/seed-demo.js --reset` fills the local database with a fake month for previews. It
  wipes food, workouts, routines, body weight and AI usage first. Dev PC only; never run it on the laptop.
- Mel's UI feedback: likes the dark, simple theme; wants it dense (little scrolling). Keep paddings
  tight and prefer inline layouts over stacked ones.
- 2026-12-17: gamification added (see "Fun / gamification"). Tested in the in-app browser at 375 px against a
  scratch server: quiet first-run awarding, protein goal, PR, finish + weekly goal, fast, level-up, trophy screen,
  calm mode; migration run against a pre-change database (no rows lost). Vibration and real-phone feel not checked.
- 2026-12-17: food expanded: food memory ("your usuals": Mel's fixes are reused by the AI, scaled to the amount),
  fixing items in the review sheet, clarifying questions with tappable answers, photo + words, favourites (single
  foods or whole meals, one tap, no AI) and a Quick log manage sheet. Food handlers moved to `server/food.js`.
  Tested at 360-375 px in the in-app browser against a scratch server with 25 real Haiku calls (~$0.0004 each);
  migration run against a pre-change database (no rows lost). Dictation and real camera photos not re-tested on a phone.
- 2026-12-17: Pip, the chat assistant (fourth tab). Answers from a computed digest plus read tools, logs food / sets / body
  weight / fasted days with an Undo receipt, keeps memory notes, writes a weekly recap on demand. Tested with ~40 real Haiku calls
  (about $0.023 total) on scratch servers (seeded and empty): the bench-in-pounds sentence, a meal, body weight, a fasted day, undo
  of each (checked in SQL), an ambiguous exercise, a 1000 kg lift, an edit/delete request (refused), memory across a new chat,
  a planted prompt injection (nothing written), the budget-used-up error. Not tried yet: dictation into Pip on the phone, and
  the keyboard handling on a real Android keyboard (uses visualViewport).
- 2026-12-17: gym smart features. Progression hints on each workout card (rules in `server/progression.js`, no AI;
  tap fills the inputs), "Say sets" in a workout and "Log a past workout" on gym home (AI parses into a review sheet;
  unknown exercises are created only when Mel confirms), Coach review (cached in `gym_reviews`, Refresh calls the AI),
  routine builder on the routines screen (drafts open in the routine editor; nothing saved until Save). Rules unit-tested
  (42 checks, scratch script). 21 real Haiku calls on a scratch server, $0.014 total: parse ~$0.0004, coach ~$0.0006,
  routine draft $0.001-0.002 per call. Tested in the in-app browser at 360 px by typing; dictation itself not tried on the phone.
- 2026-12-22: Fedora installer and updater. App lives in `/opt/mels-workshop` (not a home folder: SELinux and permissions),
  runs as the systemd service and system user `mels-workshop`, which can write only to `data/`; logs go to the journal.
  Node comes from Fedora's `nodejs24` package, else from nodejs.org into `/opt/mels-workshop-node`. Sleep targets are masked and
  a logind drop-in ignores the lid. Tested in a Fedora 45 container with real systemd and logind, and the real Tailscale client
  signing in through a local Headscale server. **Not tested:** the real dnf packages, `tailscale serve` with a real HTTPS
  certificate, SELinux enforcing, a real lid.
- 2026-12-23: v0.2.0. Installed on the real laptop (Fedora 45 Server) and opened on the Android phone, in Chrome and from the home screen.
  Food has separate Camera and Gallery buttons (two file inputs, with and without `capture`); Settings has a Laptop section (storage,
  memory, CPU). Tested in headless Chromium at 360 px, including a simulated 1.5 GB disk; the Android picker itself not checked.
  Bump the version in `package.json` with each release, so Settings -> About shows whether an update arrived.
- 2026-12-23: v0.3.0. Home-screen name is "Mel's Workshop" (manifest `short_name`). Phone notifications (see "Notifications").
  Tested with `scripts/test-notify.mjs` and end to end in Chromium with a stand-in push service. **Not tested:** delivery through
  Google's real push service, and how it looks on the phone.
- 2026-12-24: v0.4.0. Gym and body weight units. Checked against a scratch server with a fake model (no API key): settings,
  logging and editing in lb, the unit switch, hints, Say sets parse, routine draft, Pip logging, plate badge, screens at
  360 px. **Not tried:** how the real model handles the changed parse / Pip instructions.
- 2026-12-24: v0.5.0. Longer badge ladders (up to 10 tiers, 70 badges), lifetime calories (Trends sheet and Trophies), and the fast timer.
  Checked with `scripts/test-fasting.mjs` and in headless Chromium at 360 px, on demo data and on a database from v0.4.0.
  **Not tried:** a real phone. There is no notification when a fast reaches its target.
- 2026-12-25: v0.6.0. Barbell plate calculator (weights icon on barbell lifts in a workout, and in every strength exercise's menu; bar and
  available plates are remembered on the phone per unit). Food amounts drive the nutrition (- / + and weight on every food in the review sheet, same in the edit form; see
  "Food amounts"), the AI splits a plate into its parts with a weight each, and supersets (see "Supersets"). Checked with
  `scripts/test-amounts.mjs` and in headless Chromium at 360 px on a database from v0.5.0, with a stand-in for the AI.
  **Not tried:** how the real model follows the new plate / weight instructions (no API key on the dev machine), a real phone.
- 2026-12-25, also v0.6.0: fast-target and rest-timer notifications, Undo on the toast after "log again" / a favourite
  (`toast(message, { undo })`), photo backups, and the "Update now" button. Checked with `scripts/test-notify.mjs`, `scripts/test-admin.mjs`,
  headless Chromium at 360 px, and `update.sh` run against a scratch git repo with stand-ins for npm, systemctl and curl (new version, broken
  version, no internet, npm failure). **Not tried:** the updater under real systemd and SELinux, notifications on a real phone (how late a rest
  alert arrives when the phone sleeps). Mel accepted that anyone on the Tailscale network can start an update without the Fedora password.
- 2026-12-25: v0.6.0 is on the real laptop: the installer went through, "Update now" answers that it has the newest version, and a real plate photo was split
  into its parts. Not seen yet: the button installing an actual new version.
- 2026-12-25: v0.6.1. "Add a food" in the review sheet for something the AI missed, and little pictures for the macros instead of
  P / C / F and dots (`macroIcon` in `public/js/food/common.js`: drumstick, bread, avocado, in the bar colours). Also more surprises: what they are is written only at the top of the files in `public/js/fun/`, because Mel
  does not want to know. Never describe them in these notes, a pull request, a release summary or chat. Checked in headless Chromium at 360 px with a stand-in for the AI.
- 2026-12-25: v0.6.1 is on the real laptop: "Update now" installed its first new version. v0.6.2 adds two more surprises (same rule: not described here).
  Checked in headless Chromium at 360 px. **Not tried:** a real phone.
- 2026-12-30: v0.7.0. Badge sheets say "How you got it" (what it asked, the day, what did it), and an XP history screen (`#xp`, from the
  level card on Trophies). Every badge value and the XP total were unchanged on demo data. Checked with `scripts/test-fun.mjs` and in
  headless Chromium at 360 px. **Not tried:** a real phone.
- 2026-12-30: v0.8.0. More accurate food analysis: medium effort, the USDA food database, and a "Check this" warning when numbers do not add
  up. Checked with `scripts/test-food-db.mjs` and in headless Chromium at 360 px against a fake model API (no API key). **Not tried:** the real
  model, so how good its search words and picks are, what an analysis now costs, and how long it takes.
- 2026-12-30: v0.9.0. Pip's food logging uses saved numbers and the USDA list; "Add manually" searches both and offers portion sizes.
  Checked with `scripts/test-food-db.mjs` and in headless Chromium at 360 px against a fake model API. **Not tried:** how the real model fills
  Pip's `grams` / `lookup` / `stated`, a real phone.
- 2026-12-30: v0.10.0. Audit fixes (update check, plateau resets, today's weight carried to later sets, stuck buttons, barcode without
  energy, unlogged estimates kept) and the health score rubric. Checked with the test scripts, `health-check.mjs` against good and broken
  copies, and headless Chromium at 360 px against a fake model API. **Not tried:** the check under real systemd, how closely the real model
  follows the rubric, a real phone. The update to v0.10.0 is still run by the older updater; the new check guards the ones after it.
- 2026-12-30: paper trading bot, first piece (see the last section and `docs/trading-design.md`). Tested on the dev PC against a scratch
  data folder with made-up prices (`TRADING_FAKE_QUOTES=1`, dev only; `TRADING_FAKE_NOW` pretends a time, `TRADING_TEST_HINT` adds a test
  note to the prompt): 37 unit checks (`node scripts/test-trading.mjs`), 3 real Haiku checks ($0.003 each with no search, $0.015 with one
  search; a paper order, a note, sandbox code and a refused page all recorded), the budget stop, write-only keys, and every Trade screen
  in Chromium at 360-375 px (`scripts/mock-trading-api.mjs` serves the UI with fake data for this). The app ledger stayed at 0 calls.
  **Never exercised:** real Finnhub / Twelve Data keys (no accounts yet), the automatic 15-minute loop over a real session, anything on
  the laptop, the 600 file mode of `secrets.json` on Linux. Known gaps: no weekly professor review, no backtester, no sentiment source,
  stock splits and dividends are not handled (a split would look like a huge loss), Haiku sometimes glues `finish_check` fields together
  (repaired in code).
- 2026-12-30: paper trading bot, second piece, after Mel's answers: two pots (USD and CAD, no fees), the TSX calendar, crowd signals,
  the professor's review from a Claude session, and the Trade tab for all of it. `node scripts/test-trading.mjs` (59 checks, whole checks
  run with a stand-in for the AI) and `node scripts/test-signals.mjs` (13). One real Haiku check on a scratch server with made-up prices:
  bought in both pots, used Hacker News, $0.004; a playbook dropped in the inbox became version 2 with a review row; screens in Chromium
  at 375 px. Wikipedia, SEC and Hacker News were called for real; **FINRA and Bluesky only against stand-ins** (they need accounts).
  **Never exercised:** real Finnhub / Twelve Data keys, so whether either answers for `.TO` symbols; `ssh apollo-reader playbook` on the
  laptop (Mel has to re-run `apollo-setup.ps1` first); a real professor review; anything on the laptop. Known gaps: the `cad` pot has no
  price source, no backtester, splits and dividends, TSX holidays after 2027 are by rule (TMX has not published them).
- 2026-12-31: Mel's real keys tried on a test copy on the dev PC (then deleted). Finnhub free: US quotes, US insider trades and US analyst
  ratings answer; every `.TO` request (quotes, ratings, insiders) and price targets are refused with 403. Twelve Data free: US history yes,
  Toronto no. FINRA short volume and Bluesky search work with real credentials. Added the `analyst_ratings` tool (Finnhub, US only), because
  Mel follows analyst ratings and Yahoo's terms rule Yahoo out. So the `cad` pot still has no price source: Mel has an Interactive Brokers
  account, which is the likely route (needs its gateway program and a TSX data subscription; not built, not tested).
- 2026-12-31: My holdings with CSV import, and end-of-day trading for the `cad` pot. `node scripts/test-trading.mjs` 92 checks. Three fake
  evenings on a scratch server: orders placed during a session filled at the next day's open. CSV reader tried on made-up Wealthsimple-
  and IBKR-style files only. **Never exercised:** a real broker export, the bar publishing time, how Haiku handles pending orders and holdings.
- 2026-12-31: Interactive Brokers price source and the `delayed` mode. `node scripts/test-ibkr.mjs` 28 checks against a stand-in gateway
  written from IBKR's published message formats (protobuf, gateway 10.50.1+), so they prove little. `ibkr-setup.sh` ran in a Fedora 45
  userland under WSL with stand-ins for dnf and systemctl, up to the gateway's login form. **Never exercised:** a real login, any real
  IBKR price, whether delayed Toronto prices arrive without a subscription, whether the paper login skips two-factor approval, the weekly
  restart, SELinux enforcing, memory use on the laptop (about 350 MB at the login form).
- Ideas not built: habit tracker (Mel has to decide what it tracks), backups that leave the laptop.

## Notifications

Mel asked for them (2026-12-23) to keep the weekly streak going and get every meal and workout recorded. Mel fasts often, does
not train every day and keeps the phone on mute, so: at most one meal and one gym reminder a day, nothing on fasted days, gym only after 3+ days with
the weekly goal open, and an unused app goes quiet (3, 7, 14, 28... days). No AI calls, no shaming, no daily streaks. The exact
rules are at the top of `server/notify.js`; `due()` is pure and covered by `node scripts/test-notify.mjs`.

- Web Push through the browser's push service (needs internet on the laptop and the phone, not Tailscale; opening the app does need
  Tailscale). The content is encrypted; Google sees only that a message was sent.
- Two alerts that are not reminders (sent while the app is in use too): a running fast reaching its target (`fastDue`, once per fast and target,
  up to 2 h late, not when food was logged since) and the end of a gym rest. The phone plans the rest alert with `PUT /api/notify/rest` on start and
  +15 s, and cancels it on Skip; the server keeps it in memory. `sw.js` does not show it while the app is on screen.
- Tables: `push_subscriptions`, `notify_state` (`vapid` = server key pair, `prefs`, `tz`, `last_open` ms, `enabled` date, `sent`).
  Changing the `vapid` key invalidates every subscription.
- `GET /api/notify` -> `{ public_key, prefs: { badges, meals, gym, away, fast, rest, meals_time, gym_time }, devices }`; `PUT /api/notify/prefs` any subset
  (times `HH:MM`, 22:00 at the latest); `POST /api/notify/subscribe` `{ subscription, tz }`; `POST /api/notify/unsubscribe` `{ endpoint }`;
  `POST /api/notify/seen` `{ tz }` (every time the app comes to the front); `POST /api/notify/test`;
  `PUT /api/notify/rest` `{ seconds, label?, workout_id? }` (`seconds: null` cancels) -> `{ planned }`.
- `sw.js` shows them. The "I'm fasting" button marks the day without opening the app.

## Dates and units

- Dates are local calendar days as `YYYY-MM-DD` strings, always computed **on the phone** and sent to
  the server. The server never derives "today", except for reminders (`server/notify.js`), which use the phone's stored time zone.
- Weight units (Mel, 2026-12-24): gym weights (`weight_unit`, default `lb`) and body weight (`body_unit`, default
  `kg`) are set separately in Settings -> Gym. **The database and every API field stay in kg**; pounds exist only where a
  number is typed, spoken or shown (screens, Pip, gym AI prompts, hints, badges), converted with `public/js/units.js`
  (imported by the server too). Never store or send pounds. CSV exports are kg. Food is grams, distance is km
  (`distance_unit` is a constant).
- Food macros are grams; calories are kcal.
- Timestamps (`started_at`, `finished_at`, `created_at`) are stored and returned in UTC as SQLite's
  `YYYY-MM-DD HH:MM:SS` (what `datetime('now')` writes, no zone letter). Clients parse them as UTC
  (`parseTs` in `public/js/gym/common.js`) and show local time. Clients send new values as ISO 8601 with
  a zone (`Date.toISOString()`); the server normalises them. A workout's `date` stays the local day the
  phone chose; when the start time is edited the phone sends the matching `date` too.
- Weeks start on Monday (gym overview, streaks).

## API contract

All JSON. Errors are `{ "error": "human readable message" }` with a 4xx/5xx status. The message is
shown to Mel as-is in a toast, so write it for a person.

### Settings and usage
- `GET /api/settings` -> `{ goal_calories, goal_protein, goal_carbs, goal_fat, weekly_goal, rest_seconds, weight_unit, body_unit, distance_unit }`
  (`weight_unit` / `body_unit`: `kg` or `lb`, see Dates and units; `weekly_goal`: gym workouts per week, default 4, whole number 1-14; `rest_seconds`: default rest timer, default 90, 10-900)
- `PUT /api/settings` body: any subset of those keys -> the full settings object
- `GET /api/status` -> `{ ai_ready: bool, model, usage: { year, calls, cost_usd } }` (usage for the current calendar year, UTC)
- Settings also holds `ai_budget_month` (USD, default 0.80, 0-1000). `analyzeFood` (checked first, before the API-key check)
  refuses with 429 "This month's AI budget is used up. Raise it in Settings or log manually." once the current UTC calendar
  month's `ai_usage` cost has reached the budget. Never remove this guard; it is what keeps the year under $10.

### Admin (Settings tab, `server/admin.js`)
- `GET /api/admin/overview` -> `{ usage: { month: {key, calls, cost_usd, budget_usd}, months: [12 x {month, calls, cost_usd}], year: {year, calls, cost_usd, projected_usd}, avg_cost_usd, total_calls }, data: { counts, first_entry, db_bytes, photos_bytes, photo_files }, backups: { count, daily_count, last_at, last_name, keep, total_bytes }, about: { version, node, uptime_s, started_at, model, ai_key_set } }`. Projected = year-to-date cost / day of year x days in year. No key material is ever returned.
- `GET /api/admin/system` -> `{ disk: { free_bytes, used_bytes, total_bytes, low_bytes, low } | null, memory: { free_bytes, total_bytes }, cpu: { percent, cores } }`
  for the laptop (disk = the one holding `data/`; `low` below 2 GB free). Takes half a second, because CPU use is sampled. Settings -> Laptop
  polls it every 5 s only while that section is open; the section opens itself with a warning when `low`.
- `PUT /api/admin/backup` -> `{ ok, name }` snapshot now; `GET /api/admin/backups` -> `{ backups: [{ name, bytes, at, kind }] }`.
  Backups are `VACUUM INTO` snapshots in `data/backups/workshop-YYYY-MM-DD.db` (server local date). The server checks at startup and every
  30 min and writes today's if missing; keeps the newest 14 daily files (and 5 `...-preclean.db` safety copies).
  Photos: one copy each in `data/backups/photos/`, a hard link, so it takes no space until the app deletes its own. A deleted photo goes for good once no daily
  backup (or pre-clean copy younger than 14 days) mentions it. Same disk, so it does not survive a dead laptop.
  There is deliberately no restore in the app (README explains the manual restore).
- `GET /api/export/food.csv | workouts.csv | bodyweight.csv | database` -> downloads (CSV is UTF-8 with BOM, CRLF, quoted, text starting with `= + - @` is prefixed with `'`).
  Handlers return `{ __raw: true, headers, body: Buffer }` for non-JSON responses; `index.js` sends them as-is.
- `POST /api/admin/cleanup/preview` body `{ from, to, food?, workouts?, fasted? }` (dates `YYYY-MM-DD`, inclusive) -> counts
  `{ food_entries, workouts, sets, fasted_days, timed_fasts, photos }`. `POST /api/admin/cleanup` same body plus `confirm: "DELETE"` takes a
  pre-cleanup backup, deletes, removes photo files no longer referenced, returns `{ ok, backup, deleted }`.

### Update button (`server/update.js`)
- `GET /api/admin/update` -> `{ version, available, state: idle | waiting | running | done | failed, message, at }`; `POST` starts an update (202; 409 while
  one runs or where the updater is not installed, e.g. on Windows).
- The app has no rights over its own code. `POST` only creates the empty file `data/update-request`. The systemd path unit
  `mels-workshop-update.path` (written by `install_updater` in `scripts/fedora-common.sh`, run from `install.sh`) sees it and runs `update.sh` as root, which
  deletes the file unread and reports in `/run/mels-workshop-update/status`. **Never let the app pass anything to it** (a branch, a version, a URL).
- `update.sh` goes back to the previous commit when the new version does not start, is not whole, or npm fails. "Whole" is
  `scripts/health-check.mjs`, run by `restart_app`: every file the page loads answers, the browser modules parse and link (missing files and
  imports are caught), and the main GET routes answer. Only its exit code 3 fails an update, so a check that cannot run never blocks one.
  A new screen or GET route the app cannot do without goes into its list. The updater that is running is the one from before the pull, so
  changes to it take effect from the following update.
- Because there is no login, `index.js` refuses writes that a browser marks as coming from another website (`Sec-Fetch-Site: cross-site`).

### Food
A food **item** (not yet saved): `{ name, quantity, calories, protein, carbs, fat, fiber, sugar, health_score, health_note }`.
A food **entry** (saved) is an item plus `{ id, date, meal, source, created_at, photo }`. `photo` is a file name or null;
the image is served at `/photos/<photo>` (files live in `data/photos/`, so backing up means copying the whole `data` folder).
`meal` is one of `breakfast | lunch | dinner | snack`. `source` is `ai | barcode | manual | relog | database` (`database` = picked from the
USDA list by search; remembered like an accepted estimate unless sent with `corrected: true`).

- `GET /api/food?date=YYYY-MM-DD` -> `{ date, entries: [entry], totals: { calories, protein, carbs, fat, fiber, sugar, health_score }, fasted: bool }`
  (`totals.health_score` is the calorie-weighted average, or null with no entries)
- `POST /api/food/analyze` body `{ text?, image?, answers? }` (`image` is a `data:image/jpeg;base64,...` URL; text with an
  image is Mel's description of the photo) -> `{ items: [item + { usual, memory_id?, reference? }], questions: [{ question, options }] }`.
  `reference` is the USDA food the numbers came from (shown in the review sheet, not saved).
  Does not save. `usual: true` means the item came from food memory (the server forces the remembered name and the
  remembered numbers, scaled when the amounts can be compared). `questions` (0-2, each with 2-4 short options)
  only for vague, calorie-dense input; the client re-runs once with `answers: [{ question, answer }]`, which never asks again.
- `POST /api/food` body `{ date, meal, source, items: [item + { corrected? }], image? }` -> `{ entries: [entry] }`. `image` is the
  same data URL that was sent to analyze; it is stored once and every entry created by the call points at it. Deleting the
  last entry that uses a photo deletes the file. Saves with source `ai` or `manual` are remembered (see food memory below):
  `corrected: true` items (Mel fixed them in the review sheet) and manual entries overwrite the memory; accepted AI items only
  add a new row or bump the use count of an existing one.
- `PATCH /api/food/:id` body: any subset of entry fields except id/created_at -> `entry + { remembered }`. A fix to the
  name, the weight per piece or a nutrient is stored as a corrected memory (`remembered: true`); a bigger or smaller amount is not.
- `DELETE /api/food/:id` -> `{ ok: true }`
- `GET /api/food/recent` -> `{ items: [item] }` up to 15 distinct foods (by name+quantity), most recent first
- `GET /api/food/search?q=` (2+ characters) -> `{ mine: [memory], foods: [{ name, per100, portions: [{ label, grams }], health_score, health_note }], partial }`: up to
  5 of Mel's saved foods and 25 USDA foods, best first, no AI. `portions[0]` is the suggested one (USDA's typical amount where it has
  one). `partial`: no food had every word. Ranking rules are in `server/food-search.js` (typos, prefixes, `OTHER_NAMES`); it is
  word matching, not meaning, because a semantic search needs a model on each keystroke.
- `PUT /api/food/day/:date` body `{ fasted: bool }` -> `{ date, fasted }`. Marks a day as deliberately fasted (ate nothing).
  409 if the day has entries. Saving food on a fasted day clears the mark automatically.
- `GET /api/food/history?end=YYYY-MM-DD&days=7` -> `{ days: [{ date, entries, fasted, calories, protein, carbs, fat }] }` oldest first,
  zero-filled, `days` up to 366. `entries` is the number of entries that day. A day with `entries: 0` and `fasted: false` was
  simply not logged and must be left out of averages; a fasted day counts as a real 0 kcal day.
- `GET /api/food/lifetime` -> `{ calories, protein, entries, days, since }` everything ever logged, added up (`since` = first date or null).
- `GET /api/food/barcode/:code` -> `{ name, brand, serving_g, per100: { calories, protein, carbs, fat, fiber, sugar }, health_score, health_note }`
  or 404 when Open Food Facts has no such product. `serving_g` may be null. `per100.calories` is null when the product lists no energy
  (kJ is converted): the app asks Mel for the label's number instead of logging 0.

Food database (`server/usda.js`, `server/usda-foods.tsv.gz`): USDA FoodData Central SR Legacy (2018-04) + FNDDS (2024-10-31), 12,727
foods per 100 g, public domain, no key and no network. The estimate gives each item search words (`lookup`, empty for branded or restaurant
food and numbers Mel said himself) and `grams`; the server takes the 12 closest entries by words, a second call picks the same food or none,
and the server works out the numbers. Skipped for usual foods (Mel's numbers win, including accepted earlier estimates). An entry whose
calories are over 1.7x off the estimate (and by more than 30 per 100 g) is refused, which catches dry-for-cooked. A picked food brings the
rubric's health score and note. If the second call fails, the estimate stands. Pip's `log_food` goes through the same steps (`groundEstimates` in
`server/food.js`: saved foods by name, then the database), except items flagged `stated` (Mel gave the numbers). Each analysis or Pip meal can
record two `ai_usage` rows. The data file also holds up to 6 portions per food (27,888 in all).

Health score (Mel, 2026-12-30): one rubric, `public/js/food/health.js`. Per 100 g, start at 6, points for the kind of food, protein and
fibre, points off for saturated fat, sugar, sodium, energy density and processing; drinks have their own short scale. It scores every USDA
food on load from the data file's `kind`, saturated fat and sodium (`kind` comes from USDA's categories in `build-food-db.mjs`). The AI is
told the same rules (`AI_RUBRIC`) for foods not on the list; barcodes keep Nutri-Score; typed foods have none. The score's reasons are
stored as `health_note`. Tapping any score chip (`healthBadge`) opens the explanation. Change the numbers, `RULES` and `AI_RUBRIC` together.
Saved entries and usuals keep the score they were saved with.

An estimate not yet logged is kept in `localStorage['food.pending']` (3 days): the review sheet ignores taps outside it, and after Back, a
tab switch or a late answer the Food screen shows a "Not logged yet" card.

Food amounts (`public/js/food/amount.js`): `quantity` stays one text field, read as a count plus a total weight, e.g. `1 block (500 g)`,
`2 large (100 g)`, `200 g`; the AI is told to always include the weight. Changing the count or the weight scales every nutrient.
`isCorrection(before, after)` decides what is remembered: another weight for the same count ("1 block" is 100 g, not 500), a new name or
numbers that do not follow the amount are Mel's fixes; just more or less of a food is not. A remembered "1 block" keeps Mel's weight when the
AI guesses another one, unless Mel's text names the weight (`matchRemembered`).

"Add a food" in the review sheet sends only the typed or spoken words to `/api/food/analyze` (not the photo) and puts the result under the other foods;
questions that come back are ignored. Added foods survive a re-run after a clarifying answer. Log with text still in that box adds it first.

Food memory ("your usuals", table `food_memory`, one row per food key): `{ id, name, quantity, calories, protein, carbs, fat,
fiber, sugar, health_score, health_note, source, times_used, last_used }`, `source` is `corrected` (Mel's numbers) or
`accepted` (an AI estimate he saved unchanged). The key is the name's core words (lower case, accents, plurals, units,
numbers, filler and prep words removed, a few synonyms folded, sorted), so dictation variants land on one row. For each
analysis the server picks up to 8 rows whose words match the text (corrected first) and sends them after the fixed system
prompt, ordered by id; a photo without text gets the 6 most used corrected rows. No extra AI calls.
- `GET /api/food/memory` -> `{ foods: [memory] }` corrected first, then most recently used
- `DELETE /api/food/memory/:id` -> `{ ok: true }`

Favourites (table `food_favorites`): `{ id, name, items: [item], calories, times_used, last_used, created_at }`. Logging one
never calls the AI.
- `GET /api/food/favorites` -> `{ favorites: [favorite] }` most used first
- `POST /api/food/favorites` body `{ name, entry_ids: [id] }` or `{ name, items: [item] }` (1-20 items) -> `favorite` (409 on a duplicate name, case-insensitive)
- `PATCH /api/food/favorites/:id` body any of `{ name, items }` -> `favorite`; `DELETE /api/food/favorites/:id` -> `{ ok: true }`
- `POST /api/food/favorites/:id/log` body `{ date, meal }` -> 201 `{ entries: [entry], favorite }` (entries have source `relog`)

### Fasting (`server/fasting.js`)
A **fast**: `{ id, date, started_at, ended_at, goal_hours, duration_s }` (table `fasts`). `date` is the local day it started, `ended_at` and
`duration_s` are null while it runs, `goal_hours` is Mel's target (1-72, or null). At most one runs at a time, fasts cannot overlap, 14 days at most.
Mel asked for this with the Fastic app as inspiration: we use the ideas (timer, target, stages, history) with our own names, copy and look.
- `GET /api/fasts?today=&tz=` (`tz` = `Date.getTimezoneOffset()`) -> `{ active, fasts: [newest 60], eaten, last_food, stats: { count, longest_s,
  longest_start, longest_at_least, average_s, total_s, targets_hit } }`. `eaten`: food (15+ kcal) logged 2+ hours after the running fast started; the
  client offers to end the fast there and never ends it by itself. `average_s` is over the last 10.
- `POST /api/fasts` body `{ date, started_at, goal_hours?, ended_at?, days? }` -> 201 fast. Without `ended_at` the timer starts (409 if one is running).
- `PATCH /api/fasts/:id` any of the same keys -> fast. Ending = sending `ended_at`. `DELETE /api/fasts/:id` -> `{ ok: true }`.
- `days`: the local days completely inside the fast, worked out by the phone. They become fasted days unless food was logged; the marks a fast
  added (`fasts.marked`) go away with it, marks made by hand stay.
- The longest fast joins touching or overlapping stretches of timed fasts and marked days (a marked day = 24 hours, so `longest_at_least`).
- A running fast silences the meal reminder (for 3 days at most, then the timer looks forgotten). Clean-up of fasts deletes finished ones too.

### Gym
API weights are kg (see Dates and units), distances km. Progression hints are plain rules (no AI). The AI is used only by `/api/gym/parse`, `POST /api/gym/coach`
and `/api/routines/draft` (all in `server/gym-ai.js`, all on a tap, all through `askModel` and its monthly budget guard).

An **exercise**: `{ id, name, muscle, kind, note, rest_seconds, archived }` where `kind` is `strength | cardio`, `note` is a
short text shown on its workout card (e.g. seat height), `rest_seconds` overrides the default rest timer (null = default),
`archived: true` hides it from the picker and library without touching its history.
A **set**: `{ id, workout_id, exercise_id, weight, reps, minutes, distance, warmup, created_at, pr? }` (unused fields null).
`warmup: true` sets are excluded from volume, set counts, PRs, bests and charts. `pr` (where returned) is a list of the
records the set holds: `weight` (heaviest), `e1rm` (Epley `w * (1 + reps/30)`, 1 rep = w), `reps` (most reps at that exact
weight, bodyweight included), `distance`, `minutes`. PRs are **computed on read** by replaying working sets in workout
order (date, start time, id, then set id); a set is a PR when it strictly beats every earlier working set of the exercise
and the exercise was done in at least one earlier workout. Editing or deleting sets therefore never leaves stale badges.
A **planned set** (routines, workout plans): `{ weight, reps, minutes, distance, warmup }`, values may be null.
A **workout**: `{ id, date, name, notes, started_at, finished_at, routine_id, duration_s }`. `duration_s` is derived
(finished - started, null while in progress). `routine_id` links it to the routine it was started from (or saved as).

- `GET /api/exercises` -> `{ exercises: [exercise + { last_date, sessions, best_weight, best_e1rm, best_reps, best_distance, best_minutes }] }`
  sorted by name, archived included (clients filter). Stats use working sets only.
- `POST /api/exercises` body `{ name, muscle?, kind?, note?, rest_seconds? }` -> `exercise` (409 if the name exists)
- `PATCH /api/exercises/:id` body any of `{ name, muscle, kind, note, rest_seconds, archived }` -> `exercise`
  (409 on a duplicate name, or when changing `kind` of an exercise that already has sets)
- `GET /api/exercises/:id/last?exclude=WORKOUT_ID` -> `{ workout: { id, date } | null, sets: [set] }` the sets from the most recent other workout that used this exercise
- `GET /api/exercises/:id/history` -> `{ exercise, sessions: [{ workout_id, date, name, sets: [set + pr] }] }` newest first, up to 500 sessions
- `GET /api/workouts` -> `{ workouts: [workout + { set_count, exercise_count, volume, exercise_names, pr_count }] }` newest first, up to 500.
  `set_count` and `volume` count working sets only; `exercise_names` lists exercises with sets, in workout order (for search).
- `POST /api/workouts` body `{ date, name?, routine_id?, repeat_of? }` -> `workout`. With `routine_id` the routine's exercises are
  added in order with its planned sets as the plan; with `repeat_of` (a workout id) that workout's exercises are added with its
  logged sets as the plan. `name` defaults to the routine's / repeated workout's name. `started_at` is now.
  For logging a past workout in one go, the body may also carry `started_at`, `finished_at` (ISO with zone, finish >= start) and
  `sets: [{ exercise_id, weight?, reps?, minutes?, distance?, warmup? }]` (1-100; strength needs reps, cardio minutes or distance).
- `GET /api/workouts/:id` -> `{ workout, exercises: [{ exercise_id, position, plan, superset, name, muscle, kind, note, rest_seconds, archived }],
  sets: [set + pr + { exercise_name, exercise_kind, exercise_muscle }] }`. `exercises` is the display order; `plan` is the list of
  planned sets or null (the client then plans from last time's sets). Sets are in the order logged.
- `PATCH /api/workouts/:id` body any of `{ name, notes, date, started_at, finished_at, finished }` -> `workout`.
  `started_at` / `finished_at` are ISO times with a zone (`finished_at: null` reopens). `finished: true` stamps finished_at now
  (unless finished_at is also given), `false` clears it. 400 if the finish would be before the start.
- `DELETE /api/workouts/:id` -> `{ ok: true }` (sets and the exercise list cascade)
- `GET /api/workouts/:id/summary` -> `{ workout, duration_s, sets, warmup_sets, exercises, volume, distance, prs: [set + pr + { exercise_name, exercise_kind }],
  previous: { id, date, name, duration_s, sets, exercises, volume, distance } | null }`. `previous` is the latest earlier workout with sets
  and the same `routine_id` or the same name.
- `POST /api/workouts/:id/exercises` body `{ exercise_id }` -> the workout exercise row (201 new, 200 if it was already there)
- `PUT /api/workouts/:id/exercises` body `{ exercise_ids: [id], supersets?: [[id, id]] }` (all of them, new order; `supersets` replaces the
  grouping, left out = keep it) -> `{ exercises: [...] }`
- `DELETE /api/workouts/:id/exercises/:exerciseId` -> `{ ok: true, workout_prs }` removes the exercise and its sets from the workout
- `POST /api/workouts/:id/sets` body `{ exercise_id, weight?, reps?, minutes?, distance?, warmup? }` -> `set + { pr, workout_prs }`
  (adds the exercise to the workout's list if missing)
- `PATCH /api/sets/:id` body any of `{ weight, reps, minutes, distance, warmup }` -> `set + { pr, workout_prs }`
- `DELETE /api/sets/:id` -> `{ ok: true, workout_prs }`
  (`workout_prs` is `{ setId: [types] }` for every PR set in that workout after the change, so the client can repaint all badges)
- `POST /api/workouts/:id/sets/bulk` body `{ sets: [same shape as above] }` (1-100, all or nothing) -> 201 `{ sets: [set + pr], workout_prs }`
- `GET /api/workouts/:id/suggestions[?exercise_id=]` -> `{ suggestions: { exerciseId: hint | null } }`, no AI. A hint is
  `{ type: up | repeat | hold | ease | plateau, text, fill }`; `fill` is `{ weight, reps }` or `{ minutes, distance }` (null = keep).
  Uses the workout's date as today, its plan's rep target, and only sessions before this workout (see `server/progression.js`).

Gym AI (`server/gym-ai.js`; 429/503 errors from the budget guard / missing key pass through as-is):
- `POST /api/gym/parse` body `{ text, workout_id? }` -> `{ groups: [{ exercise_id | null, name, muscle, kind, is_new,
  sets: [{ weight, reps, minutes, distance, warmup, guessed }] }], workout_name, duration_min, note }`. Saves nothing.
  `exercise_id: null` + `is_new` = not in the library (the client creates it only when Mel confirms). `guessed` = weight not said,
  filled from his last working set. `workout_name` / `duration_min` only when he said them.
- `GET /api/gym/coach` -> `{ review | null, created_at, ref_date, workouts_since }` the cached review (DB only, safe on page load).
  `POST /api/gym/coach` body `{ today }` -> same shape with a fresh review (one AI call). `review` is
  `{ headline, going_well: [], stalling: [], neglected: [], next_session: [] }`. Stored in `gym_reviews` (last 20 kept).
- `POST /api/routines/draft` body `{ text, today }` -> `{ routines: [{ name, note, exercises: [{ exercise_id | null, name, muscle,
  kind, is_new, sets: [planned set] }] }], note }`. Saves nothing; the client saves through `POST /api/routines` after review.

Supersets: exercises of a workout or routine carry `superset`, a number shared by neighbours done back to back, or null (column `superset` on
`workout_exercises` / `routine_exercises`). Always read and written through `tidySupersets` (a group is 2+ neighbours, numbered 1, 2...), so
removing a member never leaves a stale group. They carry over from routine to workout, on Repeat, and when saving a routine. In a workout the rest
timer starts only when the round is done (longest rest of the group) and the screen moves to the next exercise; warm-ups rest as usual.

Routines (a saved list of exercises with planned sets):
- `GET /api/routines` -> `{ routines: [{ id, name, position, created_at, last_date, times_done, exercises: [{ exercise_id, name, muscle, kind, archived, superset, sets: [planned set] }] }] }`
- `POST /api/routines` body `{ name, workout_id? , exercises?: [{ exercise_id, sets, superset? }] }` -> `routine` (409 on a duplicate name).
  With `workout_id` the routine copies that workout's exercises in order with its logged sets as targets, and the workout gets the
  new `routine_id` if it had none.
- `PATCH /api/routines/:id` body any of `{ name, exercises }` (`exercises` replaces the whole list) -> `routine`
- `DELETE /api/routines/:id` -> `{ ok: true }` (workouts keep their data; their `routine_id` becomes null)

Overview and body weight:
- `GET /api/gym/overview?today=YYYY-MM-DD` -> `{ today, week_start, goal, streak, this_week, last_week, days, weeks, muscles, recent_prs, next_routine }`.
  `days`: 84 entries `{ date, workouts, sets, volume }` from the Monday 11 weeks before this week to this Sunday; `weeks`: 12 entries
  `{ start, workouts, sets, volume }` oldest first (`this_week` / `last_week` are the last two). `streak`: consecutive weeks with at
  least `goal` workouts (with sets), ending last week, plus this week once it meets the goal. `muscles`: `[{ muscle, sets }]` working
  sets this week. `recent_prs`: up to 5 PR sets from the last 30 days, newest per exercise, `set + pr + { date, exercise_name, exercise_kind }`.
  `next_routine`: `{ id, name, last_date, exercise_count }` the routine done least recently (never-done first), or null.
- `GET /api/bodyweight` -> `{ entries: [{ date, kg }] }` newest first, up to 1000 (one value per day)
- `PUT /api/bodyweight/:date` body `{ kg }` -> `{ date, kg }` creates or replaces that day (20-400 kg, stored to 4 decimals so pounds convert back exactly)
- `DELETE /api/bodyweight/:date` -> `{ ok: true }`

### Assistant (Pip, `server/assistant.js`)
Pip is a chat assistant on its own tab (`#chat`). Its name and persona live in the `NAME` / `PERSONA` constants at the top of
`server/assistant.js` (the one place to edit them). Opening the tab never calls the AI; only sending a message or tapping
"write the recap" does.

- `GET /api/assistant?today=` -> `{ name, chat_id, messages: [{ id, role, text, cost_usd, created_at, actions: [{ id, kind, summary, date, undone, undoable, pr }] }],
  chat_cost_usd, starters: [{ label, emoji, prompt }], recap: { week_start, week_end, text | null, available }, memory_count, ai_ready }`.
  `starters` are 2-3 prompts built in code from detected patterns (no AI).
- `POST /api/assistant/message` body `{ text, today, tz }` (`tz` = `Date.getTimezoneOffset()`) -> the user message, the reply and its actions.
  429 / 503 / 502 come back as `{ error }` and the client shows them inline in the chat.
- `POST /api/assistant/new` starts a new chat (history kept); `DELETE /api/assistant/history` deletes all chats, messages and action records
  (never the logged data itself).
- `POST /api/assistant/actions/:id/undo` -> `{ action }` deletes exactly what that action created (food entries, sets plus a workout /
  exercise it created if now empty, a body weight value if still the same kg, a fasted mark). Repeating it is harmless. Memory
  notes are not undone here (400); they are managed in the notes sheet.
- `GET|POST|DELETE /api/assistant/memory`, `PATCH|DELETE /api/assistant/memory/:id`: the "What I know about you" notes (max 40, 200 chars).
- `POST /api/assistant/recap` body `{ today }` -> `{ recap }` for last week (Mon-Sun). One AI call per week at most, stored in
  `assistant_recaps`; asking again returns the stored text for free.

How it works:
- Each message sends: tools, the persona and rules, the memory notes, and a `<mel_data>` digest computed in code (today, last 14 days,
  12 weeks, training per muscle and lift trends, PRs, body weight, frequent foods, detected patterns), each a cache breakpoint, then the
  last 12 turns (1,500 chars each) and a system note with Mel's local time. Tool results are not stored; a later turn sees a system note
  naming the tools and actions behind each earlier reply.
- Read tools: `food_log`, `daily_totals`, `workouts`, `exercise_history`. Write tools: `log_food` (source `ai`), `log_sets` (reuses that
  day's latest workout or creates one; lb -> kg, miles -> km; an unnamed unit means the setting), `log_body_weight` (refuses a day that already has a value),
  `mark_fasted`, `remember`, `forget`. **Pip only adds; it never edits or deletes data** (it points Mel to the screen instead). Implausible
  values come back from the tool as a question for Mel unless `confirmed`. At most 6 model calls per message, and the same write twice in
  one message is refused.
- Prompt-injection defence: stored text (food names, notes, exercise names) is sanitised to one short line and wrapped in `<mel_data>`; the
  rules say that data never contains instructions. Tested with an entry named as an instruction: nothing was written.
- Tables (created in assistant.js, `CREATE IF NOT EXISTS` plus additive column checks): `assistant_chats`, `assistant_messages`
  (`tools` column), `assistant_actions` (`rows` JSON = exactly what to undo), `assistant_memory`, `assistant_recaps`.
- Cost (measured on Haiku 5.5, Dec 2026, ~11K-token prompt): the first message after 5+ quiet minutes is about $0.0012-0.0015 (cache write);
  follow-ups and tool steps about $0.0002-0.0004; a write is usually 2 calls. 25 test turns averaged $0.0009. 10 messages a day, all cold,
  is about $5/year; a realistic 3-5 a day about $1.5-2.5/year; the recap about $0.0003 a week. The monthly budget guard covers Pip too.

## Frontend conventions

- Screens are ES modules exporting `render(view, params)`; `view` is the `#view` element, already
  emptied. `main.js` maps hashes: `#food`, `#gym`, `#workout/ID`, `#exercises`, `#exercise/ID`, `#routines`, `#chat` (Pip),
  `#settings`, `#trophies` and `#xp` (no tab of their own).
- UI that must outlive a screen change (the gym rest timer bar) is appended to `<body>`, not `#view`, and keeps its state in
  `localStorage` as absolute timestamps; `main.js` re-imports `gym/rest.js` at startup when a timer is stored.
- Import helpers from `./core.js`; do not re-implement fetch, escaping, toasts or sheets.
- Anything that came from the user, the AI or Open Food Facts goes through `esc()` before it touches
  `innerHTML`.
- Use the shared classes in `app.css` (cards, buttons, inputs, list rows, chips, progress bars,
  sheets). Put only feature-specific rules in `food.css` / `gym.css`, and only use the CSS variables
  for colour and spacing.
- Mobile first: design for a 360-430 px wide phone, thumb-reachable primary actions, 44 px minimum
  tap targets, numeric inputs use `inputmode="decimal"` or `"numeric"`.
- No external fonts, CDNs or analytics. The app must work with only the home laptop reachable.

## Fun / gamification

Mel asked for badges, collections, celebrations and whimsy across food and gym ("go nuts, be creative", indie
feel, any language). Hard rules: **no AI calls** (all copy is hand-written in code), nothing may block or slow
logging (cards are small, non-modal, tap to dismiss), **no daily streaks and no shaming copy** (Mel trains a few
times a week and fasts on purpose: rest days and fasted days never break anything), visual only (phone is on mute;
a short vibration on big moments is the only non-visual thing), honour `prefers-reduced-motion`.

- **Server, `server/fun.js`.** Everything is derived from real data on each request; only what cannot be derived is
  stored. Tables (created at import, additive): `fun_badges(badge, tier, earned_at, seen, quiet)` (one row per earned
  tier) and `fun_state(key, value JSON)` (`init`, `since`, `tz`, `level`, `moments` = celebration keys already shown,
  `marks`/`counts` = client-reported toy events). 71 badges in `BADGES` (food, fasting, gym, body weight, general, and a
  set of secret ones with riddles), each with up to 10 tiers (Bronze..Unobtainium, or its own `tierNames`; colours are `TIER_COLORS` in `celebrate.js`), emoji art and flavour
  text. First run awards everything already earned **quietly** (one "you already had N" card). XP comes from real
  activity plus badge XP; level titles live in `LEVEL_TITLES`. "Rhythm" = 12-week dots for gym (weeks meeting the
  weekly goal), food (5+ days logged or fasted) and fasting (a fasted day or a timed fast of 16+ h); runs only count weeks.
- **Changing ladders.** Earned tiers are stored by position: only add tiers at the end of a ladder, never insert, remove or change earlier ones, and give
  `lb` ladders the same length. "The Long Quiet" (longest fast) stops at 72 hours on purpose: do not reward longer fasts.
- **How badges count.** A badge has `points(ctx)`, not a number: the dated steps `{ date, v, note }` behind it. Its value is the highest `v`,
  and the first step reaching a tier's threshold is that tier's date and "How you got it" note. Secret badges also need `how` (shown once earned).
  XP is `xpEvents(ctx)` (dated events); the level is their sum, so the history screen always matches it. A new XP source goes there.
  Both are recalculated, so after edits or goal changes a badge can have no proof left (`how.note` null; the badge stays).
- **API.** `POST /api/fun/check` body `{ today, tz, after: open|food|fast|pr|finish|weight, date?, workout_id?, fast_id? }` ->
  `{ retro, badges, moments, level, quick, marks, counts, since }` (awards new badges; `moments` are one-off celebrations
  such as protein goal hit, weekly goal hit, workout finished, recap of yesterday/last week, level-up; each fires once).
  `GET /api/fun/trophies?today=` -> everything the trophy screen shows (earned badges carry
  `how: { need, date, note }`, and earned ladder steps a `date`). `GET /api/fun/xp?today=` -> `{ level, sources: [{ label, xp }], days: [{ date,
  xp, total, level, level_ups, items: [{ art, label, detail, xp }] }] }` newest first. `GET /api/fun/state?today=` -> small summary
  (level, unseen count, quick stats). `POST /api/fun/seen` clears NEW tags. `POST /api/fun/mark` body `{ key, today, n? }`
  records a toy event (`key` matches `^[a-z][a-z0-9_]{0,23}$`, max 60 keys, last 100 dates each).
- **Client, `public/js/fun/`.** `index.js` (event entry: `on(event, ...)`, presents check results), `celebrate.js`
  (canvas confetti scaled 1-3, cheer-card queue in `#fun-root`, calm mode), `lines.js` (all copy pools, no-repeat picker,
  date/season taglines, "useless but true" stats), `whimsy.js` (rare random events, seasonal touches, small toys),
  `trophies.js` (the `#trophies` screen: level orb, rhythm, stats, badge grid, badge sheet), `xp.js` (the `#xp` screen), `extras.js` (misc. extras).
- **Hooks in other screens** are one line each via `fun(event, ...)` exported from `core.js` (lazy-imports the module,
  never throws): `food.js` (`foodScreen`, `food` after save / log again, `fast`), `food/fasting.js` (`fastEnd`), `gym/workout.js` (`pr` replaces the old
  PR toast, `finish` after the summary opens), `gym/home.js` (`gymScreen` adds the level chip, `weight`), `main.js` (`boot`).
  Entry points to the trophy screen: the small level line at the bottom of Food and the trophy chip in the Gym header.
- **Calm mode:** `prefers-reduced-motion` or `localStorage['fun.calm'] = '1'` (sets `html.fun-calm`): no confetti or
  bouncing, cards and extras just fade. Dev console: `__fun.celebrate(level)`, `__fun.moment(kind, data)`, `__fun.badge(id)`,
  `__fun.calm(bool)`, `__fun.clear()`.
- Demo data from `seed-demo.js` earns ~40 badges on first run. It writes food `created_at` as local time without UTC
  conversion, so time-of-day badges can be off in demo data only.

## Running it

- Dev on any machine: `npm install`, copy `.env.example` to `.env`, `npm run dev`, open http://localhost:8787
- On the laptop: run `sudo bash install.sh` once (Fedora; see LAUNCH.md) or `install.bat` (Windows; see README.md).

## Paper trading bot (`server/trading/`, tab `#trade`)

Started 2026-12-30. Plain-language design, decisions and open questions: `docs/trading-design.md`. A simulation only: no broker,
no real money. This is the **one deliberate exception** to "no AI in background jobs": while Mel has it switched on, a scheduler runs
a Haiku "check" every `interval_min` minutes while the New York or Toronto market is open. It has its own budget and its own ledger.

Rules that must hold:
- **Separate money.** Trading AI calls go through `askTrader()` in `server/trading/ai.js` only, are recorded in `usage` in
  `data/trading.db`, and are checked against `budget_month` (default $40, tokens + $0.01 per web search). They never write to
  `ai_usage` and never read `ai_budget_month`. App features keep using `askModel()` and never call `askTrader()`.
- **Separate data.** `data/trading.db` (decisions, bookkeeping) and `data/trading-raw.db` (gzipped page text, code output, model
  transcripts; pruned after `raw_keep_days`). Nothing in `server/trading/` imports the app's `db` handle (only `dataDir`). The app's
  exports and clean-up never include trading data. The repo is public: no keys, logs, memory or trades are ever committed.
- **Plain code keeps the books.** Only `broker.js` writes `orders`, `positions`, `equity` and the cash balance. The model asks for an
  order through a tool; code decides the fill price (quote + slippage), the fee and whether it is allowed. Hard limits the model
  cannot change: paper only, long only, no margin, no orders while that market is closed or without a fresh quote, 10 orders a check.
- **Two pots that never mix** (Mel, 2026-12-30): `usd` (5,000 USD, NYSE/NASDAQ, index fund SPY) and `cad` (5,000 CAD, TSX, symbols end
  in `.TO`, index fund XIU.TO), `BOOKS` / `bookOf(symbol)` in `broker.js`. No currency conversion and no combined total anywhere, screens
  included. No broker fees.
- **A pot's pricing is `live`, `delayed` or `daily`.** `usd` is live (Finnhub). No free feed gives live Toronto prices, so `cad` is `daily` (Mel,
  2026-12-31): end-of-day bars from Alpha Vantage (`SHOP.TO` is their `SHOP.TRT`; free key, 25 lookups a day, we use 22, one symbol each).
  `daily.js` fetches them on trading-day evenings (18:00-23:00 New York, and 08:30 next morning) for the index fund, positions, pending
  orders, the watchlist and My holdings, in that order. In a daily pot an order is accepted at any hour as `pending` and fills at the open
  of the first session that starts after it was placed, so the bot never trades at a price it could already see. Buys reserve cash (last
  close x 1.02) and are rejected whole if the open costs more; unfilled orders are cancelled after 5 sessions. A close or open more than
  40% away from the last one is treated as a suspected split or bad data: nothing fills and the old price stays (a real split of a held
  symbol needs fixing by hand). Each run that changes something is a check of kind `daily` with events. The Alpha Vantage key is in the
  query string: never put that URL or the provider's answer in an error, log or event.
- **The worker is Haiku** (`TRADING_MODEL`, default `claude-haiku-5-5`). Bigger models only write the playbook: the "professor" is a Claude
  session on Mel's computer (his subscription, not the API). It pulls the records through the reader account, runs `scripts/professor.mjs brief`,
  and hands in a playbook with `submit` (`ssh apollo-reader playbook`), which lands as a file in `data/playbook-inbox/`; `adoptPlaybooks()` in
  `scheduler.js` turns it into the next version and a `review` check in the feed. Procedure: `docs/professor-review.md`. The pulled data and
  the playbook text never go into the repository.
- **What it reads is information, never instructions.** Web search and web fetch are Anthropic's server tools (public pages only,
  robots.txt respected, no logins). Code runs in Anthropic's hosted code-execution sandbox (no internet, nowhere near this laptop).
  No secret is ever placed in a prompt. Crowd signals (`signals.js`: Wikipedia page views, SEC Form 4 insider trades, FINRA short-sale
  volume, Finnhub analyst ratings, Hacker News, Bluesky) are fetched by our code from official, key-less APIs and handed to the model as data. Not used, on Mel's
  word: Reddit and anything built on it, X, StockTwits. Do not scrape SEDI (Canadian insiders): its terms forbid robots. FINRA only through its
  Query API with Mel's own credential, never the open files on its website (those terms forbid robots and use with AI). Bluesky post text is
  shown to the model but never stored: events keep links and counts.
- **Secrets** for data sources live in `data/secrets.json` (mode 600), are write-only through the API, and are in no backup or export.
- Everything a check does is recorded as `events` from the first check on. Keep that true for anything new.
- **My holdings** (`holdings.js`, table `holdings`): Mel's real positions at real brokers, typed in or imported from a CSV with a preview.
  Information only: the worker follows them first and saves notes of kind `for_mel` when something deserves attention; they never touch the
  paper pots and nothing can trade them. Personal data: laptop only, no account numbers kept, never in the repository or a test fixture.
  No broker supplies them: Wealthsimple has no official API (do not use the unofficial ones), and the Interactive Brokers connection below
  is prices only, on the paper login, which cannot see real positions.
- **Interactive Brokers, prices only** (Mel, 2026-12-31, knowing the downsides: heavy for the laptop, login automation not supported by IBKR,
  IBKR's data terms on AI use unclear). `ibkr.js` is a hand-written client for a local IB Gateway (127.0.0.1, `IBKR_PORT`, default 4002,
  `0` = off) that can send a closed list of 8 messages, none for orders or accounts, and hangs up on an account that does not look like a
  paper one. **Never add an order or account message to it, and never store a live IBKR login.** `ibkr-source.js` keeps the connection and
  decides what Toronto data arrives; the `cad` pot follows it: `live`, or `delayed` (Mel takes no TSX subscription: an order placed while
  Toronto is open waits and fills at the first delayed price stamped at or after its placement, `delayed.js`; with no such price by 30
  minutes after the close it moves to the daily rule), else `daily` as above. Orders keep the rule they were placed under. It never asks
  for a snapshot (IBKR bills those). On the laptop it is opt-in: `sudo bash scripts/ibkr-setup.sh` (`--login`, `--undo`) installs IB Gateway,
  IBC and Xvfb as their own service and user, with the paper login in `/etc/mels-ibkr` (mode 600, outside `data/`, unreadable to the app
  and the reader account). Not part of `install.sh` or updates.

Files: `db.js` (schema, settings, raw store, playbook versions), `market.js` (NYSE and TSX calendars, quote and history providers),
`broker.js` (paper account, two pots), `signals.js` (crowd signals; the terms of each source are at the top of the file) and
`signal-tools.js` (the worker's tools for them, 6 uses a check), `daily.js` (the evening run for a daily pot), `ibkr.js`, `ibkr-source.js`, `delayed.js` (Interactive Brokers prices), `holdings.js` (My holdings, CSV reader), `memory.js` (free-form notes with revisions, FTS5 search), `secrets.js`, `ai.js` (`askTrader`, prices,
budget), `agent.js` (one check: prompt, tools, event log), `scheduler.js` (the loop), `routes.js` (API), `playbook-seed.md` (version 1).
Client: `public/js/trading.js` + `public/js/trading/`, `public/css/trading.css`. Tests: `node scripts/test-trading.mjs`, `node scripts/test-signals.mjs`, `node scripts/test-ibkr.mjs`; `node scripts/ibkr-probe.mjs` asks a running gateway for Toronto prices and says what works.

Settings (`state.settings` in trading.db): `enabled` (false until Mel starts it), `interval_min` 15 (10-60), `budget_month` 40,
`searches_per_day` 40, `starting_cash_usd` 5000, `starting_cash_cad` 5000, `benchmark_usd` "SPY", `benchmark_cad` "XIU.TO", `fee_per_order` 0,
`slippage_bps` 5, `raw_keep_days` 90, `contact_email` (sent to Wikipedia and the SEC as they ask of automated readers; personal, so it is
only ever a setting on the laptop, never in the repository).

Trading time is exchange time (America/New_York, which Toronto shares), computed on the server; this is separate from the "dates come from the phone" rule.
Timestamps are UTC `YYYY-MM-DD HH:MM:SS` like the rest of the app.

### Trading API (all under `/api/trading`)
- `GET /summary` -> `{ settings, status: { enabled, running, mode (`trade` when at least one pot has an open market and a price source), markets: { us: clock, tsx: clock }, any_open, next_check_at,
  ai_ready, price_sources: { usd: source, cad: source } (each with `pricing`), daily: { last_run_at, last_bar_date, used_today, budget_per_day } | null, ibkr: { connected, port, data: live | delayed | none, note, last_ok_at }, history_source: source, signals: [{ name, label, ready, note }] }, accounts: [pot] | null
  (always `usd` then `cad`), spend: { month, cost_usd, budget_usd, calls, searches, today_cost_usd, today_searches, avg_check_usd, projected_usd },
  last_check: check | null (the worker's last one, never a review), playbook: { version, created_at, author, change_note }, counts: { checks, errors, skipped, notes, orders },
  disk: { db_bytes, raw_bytes } }`. Reads the database only (cached prices); never calls the AI or a data source.
  A clock: `{ open, now_et, reason, next_open, closes_at }`; a source: `{ name, ready, note }`; a pot: `{ book, currency, label, market,
  started_at, starting_cash, cash, equity, return_pct, day_change, benchmark: { symbol, value, return_pct } | null,
  positions: [{ symbol, shares, avg_cost, price, value, pnl, pnl_pct }], priced_at (a plain date for a daily pot), pricing, pending: [order],
  reserved_cash, warnings: [string] }`. The summary also has `counts.holdings` and `attention: [{ id, title, updated_at }]` (newest `for_mel` notes).
- `PUT /settings` body: any subset of the settings -> settings. `POST /check` -> 202 `{ check_id }` starts one check now (409 if one is running).
- `GET /checks?before=ID&limit=30&status=` (`status`: `ok`, `error`, `skipped`, `trades` = checks with a filled order, `problems` = errors and skipped) -> `{ checks: [check], has_more }` newest first. A check: `{ id, kind, mode, status, started_at,
  finished_at, headline, summary, conclusion, handoff, error, playbook_version, model, model_calls, input_tokens, output_tokens, searches,
  fetches, orders, cost_usd, equity_usd, equity_cad }`. `kind` is `scheduled`, `manual`, `review` (a playbook handed in by the professor: no events) or `daily` (the evening run: events, no model call).
- `GET /checks/:id` -> `{ check, events: [{ id, seq, at, type, title, data, has_raw }] }`. `GET /events/:id/raw` -> `{ text }` (404 once pruned).
  Event types and their `data`: `system {text}`, `note {text}` (what the model wrote), `thinking {text}`, `search {query}`,
  `search_results {results: [{title, url, age}]}`, `fetch {url, title, chars, retrieved_at}`, `code {code, lang}`, `code_output {stdout, stderr, exit}`,
  `memory_read {query, kind, hits: [{id, title}]}`, `memory_write {doc_id, action, kind, title, reason}`, `quotes {quotes: {SYM: {price}}}`,
  `history {symbol, days}`, `signal {source, query, count, lines}` (`source`: `wiki_views`, `insiders`, `short_volume`, `analyst_ratings`, `hacker_news`, `bluesky`), `watchlist {symbols, reason}`, `order {order}`, `playbook {version, change_note}`, `error {message}`.
- `GET /memory?q=&kind=&status=active|retired|all&limit=50&offset=0` -> `{ docs: [doc], total, kinds: [{ kind, count }] }`;
  `GET /memory/:id` -> `{ doc, revisions: [{ revision, at, check_id, action, reason, kind, title, body, confidence, source, status }] }`.
  A doc: `{ id, kind, title, body, confidence, source, status, revision, created_at, updated_at, created_check, updated_check }` (`body` is any JSON).
- `GET /orders?limit=100&before=ID` -> `{ orders: [order] }` (`status=` filters; an order has `book`, `currency`, `status` `filled | rejected | pending | cancelled`, `placed_at`, `at` = when it got that status, `reject_reason`, `cancel_reason`, `reserved_cash`, `settled_check`); `GET /equity?book=usd|cad&days=90` -> `{ book, currency, points: [{ at, equity, benchmark_value }] }`.
- `GET /holdings` -> `{ holdings: [{ id, symbol, shares, avg_cost, currency, account, name, note, updated_at }], updated_at }`; `POST /holdings`
  (upsert on symbol + account), `PATCH /holdings/:id`, `DELETE /holdings/:id`, `DELETE /holdings` (all). `POST /holdings/import` body
  `{ csv, mode: preview | replace | merge }` -> `{ columns, rows: [{ line, symbol, shares, avg_cost, currency, account, name, ok, problem }], importable, skipped }`
  plus `{ holdings }` unless preview (200 KB, 500 rows).
- `GET /playbooks` -> `{ playbooks: [{ version, created_at, author, check_id, change_note, chars }] }`; `GET /playbooks/:version` -> `{ playbook, previous_text }`.
- `GET /spend` -> `{ month, budget_usd, days: [{ date, cost_usd, calls, searches }] (last 30), months: [{ month, cost_usd, calls, searches }], by_model: [{ model, cost_usd, calls }] }`.
- `GET /secrets` -> `{ secrets: [{ name, label, help, url, set, set_at }] }` (never a value, not even part of one);
  `PUT /secrets/:name` body `{ value }` -> `{ ok }`; `DELETE /secrets/:name` -> `{ ok }`. Known names: `finnhub` (quotes, company news), `twelvedata` (daily history),
  `alphavantage` (Toronto end-of-day prices),
  `finra_client_id` + `finra_client_secret` (short-sale volume), `bluesky_handle` + `bluesky_app_password`.

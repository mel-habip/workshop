# Mel's Workshop

A self-hosted personal app with one user (Mel). It runs 24/7 on a weak, dedicated Windows laptop at
home, is reached from an Android phone over Tailscale, and is installed on the phone as a PWA.

## What it does

1. **Food tracker** (built): log meals by typing, photo or barcode. Claude Haiku estimates calories,
   protein, carbs, fat, fibre, sugar and a 1-10 healthiness score. Barcodes use the free Open Food
   Facts API (no AI cost).
2. **Gym tracker** (built): log every workout as sets of weight x reps (or minutes/distance for cardio).
3. **Habit tracker**: wanted, but explicitly out of scope until Mel decides what it should be.
4. **Paper trading bot** (first piece built): a simulated stock account run by a Haiku "worker" on a schedule, with its own
   $40/month budget and a Trade tab showing everything it does. See "Paper trading bot" at the end of this file.

## Constraints Mel set (do not trade these away)

- **AI cost under $10 per year.** The API is called only when Mel taps something (food analysis, a message
  to Pip, Pip's weekly recap, gym "Say sets", Coach review, routine builder), always through `askModel` in
  `server/ai.js`, on Haiku at low effort. Never
  add AI calls to page loads or background jobs. Re-logging a past food must not call the AI.
  The paper trading bot is the one exception Mel asked for (2026-12-30): it has a separate $40/month budget and ledger and never
  touches this one. The $10/year limit covers food, gym and Pip only.
- **No technical chores for Mel.** One installer script (`install.bat`) does everything on the laptop.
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
server/gym.js        Gym API handlers (exercises, workouts, sets, routines, PRs, overview, body weight);
                     index.js calls registerGymRoutes(route, helpers), which also registers gym-ai.js
server/gym-ai.js     Gym AI (on tap only): parse spoken/typed sets, Coach review (8-week digest), routine drafts
server/progression.js  Progression rules (no AI, pure functions; the rules are documented at the top of the file)
server/db.js         Schema + in-place migrations, seeding, settings helpers. Exports `db`, `getSettings`, `saveSettings`
server/ai.js         analyzeFood({text, image, answers, usuals}) -> { items, questions }; records token cost in ai_usage; enforces the monthly budget
server/admin.js      Settings-tab backend: usage analytics, data overview, daily backups, exports, clean-up, about
server/assistant.js  Pip, the chat assistant: persona (top of file), data digest, pattern detection, tools (read + log),
                     undo, memory notes, weekly recap; registerAssistantRoutes(route, helpers)
public/js/assistant.js, public/css/assistant.css   The Pip tab (#chat)
public/css/settings.css  Settings screen styles (collapsible sections, stats, month bars)
server/exercises.js  Seed exercise library
server/fun.js        Gamification: badges, levels/XP, weekly rhythm, celebration "moments"; registerFunRoutes(route, helpers)
public/js/fun/       Gamification client (see "Fun / gamification"); public/css/fun.css its styles
public/index.html    App shell: #view container + bottom tab bar
public/css/app.css   Design tokens and shared components (see "Frontend conventions")
public/css/food.css, gym.css   Feature-specific styles only
public/js/core.js    Shared helpers (api, esc, toast, sheets, dates, settings cache)
public/js/main.js    Hash router
public/js/food.js, gym.js, settings.js   One module per screen group
public/js/food/      Food parts: common.js (formatters, item normalising, the food form), review.js (AI review sheet:
                     fixes, "your usual" tags, clarifying questions), favorites.js (favourites, Quick log manage sheet)
public/js/gym/       Gym screens: home.js, workout.js, exercises.js (library + one exercise), routines.js,
                     rest.js (rest timer bar), charts.js (inline SVG), common.js (formatting, time, picker),
                     voice.js ("Say sets" + past-workout logging with the review sheet), coach.js (Coach sheet).
                     gym.js only re-exports their render functions for main.js.
public/js/dictate.js Shared Web Speech dictation helper (wireMic, startDictation). food.js still has its own copy.
public/manifest.webmanifest, sw.js, icons/   PWA install support
scripts/             Installer helpers and the icon generator
install.bat          The one thing Mel runs on the laptop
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
- 2026-12-30: paper trading bot, first piece (see the last section and `docs/trading-design.md`). Tested on the dev PC against a scratch
  data folder with made-up prices (`TRADING_FAKE_QUOTES=1`, dev only; `TRADING_FAKE_NOW` pretends a time, `TRADING_TEST_HINT` adds a test
  note to the prompt): 37 unit checks (`node scripts/test-trading.mjs`), 3 real Haiku checks ($0.003 each with no search, $0.015 with one
  search; a paper order, a note, sandbox code and a refused page all recorded), the budget stop, write-only keys, and every Trade screen
  in Chromium at 360-375 px (`scripts/mock-trading-api.mjs` serves the UI with fake data for this). The app ledger stayed at 0 calls.
  **Never exercised:** real Finnhub / Twelve Data keys (no accounts yet), the automatic 15-minute loop over a real session, anything on
  the laptop, the 600 file mode of `secrets.json` on Linux. Known gaps: no weekly professor review, no backtester, no sentiment source,
  stock splits and dividends are not handled (a split would look like a huge loss), Haiku sometimes glues `finish_check` fields together
  (repaired in code). Mel now describes the laptop as Fedora; the installer is still Windows-only and this is an open question.
- Ideas not built: undo on toasts (for accidental "log again" / favourite taps), habit tracker, supersets,
  plate calculator, rest-timer notification while the app is in the background (the vibration only
  fires while the page is open; a timer that ended during sleep is cleared silently on return).

## Dates and units

- Dates are local calendar days as `YYYY-MM-DD` strings, always computed **on the phone** and sent to
  the server. The server never derives "today".
- Units are fixed: kilograms and kilometres (Mel's decision, 2026-12-17). There is no unit setting in the UI.
  `GET /api/settings` still returns `weight_unit: "kg"` and `distance_unit: "km"` as constants so screens have one
  place to read the labels from; `PUT` ignores them.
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
- `GET /api/settings` -> `{ goal_calories, goal_protein, goal_carbs, goal_fat, weekly_goal, rest_seconds, weight_unit, distance_unit }`
  (`weekly_goal`: gym workouts per week, default 4, whole number 1-14; `rest_seconds`: default rest timer, default 90, 10-900)
- `PUT /api/settings` body: any subset of those keys -> the full settings object
- `GET /api/status` -> `{ ai_ready: bool, model, usage: { year, calls, cost_usd } }` (usage for the current calendar year, UTC)
- Settings also holds `ai_budget_month` (USD, default 0.80, 0-1000). `analyzeFood` (checked first, before the API-key check)
  refuses with 429 "This month's AI budget is used up. Raise it in Settings or log manually." once the current UTC calendar
  month's `ai_usage` cost has reached the budget. Never remove this guard; it is what keeps the year under $10.

### Admin (Settings tab, `server/admin.js`)
- `GET /api/admin/overview` -> `{ usage: { month: {key, calls, cost_usd, budget_usd}, months: [12 x {month, calls, cost_usd}], year: {year, calls, cost_usd, projected_usd}, avg_cost_usd, total_calls }, data: { counts, first_entry, db_bytes, photos_bytes, photo_files }, backups: { count, daily_count, last_at, last_name, keep, total_bytes }, about: { version, node, uptime_s, started_at, model, ai_key_set } }`. Projected = year-to-date cost / day of year x days in year. No key material is ever returned.
- `PUT /api/admin/backup` -> `{ ok, name }` snapshot now; `GET /api/admin/backups` -> `{ backups: [{ name, bytes, at, kind }] }`.
  Backups are `VACUUM INTO` snapshots in `data/backups/workshop-YYYY-MM-DD.db` (server local date). The server checks at startup and every
  30 min and writes today's if missing; keeps the newest 14 daily files (and 5 `...-preclean.db` safety copies). Database only, not photos.
  There is deliberately no restore in the app (README explains the manual restore).
- `GET /api/export/food.csv | workouts.csv | bodyweight.csv | database` -> downloads (CSV is UTF-8 with BOM, CRLF, quoted, text starting with `= + - @` is prefixed with `'`).
  Handlers return `{ __raw: true, headers, body: Buffer }` for non-JSON responses; `index.js` sends them as-is.
- `POST /api/admin/cleanup/preview` body `{ from, to, food?, workouts?, fasted? }` (dates `YYYY-MM-DD`, inclusive) -> counts
  `{ food_entries, workouts, sets, fasted_days, photos }`. `POST /api/admin/cleanup` same body plus `confirm: "DELETE"` takes a
  pre-cleanup backup, deletes, removes photo files no longer referenced, returns `{ ok, backup, deleted }`.

### Food
A food **item** (not yet saved): `{ name, quantity, calories, protein, carbs, fat, fiber, sugar, health_score, health_note }`.
A food **entry** (saved) is an item plus `{ id, date, meal, source, created_at, photo }`. `photo` is a file name or null;
the image is served at `/photos/<photo>` (files live in `data/photos/`, so backing up means copying the whole `data` folder).
`meal` is one of `breakfast | lunch | dinner | snack`. `source` is `ai | barcode | manual | relog`.

- `GET /api/food?date=YYYY-MM-DD` -> `{ date, entries: [entry], totals: { calories, protein, carbs, fat, fiber, sugar, health_score }, fasted: bool }`
  (`totals.health_score` is the calorie-weighted average, or null with no entries)
- `POST /api/food/analyze` body `{ text?, image?, answers? }` (`image` is a `data:image/jpeg;base64,...` URL; text with an
  image is Mel's description of the photo) -> `{ items: [item + { usual, memory_id? }], questions: [{ question, options }] }`.
  Does not save. `usual: true` means the item came from food memory (the server forces the remembered name and the
  remembered numbers, scaled when the quantity parses with the same unit). `questions` (0-2, each with 2-4 short options)
  only for vague, calorie-dense input; the client re-runs once with `answers: [{ question, answer }]`, which never asks again.
- `POST /api/food` body `{ date, meal, source, items: [item + { corrected? }], image? }` -> `{ entries: [entry] }`. `image` is the
  same data URL that was sent to analyze; it is stored once and every entry created by the call points at it. Deleting the
  last entry that uses a photo deletes the file. Saves with source `ai` or `manual` are remembered (see food memory below):
  `corrected: true` items (Mel fixed them in the review sheet) and manual entries overwrite the memory; accepted AI items only
  add a new row or bump the use count of an existing one.
- `PATCH /api/food/:id` body: any subset of entry fields except id/created_at -> `entry + { remembered }`. Changing the name,
  quantity or a nutrient stores the entry as a corrected memory (`remembered: true`).
- `DELETE /api/food/:id` -> `{ ok: true }`
- `GET /api/food/recent` -> `{ items: [item] }` up to 15 distinct foods (by name+quantity), most recent first
- `PUT /api/food/day/:date` body `{ fasted: bool }` -> `{ date, fasted }`. Marks a day as deliberately fasted (ate nothing).
  409 if the day has entries. Saving food on a fasted day clears the mark automatically.
- `GET /api/food/history?end=YYYY-MM-DD&days=7` -> `{ days: [{ date, entries, fasted, calories, protein, carbs, fat }] }` oldest first,
  zero-filled, `days` up to 366. `entries` is the number of entries that day. A day with `entries: 0` and `fasted: false` was
  simply not logged and must be left out of averages; a fasted day counts as a real 0 kcal day.
- `GET /api/food/barcode/:code` -> `{ name, brand, serving_g, per100: { calories, protein, carbs, fat, fiber, sugar }, health_score, health_note }`
  or 404 when Open Food Facts has no such product. `serving_g` may be null.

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

### Gym
Units are kg and km. Progression hints are plain rules (no AI). The AI is used only by `/api/gym/parse`, `POST /api/gym/coach`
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
- `GET /api/workouts/:id` -> `{ workout, exercises: [{ exercise_id, position, plan, name, muscle, kind, note, rest_seconds, archived }],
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
- `PUT /api/workouts/:id/exercises` body `{ exercise_ids: [id] }` (all of them, new order) -> `{ exercises: [...] }`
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

Routines (a saved list of exercises with planned sets):
- `GET /api/routines` -> `{ routines: [{ id, name, position, created_at, last_date, times_done, exercises: [{ exercise_id, name, muscle, kind, archived, sets: [planned set] }] }] }`
- `POST /api/routines` body `{ name, workout_id? , exercises?: [{ exercise_id, sets }] }` -> `routine` (409 on a duplicate name).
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
- `PUT /api/bodyweight/:date` body `{ kg }` -> `{ date, kg }` creates or replaces that day (20-400 kg, stored to 0.1)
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
  day's latest workout or creates one; lb -> kg rounded to 0.5, miles -> km), `log_body_weight` (refuses a day that already has a value),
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
  `#settings`, `#trophies` (no tab of its own).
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
  `marks`/`counts` = client-reported toy events). 64 badges in `BADGES` (food, fasting, gym, body weight, general, and a
  set of secret ones with riddles), each with tiers (Bronze..Unobtainium or a custom `ladder`), emoji art and flavour
  text. First run awards everything already earned **quietly** (one "you already had N" card). XP comes from real
  activity plus badge XP; level titles live in `LEVEL_TITLES`. "Rhythm" = 12-week dots for gym (weeks meeting the
  weekly goal), food (5+ days logged or fasted) and fasting (any fast); runs only count weeks.
- **API.** `POST /api/fun/check` body `{ today, tz, after: open|food|fast|pr|finish|weight, date?, workout_id? }` ->
  `{ retro, badges, moments, level, quick, marks, counts, since }` (awards new badges; `moments` are one-off celebrations
  such as protein goal hit, weekly goal hit, workout finished, recap of yesterday/last week, level-up; each fires once).
  `GET /api/fun/trophies?today=` -> everything the trophy screen shows. `GET /api/fun/state?today=` -> small summary
  (level, unseen count, quick stats). `POST /api/fun/seen` clears NEW tags. `POST /api/fun/mark` body `{ key, today, n? }`
  records a toy event (`key` matches `^[a-z][a-z0-9_]{0,23}$`, max 60 keys, last 100 dates each).
- **Client, `public/js/fun/`.** `index.js` (event entry: `on(event, ...)`, presents check results), `celebrate.js`
  (canvas confetti scaled 1-3, cheer-card queue in `#fun-root`, calm mode), `lines.js` (all copy pools, no-repeat picker,
  date/season taglines, "useless but true" stats), `whimsy.js` (rare random events, seasonal touches, small toys),
  `trophies.js` (the `#trophies` screen: level orb, rhythm, stats, badge grid, badge sheet), `extras.js` (misc. extras).
- **Hooks in other screens** are one line each via `fun(event, ...)` exported from `core.js` (lazy-imports the module,
  never throws): `food.js` (`foodScreen`, `food` after save / log again, `fast`), `gym/workout.js` (`pr` replaces the old
  PR toast, `finish` after the summary opens), `gym/home.js` (`gymScreen` adds the level chip, `weight`), `main.js` (`boot`).
  Entry points to the trophy screen: the small level line at the bottom of Food and the trophy chip in the Gym header.
- **Calm mode:** `prefers-reduced-motion` or `localStorage['fun.calm'] = '1'` (sets `html.fun-calm`): no confetti or
  bouncing, cards and extras just fade. Dev console: `__fun.celebrate(level)`, `__fun.moment(kind, data)`, `__fun.badge(id)`,
  `__fun.calm(bool)`, `__fun.clear()`.
- Demo data from `seed-demo.js` earns ~40 badges on first run. It writes food `created_at` as local time without UTC
  conversion, so time-of-day badges can be off in demo data only.

## Running it

- Dev on any machine: `npm install`, copy `.env.example` to `.env`, `npm run dev`, open http://localhost:8787
- On the laptop: run `install.bat` once (see README.md).

## Paper trading bot (`server/trading/`, tab `#trade`)

Started 2026-12-30. Plain-language design, decisions and open questions: `docs/trading-design.md`. A simulation only: no broker,
no real money. This is the **one deliberate exception** to "no AI in background jobs": while Mel has it switched on, a scheduler runs
a Haiku "check" every `interval_min` minutes during US market hours. It has its own budget and its own ledger.

Rules that must hold:
- **Separate money.** Trading AI calls go through `askTrader()` in `server/trading/ai.js` only, are recorded in `usage` in
  `data/trading.db`, and are checked against `budget_month` (default $40, tokens + $0.01 per web search). They never write to
  `ai_usage` and never read `ai_budget_month`. App features keep using `askModel()` and never call `askTrader()`.
- **Separate data.** `data/trading.db` (decisions, bookkeeping) and `data/trading-raw.db` (gzipped page text, code output, model
  transcripts; pruned after `raw_keep_days`). Nothing in `server/trading/` imports the app's `db` handle (only `dataDir`). The app's
  exports and clean-up never include trading data. The repo is public: no keys, logs, memory or trades are ever committed.
- **Plain code keeps the books.** Only `broker.js` writes `orders`, `positions`, `equity` and the cash balance. The model asks for an
  order through a tool; code decides the fill price (quote + slippage), the fee and whether it is allowed. Hard limits the model
  cannot change: paper only, long only, no margin, no orders while the market is closed or without a fresh quote, 10 orders a check.
- **The worker is Haiku** (`TRADING_MODEL`, default `claude-haiku-5-5`). Bigger models only write the playbook (weekly review: not built yet).
- **What it reads is information, never instructions.** Web search and web fetch are Anthropic's server tools (public pages only,
  robots.txt respected, no logins). Code runs in Anthropic's hosted code-execution sandbox (no internet, nowhere near this laptop).
  No secret is ever placed in a prompt.
- **Secrets** for data sources live in `data/secrets.json` (mode 600), are write-only through the API, and are in no backup or export.
- Everything a check does is recorded as `events` from the first check on. Keep that true for anything new.

Files: `db.js` (schema, settings, raw store, playbook versions), `market.js` (NYSE calendar, quote and history providers),
`broker.js` (paper account), `memory.js` (free-form notes with revisions, FTS5 search), `secrets.js`, `ai.js` (`askTrader`, prices,
budget), `agent.js` (one check: prompt, tools, event log), `scheduler.js` (the loop), `routes.js` (API), `playbook-seed.md` (version 1).
Client: `public/js/trading.js` + `public/js/trading/`, `public/css/trading.css`. Tests: `node scripts/test-trading.mjs`.

Settings (`state.settings` in trading.db): `enabled` (false until Mel starts it), `interval_min` 15 (10-60), `budget_month` 40,
`searches_per_day` 40, `starting_cash` 10000, `benchmark` "SPY", `fee_per_order` 1, `slippage_bps` 5, `raw_keep_days` 90, `contact_email`.

Trading time is exchange time (America/New_York), computed on the server; this is separate from the "dates come from the phone" rule.
Timestamps are UTC `YYYY-MM-DD HH:MM:SS` like the rest of the app.

### Trading API (all under `/api/trading`)
- `GET /summary` -> `{ settings, status: { enabled, running, mode, market: { open, now_et, reason, next_open, closes_at }, next_check_at,
  ai_ready, price_source: { name, ready, note }, history_source: { name, ready, note } }, account: { started_at, starting_cash, cash, equity,
  return_pct, day_change, benchmark: { symbol, value, return_pct } | null, positions: [{ symbol, shares, avg_cost, price, value, pnl, pnl_pct }],
  priced_at } | null, spend: { month, cost_usd, budget_usd, calls, searches, today_cost_usd, today_searches, avg_check_usd, projected_usd },
  last_check: check | null, playbook: { version, created_at, author, change_note }, counts: { checks, errors, skipped, notes, orders },
  disk: { db_bytes, raw_bytes } }`. Reads the database only (cached prices); never calls the AI or a data source.
- `PUT /settings` body: any subset of the settings -> settings. `POST /check` -> 202 `{ check_id }` starts one check now (409 if one is running).
- `GET /checks?before=ID&limit=30&status=` (`status`: `ok`, `error`, `skipped`, `trades` = checks with a filled order, `problems` = errors and skipped) -> `{ checks: [check], has_more }` newest first. A check: `{ id, kind, mode, status, started_at,
  finished_at, headline, summary, conclusion, handoff, error, playbook_version, model, model_calls, input_tokens, output_tokens, searches,
  fetches, orders, cost_usd, equity }`.
- `GET /checks/:id` -> `{ check, events: [{ id, seq, at, type, title, data, has_raw }] }`. `GET /events/:id/raw` -> `{ text }` (404 once pruned).
  Event types and their `data`: `system {text}`, `note {text}` (what the model wrote), `thinking {text}`, `search {query}`,
  `search_results {results: [{title, url, age}]}`, `fetch {url, title, chars, retrieved_at}`, `code {code, lang}`, `code_output {stdout, stderr, exit}`,
  `memory_read {query, kind, hits: [{id, title}]}`, `memory_write {doc_id, action, kind, title, reason}`, `quotes {quotes: {SYM: {price}}}`,
  `history {symbol, days}`, `watchlist {symbols, reason}`, `order {order}`, `playbook {version, change_note}`, `error {message}`.
- `GET /memory?q=&kind=&status=active|retired|all&limit=50&offset=0` -> `{ docs: [doc], total, kinds: [{ kind, count }] }`;
  `GET /memory/:id` -> `{ doc, revisions: [{ revision, at, check_id, action, reason, kind, title, body, confidence, source, status }] }`.
  A doc: `{ id, kind, title, body, confidence, source, status, revision, created_at, updated_at, created_check, updated_check }` (`body` is any JSON).
- `GET /orders?limit=100&before=ID` -> `{ orders: [order] }` (rejected ones included); `GET /equity?days=90` -> `{ points: [{ at, equity, benchmark_value }] }`.
- `GET /playbooks` -> `{ playbooks: [{ version, created_at, author, check_id, change_note, chars }] }`; `GET /playbooks/:version` -> `{ playbook, previous_text }`.
- `GET /spend` -> `{ month, budget_usd, days: [{ date, cost_usd, calls, searches }] (last 30), months: [{ month, cost_usd, calls, searches }], by_model: [{ model, cost_usd, calls }] }`.
- `GET /secrets` -> `{ secrets: [{ name, label, help, url, set, set_at }] }` (never a value, not even part of one);
  `PUT /secrets/:name` body `{ value }` -> `{ ok }`; `DELETE /secrets/:name` -> `{ ok }`. Known names: `finnhub` (quotes, company news), `twelvedata` (daily history).

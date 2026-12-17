# Mel's Workshop

A self-hosted personal app with one user (Mel). It runs 24/7 on a weak, dedicated Windows laptop at
home, is reached from an Android phone over Tailscale, and is installed on the phone as a PWA.

## What it does

1. **Food tracker** (built): log meals by typing, photo or barcode. Claude Haiku estimates calories,
   protein, carbs, fat, fibre, sugar and a 1-10 healthiness score. Barcodes use the free Open Food
   Facts API (no AI cost).
2. **Gym tracker** (built): log every workout as sets of weight x reps (or minutes/distance for cardio).
3. **Habit tracker**: wanted, but explicitly out of scope until Mel decides what it should be.

## Constraints Mel set (do not trade these away)

- **AI cost under $10 per year.** Only the food analysis calls the API, on Haiku at low effort. Never
  add AI calls to page loads or background jobs. Re-logging a past food must not call the AI.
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
server/index.js      HTTP server: static files + JSON API (the contract below)
server/db.js         Schema, seeding, settings helpers. Exports `db`, `getSettings`, `saveSettings`
server/ai.js         analyzeFood({text, image}) -> items[]; records token cost in ai_usage
server/exercises.js  Seed exercise library
public/index.html    App shell: #view container + bottom tab bar
public/css/app.css   Design tokens and shared components (see "Frontend conventions")
public/css/food.css, gym.css   Feature-specific styles only
public/js/core.js    Shared helpers (api, esc, toast, sheets, dates, settings cache)
public/js/main.js    Hash router
public/js/food.js, gym.js, settings.js   One module per screen group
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
- `node scripts/seed-demo.js --reset` fills the local database with a fake month for previews. It
  wipes food, workouts and AI usage first. Dev PC only; never run it on the laptop.
- Mel's UI feedback: likes the dark, simple theme; wants it dense (little scrolling). Keep paddings
  tight and prefer inline layouts over stacked ones.
- Ideas not built: undo on toasts (for accidental "log again" taps), body-weight tracking, habit tracker.

## Dates and units

- Dates are local calendar days as `YYYY-MM-DD` strings, always computed **on the phone** and sent to
  the server. The server never derives "today".
- Weights are stored as typed, in the unit from settings (`weight_unit`: `lb` or `kg`). No conversion.
- Food macros are grams; calories are kcal.

## API contract

All JSON. Errors are `{ "error": "human readable message" }` with a 4xx/5xx status. The message is
shown to Mel as-is in a toast, so write it for a person.

### Settings and usage
- `GET /api/settings` -> `{ goal_calories, goal_protein, goal_carbs, goal_fat, weight_unit, distance_unit }`
- `PUT /api/settings` body: any subset of those keys -> the full settings object
- `GET /api/status` -> `{ ai_ready: bool, model, usage: { year, calls, cost_usd } }` (usage for the current calendar year, UTC)

### Food
A food **item** (not yet saved): `{ name, quantity, calories, protein, carbs, fat, fiber, sugar, health_score, health_note }`.
A food **entry** (saved) is an item plus `{ id, date, meal, source, created_at }`.
`meal` is one of `breakfast | lunch | dinner | snack`. `source` is `ai | barcode | manual | relog`.

- `GET /api/food?date=YYYY-MM-DD` -> `{ date, entries: [entry], totals: { calories, protein, carbs, fat, fiber, sugar, health_score } }`
  (`totals.health_score` is the calorie-weighted average, or null with no entries)
- `POST /api/food/analyze` body `{ text?, image? }` (`image` is a `data:image/jpeg;base64,...` URL) -> `{ items: [item] }`. Does not save.
- `POST /api/food` body `{ date, meal, source, items: [item] }` -> `{ entries: [entry] }`
- `PATCH /api/food/:id` body: any subset of entry fields except id/created_at -> `entry`
- `DELETE /api/food/:id` -> `{ ok: true }`
- `GET /api/food/recent` -> `{ items: [item] }` up to 15 distinct foods (by name+quantity), most recent first
- `GET /api/food/history?end=YYYY-MM-DD&days=7` -> `{ days: [{ date, calories, protein, carbs, fat }] }` oldest first, zero-filled
- `GET /api/food/barcode/:code` -> `{ name, brand, serving_g, per100: { calories, protein, carbs, fat, fiber, sugar }, health_score, health_note }`
  or 404 when Open Food Facts has no such product. `serving_g` may be null.

### Gym
An **exercise**: `{ id, name, muscle, kind }` where `kind` is `strength | cardio`.
A **set**: `{ id, workout_id, exercise_id, weight, reps, minutes, distance, created_at }` (unused fields null).

- `GET /api/exercises` -> `{ exercises: [exercise] }` sorted by name
- `POST /api/exercises` body `{ name, muscle?, kind? }` -> `exercise` (409 if the name exists)
- `GET /api/exercises/:id/last?exclude=WORKOUT_ID` -> `{ workout: { id, date } | null, sets: [set] }` the sets from the most recent other workout that used this exercise
- `GET /api/exercises/:id/history` -> `{ exercise, sessions: [{ workout_id, date, sets: [set] }] }` newest first, up to 30 sessions
- `GET /api/workouts` -> `{ workouts: [{ id, date, name, notes, started_at, finished_at, set_count, exercise_count, volume }] }` newest first, up to 200
- `POST /api/workouts` body `{ date, name? }` -> `workout`
- `GET /api/workouts/:id` -> `{ workout, sets: [set + { exercise_name, exercise_kind, exercise_muscle }] }` sets in the order logged
- `PATCH /api/workouts/:id` body any of `{ name, notes, date, finished }` (`finished: true` stamps finished_at, `false` clears it) -> `workout`
- `DELETE /api/workouts/:id` -> `{ ok: true }` (sets cascade)
- `POST /api/workouts/:id/sets` body `{ exercise_id, weight?, reps?, minutes?, distance? }` -> `set`
- `PATCH /api/sets/:id` body any of `{ weight, reps, minutes, distance }` -> `set`
- `DELETE /api/sets/:id` -> `{ ok: true }`

## Frontend conventions

- Screens are ES modules exporting `render(view, params)`; `view` is the `#view` element, already
  emptied. `main.js` maps hashes: `#food`, `#gym`, `#workout/ID`, `#exercise/ID`, `#settings`.
- Import helpers from `./core.js`; do not re-implement fetch, escaping, toasts or sheets.
- Anything that came from the user, the AI or Open Food Facts goes through `esc()` before it touches
  `innerHTML`.
- Use the shared classes in `app.css` (cards, buttons, inputs, list rows, chips, progress bars,
  sheets). Put only feature-specific rules in `food.css` / `gym.css`, and only use the CSS variables
  for colour and spacing.
- Mobile first: design for a 360-430 px wide phone, thumb-reachable primary actions, 44 px minimum
  tap targets, numeric inputs use `inputmode="decimal"` or `"numeric"`.
- No external fonts, CDNs or analytics. The app must work with only the home laptop reachable.

## Running it

- Dev on any machine: `npm install`, copy `.env.example` to `.env`, `npm run dev`, open http://localhost:8787
- On the laptop: run `install.bat` once (see README.md).

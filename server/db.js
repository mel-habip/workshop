import { DatabaseSync } from 'node:sqlite';
import { mkdirSync } from 'node:fs';
import path from 'node:path';
import { EXERCISES } from './exercises.js';

export const dataDir = path.resolve(process.env.DATA_DIR || 'data');
mkdirSync(dataDir, { recursive: true });

export const db = new DatabaseSync(path.join(dataDir, 'workshop.db'));

db.exec(`
  PRAGMA journal_mode = WAL;
  PRAGMA foreign_keys = ON;

  CREATE TABLE IF NOT EXISTS settings (
    key   TEXT PRIMARY KEY,
    value TEXT NOT NULL
  );

  CREATE TABLE IF NOT EXISTS food_entries (
    id           INTEGER PRIMARY KEY,
    date         TEXT NOT NULL,
    meal         TEXT NOT NULL,
    name         TEXT NOT NULL,
    quantity     TEXT NOT NULL DEFAULT '',
    calories     REAL NOT NULL DEFAULT 0,
    protein      REAL NOT NULL DEFAULT 0,
    carbs        REAL NOT NULL DEFAULT 0,
    fat          REAL NOT NULL DEFAULT 0,
    fiber        REAL NOT NULL DEFAULT 0,
    sugar        REAL NOT NULL DEFAULT 0,
    health_score INTEGER,
    health_note  TEXT NOT NULL DEFAULT '',
    source       TEXT NOT NULL DEFAULT 'manual',
    created_at   TEXT NOT NULL DEFAULT (datetime('now'))
  );
  CREATE INDEX IF NOT EXISTS food_entries_date ON food_entries(date);

  CREATE TABLE IF NOT EXISTS fasted_days (
    date TEXT PRIMARY KEY
  );
  CREATE TABLE IF NOT EXISTS fasts (
    id         INTEGER PRIMARY KEY,
    date       TEXT NOT NULL,              -- local day it started, chosen by the phone
    started_at TEXT NOT NULL,              -- UTC
    ended_at   TEXT,                       -- UTC, null while running
    goal_hours INTEGER,                    -- the target Mel picked, null = none
    marked     TEXT NOT NULL DEFAULT '[]', -- days this fast added to fasted_days (removed again with it)
    created_at TEXT NOT NULL DEFAULT (datetime('now'))
  );
  CREATE UNIQUE INDEX IF NOT EXISTS fasts_one_running ON fasts ((1)) WHERE ended_at IS NULL;

  CREATE TABLE IF NOT EXISTS ai_usage (
    id            INTEGER PRIMARY KEY,
    created_at    TEXT NOT NULL DEFAULT (datetime('now')),
    input_tokens  INTEGER NOT NULL,
    output_tokens INTEGER NOT NULL,
    cost_usd      REAL NOT NULL
  );

  CREATE TABLE IF NOT EXISTS exercises (
    id     INTEGER PRIMARY KEY,
    name   TEXT NOT NULL UNIQUE COLLATE NOCASE,
    muscle TEXT NOT NULL DEFAULT '',
    kind   TEXT NOT NULL DEFAULT 'strength'
  );

  CREATE TABLE IF NOT EXISTS workouts (
    id          INTEGER PRIMARY KEY,
    date        TEXT NOT NULL,
    name        TEXT NOT NULL DEFAULT 'Workout',
    notes       TEXT NOT NULL DEFAULT '',
    started_at  TEXT NOT NULL DEFAULT (datetime('now')),
    finished_at TEXT
  );

  CREATE TABLE IF NOT EXISTS workout_sets (
    id          INTEGER PRIMARY KEY,
    workout_id  INTEGER NOT NULL REFERENCES workouts(id) ON DELETE CASCADE,
    exercise_id INTEGER NOT NULL REFERENCES exercises(id),
    weight      REAL,
    reps        INTEGER,
    minutes     REAL,
    distance    REAL,
    created_at  TEXT NOT NULL DEFAULT (datetime('now'))
  );
  CREATE INDEX IF NOT EXISTS workout_sets_workout ON workout_sets(workout_id);
  CREATE INDEX IF NOT EXISTS workout_sets_exercise ON workout_sets(exercise_id);
`);

// Migrations for databases created before a column existed.
const foodCols = db.prepare('PRAGMA table_info(food_entries)').all().map((c) => c.name);
if (!foodCols.includes('photo')) db.exec('ALTER TABLE food_entries ADD COLUMN photo TEXT');

// ----- Food memory and favourites (see server/food.js) -----
db.exec(`
  -- Mel's usual values for a food. key = normalised name (word set), one row per food.
  -- source: 'corrected' (Mel's own numbers; always wins) or 'accepted' (an AI estimate logged unchanged).
  CREATE TABLE IF NOT EXISTS food_memory (
    id           INTEGER PRIMARY KEY,
    key          TEXT NOT NULL UNIQUE,
    name         TEXT NOT NULL,
    quantity     TEXT NOT NULL DEFAULT '',
    calories     REAL NOT NULL DEFAULT 0,
    protein      REAL NOT NULL DEFAULT 0,
    carbs        REAL NOT NULL DEFAULT 0,
    fat          REAL NOT NULL DEFAULT 0,
    fiber        REAL NOT NULL DEFAULT 0,
    sugar        REAL NOT NULL DEFAULT 0,
    health_score INTEGER,
    health_note  TEXT NOT NULL DEFAULT '',
    source       TEXT NOT NULL DEFAULT 'accepted',
    times_used   INTEGER NOT NULL DEFAULT 1,
    last_used    TEXT NOT NULL DEFAULT (date('now')),
    updated_at   TEXT NOT NULL DEFAULT (datetime('now'))
  );

  -- One-tap re-logging without AI. items: JSON array of food items.
  CREATE TABLE IF NOT EXISTS food_favorites (
    id         INTEGER PRIMARY KEY,
    name       TEXT NOT NULL UNIQUE COLLATE NOCASE,
    items      TEXT NOT NULL DEFAULT '[]',
    times_used INTEGER NOT NULL DEFAULT 0,
    last_used  TEXT,
    created_at TEXT NOT NULL DEFAULT (datetime('now'))
  );
`);

export const photoDir = path.join(dataDir, 'photos');
mkdirSync(photoDir, { recursive: true });

// ----- Gym additions (routines, workout exercise order, warm-ups, body weight) -----
const colsOf = (table) => db.prepare(`PRAGMA table_info(${table})`).all().map((c) => c.name);
const hadWorkoutExercises = colsOf('workout_exercises').length > 0;

db.exec(`
  CREATE TABLE IF NOT EXISTS routines (
    id         INTEGER PRIMARY KEY,
    name       TEXT NOT NULL UNIQUE COLLATE NOCASE,
    position   INTEGER NOT NULL DEFAULT 0,
    created_at TEXT NOT NULL DEFAULT (datetime('now'))
  );

  -- sets: JSON array of planned sets [{ weight, reps, minutes, distance, warmup }]
  CREATE TABLE IF NOT EXISTS routine_exercises (
    id          INTEGER PRIMARY KEY,
    routine_id  INTEGER NOT NULL REFERENCES routines(id) ON DELETE CASCADE,
    exercise_id INTEGER NOT NULL REFERENCES exercises(id),
    position    INTEGER NOT NULL,
    sets        TEXT NOT NULL DEFAULT '[]'
  );
  CREATE INDEX IF NOT EXISTS routine_exercises_routine ON routine_exercises(routine_id);

  -- The exercises of a workout in display order. plan: JSON planned sets (same shape) or NULL.
  CREATE TABLE IF NOT EXISTS workout_exercises (
    id          INTEGER PRIMARY KEY,
    workout_id  INTEGER NOT NULL REFERENCES workouts(id) ON DELETE CASCADE,
    exercise_id INTEGER NOT NULL REFERENCES exercises(id),
    position    INTEGER NOT NULL,
    plan        TEXT,
    UNIQUE (workout_id, exercise_id)
  );

  CREATE TABLE IF NOT EXISTS body_weight (
    date TEXT PRIMARY KEY,
    kg   REAL NOT NULL
  );

  -- Gym coach reviews (AI, made on tap). review: JSON { headline, going_well, stalling, neglected, next_session }.
  -- ref_date is the phone's "today" when it was asked. gym-ai.js keeps the newest 20.
  CREATE TABLE IF NOT EXISTS gym_reviews (
    id         INTEGER PRIMARY KEY,
    created_at TEXT NOT NULL DEFAULT (datetime('now')),
    ref_date   TEXT NOT NULL,
    review     TEXT NOT NULL
  );
`);

const exerciseCols = colsOf('exercises');
if (!exerciseCols.includes('note')) db.exec("ALTER TABLE exercises ADD COLUMN note TEXT NOT NULL DEFAULT ''");
if (!exerciseCols.includes('rest_seconds')) db.exec('ALTER TABLE exercises ADD COLUMN rest_seconds INTEGER');
if (!exerciseCols.includes('archived')) db.exec('ALTER TABLE exercises ADD COLUMN archived INTEGER NOT NULL DEFAULT 0');
// superset: neighbours with the same number are done back to back (public/js/gym/superset.js); NULL = on its own.
for (const t of ['workout_exercises', 'routine_exercises']) {
  if (!colsOf(t).includes('superset')) db.exec(`ALTER TABLE ${t} ADD COLUMN superset INTEGER`);
}
if (!colsOf('workout_sets').includes('warmup')) db.exec('ALTER TABLE workout_sets ADD COLUMN warmup INTEGER NOT NULL DEFAULT 0');
if (!colsOf('workouts').includes('routine_id')) {
  db.exec('ALTER TABLE workouts ADD COLUMN routine_id INTEGER REFERENCES routines(id) ON DELETE SET NULL');
}
if (!hadWorkoutExercises) {
  // Older databases kept exercise order implicitly (first set logged). Make it explicit once.
  db.exec(`
    INSERT OR IGNORE INTO workout_exercises (workout_id, exercise_id, position)
    SELECT workout_id, exercise_id, ROW_NUMBER() OVER (PARTITION BY workout_id ORDER BY MIN(id))
    FROM workout_sets GROUP BY workout_id, exercise_id;
  `);
}

const seed = db.prepare('INSERT OR IGNORE INTO exercises (name, muscle, kind) VALUES (?, ?, ?)');
for (const [name, muscle, kind] of EXERCISES) seed.run(name, muscle, kind || 'strength');

export const DEFAULT_SETTINGS = {
  goal_calories: 2200,
  goal_protein: 150,
  goal_carbs: 220,
  goal_fat: 70,
  weekly_goal: 4,   // gym: workouts per week
  rest_seconds: 90, // gym: default rest timer
  weight_unit: 'lb', // gym weights as typed and shown: 'kg' | 'lb' (stored in kg either way)
  body_unit: 'kg',   // body weight as typed and shown: 'kg' | 'lb' (stored in kg either way)
  ai_budget_month: 0.8, // USD: food analysis is refused once this calendar month's AI cost reaches it
};

// Distance is always kilometres. Food is always grams.
const FIXED_UNITS = { distance_unit: 'km' };

export function getSettings() {
  const out = { ...DEFAULT_SETTINGS };
  for (const row of db.prepare('SELECT key, value FROM settings').all()) {
    if (row.key in out) out[row.key] = JSON.parse(row.value);
  }
  return { ...out, ...FIXED_UNITS };
}

export function saveSettings(patch) {
  const stmt = db.prepare(
    'INSERT INTO settings (key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value',
  );
  for (const [key, value] of Object.entries(patch)) {
    if (!(key in DEFAULT_SETTINGS)) continue;
    const def = DEFAULT_SETTINGS[key];
    const clean = typeof def === 'number' ? Number(value) : String(value);
    if (typeof clean === 'number' && !Number.isFinite(clean)) continue;
    stmt.run(key, JSON.stringify(clean));
  }
  return getSettings();
}

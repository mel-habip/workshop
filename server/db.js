import { DatabaseSync } from 'node:sqlite';
import { mkdirSync } from 'node:fs';
import path from 'node:path';
import { EXERCISES } from './exercises.js';

const dataDir = path.resolve(process.env.DATA_DIR || 'data');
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

const seed = db.prepare('INSERT OR IGNORE INTO exercises (name, muscle, kind) VALUES (?, ?, ?)');
for (const [name, muscle, kind] of EXERCISES) seed.run(name, muscle, kind || 'strength');

export const DEFAULT_SETTINGS = {
  goal_calories: 2200,
  goal_protein: 150,
  goal_carbs: 220,
  goal_fat: 70,
  weight_unit: 'lb',
  distance_unit: 'km',
};

export function getSettings() {
  const out = { ...DEFAULT_SETTINGS };
  for (const row of db.prepare('SELECT key, value FROM settings').all()) {
    if (row.key in out) out[row.key] = JSON.parse(row.value);
  }
  return out;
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

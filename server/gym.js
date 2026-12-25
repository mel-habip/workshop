// Gym API: exercises, workouts, sets, routines, personal records, progression hints, the home overview
// and body weight. index.js owns the HTTP plumbing and passes its router and validation helpers to
// registerGymRoutes(), which also registers the AI routes from gym-ai.js.
import { db, getSettings } from './db.js';
import { suggestProgression } from './progression.js';
import { registerGymAiRoutes } from './gym-ai.js';
import { tidySupersets } from '../public/js/gym/superset.js';

let HttpError, bad, notFound, reqDate, reqId, num, optNum, str, obj, plain;

const KINDS = ['strength', 'cardio'];
const SET_NUMS = ['weight', 'reps', 'minutes', 'distance'];

/* ---------- timestamps ----------
   started_at / finished_at / created_at are stored as UTC in SQLite's "YYYY-MM-DD HH:MM:SS" form (what
   datetime('now') writes). The API returns them in that form; clients parse them as UTC. Clients send
   new values as ISO 8601 strings with a zone (e.g. from Date.toISOString()). */
const SQL_TS = /^\d{4}-\d{2}-\d{2} \d{2}:\d{2}:\d{2}$/;
const tsMs = (s) => (s ? Date.parse(SQL_TS.test(s) ? `${s.replace(' ', 'T')}Z` : s) : NaN);
const toSqlTs = (ms) => new Date(ms).toISOString().slice(0, 19).replace('T', ' ');
function reqTs(v, field) {
  if (typeof v !== 'string' || !/T\d{2}:\d{2}(:\d{2}(\.\d+)?)?(Z|[+-]\d{2}:?\d{2})$/.test(v) || Number.isNaN(Date.parse(v))) {
    throw bad(`${field} must be a time with a time zone, like 2026-12-15T08:30:00Z.`);
  }
  return toSqlTs(Date.parse(v));
}

/* ---------- date strings (pure arithmetic; the phone always says what "today" is) ---------- */
const addDays = (s, n) => new Date(Date.parse(`${s}T00:00:00Z`) + n * 864e5).toISOString().slice(0, 10);
const mondayOf = (s) => addDays(s, -((new Date(`${s}T00:00:00Z`).getUTCDay() + 6) % 7));

/* ---------- row mappers ---------- */
const getWorkoutRow = (id) => db.prepare('SELECT * FROM workouts WHERE id = ?').get(id);
const getSetRow = (id) => db.prepare('SELECT * FROM workout_sets WHERE id = ?').get(id);
const getExerciseRow = (id) => db.prepare('SELECT * FROM exercises WHERE id = ?').get(id);

function durationOf(w) {
  if (!w.finished_at) return null;
  const d = (tsMs(w.finished_at) - tsMs(w.started_at)) / 1000;
  return Number.isFinite(d) ? Math.max(0, Math.round(d)) : null;
}
const workoutOut = (w) => (w ? { ...plain(w), duration_s: durationOf(w) } : w);
const setOut = (s, pr) => ({ ...plain(s), warmup: Boolean(s.warmup), ...(pr ? { pr } : {}) });
const exerciseOut = (e) => {
  const o = plain(e);
  o.archived = Boolean(o.archived);
  return o;
};

function parsePlan(text) {
  if (text == null) return null;
  try {
    const a = JSON.parse(text);
    return Array.isArray(a) && a.length ? a : null;
  } catch {
    return null;
  }
}
const planOf = (s) => ({
  weight: s.weight ?? null, reps: s.reps ?? null, minutes: s.minutes ?? null, distance: s.distance ?? null, warmup: Boolean(s.warmup),
});

function cleanSetFields(b) {
  const out = {};
  for (const k of SET_NUMS) {
    if (!(k in b)) continue;
    const v = optNum(b[k], k);
    if (k === 'reps' && v != null && !Number.isInteger(v)) throw bad('reps must be a whole number.');
    out[k] = v;
  }
  if ('warmup' in b) {
    if (typeof b.warmup !== 'boolean') throw bad('warmup must be true or false.');
    out.warmup = b.warmup ? 1 : 0;
  }
  return out;
}

function cleanPlan(raw) {
  if (raw == null) return [];
  if (!Array.isArray(raw)) throw bad('sets must be a list.');
  if (raw.length > 30) throw bad('An exercise can have at most 30 planned sets.');
  return raw.map((p) => planOf(cleanSetFields(obj(p))));
}

function tx(fn) {
  db.exec('BEGIN');
  try {
    const r = fn();
    db.exec('COMMIT');
    return r;
  } catch (err) {
    db.exec('ROLLBACK');
    throw err;
  }
}

/* ---------- personal records ----------
   Computed on read, so editing or deleting a set can never leave a stale badge. Sets are replayed in
   workout order (date, start time, id; then set id). A working set (never a warm-up) is a PR when it
   strictly beats every earlier working set of the same exercise, and the exercise has been done in at
   least one earlier workout (so the very first session does not light up). Types:
   weight (heaviest), e1rm (Epley: w * (1 + reps / 30), reps 1 = w), reps (most reps at that exact
   weight, including bodyweight), distance (longest single set), minutes (longest single set). */
export const e1rm = (w, r) => (w > 0 && r > 0 ? (r === 1 ? w : w * (1 + r / 30)) : 0);

export function computePrs(exerciseIds = null) {
  const bySet = new Map();
  const byWorkout = new Map();
  if (exerciseIds && !exerciseIds.length) return { bySet, byWorkout };
  const where = exerciseIds ? `WHERE s.exercise_id IN (${exerciseIds.map(() => '?').join(',')})` : '';
  const rows = db.prepare(
    `SELECT s.id, s.workout_id, s.exercise_id, s.weight, s.reps, s.minutes, s.distance, s.warmup
     FROM workout_sets s JOIN workouts w ON w.id = s.workout_id ${where}
     ORDER BY w.date, w.started_at, w.id, s.id`,
  ).all(...(exerciseIds || []));
  const bests = new Map();
  for (const s of rows) {
    if (s.warmup) continue;
    let b = bests.get(s.exercise_id);
    if (!b) bests.set(s.exercise_id, (b = { workout: null, prior: 0, weight: 0, e1rm: 0, reps: new Map(), distance: 0, minutes: 0 }));
    if (b.workout !== s.workout_id) {
      if (b.workout !== null) b.prior++;
      b.workout = s.workout_id;
    }
    // Compared to 2 decimals of a kg, so a weight that went through pounds and back still matches.
    const w = Math.round((s.weight || 0) * 100) / 100;
    const r = s.reps || 0;
    const e = e1rm(w, r);
    const key = Math.round(w * 100);
    const d = s.distance || 0;
    const m = s.minutes || 0;
    const types = [];
    if (b.prior > 0) {
      if (w > b.weight) types.push('weight');
      if (e > b.e1rm) types.push('e1rm');
      if (r > 0 && b.reps.has(key) && r > b.reps.get(key)) types.push('reps');
      if (d > b.distance) types.push('distance');
      if (m > b.minutes) types.push('minutes');
    }
    b.weight = Math.max(b.weight, w);
    b.e1rm = Math.max(b.e1rm, e);
    if (r > 0) b.reps.set(key, Math.max(b.reps.get(key) || 0, r));
    b.distance = Math.max(b.distance, d);
    b.minutes = Math.max(b.minutes, m);
    if (types.length) {
      bySet.set(s.id, types);
      byWorkout.set(s.workout_id, (byWorkout.get(s.workout_id) || 0) + 1);
    }
  }
  return { bySet, byWorkout };
}

/** { setId: [types] } for every PR set in one workout. */
function workoutPrs(workoutId) {
  const exIds = db.prepare('SELECT DISTINCT exercise_id FROM workout_sets WHERE workout_id = ?').all(workoutId).map((r) => r.exercise_id);
  const { bySet } = computePrs(exIds);
  const out = {};
  for (const { id } of db.prepare('SELECT id FROM workout_sets WHERE workout_id = ?').all(workoutId)) {
    if (bySet.has(id)) out[id] = bySet.get(id);
  }
  return out;
}

/* ---------- exercises ---------- */

const EXERCISE_STATS = `
  SELECT e.id, e.name, e.muscle, e.kind, e.note, e.rest_seconds, e.archived,
    MAX(w.date) AS last_date,
    COUNT(DISTINCT s.workout_id) AS sessions,
    MAX(CASE WHEN s.warmup = 0 THEN s.weight END) AS best_weight,
    MAX(CASE WHEN s.warmup = 0 AND s.weight > 0 AND s.reps > 0
             THEN CASE WHEN s.reps = 1 THEN s.weight ELSE s.weight * (1 + s.reps / 30.0) END END) AS best_e1rm,
    MAX(CASE WHEN s.warmup = 0 THEN s.reps END) AS best_reps,
    MAX(CASE WHEN s.warmup = 0 THEN s.distance END) AS best_distance,
    MAX(CASE WHEN s.warmup = 0 THEN s.minutes END) AS best_minutes
  FROM exercises e
  LEFT JOIN workout_sets s ON s.exercise_id = e.id
  LEFT JOIN workouts w ON w.id = s.workout_id`;

function listExercises() {
  const rows = db.prepare(`${EXERCISE_STATS} GROUP BY e.id ORDER BY e.name COLLATE NOCASE`).all();
  return { exercises: rows.map(exerciseOut) };
}

function cleanExerciseFields(b, current) {
  const next = {};
  if ('name' in b) {
    next.name = str(b.name, 'name');
    if (!next.name) throw bad('Give the exercise a name.');
    if (next.name.length > 80) throw bad('That name is too long.');
    const clash = db.prepare('SELECT id FROM exercises WHERE name = ?').get(next.name);
    if (clash && clash.id !== current?.id) throw new HttpError(409, `An exercise called "${next.name}" already exists.`);
  }
  if ('muscle' in b) next.muscle = str(b.muscle ?? '', 'muscle').slice(0, 40);
  if ('kind' in b) {
    if (!KINDS.includes(b.kind)) throw bad('Kind must be strength or cardio.');
    next.kind = b.kind;
  }
  if ('note' in b) next.note = str(b.note ?? '', 'note').slice(0, 300);
  if ('rest_seconds' in b) {
    const v = optNum(b.rest_seconds, 'rest_seconds');
    if (v != null && (!Number.isInteger(v) || v < 10 || v > 900)) throw bad('Rest must be between 10 and 900 seconds.');
    next.rest_seconds = v;
  }
  if ('archived' in b) {
    if (typeof b.archived !== 'boolean') throw bad('archived must be true or false.');
    next.archived = b.archived ? 1 : 0;
  }
  return next;
}

function createExercise({ body }) {
  const b = obj(body);
  const f = cleanExerciseFields({ name: b.name ?? '', ...b });
  const r = db.prepare('INSERT INTO exercises (name, muscle, kind, note, rest_seconds) VALUES (?, ?, ?, ?, ?)')
    .run(f.name, f.muscle ?? '', f.kind ?? 'strength', f.note ?? '', f.rest_seconds ?? null);
  return [201, exerciseOut(getExerciseRow(Number(r.lastInsertRowid)))];
}

function patchExercise({ params, body }) {
  const id = reqId(params.id, 'Exercise');
  const cur = getExerciseRow(id);
  if (!cur) throw notFound('Exercise');
  const next = cleanExerciseFields(obj(body), cur);
  if (next.kind && next.kind !== cur.kind && db.prepare('SELECT 1 FROM workout_sets WHERE exercise_id = ? LIMIT 1').get(id)) {
    throw new HttpError(409, 'This exercise already has logged sets, so its kind cannot change. Create a new exercise instead.');
  }
  const keys = Object.keys(next);
  if (keys.length) db.prepare(`UPDATE exercises SET ${keys.map((k) => `${k} = ?`).join(', ')} WHERE id = ?`).run(...keys.map((k) => next[k]), id);
  return exerciseOut(getExerciseRow(id));
}

function lastForExercise({ params, query }) {
  const id = reqId(params.id, 'Exercise');
  if (!getExerciseRow(id)) throw notFound('Exercise');
  const ex = query.get('exclude');
  const exclude = ex && /^\d+$/.test(ex) ? Number(ex) : -1;
  const workout = db.prepare(
    `SELECT w.id, w.date FROM workouts w
     WHERE w.id != ? AND EXISTS (SELECT 1 FROM workout_sets s WHERE s.workout_id = w.id AND s.exercise_id = ?)
     ORDER BY w.date DESC, w.started_at DESC, w.id DESC LIMIT 1`,
  ).get(exclude, id);
  if (!workout) return { workout: null, sets: [] };
  const sets = db.prepare('SELECT * FROM workout_sets WHERE workout_id = ? AND exercise_id = ? ORDER BY id').all(workout.id, id);
  return { workout: plain(workout), sets: sets.map((s) => setOut(s)) };
}

/**
 * Sessions of one exercise, oldest first: [{ workout_id, date, sets: [{ weight, reps, minutes, distance, warmup }] }].
 * `before` (a workout row) keeps only workouts ordered before it (date, start time, id), so an old workout
 * opened for editing is compared with what came before it, not after. `limit` keeps the newest N.
 */
export function exerciseSessions(exerciseId, { before = null, limit = 12 } = {}) {
  const cond = before ? 'AND (w.date < ? OR (w.date = ? AND (w.started_at < ? OR (w.started_at = ? AND w.id < ?))))' : '';
  const args = before ? [before.date, before.date, before.started_at, before.started_at, before.id] : [];
  const rows = db.prepare(
    `SELECT w.id, w.date FROM workouts w
     WHERE EXISTS (SELECT 1 FROM workout_sets s WHERE s.workout_id = w.id AND s.exercise_id = ?) ${cond}
     ORDER BY w.date DESC, w.started_at DESC, w.id DESC LIMIT ?`,
  ).all(exerciseId, ...args, limit);
  const setsStmt = db.prepare('SELECT weight, reps, minutes, distance, warmup FROM workout_sets WHERE workout_id = ? AND exercise_id = ? ORDER BY id');
  return rows.reverse().map((w) => ({
    workout_id: w.id,
    date: w.date,
    sets: setsStmt.all(w.id, exerciseId).map((s) => ({ ...plain(s), warmup: Boolean(s.warmup) })),
  }));
}

/** Progression hints (server/progression.js, no AI) for each exercise of a workout, against earlier sessions. */
function workoutSuggestions({ params, query }) {
  const id = reqId(params.id, 'Workout');
  const w = getWorkoutRow(id);
  if (!w) throw notFound('Workout');
  const only = query.get('exercise_id');
  const out = {};
  const unit = getSettings().weight_unit;
  for (const we of workoutExercises(id)) {
    if (only && String(we.exercise_id) !== only) continue;
    out[we.exercise_id] = suggestProgression({
      kind: we.kind, name: we.name, today: w.date, plan: we.plan, unit,
      sessions: exerciseSessions(we.exercise_id, { before: w }),
    });
  }
  return { suggestions: out };
}

function exerciseHistory({ params }) {
  const id = reqId(params.id, 'Exercise');
  const exercise = getExerciseRow(id);
  if (!exercise) throw notFound('Exercise');
  const workouts = db.prepare(
    `SELECT w.id, w.date, w.name FROM workouts w
     WHERE EXISTS (SELECT 1 FROM workout_sets s WHERE s.workout_id = w.id AND s.exercise_id = ?)
     ORDER BY w.date DESC, w.started_at DESC, w.id DESC LIMIT 500`,
  ).all(id);
  const { bySet } = computePrs([id]);
  const setsStmt = db.prepare('SELECT * FROM workout_sets WHERE workout_id = ? AND exercise_id = ? ORDER BY id');
  return {
    exercise: exerciseOut(exercise),
    sessions: workouts.map((w) => ({
      workout_id: w.id, date: w.date, name: w.name,
      sets: setsStmt.all(w.id, id).map((s) => setOut(s, bySet.get(s.id) || [])),
    })),
  };
}

/* ---------- workouts ---------- */

function listWorkouts() {
  const rows = db.prepare(
    `SELECT w.id, w.date, w.name, w.notes, w.started_at, w.finished_at, w.routine_id,
            SUM(CASE WHEN s.id IS NOT NULL AND s.warmup = 0 THEN 1 ELSE 0 END) AS set_count,
            COUNT(DISTINCT s.exercise_id) AS exercise_count,
            COALESCE(SUM(CASE WHEN s.warmup = 0 THEN s.weight * s.reps END), 0) AS volume,
            (SELECT GROUP_CONCAT(name, '|') FROM (
               SELECT e.name FROM workout_exercises we JOIN exercises e ON e.id = we.exercise_id
               WHERE we.workout_id = w.id
                 AND EXISTS (SELECT 1 FROM workout_sets x WHERE x.workout_id = w.id AND x.exercise_id = we.exercise_id)
               ORDER BY we.position)) AS exercise_names
     FROM workouts w LEFT JOIN workout_sets s ON s.workout_id = w.id
     GROUP BY w.id ORDER BY w.date DESC, w.started_at DESC, w.id DESC LIMIT 500`,
  ).all();
  const { byWorkout } = computePrs();
  return {
    workouts: rows.map((r) => ({
      ...workoutOut(r),
      exercise_names: r.exercise_names ? r.exercise_names.split('|') : [],
      pr_count: byWorkout.get(r.id) || 0,
    })),
  };
}

const insertWorkoutExercise = () => db.prepare(
  `INSERT OR IGNORE INTO workout_exercises (workout_id, exercise_id, position, plan, superset)
   VALUES (?, ?, (SELECT COALESCE(MAX(position), 0) + 1 FROM workout_exercises WHERE workout_id = ?), ?, ?)`,
);

/** Validate a list of new sets ({ exercise_id, weight?, reps?, minutes?, distance?, warmup? }) for a bulk insert. */
function cleanSetList(raw) {
  if (!Array.isArray(raw) || !raw.length) throw bad('Add at least one set.');
  if (raw.length > 100) throw bad('That is more than 100 sets at once.');
  return raw.map((x) => {
    const s = obj(x);
    const ex = Number.isInteger(s.exercise_id) ? getExerciseRow(s.exercise_id) : null;
    if (!ex) throw notFound('Exercise');
    const f = cleanSetFields(s);
    if (ex.kind === 'cardio' ? !(f.minutes > 0 || f.distance > 0) : !(f.reps > 0)) {
      throw bad(ex.kind === 'cardio' ? `${ex.name} needs minutes or a distance.` : `${ex.name} needs the reps for every set.`);
    }
    return { exercise_id: ex.id, ...f };
  });
}

/** Insert validated sets (call inside tx). Returns the new set ids in order. */
function insertSets(workoutId, list) {
  const addEx = insertWorkoutExercise();
  const ins = db.prepare('INSERT INTO workout_sets (workout_id, exercise_id, weight, reps, minutes, distance, warmup) VALUES (?, ?, ?, ?, ?, ?, ?)');
  return list.map((f) => {
    addEx.run(workoutId, f.exercise_id, workoutId, null, null);
    return Number(ins.run(workoutId, f.exercise_id, f.weight ?? null, f.reps ?? null, f.minutes ?? null, f.distance ?? null, f.warmup ?? 0).lastInsertRowid);
  });
}

function createWorkout({ body }) {
  const b = obj(body);
  const date = reqDate(b.date);
  let name = b.name == null ? '' : str(b.name, 'name');
  let routineId = null;
  let plans = []; // [[exerciseId, plan|null, superset|null]]
  // Logging a workout after the fact (e.g. dictated): its sets and times can come with it.
  const sets = b.sets == null ? null : cleanSetList(b.sets);
  const startedAt = b.started_at == null ? null : reqTs(b.started_at, 'started_at');
  const finishedAt = b.finished_at == null ? null : reqTs(b.finished_at, 'finished_at');
  if (finishedAt && tsMs(finishedAt) < tsMs(startedAt ?? toSqlTs(Date.now()))) throw bad('The finish time cannot be before the start time.');

  if (b.routine_id != null) {
    const r = db.prepare('SELECT * FROM routines WHERE id = ?').get(reqId(b.routine_id, 'Routine'));
    if (!r) throw notFound('Routine');
    routineId = r.id;
    name ||= r.name;
    plans = db.prepare('SELECT exercise_id, sets, superset FROM routine_exercises WHERE routine_id = ? ORDER BY position, id').all(r.id)
      .map((x) => [x.exercise_id, parsePlan(x.sets), x.superset]);
  } else if (b.repeat_of != null) {
    const src = getWorkoutRow(reqId(b.repeat_of, 'Workout'));
    if (!src) throw notFound('Workout');
    routineId = src.routine_id ?? null;
    name ||= src.name;
    const setsStmt = db.prepare('SELECT * FROM workout_sets WHERE workout_id = ? AND exercise_id = ? ORDER BY id');
    plans = db.prepare('SELECT exercise_id, plan, superset FROM workout_exercises WHERE workout_id = ? ORDER BY position, id').all(src.id)
      .map((x) => {
        const sets = setsStmt.all(src.id, x.exercise_id);
        return [x.exercise_id, sets.length ? sets.map(planOf) : parsePlan(x.plan), x.superset];
      });
  }

  return tx(() => {
    const r = db.prepare(
      "INSERT INTO workouts (date, name, routine_id, started_at, finished_at) VALUES (?, ?, ?, COALESCE(?, datetime('now')), ?)",
    ).run(date, name || 'Workout', routineId, startedAt, finishedAt);
    const id = Number(r.lastInsertRowid);
    const ins = insertWorkoutExercise();
    for (const [exId, plan, superset] of plans) ins.run(id, exId, id, plan ? JSON.stringify(plan) : null, superset ?? null);
    if (sets) insertSets(id, sets);
    return [201, workoutOut(getWorkoutRow(id))];
  });
}

function workoutExercises(workoutId) {
  return tidySupersets(db.prepare(
    `SELECT we.exercise_id, we.position, we.plan, we.superset, e.name, e.muscle, e.kind, e.note, e.rest_seconds, e.archived
     FROM workout_exercises we JOIN exercises e ON e.id = we.exercise_id
     WHERE we.workout_id = ? ORDER BY we.position, we.id`,
  ).all(workoutId).map((r) => ({ ...plain(r), plan: parsePlan(r.plan), archived: Boolean(r.archived) })));
}

function showWorkout({ params }) {
  const id = reqId(params.id, 'Workout');
  const workout = getWorkoutRow(id);
  if (!workout) throw notFound('Workout');
  const prs = workoutPrs(id);
  const sets = db.prepare(
    `SELECT s.*, e.name AS exercise_name, e.kind AS exercise_kind, e.muscle AS exercise_muscle
     FROM workout_sets s JOIN exercises e ON e.id = s.exercise_id WHERE s.workout_id = ? ORDER BY s.id`,
  ).all(id);
  return { workout: workoutOut(workout), exercises: workoutExercises(id), sets: sets.map((s) => setOut(s, prs[s.id] || [])) };
}

function patchWorkout({ params, body }) {
  const id = reqId(params.id, 'Workout');
  const cur = getWorkoutRow(id);
  if (!cur) throw notFound('Workout');
  const b = obj(body);
  const next = {};
  if ('name' in b) next.name = str(b.name, 'name') || 'Workout';
  if ('notes' in b) next.notes = str(b.notes, 'notes');
  if ('date' in b) next.date = reqDate(b.date);
  if ('started_at' in b) next.started_at = reqTs(b.started_at, 'started_at');
  if ('finished_at' in b) next.finished_at = b.finished_at == null ? null : reqTs(b.finished_at, 'finished_at');
  if ('finished' in b) {
    if (typeof b.finished !== 'boolean') throw bad('finished must be true or false.');
    if (!('finished_at' in b)) next.finished_at = b.finished ? toSqlTs(Date.now()) : null;
  }
  const start = next.started_at ?? cur.started_at;
  const end = 'finished_at' in next ? next.finished_at : cur.finished_at;
  if (end && tsMs(end) < tsMs(start)) throw bad('The finish time cannot be before the start time.');
  const keys = Object.keys(next);
  if (keys.length) db.prepare(`UPDATE workouts SET ${keys.map((k) => `${k} = ?`).join(', ')} WHERE id = ?`).run(...keys.map((k) => next[k]), id);
  return workoutOut(getWorkoutRow(id));
}

function deleteWorkout({ params }) {
  const id = reqId(params.id, 'Workout');
  if (db.prepare('DELETE FROM workouts WHERE id = ?').run(id).changes === 0) throw notFound('Workout');
  return { ok: true };
}

function addWorkoutExercise({ params, body }) {
  const id = reqId(params.id, 'Workout');
  if (!getWorkoutRow(id)) throw notFound('Workout');
  const exId = Number.isInteger(obj(body).exercise_id) ? body.exercise_id : null;
  if (exId == null || !getExerciseRow(exId)) throw notFound('Exercise');
  const r = insertWorkoutExercise().run(id, exId, id, null, null);
  const row = workoutExercises(id).find((x) => x.exercise_id === exId);
  return r.changes ? [201, row] : row;
}

function orderWorkoutExercises({ params, body }) {
  const id = reqId(params.id, 'Workout');
  if (!getWorkoutRow(id)) throw notFound('Workout');
  const { exercise_ids: ids, supersets } = obj(body);
  const rows = workoutExercises(id);
  const current = rows.map((x) => x.exercise_id);
  if (!Array.isArray(ids) || ids.length !== current.length || [...ids].sort().join() !== [...current].sort().join()) {
    throw bad('exercise_ids must list every exercise of the workout exactly once.');
  }
  const group = new Map(rows.map((x) => [x.exercise_id, x.superset]));
  if (supersets !== undefined) {
    if (!Array.isArray(supersets)) throw bad('supersets must be a list of exercise groups.');
    group.clear();
    supersets.forEach((g, n) => {
      if (!Array.isArray(g) || g.length < 2) throw bad('A superset needs at least two exercises.');
      const at = ids.indexOf(g[0]);
      if (at < 0 || g.some((exId, i) => ids[at + i] !== exId || group.has(exId))) {
        throw bad('The exercises of a superset must be next to each other, each in one superset only.');
      }
      for (const exId of g) group.set(exId, n + 1);
    });
  }
  const next = tidySupersets(ids.map((exId) => ({ exercise_id: exId, superset: group.get(exId) ?? null })));
  const upd = db.prepare('UPDATE workout_exercises SET position = ?, superset = ? WHERE workout_id = ? AND exercise_id = ?');
  tx(() => next.forEach((x, i) => upd.run(i + 1, x.superset, id, x.exercise_id)));
  return { exercises: workoutExercises(id) };
}

function removeWorkoutExercise({ params }) {
  const id = reqId(params.id, 'Workout');
  const exId = reqId(params.exerciseId, 'Exercise');
  if (!getWorkoutRow(id)) throw notFound('Workout');
  const n = tx(() => {
    db.prepare('DELETE FROM workout_sets WHERE workout_id = ? AND exercise_id = ?').run(id, exId);
    return db.prepare('DELETE FROM workout_exercises WHERE workout_id = ? AND exercise_id = ?').run(id, exId).changes;
  });
  if (!n) throw notFound('Exercise in this workout');
  return { ok: true, workout_prs: workoutPrs(id) };
}

function workoutTotals(workoutId) {
  return db.prepare(
    `SELECT SUM(CASE WHEN warmup = 0 THEN 1 ELSE 0 END) AS sets, SUM(warmup) AS warmup_sets,
            COUNT(DISTINCT exercise_id) AS exercises,
            COALESCE(SUM(CASE WHEN warmup = 0 THEN weight * reps END), 0) AS volume,
            COALESCE(SUM(CASE WHEN warmup = 0 THEN distance END), 0) AS distance
     FROM workout_sets WHERE workout_id = ?`,
  ).get(workoutId);
}

function workoutSummary({ params }) {
  const id = reqId(params.id, 'Workout');
  const w = getWorkoutRow(id);
  if (!w) throw notFound('Workout');
  const prs = workoutPrs(id);
  const prSets = db.prepare(
    `SELECT s.*, e.name AS exercise_name, e.kind AS exercise_kind FROM workout_sets s JOIN exercises e ON e.id = s.exercise_id
     WHERE s.workout_id = ? ORDER BY s.id`,
  ).all(id).filter((s) => prs[s.id]).map((s) => setOut(s, prs[s.id]));
  const prev = db.prepare(
    `SELECT * FROM workouts p
     WHERE p.id != ? AND (p.routine_id = ? OR p.name = ? COLLATE NOCASE)
       AND (p.date < ? OR (p.date = ? AND p.started_at < ?))
       AND EXISTS (SELECT 1 FROM workout_sets s WHERE s.workout_id = p.id)
     ORDER BY p.date DESC, p.started_at DESC LIMIT 1`,
  ).get(id, w.routine_id ?? -1, w.name, w.date, w.date, w.started_at);
  const t = workoutTotals(id);
  const tp = prev ? workoutTotals(prev.id) : null;
  return {
    workout: workoutOut(w),
    duration_s: durationOf(w),
    sets: t.sets || 0, warmup_sets: t.warmup_sets || 0, exercises: t.exercises, volume: t.volume, distance: t.distance,
    prs: prSets,
    previous: prev ? {
      id: prev.id, date: prev.date, name: prev.name, duration_s: durationOf(prev),
      sets: tp.sets || 0, exercises: tp.exercises, volume: tp.volume, distance: tp.distance,
    } : null,
  };
}

/* ---------- sets ---------- */

function createSet({ params, body }) {
  const workoutId = reqId(params.id, 'Workout');
  if (!getWorkoutRow(workoutId)) throw notFound('Workout');
  const b = obj(body);
  const exerciseId = Number.isInteger(b.exercise_id) ? b.exercise_id : null;
  if (exerciseId == null || !getExerciseRow(exerciseId)) throw notFound('Exercise');
  const f = cleanSetFields(b);
  const id = tx(() => {
    insertWorkoutExercise().run(workoutId, exerciseId, workoutId, null);
    return Number(db.prepare(
      'INSERT INTO workout_sets (workout_id, exercise_id, weight, reps, minutes, distance, warmup) VALUES (?, ?, ?, ?, ?, ?, ?)',
    ).run(workoutId, exerciseId, f.weight ?? null, f.reps ?? null, f.minutes ?? null, f.distance ?? null, f.warmup ?? 0).lastInsertRowid);
  });
  const prs = workoutPrs(workoutId);
  return [201, { ...setOut(getSetRow(id), prs[id] || []), workout_prs: prs }];
}

/** Several sets at once (a reviewed dictation), all or nothing. */
function createSets({ params, body }) {
  const workoutId = reqId(params.id, 'Workout');
  if (!getWorkoutRow(workoutId)) throw notFound('Workout');
  const list = cleanSetList(obj(body).sets);
  const ids = tx(() => insertSets(workoutId, list));
  const prs = workoutPrs(workoutId);
  return [201, { sets: ids.map((id) => setOut(getSetRow(id), prs[id] || [])), workout_prs: prs }];
}

function patchSet({ params, body }) {
  const id = reqId(params.id, 'Set');
  const cur = getSetRow(id);
  if (!cur) throw notFound('Set');
  const f = cleanSetFields(obj(body));
  const keys = Object.keys(f);
  if (keys.length) db.prepare(`UPDATE workout_sets SET ${keys.map((k) => `${k} = ?`).join(', ')} WHERE id = ?`).run(...keys.map((k) => f[k]), id);
  const prs = workoutPrs(cur.workout_id);
  return { ...setOut(getSetRow(id), prs[id] || []), workout_prs: prs };
}

function deleteSet({ params }) {
  const id = reqId(params.id, 'Set');
  const cur = getSetRow(id);
  if (!cur) throw notFound('Set');
  db.prepare('DELETE FROM workout_sets WHERE id = ?').run(id);
  return { ok: true, workout_prs: workoutPrs(cur.workout_id) };
}

/* ---------- routines ---------- */

function routineExercises(routineId) {
  return tidySupersets(db.prepare(
    `SELECT re.exercise_id, re.sets, re.superset, e.name, e.muscle, e.kind, e.archived
     FROM routine_exercises re JOIN exercises e ON e.id = re.exercise_id
     WHERE re.routine_id = ? ORDER BY re.position, re.id`,
  ).all(routineId).map((r) => ({ ...plain(r), sets: parsePlan(r.sets) || [], archived: Boolean(r.archived) })));
}

const ROUTINE_SELECT = `SELECT r.*, (SELECT MAX(date) FROM workouts WHERE routine_id = r.id) AS last_date,
  (SELECT COUNT(*) FROM workouts WHERE routine_id = r.id) AS times_done FROM routines r`;
const routineOut = (r) => ({ ...plain(r), exercises: routineExercises(r.id) });
const getRoutine = (id) => {
  const r = db.prepare(`${ROUTINE_SELECT} WHERE r.id = ?`).get(id);
  return r ? routineOut(r) : null;
};

function listRoutines() {
  return { routines: db.prepare(`${ROUTINE_SELECT} ORDER BY r.position, r.id`).all().map(routineOut) };
}

function routineName(v, selfId) {
  const name = str(v ?? '', 'name');
  if (!name) throw bad('Give the routine a name.');
  if (name.length > 80) throw bad('That name is too long.');
  const clash = db.prepare('SELECT id FROM routines WHERE name = ?').get(name);
  if (clash && clash.id !== selfId) throw new HttpError(409, `A routine called "${name}" already exists.`);
  return name;
}

function cleanRoutineExercises(list) {
  if (!Array.isArray(list)) throw bad('exercises must be a list.');
  if (list.length > 40) throw bad('A routine can have at most 40 exercises.');
  const seen = new Set();
  return list.map((raw) => {
    const x = obj(raw);
    if (!Number.isInteger(x.exercise_id) || !getExerciseRow(x.exercise_id)) throw notFound('Exercise');
    if (seen.has(x.exercise_id)) throw bad('Each exercise can only appear once in a routine.');
    seen.add(x.exercise_id);
    if (x.superset != null && !Number.isInteger(x.superset)) throw bad('superset must be a whole number or null.');
    return { exercise_id: x.exercise_id, sets: cleanPlan(x.sets), superset: x.superset ?? null };
  });
}

function writeRoutineExercises(routineId, list) {
  db.prepare('DELETE FROM routine_exercises WHERE routine_id = ?').run(routineId);
  const ins = db.prepare('INSERT INTO routine_exercises (routine_id, exercise_id, position, sets, superset) VALUES (?, ?, ?, ?, ?)');
  tidySupersets(list).forEach((x, i) => ins.run(routineId, x.exercise_id, i + 1, JSON.stringify(x.sets), x.superset));
}

function createRoutine({ body }) {
  const b = obj(body);
  const name = routineName(b.name);
  let list = [];
  let fromWorkout = null;
  if (b.workout_id != null) {
    fromWorkout = getWorkoutRow(reqId(b.workout_id, 'Workout'));
    if (!fromWorkout) throw notFound('Workout');
    const setsStmt = db.prepare('SELECT * FROM workout_sets WHERE workout_id = ? AND exercise_id = ? ORDER BY id');
    list = db.prepare('SELECT exercise_id, plan, superset FROM workout_exercises WHERE workout_id = ? ORDER BY position, id').all(fromWorkout.id)
      .map((x) => {
        const sets = setsStmt.all(fromWorkout.id, x.exercise_id);
        return { exercise_id: x.exercise_id, sets: sets.length ? sets.map(planOf) : parsePlan(x.plan) || [], superset: x.superset };
      });
    if (!list.length) throw bad('This workout has no exercises to save yet.');
  } else if (b.exercises != null) {
    list = cleanRoutineExercises(b.exercises);
  }
  const id = tx(() => {
    const pos = db.prepare('SELECT COALESCE(MAX(position), 0) + 1 AS p FROM routines').get().p;
    const rid = Number(db.prepare('INSERT INTO routines (name, position) VALUES (?, ?)').run(name, pos).lastInsertRowid);
    writeRoutineExercises(rid, list);
    // The workout it came from now counts as a session of this routine (for comparisons and rotation).
    if (fromWorkout && fromWorkout.routine_id == null) db.prepare('UPDATE workouts SET routine_id = ? WHERE id = ?').run(rid, fromWorkout.id);
    return rid;
  });
  return [201, getRoutine(id)];
}

function patchRoutine({ params, body }) {
  const id = reqId(params.id, 'Routine');
  if (!getRoutine(id)) throw notFound('Routine');
  const b = obj(body);
  const name = 'name' in b ? routineName(b.name, id) : null;
  const list = 'exercises' in b ? cleanRoutineExercises(b.exercises) : null;
  tx(() => {
    if (name) db.prepare('UPDATE routines SET name = ? WHERE id = ?').run(name, id);
    if (list) writeRoutineExercises(id, list);
  });
  return getRoutine(id);
}

function deleteRoutine({ params }) {
  const id = reqId(params.id, 'Routine');
  if (db.prepare('DELETE FROM routines WHERE id = ?').run(id).changes === 0) throw notFound('Routine');
  return { ok: true };
}

/* ---------- home overview ---------- */

function overview({ query }) {
  const today = reqDate(query.get('today'), 'today');
  const goal = Math.max(1, Math.round(getSettings().weekly_goal || 4));
  const weekStart = mondayOf(today);
  const gridStart = addDays(weekStart, -77);
  const gridEnd = addDays(weekStart, 6);

  const dayRows = db.prepare(
    `SELECT w.date, COUNT(DISTINCT w.id) AS workouts,
            SUM(CASE WHEN s.warmup = 0 THEN 1 ELSE 0 END) AS sets,
            COALESCE(SUM(CASE WHEN s.warmup = 0 THEN s.weight * s.reps END), 0) AS volume
     FROM workouts w JOIN workout_sets s ON s.workout_id = w.id
     WHERE w.date >= ? AND w.date <= ? GROUP BY w.date`,
  ).all(gridStart, gridEnd);
  const byDate = new Map(dayRows.map((r) => [r.date, r]));
  const days = [];
  for (let i = 0; i < 84; i++) {
    const date = addDays(gridStart, i);
    const r = byDate.get(date);
    days.push({ date, workouts: r?.workouts || 0, sets: r?.sets || 0, volume: r?.volume || 0 });
  }
  const weeks = [];
  for (let i = 0; i < 12; i++) {
    const slice = days.slice(i * 7, i * 7 + 7);
    weeks.push({
      start: slice[0].date,
      workouts: slice.reduce((a, d) => a + d.workouts, 0),
      sets: slice.reduce((a, d) => a + d.sets, 0),
      volume: slice.reduce((a, d) => a + d.volume, 0),
    });
  }

  // Streak: consecutive weeks meeting the goal, ending last week; this week adds one once it is met.
  const perWeek = new Map();
  for (const { date } of db.prepare('SELECT w.date FROM workouts w WHERE EXISTS (SELECT 1 FROM workout_sets s WHERE s.workout_id = w.id)').all()) {
    const k = mondayOf(date);
    perWeek.set(k, (perWeek.get(k) || 0) + 1);
  }
  let streak = (perWeek.get(weekStart) || 0) >= goal ? 1 : 0;
  for (let ws = addDays(weekStart, -7); (perWeek.get(ws) || 0) >= goal; ws = addDays(ws, -7)) streak++;

  const muscles = db.prepare(
    `SELECT COALESCE(NULLIF(e.muscle, ''), 'Other') AS muscle, COUNT(*) AS sets
     FROM workout_sets s JOIN workouts w ON w.id = s.workout_id JOIN exercises e ON e.id = s.exercise_id
     WHERE w.date >= ? AND w.date <= ? AND s.warmup = 0 GROUP BY 1 ORDER BY sets DESC, muscle`,
  ).all(weekStart, gridEnd).map(plain);

  const { bySet } = computePrs();
  const recent = db.prepare(
    `SELECT s.*, w.date, e.name AS exercise_name, e.kind AS exercise_kind
     FROM workout_sets s JOIN workouts w ON w.id = s.workout_id JOIN exercises e ON e.id = s.exercise_id
     WHERE w.date >= ? AND s.warmup = 0 ORDER BY w.date DESC, w.started_at DESC, s.id DESC`,
  ).all(addDays(today, -30));
  const recentPrs = [];
  const seenEx = new Set();
  for (const s of recent) {
    if (!bySet.has(s.id) || seenEx.has(s.exercise_id)) continue; // newest PR per exercise
    seenEx.add(s.exercise_id);
    recentPrs.push(setOut(s, bySet.get(s.id)));
    if (recentPrs.length >= 5) break;
  }

  const next = db.prepare(
    `${ROUTINE_SELECT} WHERE EXISTS (SELECT 1 FROM routine_exercises re WHERE re.routine_id = r.id)
     ORDER BY last_date IS NOT NULL, last_date, r.position, r.id LIMIT 1`,
  ).get();

  return {
    today, week_start: weekStart, goal, streak,
    this_week: weeks[11], last_week: weeks[10],
    days, weeks, muscles, recent_prs: recentPrs,
    next_routine: next ? { id: next.id, name: next.name, last_date: next.last_date, exercise_count: routineExercises(next.id).length } : null,
  };
}

/* ---------- body weight ---------- */

function listBodyWeight() {
  return { entries: db.prepare('SELECT date, kg FROM body_weight ORDER BY date DESC LIMIT 1000').all().map(plain) };
}

function putBodyWeight({ params, body }) {
  const date = reqDate(params.date);
  const kg = num(obj(body).kg, 'kg');
  if (kg < 20 || kg > 400) throw bad('Body weight must be between 20 and 400 kg (44 to 880 lb).');
  const v = Math.round(kg * 10000) / 10000; // fine enough to give back the pounds Mel typed
  db.prepare('INSERT INTO body_weight (date, kg) VALUES (?, ?) ON CONFLICT(date) DO UPDATE SET kg = excluded.kg').run(date, v);
  return { date, kg: v };
}

function deleteBodyWeight({ params }) {
  const date = reqDate(params.date);
  if (db.prepare('DELETE FROM body_weight WHERE date = ?').run(date).changes === 0) throw notFound('Body weight entry');
  return { ok: true };
}

/* ---------- registration ---------- */

export function registerGymRoutes(route, helpers) {
  ({ HttpError, bad, notFound, reqDate, reqId, num, optNum, str, obj, plain } = helpers);

  route('GET', '/api/exercises', listExercises);
  route('POST', '/api/exercises', createExercise);
  route('PATCH', '/api/exercises/:id', patchExercise);
  route('GET', '/api/exercises/:id/last', lastForExercise);
  route('GET', '/api/exercises/:id/history', exerciseHistory);

  route('GET', '/api/workouts', listWorkouts);
  route('POST', '/api/workouts', createWorkout);
  route('GET', '/api/workouts/:id', showWorkout);
  route('PATCH', '/api/workouts/:id', patchWorkout);
  route('DELETE', '/api/workouts/:id', deleteWorkout);
  route('GET', '/api/workouts/:id/summary', workoutSummary);
  route('POST', '/api/workouts/:id/exercises', addWorkoutExercise);
  route('PUT', '/api/workouts/:id/exercises', orderWorkoutExercises);
  route('DELETE', '/api/workouts/:id/exercises/:exerciseId', removeWorkoutExercise);
  route('POST', '/api/workouts/:id/sets', createSet);
  route('POST', '/api/workouts/:id/sets/bulk', createSets);
  route('GET', '/api/workouts/:id/suggestions', workoutSuggestions);
  route('PATCH', '/api/sets/:id', patchSet);
  route('DELETE', '/api/sets/:id', deleteSet);

  route('GET', '/api/routines', listRoutines);
  route('POST', '/api/routines', createRoutine);
  route('PATCH', '/api/routines/:id', patchRoutine);
  route('DELETE', '/api/routines/:id', deleteRoutine);

  route('GET', '/api/gym/overview', overview);

  route('GET', '/api/bodyweight', listBodyWeight);
  route('PUT', '/api/bodyweight/:date', putBodyWeight);
  route('DELETE', '/api/bodyweight/:date', deleteBodyWeight);

  registerGymAiRoutes(route, helpers, { exerciseSessions, computePrs });
}

import './env.js'; // must stay first: loads .env before db.js reads DATA_DIR
import http from 'node:http';
import { readFile, stat } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { db, getSettings, saveSettings } from './db.js';
import { analyzeFood, hasCredentials, AiError } from './ai.js';

const PUBLIC_DIR = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', 'public');
const MAX_BODY = 10 * 1024 * 1024;
const MEALS = ['breakfast', 'lunch', 'dinner', 'snack'];
const SOURCES = ['ai', 'barcode', 'manual', 'relog'];
const NUTRIENTS = ['calories', 'protein', 'carbs', 'fat', 'fiber', 'sugar'];

class HttpError extends Error {
  constructor(status, message) {
    super(message);
    this.status = status;
  }
}
const bad = (msg) => new HttpError(400, msg);
const notFound = (what) => new HttpError(404, `${what} not found.`);

// ---------- validation helpers ----------

const isDate = (s) => typeof s === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(s) && !Number.isNaN(Date.parse(`${s}T00:00:00Z`)) &&
  new Date(`${s}T00:00:00Z`).toISOString().slice(0, 10) === s;

function reqDate(v, field = 'date') {
  if (!isDate(v)) throw bad(`${field} must be a date like 2025-01-31.`);
  return v;
}
function reqId(v, what) {
  if (!/^\d+$/.test(String(v))) throw notFound(what);
  return Number(v);
}
function num(v, field, { min = 0 } = {}) {
  if (typeof v !== 'number' || !Number.isFinite(v)) throw bad(`${field} must be a number.`);
  if (v < min) throw bad(`${field} cannot be negative.`);
  return v;
}
// Optional number: null/undefined -> null.
const optNum = (v, field) => (v == null ? null : num(v, field));
const str = (v, field) => {
  if (typeof v !== 'string') throw bad(`${field} must be text.`);
  return v.trim();
};
const obj = (v) => {
  if (!v || typeof v !== 'object' || Array.isArray(v)) throw bad('Request body must be a JSON object.');
  return v;
};

function cleanScore(v) {
  if (v == null) return null;
  return Math.min(10, Math.max(1, Math.round(num(v, 'health_score'))));
}

// Validates a food item (new entries). Missing numbers default to 0.
function cleanItem(raw) {
  const it = obj(raw);
  const name = str(it.name ?? '', 'name');
  if (!name) throw bad('Each food needs a name.');
  const out = { name, quantity: str(it.quantity ?? '', 'quantity') };
  for (const k of NUTRIENTS) out[k] = it[k] == null ? 0 : num(it[k], k);
  out.health_score = cleanScore(it.health_score);
  out.health_note = str(it.health_note ?? '', 'health_note');
  return out;
}

// ---------- row mappers ----------

const FOOD_COLS = 'id, date, meal, name, quantity, calories, protein, carbs, fat, fiber, sugar, health_score, health_note, source, created_at';
const getFood = (id) => db.prepare(`SELECT ${FOOD_COLS} FROM food_entries WHERE id = ?`).get(id);
const getWorkout = (id) => db.prepare('SELECT * FROM workouts WHERE id = ?').get(id);
const getSet = (id) => db.prepare('SELECT * FROM workout_sets WHERE id = ?').get(id);
const getExercise = (id) => db.prepare('SELECT * FROM exercises WHERE id = ?').get(id);
const plain = (row) => (row ? { ...row } : row); // node:sqlite rows have a null prototype

// ---------- settings / status ----------

function putSettings(body) {
  const patch = obj(body);
  const defaults = getSettings();
  for (const [k, v] of Object.entries(patch)) {
    if (!(k in defaults)) continue;
    if (typeof defaults[k] === 'number') {
      num(v, k);
    } else if (k === 'weight_unit' && !['lb', 'kg'].includes(v)) {
      throw bad('Weight unit must be lb or kg.');
    } else if (k === 'distance_unit' && !['km', 'mi'].includes(v)) {
      throw bad('Distance unit must be km or mi.');
    }
  }
  return saveSettings(patch);
}

function getStatus() {
  const year = new Date().getUTCFullYear();
  const u = db.prepare(
    `SELECT COUNT(*) AS calls, COALESCE(SUM(cost_usd), 0) AS cost_usd FROM ai_usage WHERE strftime('%Y', created_at) = ?`,
  ).get(String(year));
  return {
    ai_ready: hasCredentials(),
    model: process.env.FOOD_MODEL || 'claude-haiku-5-5',
    usage: { year, calls: u.calls, cost_usd: u.cost_usd },
  };
}

// ---------- food ----------

function dayTotals(entries) {
  const t = { calories: 0, protein: 0, carbs: 0, fat: 0, fiber: 0, sugar: 0 };
  let scoreCal = 0;
  let scoreSum = 0;
  for (const e of entries) {
    for (const k of NUTRIENTS) t[k] += e[k];
    if (e.health_score != null) {
      scoreCal += e.calories;
      scoreSum += e.calories * e.health_score;
    }
  }
  for (const k of NUTRIENTS) t[k] = Math.round(t[k] * 10) / 10;
  let score = null;
  if (scoreCal > 0) score = scoreSum / scoreCal;
  else {
    // Scored entries with zero calories (e.g. water): fall back to a plain average.
    const scored = entries.filter((e) => e.health_score != null);
    if (scored.length) score = scored.reduce((a, e) => a + e.health_score, 0) / scored.length;
  }
  t.health_score = score == null ? null : Math.round(score * 10) / 10;
  return t;
}

function listFood({ query }) {
  const date = reqDate(query.get('date'));
  const entries = db.prepare(`SELECT ${FOOD_COLS} FROM food_entries WHERE date = ? ORDER BY id`).all(date).map(plain);
  return { date, entries, totals: dayTotals(entries) };
}

async function analyze({ body }) {
  const { text, image } = obj(body);
  const hasText = typeof text === 'string' && text.trim() !== '';
  const hasImage = typeof image === 'string' && image !== '';
  if (!hasText && !hasImage) throw bad('Describe the food or add a photo first.');
  try {
    return { items: await analyzeFood({ text: hasText ? text : undefined, image: hasImage ? image : undefined }) };
  } catch (err) {
    if (err instanceof AiError) throw new HttpError(err.status, err.message);
    throw err;
  }
}

function createFood({ body }) {
  const b = obj(body);
  const date = reqDate(b.date);
  if (!MEALS.includes(b.meal)) throw bad('Meal must be breakfast, lunch, dinner or snack.');
  const source = b.source ?? 'manual';
  if (!SOURCES.includes(source)) throw bad('Source must be ai, barcode, manual or relog.');
  if (!Array.isArray(b.items) || b.items.length === 0) throw bad('Add at least one food to save.');
  const items = b.items.map(cleanItem);

  const ins = db.prepare(
    `INSERT INTO food_entries (date, meal, name, quantity, calories, protein, carbs, fat, fiber, sugar, health_score, health_note, source)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
  );
  const ids = [];
  db.exec('BEGIN');
  try {
    for (const i of items) {
      const r = ins.run(date, b.meal, i.name, i.quantity, i.calories, i.protein, i.carbs, i.fat, i.fiber, i.sugar, i.health_score, i.health_note, source);
      ids.push(Number(r.lastInsertRowid));
    }
    db.exec('COMMIT');
  } catch (err) {
    db.exec('ROLLBACK');
    throw err;
  }
  return [201, { entries: ids.map((id) => plain(getFood(id))) }];
}

function patchFood({ params, body }) {
  const id = reqId(params.id, 'Food entry');
  const cur = getFood(id);
  if (!cur) throw notFound('Food entry');
  const b = obj(body);
  const next = {};
  if ('date' in b) next.date = reqDate(b.date);
  if ('meal' in b) {
    if (!MEALS.includes(b.meal)) throw bad('Meal must be breakfast, lunch, dinner or snack.');
    next.meal = b.meal;
  }
  if ('source' in b) {
    if (!SOURCES.includes(b.source)) throw bad('Source must be ai, barcode, manual or relog.');
    next.source = b.source;
  }
  if ('name' in b) {
    next.name = str(b.name, 'name');
    if (!next.name) throw bad('Name cannot be empty.');
  }
  if ('quantity' in b) next.quantity = str(b.quantity, 'quantity');
  if ('health_note' in b) next.health_note = str(b.health_note, 'health_note');
  for (const k of NUTRIENTS) if (k in b) next[k] = num(b[k], k);
  if ('health_score' in b) next.health_score = cleanScore(b.health_score);

  const keys = Object.keys(next);
  if (keys.length) {
    db.prepare(`UPDATE food_entries SET ${keys.map((k) => `${k} = ?`).join(', ')} WHERE id = ?`).run(...keys.map((k) => next[k]), id);
  }
  return plain(getFood(id));
}

function deleteById(table, what) {
  return ({ params }) => {
    const id = reqId(params.id, what);
    if (db.prepare(`DELETE FROM ${table} WHERE id = ?`).run(id).changes === 0) throw notFound(what);
    return { ok: true };
  };
}

function recentFood() {
  const rows = db.prepare(
    `SELECT name, quantity, calories, protein, carbs, fat, fiber, sugar, health_score, health_note
     FROM food_entries WHERE id IN (SELECT MAX(id) FROM food_entries GROUP BY name, quantity)
     ORDER BY id DESC LIMIT 15`,
  ).all();
  return { items: rows.map(plain) };
}

function foodHistory({ query }) {
  const end = reqDate(query.get('end'), 'end');
  const daysRaw = query.get('days') ?? '7';
  if (!/^\d+$/.test(daysRaw) || Number(daysRaw) < 1) throw bad('days must be a positive whole number.');
  const days = Math.min(Number(daysRaw), 366);

  const dates = [];
  const endMs = Date.parse(`${end}T00:00:00Z`);
  for (let i = days - 1; i >= 0; i--) dates.push(new Date(endMs - i * 86400000).toISOString().slice(0, 10));

  const rows = db.prepare(
    `SELECT date, SUM(calories) AS calories, SUM(protein) AS protein, SUM(carbs) AS carbs, SUM(fat) AS fat
     FROM food_entries WHERE date >= ? AND date <= ? GROUP BY date`,
  ).all(dates[0], end);
  const byDate = new Map(rows.map((r) => [r.date, r]));
  const r1 = (n) => Math.round(n * 10) / 10;
  return {
    days: dates.map((date) => {
      const r = byDate.get(date);
      return { date, calories: r ? r1(r.calories) : 0, protein: r ? r1(r.protein) : 0, carbs: r ? r1(r.carbs) : 0, fat: r ? r1(r.fat) : 0 };
    }),
  };
}

const NUTRI_SCORE = { a: 9, b: 7, c: 5, d: 3, e: 2 };

async function barcode({ params }) {
  const code = params.code;
  if (!/^\d+$/.test(code) || code.length > 20) throw bad('A barcode contains digits only.');
  const url = `https://world.openfoodfacts.org/api/v2/product/${code}.json?fields=product_name,brands,nutriments,serving_quantity,nutriscore_grade`;
  let res;
  try {
    res = await fetch(url, { headers: { 'User-Agent': 'home-food-tracker/1.0' }, signal: AbortSignal.timeout(8000) });
  } catch {
    throw new HttpError(502, 'Could not reach Open Food Facts. Check the server\'s internet connection and try again.');
  }
  if (res.status === 404) throw notFound('Product');
  if (!res.ok) throw new HttpError(502, `Open Food Facts returned an error (${res.status}). Try again later.`);
  let data;
  try {
    data = await res.json();
  } catch {
    throw new HttpError(502, 'Open Food Facts sent an unreadable answer. Try again later.');
  }
  if (data.status === 0 || !data.product) throw notFound('Product');

  const p = data.product;
  const n = p.nutriments || {};
  const val = (k) => {
    const v = Number(n[k]);
    return Number.isFinite(v) ? v : 0;
  };
  const grade = String(p.nutriscore_grade || '').toLowerCase();
  const score = NUTRI_SCORE[grade] ?? null;
  const serving = Number(p.serving_quantity);
  return {
    name: p.product_name || 'Unnamed product',
    brand: p.brands || '',
    serving_g: Number.isFinite(serving) && serving > 0 ? serving : null,
    per100: {
      calories: val('energy-kcal_100g'),
      protein: val('proteins_100g'),
      carbs: val('carbohydrates_100g'),
      fat: val('fat_100g'),
      fiber: val('fiber_100g'),
      sugar: val('sugars_100g'),
    },
    health_score: score,
    health_note: score == null ? '' : `Nutri-Score ${grade.toUpperCase()}`,
  };
}

// ---------- gym ----------

function listExercises() {
  return { exercises: db.prepare('SELECT id, name, muscle, kind FROM exercises ORDER BY name COLLATE NOCASE').all().map(plain) };
}

function createExercise({ body }) {
  const b = obj(body);
  const name = str(b.name ?? '', 'name');
  if (!name) throw bad('Give the exercise a name.');
  const muscle = str(b.muscle ?? '', 'muscle');
  const kind = b.kind ?? 'strength';
  if (!['strength', 'cardio'].includes(kind)) throw bad('Kind must be strength or cardio.');
  if (db.prepare('SELECT 1 FROM exercises WHERE name = ?').get(name)) {
    throw new HttpError(409, `An exercise called "${name}" already exists.`);
  }
  const r = db.prepare('INSERT INTO exercises (name, muscle, kind) VALUES (?, ?, ?)').run(name, muscle, kind);
  return [201, plain(getExercise(Number(r.lastInsertRowid)))];
}

function lastForExercise({ params, query }) {
  const id = reqId(params.id, 'Exercise');
  if (!getExercise(id)) throw notFound('Exercise');
  const ex = query.get('exclude');
  const exclude = ex && /^\d+$/.test(ex) ? Number(ex) : -1;
  const workout = db.prepare(
    `SELECT w.id, w.date FROM workouts w
     WHERE w.id != ? AND EXISTS (SELECT 1 FROM workout_sets s WHERE s.workout_id = w.id AND s.exercise_id = ?)
     ORDER BY w.date DESC, w.id DESC LIMIT 1`,
  ).get(exclude, id);
  if (!workout) return { workout: null, sets: [] };
  const sets = db.prepare('SELECT * FROM workout_sets WHERE workout_id = ? AND exercise_id = ? ORDER BY id').all(workout.id, id);
  return { workout: plain(workout), sets: sets.map(plain) };
}

function exerciseHistory({ params }) {
  const id = reqId(params.id, 'Exercise');
  const exercise = getExercise(id);
  if (!exercise) throw notFound('Exercise');
  const workouts = db.prepare(
    `SELECT w.id, w.date FROM workouts w
     WHERE EXISTS (SELECT 1 FROM workout_sets s WHERE s.workout_id = w.id AND s.exercise_id = ?)
     ORDER BY w.date DESC, w.id DESC LIMIT 30`,
  ).all(id);
  const setsStmt = db.prepare('SELECT * FROM workout_sets WHERE workout_id = ? AND exercise_id = ? ORDER BY id');
  return {
    exercise: plain(exercise),
    sessions: workouts.map((w) => ({ workout_id: w.id, date: w.date, sets: setsStmt.all(w.id, id).map(plain) })),
  };
}

function listWorkouts() {
  const rows = db.prepare(
    `SELECT w.id, w.date, w.name, w.notes, w.started_at, w.finished_at,
            COUNT(s.id) AS set_count,
            COUNT(DISTINCT s.exercise_id) AS exercise_count,
            COALESCE(SUM(s.weight * s.reps), 0) AS volume
     FROM workouts w LEFT JOIN workout_sets s ON s.workout_id = w.id
     GROUP BY w.id ORDER BY w.date DESC, w.id DESC LIMIT 200`,
  ).all();
  return { workouts: rows.map(plain) };
}

function createWorkout({ body }) {
  const b = obj(body);
  const date = reqDate(b.date);
  const name = b.name == null ? '' : str(b.name, 'name');
  const r = db.prepare('INSERT INTO workouts (date, name) VALUES (?, ?)').run(date, name || 'Workout');
  return [201, plain(getWorkout(Number(r.lastInsertRowid)))];
}

function showWorkout({ params }) {
  const id = reqId(params.id, 'Workout');
  const workout = getWorkout(id);
  if (!workout) throw notFound('Workout');
  const sets = db.prepare(
    `SELECT s.*, e.name AS exercise_name, e.kind AS exercise_kind, e.muscle AS exercise_muscle
     FROM workout_sets s JOIN exercises e ON e.id = s.exercise_id WHERE s.workout_id = ? ORDER BY s.id`,
  ).all(id);
  return { workout: plain(workout), sets: sets.map(plain) };
}

function patchWorkout({ params, body }) {
  const id = reqId(params.id, 'Workout');
  if (!getWorkout(id)) throw notFound('Workout');
  const b = obj(body);
  const sets = [];
  const vals = [];
  if ('name' in b) {
    const name = str(b.name, 'name');
    sets.push('name = ?');
    vals.push(name || 'Workout');
  }
  if ('notes' in b) {
    sets.push('notes = ?');
    vals.push(str(b.notes, 'notes'));
  }
  if ('date' in b) {
    sets.push('date = ?');
    vals.push(reqDate(b.date));
  }
  if ('finished' in b) {
    if (typeof b.finished !== 'boolean') throw bad('finished must be true or false.');
    sets.push(b.finished ? "finished_at = datetime('now')" : 'finished_at = NULL');
  }
  if (sets.length) db.prepare(`UPDATE workouts SET ${sets.join(', ')} WHERE id = ?`).run(...vals, id);
  return plain(getWorkout(id));
}

function cleanSetFields(b, keys) {
  const out = {};
  for (const k of keys) {
    if (!(k in b)) continue;
    const v = optNum(b[k], k);
    if (k === 'reps' && v != null && !Number.isInteger(v)) throw bad('reps must be a whole number.');
    out[k] = v;
  }
  return out;
}

function createSet({ params, body }) {
  const workoutId = reqId(params.id, 'Workout');
  if (!getWorkout(workoutId)) throw notFound('Workout');
  const b = obj(body);
  const exerciseId = Number.isInteger(b.exercise_id) ? b.exercise_id : null;
  if (exerciseId == null || !getExercise(exerciseId)) throw notFound('Exercise');
  const f = cleanSetFields(b, ['weight', 'reps', 'minutes', 'distance']);
  const r = db.prepare(
    'INSERT INTO workout_sets (workout_id, exercise_id, weight, reps, minutes, distance) VALUES (?, ?, ?, ?, ?, ?)',
  ).run(workoutId, exerciseId, f.weight ?? null, f.reps ?? null, f.minutes ?? null, f.distance ?? null);
  return [201, plain(getSet(Number(r.lastInsertRowid)))];
}

function patchSet({ params, body }) {
  const id = reqId(params.id, 'Set');
  if (!getSet(id)) throw notFound('Set');
  const f = cleanSetFields(obj(body), ['weight', 'reps', 'minutes', 'distance']);
  const keys = Object.keys(f);
  if (keys.length) {
    db.prepare(`UPDATE workout_sets SET ${keys.map((k) => `${k} = ?`).join(', ')} WHERE id = ?`).run(...keys.map((k) => f[k]), id);
  }
  return plain(getSet(id));
}

// ---------- routing ----------

const ROUTES = [];
const route = (method, pattern, handler) => {
  const keys = [];
  const re = new RegExp('^' + pattern.replace(/:(\w+)/g, (_, k) => (keys.push(k), '([^/]+)')) + '$');
  ROUTES.push({ method, re, keys, handler });
};

route('GET', '/api/settings', () => getSettings());
route('PUT', '/api/settings', ({ body }) => putSettings(body));
route('GET', '/api/status', getStatus);

route('GET', '/api/food', listFood);
route('POST', '/api/food/analyze', analyze);
route('POST', '/api/food', createFood);
route('GET', '/api/food/recent', recentFood);
route('GET', '/api/food/history', foodHistory);
route('GET', '/api/food/barcode/:code', barcode);
route('PATCH', '/api/food/:id', patchFood);
route('DELETE', '/api/food/:id', deleteById('food_entries', 'Food entry'));

route('GET', '/api/exercises', listExercises);
route('POST', '/api/exercises', createExercise);
route('GET', '/api/exercises/:id/last', lastForExercise);
route('GET', '/api/exercises/:id/history', exerciseHistory);
route('GET', '/api/workouts', listWorkouts);
route('POST', '/api/workouts', createWorkout);
route('GET', '/api/workouts/:id', showWorkout);
route('PATCH', '/api/workouts/:id', patchWorkout);
route('DELETE', '/api/workouts/:id', deleteById('workouts', 'Workout'));
route('POST', '/api/workouts/:id/sets', createSet);
route('PATCH', '/api/sets/:id', patchSet);
route('DELETE', '/api/sets/:id', deleteById('workout_sets', 'Set'));

function send(res, status, data) {
  const body = JSON.stringify(data);
  res.writeHead(status, { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store' });
  res.end(body);
}

async function readJson(req) {
  const declared = Number(req.headers['content-length']);
  if (declared > MAX_BODY) throw new HttpError(413, 'That upload is too large (10 MB limit). Try a smaller photo.');
  const chunks = [];
  let size = 0;
  for await (const chunk of req) {
    size += chunk.length;
    if (size > MAX_BODY) throw new HttpError(413, 'That upload is too large (10 MB limit). Try a smaller photo.');
    chunks.push(chunk);
  }
  if (size === 0) return {};
  try {
    return JSON.parse(Buffer.concat(chunks).toString('utf8'));
  } catch {
    throw bad('The request body is not valid JSON.');
  }
}

async function handleApi(req, res, url) {
  const matches = ROUTES.filter((r) => r.re.test(url.pathname));
  if (matches.length === 0) throw new HttpError(404, 'Unknown API endpoint.');
  const r = matches.find((m) => m.method === req.method);
  if (!r) throw new HttpError(405, 'That method is not allowed here.');
  const m = r.re.exec(url.pathname);
  const params = Object.fromEntries(r.keys.map((k, i) => [k, decodeURIComponent(m[i + 1])]));
  const body = ['POST', 'PUT', 'PATCH'].includes(req.method) ? await readJson(req) : undefined;
  const result = await r.handler({ params, query: url.searchParams, body });
  // Handlers return data, or [status, data] for creates.
  if (Array.isArray(result)) send(res, result[0], result[1]);
  else send(res, 200, result);
}

// ---------- static files ----------

const TYPES = {
  '.html': 'text/html; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.mjs': 'text/javascript; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.webmanifest': 'application/manifest+json',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.svg': 'image/svg+xml',
  '.ico': 'image/x-icon',
  '.webp': 'image/webp',
  '.txt': 'text/plain; charset=utf-8',
  '.woff2': 'font/woff2',
};

async function serveStatic(req, res, url) {
  if (req.method !== 'GET' && req.method !== 'HEAD') throw new HttpError(405, 'That method is not allowed here.');
  let rel;
  try {
    rel = decodeURIComponent(url.pathname);
  } catch {
    throw bad('Bad URL.');
  }
  if (rel.includes('\0')) throw bad('Bad URL.');
  if (rel.endsWith('/')) rel += 'index.html';
  const file = path.resolve(PUBLIC_DIR, '.' + rel);
  if (file !== PUBLIC_DIR && !file.startsWith(PUBLIC_DIR + path.sep)) throw new HttpError(403, 'Forbidden.');

  let data;
  try {
    if (!(await stat(file)).isFile()) throw new Error('not a file');
    data = await readFile(file);
  } catch {
    res.writeHead(404, { 'Content-Type': 'text/plain; charset=utf-8' });
    res.end('Not found');
    return;
  }
  res.writeHead(200, {
    'Content-Type': TYPES[path.extname(file).toLowerCase()] || 'application/octet-stream',
    'Content-Length': data.length,
    'Cache-Control': 'no-cache',
  });
  res.end(req.method === 'HEAD' ? undefined : data);
}

const server = http.createServer(async (req, res) => {
  try {
    const url = new URL(req.url, 'http://localhost');
    if (url.pathname.startsWith('/api/')) await handleApi(req, res, url);
    else await serveStatic(req, res, url);
  } catch (err) {
    const known = err instanceof HttpError;
    if (!known) console.error(`${req.method} ${req.url} failed:`, err);
    if (res.headersSent) return res.end();
    const status = known ? err.status : 500;
    const message = known ? err.message : 'Something went wrong on the server. Check the server log.';
    if (req.url.startsWith('/api/')) send(res, status, { error: message });
    else {
      res.writeHead(status, { 'Content-Type': 'text/plain; charset=utf-8' });
      res.end(message);
    }
  }
});

process.on('uncaughtException', (err) => console.error('Uncaught exception:', err));
process.on('unhandledRejection', (err) => console.error('Unhandled rejection:', err));

const HOST = process.env.HOST || '127.0.0.1';
const PORT = Number(process.env.PORT) || 8787;
server.listen(PORT, HOST, () => console.log(`Mel's Workshop running at http://${HOST}:${PORT}`));

// Settings-tab backend: AI spend analytics, data overview, backups, CSV/db export, clean-up, about.
// index.js calls registerAdminRoutes(route, helpers) and startBackups().
import { readFileSync } from 'node:fs';
import { readdir, stat, statfs, mkdir, rename, unlink, readFile, link, copyFile } from 'node:fs/promises';
import { DatabaseSync } from 'node:sqlite';
import os from 'node:os';
import { randomUUID } from 'node:crypto';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { db, dataDir, photoDir, getSettings } from './db.js';
import { hasCredentials, monthlySpend } from './ai.js';
import { registerUpdateRoutes } from './update.js';

const backupDir = path.join(dataDir, 'backups');
const photoBackupDir = path.join(backupDir, 'photos');
const PHOTO_RE = /^[0-9a-f-]{36}\.(jpg|png|webp)$/;
const DAILY_RE = /^workshop-\d{4}-\d{2}-\d{2}\.db$/;
const CLEAN_RE = /^workshop-\d{4}-\d{2}-\d{2}-\d{6}-preclean\.db$/;
const KEEP_DAILY = 14;
const KEEP_PRECLEAN = 5;
const CHECK_EVERY_MS = 30 * 60 * 1000;
const LOW_DISK_BYTES = 2 * 1024 ** 3; // warn in Settings below this much free space

const pkg = JSON.parse(readFileSync(path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', 'package.json'), 'utf8'));
const startedAt = new Date();

const pad = (n) => String(n).padStart(2, '0');
const localDay = (d = new Date()) => `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
const localStamp = (d = new Date()) => `${pad(d.getHours())}${pad(d.getMinutes())}${pad(d.getSeconds())}`;
const sqlQuote = (s) => `'${s.replaceAll("'", "''")}'`;

// ---------- backups ----------

// Writes a consistent snapshot to `file` (via a temp name so a crash never leaves a half file behind).
async function snapshotTo(file) {
  await mkdir(path.dirname(file), { recursive: true });
  const tmp = `${file}.${randomUUID().slice(0, 8)}.tmp`;
  try {
    db.exec(`VACUUM INTO ${sqlQuote(tmp)}`);
    await rename(tmp, file);
  } catch (err) {
    await unlink(tmp).catch(() => {});
    throw err;
  }
}

async function listBackups() {
  let names;
  try {
    names = await readdir(backupDir);
  } catch {
    return [];
  }
  const out = [];
  for (const name of names) {
    if (!DAILY_RE.test(name) && !CLEAN_RE.test(name)) continue;
    try {
      const s = await stat(path.join(backupDir, name));
      out.push({ name, bytes: s.size, at: s.mtime.toISOString(), kind: DAILY_RE.test(name) ? 'daily' : 'pre-cleanup' });
    } catch { /* vanished */ }
  }
  return out.sort((a, b) => (a.name < b.name ? 1 : -1));
}

async function prune() {
  const all = await listBackups();
  const drop = [
    ...all.filter((b) => b.kind === 'daily').slice(KEEP_DAILY),
    ...all.filter((b) => b.kind === 'pre-cleanup').slice(KEEP_PRECLEAN),
  ];
  for (const b of drop) await unlink(path.join(backupDir, b.name)).catch(() => {});
}

// Meal photos: one copy each in backups/photos. Photos are written once and never changed, so the copy is a hard link: a
// second name for the same file. It takes no extra space, and the photo survives when the app deletes its own name for it.
async function backUpPhotos() {
  await mkdir(photoBackupDir, { recursive: true });
  const [photos, saved] = (await Promise.all([readdir(photoDir), readdir(photoBackupDir)])).map((l) => l.filter((f) => PHOTO_RE.test(f)));
  const have = new Set(saved);
  for (const name of photos) {
    if (have.has(name)) continue;
    const from = path.join(photoDir, name);
    const to = path.join(photoBackupDir, name);
    try {
      await link(from, to);
    } catch (err) {
      if (err.code === 'ENOENT' || err.code === 'EEXIST') continue; // deleted or saved a moment ago
      // A file system without hard links: a real copy, under a temp name so a crash never leaves half a photo.
      await copyFile(from, `${to}.tmp`);
      await rename(`${to}.tmp`, to);
    }
  }
  // Tidying up must not make a good backup look like a failed one.
  await prunePhotos(saved.filter((name) => !photos.includes(name))).catch((err) => console.error('Old photos were not tidied up:', err.message));
}

/** Photos deleted from the app go for good once no backup of the last KEEP_DAILY days mentions them. */
async function prunePhotos(gone) {
  if (!gone.length) return;
  const since = Date.now() - KEEP_DAILY * 864e5;
  const inUse = new Set(db.prepare('SELECT DISTINCT photo FROM food_entries WHERE photo IS NOT NULL').all().map((r) => r.photo));
  for (const b of await listBackups()) {
    if (b.kind !== 'daily' && Date.parse(b.at) < since) continue;
    // A backup that cannot be read throws, and then nothing is deleted.
    const old = new DatabaseSync(path.join(backupDir, b.name), { readOnly: true });
    try {
      if (!old.prepare('PRAGMA table_info(food_entries)').all().some((c) => c.name === 'photo')) continue;
      for (const r of old.prepare('SELECT DISTINCT photo FROM food_entries WHERE photo IS NOT NULL').all()) inUse.add(r.photo);
    } finally {
      old.close();
    }
  }
  for (const name of gone) if (!inUse.has(name)) await unlink(path.join(photoBackupDir, name)).catch(() => {});
}

/** { files, extra_bytes }: extra = space that only the backup still uses (photos deleted from the app). */
async function photoBackupInfo() {
  let files = 0;
  let extra = 0;
  for (const name of await readdir(photoBackupDir).catch(() => [])) {
    const s = PHOTO_RE.test(name) && await stat(path.join(photoBackupDir, name)).catch(() => null);
    if (s) { files++; if (s.nlink === 1) extra += s.size; }
  }
  return { files, extra_bytes: extra };
}

export async function backupNow({ tag } = {}) {
  const now = new Date();
  const name = tag ? `workshop-${localDay(now)}-${localStamp(now)}-preclean.db` : `workshop-${localDay(now)}.db`;
  await snapshotTo(path.join(backupDir, name));
  await prune();
  await backUpPhotos();
  return name;
}

async function ensureDailyBackup() {
  try {
    const today = `workshop-${localDay()}.db`;
    const have = (await listBackups()).some((b) => b.name === today);
    if (!have) {
      await backupNow();
      console.log(`Backup written: ${today}`);
    }
  } catch (err) {
    console.error('Automatic backup failed:', err);
  }
}

// Checks at startup, then every 30 minutes, so a laptop that slept through midnight catches up.
export function startBackups() {
  ensureDailyBackup();
  setInterval(ensureDailyBackup, CHECK_EVERY_MS).unref();
}

// ---------- overview ----------

async function dirBytes(dir) {
  let total = 0;
  let files = 0;
  try {
    for (const name of await readdir(dir)) {
      try {
        const s = await stat(path.join(dir, name));
        if (s.isFile()) { total += s.size; files++; }
      } catch { /* vanished */ }
    }
  } catch { /* missing */ }
  return { bytes: total, files };
}
async function fileBytes(f) {
  try { return (await stat(f)).size; } catch { return 0; }
}

const count = (sql, ...args) => db.prepare(sql).get(...args).n;

function usageStats() {
  const now = new Date();
  const year = now.getUTCFullYear();
  const rows = db.prepare(
    `SELECT strftime('%Y-%m', created_at) AS month, COUNT(*) AS calls, COALESCE(SUM(cost_usd), 0) AS cost_usd
     FROM ai_usage GROUP BY month`,
  ).all();
  const byMonth = new Map(rows.map((r) => [r.month, r]));
  const months = [];
  for (let i = 11; i >= 0; i--) {
    const d = new Date(Date.UTC(year, now.getUTCMonth() - i, 1));
    const key = `${d.getUTCFullYear()}-${pad(d.getUTCMonth() + 1)}`;
    const r = byMonth.get(key);
    months.push({ month: key, calls: r ? r.calls : 0, cost_usd: r ? r.cost_usd : 0 });
  }
  const total = db.prepare('SELECT COUNT(*) AS calls, COALESCE(SUM(cost_usd), 0) AS cost_usd FROM ai_usage').get();
  const ytd = db.prepare(
    `SELECT COUNT(*) AS calls, COALESCE(SUM(cost_usd), 0) AS cost_usd FROM ai_usage WHERE strftime('%Y', created_at) = ?`,
  ).get(String(year));
  const dayOfYear = Math.floor((Date.UTC(year, now.getUTCMonth(), now.getUTCDate()) - Date.UTC(year, 0, 1)) / 86400000) + 1;
  const daysInYear = (Date.UTC(year + 1, 0, 1) - Date.UTC(year, 0, 1)) / 86400000;
  const month = monthlySpend();
  return {
    month: { key: month.month, calls: month.calls, cost_usd: month.cost_usd, budget_usd: month.budget },
    months,
    year: { year, calls: ytd.calls, cost_usd: ytd.cost_usd, projected_usd: (ytd.cost_usd / dayOfYear) * daysInYear },
    avg_cost_usd: total.calls ? total.cost_usd / total.calls : 0,
    total_calls: total.calls,
  };
}

async function overview() {
  const [photos, dbBytes, walBytes, backups, savedPhotos] = await Promise.all([
    dirBytes(photoDir),
    fileBytes(path.join(dataDir, 'workshop.db')),
    fileBytes(path.join(dataDir, 'workshop.db-wal')),
    listBackups(),
    photoBackupInfo(),
  ]);
  const dates = [
    db.prepare('SELECT MIN(date) AS d FROM food_entries').get().d,
    db.prepare('SELECT MIN(date) AS d FROM workouts').get().d,
    db.prepare('SELECT MIN(date) AS d FROM body_weight').get().d,
  ].filter(Boolean).sort();
  const dailies = backups.filter((b) => b.kind === 'daily');
  return {
    usage: usageStats(),
    data: {
      food_entries: count('SELECT COUNT(*) AS n FROM food_entries'),
      days_logged: count('SELECT COUNT(DISTINCT date) AS n FROM food_entries'),
      fasted_days: count('SELECT COUNT(*) AS n FROM fasted_days'),
      timed_fasts: count('SELECT COUNT(*) AS n FROM fasts WHERE ended_at IS NOT NULL'),
      workouts: count('SELECT COUNT(*) AS n FROM workouts'),
      sets: count('SELECT COUNT(*) AS n FROM workout_sets'),
      exercises: count('SELECT COUNT(*) AS n FROM exercises'),
      routines: count('SELECT COUNT(*) AS n FROM routines'),
      body_weight_entries: count('SELECT COUNT(*) AS n FROM body_weight'),
      photos: count('SELECT COUNT(DISTINCT photo) AS n FROM food_entries WHERE photo IS NOT NULL'),
      first_entry: dates[0] ?? null,
      db_bytes: dbBytes + walBytes,
      photos_bytes: photos.bytes,
      photo_files: photos.files,
    },
    backups: {
      count: backups.length,
      daily_count: dailies.length,
      last_at: backups.length ? backups.map((b) => b.at).sort().at(-1) : null,
      last_name: backups.length ? [...backups].sort((a, b) => (a.at < b.at ? 1 : -1))[0].name : null,
      keep: KEEP_DAILY,
      total_bytes: backups.reduce((a, b) => a + b.bytes, 0),
      photo_files: savedPhotos.files,
      photo_extra_bytes: savedPhotos.extra_bytes,
    },
    about: {
      version: pkg.version,
      node: process.versions.node,
      uptime_s: Math.round(process.uptime()),
      started_at: startedAt.toISOString(),
      model: process.env.FOOD_MODEL || 'claude-haiku-5-5',
      ai_key_set: hasCredentials(),
    },
  };
}

// ---------- laptop resources ----------

function cpuTimes() {
  let idle = 0;
  let total = 0;
  for (const { times } of os.cpus()) {
    idle += times.idle;
    total += times.user + times.nice + times.sys + times.idle + times.irq;
  }
  return { idle, total };
}

// CPU use is measured over half a second, which is why this is not part of the overview.
async function system() {
  const before = cpuTimes();
  const [disk] = await Promise.all([
    statfs(dataDir).catch((err) => { console.error('Could not read disk space:', err); return null; }),
    new Promise((resolve) => { setTimeout(resolve, 500); }),
  ]);
  const after = cpuTimes();
  const ticks = after.total - before.total;
  // bavail, not bfree: what the app itself may still use.
  const free = disk && disk.bavail * disk.bsize;
  const used = disk && (disk.blocks - disk.bfree) * disk.bsize;
  return {
    disk: disk && { free_bytes: free, used_bytes: used, total_bytes: used + free, low_bytes: LOW_DISK_BYTES, low: free < LOW_DISK_BYTES },
    // On Linux freemem() is "available" memory: what programs can get, file cache included.
    memory: { free_bytes: os.freemem(), total_bytes: os.totalmem() },
    cpu: { percent: ticks > 0 ? Math.round((1 - (after.idle - before.idle) / ticks) * 100) : 0, cores: os.cpus().length },
  };
}

// ---------- CSV export ----------

function csvCell(v) {
  if (v == null) return '';
  let s = String(v);
  // Stop Excel treating text such as "=1+1" as a formula.
  if (typeof v === 'string' && /^[=+\-@\t\r]/.test(s)) s = `'${s}`;
  return /[",\r\n]/.test(s) ? `"${s.replaceAll('"', '""')}"` : s;
}

function csvResponse(filename, header, rows) {
  const lines = [header, ...rows].map((r) => r.map(csvCell).join(','));
  return {
    __raw: true,
    headers: {
      'Content-Type': 'text/csv; charset=utf-8',
      'Content-Disposition': `attachment; filename="${filename}"`,
      'Cache-Control': 'no-store',
    },
    body: Buffer.from('﻿' + lines.join('\r\n') + '\r\n', 'utf8'),
  };
}

function exportFood() {
  const cols = ['id', 'date', 'meal', 'name', 'quantity', 'calories', 'protein', 'carbs', 'fat', 'fiber', 'sugar', 'health_score', 'health_note', 'source', 'created_at', 'photo'];
  const rows = db.prepare(`SELECT ${cols.join(', ')} FROM food_entries ORDER BY date, id`).all();
  return csvResponse(`food-entries-${localDay()}.csv`, cols, rows.map((r) => cols.map((c) => r[c])));
}

function exportWorkouts() {
  const header = ['workout_id', 'date', 'workout', 'started_at', 'finished_at', 'notes', 'exercise', 'muscle', 'set_id', 'weight_kg', 'reps', 'minutes', 'distance_km', 'warmup'];
  const rows = db.prepare(
    `SELECT w.id AS wid, w.date, w.name, w.started_at, w.finished_at, w.notes,
            e.name AS exercise, e.muscle, s.id AS sid, s.weight, s.reps, s.minutes, s.distance, s.warmup
     FROM workouts w
     LEFT JOIN workout_sets s ON s.workout_id = w.id
     LEFT JOIN exercises e ON e.id = s.exercise_id
     ORDER BY w.date, w.id, s.id`,
  ).all();
  return csvResponse(`workouts-${localDay()}.csv`, header, rows.map((r) => [
    r.wid, r.date, r.name, r.started_at, r.finished_at, r.notes, r.exercise, r.muscle, r.sid,
    r.weight, r.reps, r.minutes, r.distance, r.sid == null ? null : (r.warmup ? 1 : 0),
  ]));
}

function exportBodyWeight() {
  const rows = db.prepare('SELECT date, kg FROM body_weight ORDER BY date').all();
  return csvResponse(`body-weight-${localDay()}.csv`, ['date', 'kg'], rows.map((r) => [r.date, r.kg]));
}

async function exportDb() {
  const tmp = path.join(backupDir, `.export-${randomUUID().slice(0, 8)}.tmp`);
  await mkdir(backupDir, { recursive: true });
  try {
    db.exec(`VACUUM INTO ${sqlQuote(tmp)}`);
    const body = await readFile(tmp);
    return {
      __raw: true,
      headers: {
        'Content-Type': 'application/vnd.sqlite3',
        'Content-Disposition': `attachment; filename="workshop-${localDay()}.db"`,
        'Cache-Control': 'no-store',
      },
      body,
    };
  } finally {
    await unlink(tmp).catch(() => {});
  }
}

// ---------- clean-up ----------

function range(h, b) {
  const o = h.obj(b);
  const from = h.reqDate(o.from, 'from');
  const to = h.reqDate(o.to, 'to');
  if (from > to) throw h.bad('The start date must not be after the end date.');
  return { o, from, to };
}

function previewCounts(from, to, flags) {
  const out = { food_entries: 0, workouts: 0, sets: 0, fasted_days: 0, timed_fasts: 0, photos: 0 };
  if (flags.food) {
    out.food_entries = count('SELECT COUNT(*) AS n FROM food_entries WHERE date >= ? AND date <= ?', from, to);
    // Photos that would be orphaned: referenced only by entries inside the range.
    out.photos = count(
      `SELECT COUNT(*) AS n FROM (SELECT DISTINCT photo FROM food_entries WHERE date >= ? AND date <= ? AND photo IS NOT NULL) p
       WHERE NOT EXISTS (SELECT 1 FROM food_entries f WHERE f.photo = p.photo AND (f.date < ? OR f.date > ?))`,
      from, to, from, to,
    );
  }
  if (flags.workouts) {
    out.workouts = count('SELECT COUNT(*) AS n FROM workouts WHERE date >= ? AND date <= ?', from, to);
    out.sets = count(
      'SELECT COUNT(*) AS n FROM workout_sets WHERE workout_id IN (SELECT id FROM workouts WHERE date >= ? AND date <= ?)', from, to,
    );
  }
  if (flags.fasted) {
    out.fasted_days = count('SELECT COUNT(*) AS n FROM fasted_days WHERE date >= ? AND date <= ?', from, to);
    out.timed_fasts = count('SELECT COUNT(*) AS n FROM fasts WHERE ended_at IS NOT NULL AND date >= ? AND date <= ?', from, to);
  }
  return out;
}

function flagsOf(o, h) {
  const flags = { food: o.food === true, workouts: o.workouts === true, fasted: o.fasted === true };
  if (!flags.food && !flags.workouts && !flags.fasted) throw h.bad('Choose what to delete: food entries, workouts, or fasts.');
  return flags;
}

// ---------- routes ----------

export function registerAdminRoutes(route, h) {
  route('GET', '/api/admin/overview', overview);
  route('GET', '/api/admin/system', system);
  registerUpdateRoutes(route, h, pkg.version);

  route('PUT', '/api/admin/backup', async () => {
    try {
      const name = await backupNow();
      return { ok: true, name };
    } catch (err) {
      console.error('Backup failed:', err);
      throw new h.HttpError(500, 'The backup could not be written. Check free disk space on the laptop.');
    }
  });
  route('GET', '/api/admin/backups', async () => ({ backups: await listBackups() }));

  route('GET', '/api/export/food.csv', exportFood);
  route('GET', '/api/export/workouts.csv', exportWorkouts);
  route('GET', '/api/export/bodyweight.csv', exportBodyWeight);
  route('GET', '/api/export/database', exportDb);

  route('POST', '/api/admin/cleanup/preview', ({ body }) => {
    const { o, from, to } = range(h, body);
    return { from, to, ...previewCounts(from, to, flagsOf(o, h)) };
  });

  route('POST', '/api/admin/cleanup', async ({ body }) => {
    const { o, from, to } = range(h, body);
    const flags = flagsOf(o, h);
    if (o.confirm !== 'DELETE') throw h.bad('Type DELETE to confirm.');
    const want = previewCounts(from, to, flags);
    let backup;
    try {
      backup = await backupNow({ tag: true });
    } catch (err) {
      console.error('Pre-cleanup backup failed:', err);
      throw new h.HttpError(500, 'Nothing was deleted: the safety backup could not be written. Check free disk space.');
    }
    let photos = [];
    db.exec('BEGIN');
    try {
      if (flags.food) {
        photos = db.prepare('SELECT DISTINCT photo FROM food_entries WHERE date >= ? AND date <= ? AND photo IS NOT NULL').all(from, to).map((r) => r.photo);
        db.prepare('DELETE FROM food_entries WHERE date >= ? AND date <= ?').run(from, to);
      }
      if (flags.workouts) db.prepare('DELETE FROM workouts WHERE date >= ? AND date <= ?').run(from, to);
      if (flags.fasted) {
        db.prepare('DELETE FROM fasted_days WHERE date >= ? AND date <= ?').run(from, to);
        db.prepare('DELETE FROM fasts WHERE ended_at IS NOT NULL AND date >= ? AND date <= ?').run(from, to);
      }
      db.exec('COMMIT');
    } catch (err) {
      db.exec('ROLLBACK');
      throw err;
    }
    let removed = 0;
    for (const p of photos) {
      if (!PHOTO_RE.test(p)) continue;
      if (db.prepare('SELECT 1 FROM food_entries WHERE photo = ? LIMIT 1').get(p)) continue;
      await unlink(path.join(photoDir, p)).then(() => { removed++; }, () => {});
    }
    return { ok: true, backup, deleted: { ...want, photos: removed } };
  });
}

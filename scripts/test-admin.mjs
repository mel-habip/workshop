// Checks for photo backups (server/admin.js) and the update button (server/update.js), on a throwaway database.
// Run: node scripts/test-admin.mjs
import assert from 'node:assert/strict';
import { existsSync, mkdtempSync, readdirSync, readFileSync, renameSync, rmSync, statSync, unlinkSync, utimesSync, writeFileSync } from 'node:fs';
import { randomUUID } from 'node:crypto';
import os from 'node:os';
import path from 'node:path';

const dir = mkdtempSync(path.join(os.tmpdir(), 'workshop-admin-'));
process.env.DATA_DIR = path.join(dir, 'data');
process.env.UPDATE_UNIT_FILE = path.join(dir, 'unit');
process.env.UPDATE_STATUS_FILE = path.join(dir, 'status');
const { db, photoDir, dataDir } = await import('../server/db.js');
const { registerAdminRoutes, backupNow } = await import('../server/admin.js');

class HttpError extends Error { constructor(status, message) { super(message); this.status = status; } }
const routes = new Map();
registerAdminRoutes((m, p, fn) => routes.set(`${m} ${p}`, fn), {
  HttpError, bad: (m) => new HttpError(400, m), obj: (v) => v, reqDate: (v) => v,
});
const call = (r, body) => routes.get(r)({ body });
let n = 0;
const check = async (name, fn) => { await fn(); n++; console.log(`ok  ${name}`); };

const backupDir = path.join(dataDir, 'backups');
const saved = () => (existsSync(path.join(backupDir, 'photos')) ? readdirSync(path.join(backupDir, 'photos')).sort() : []);
const addPhoto = (date, text) => {
  const name = `${randomUUID()}.jpg`;
  writeFileSync(path.join(photoDir, name), text);
  db.prepare("INSERT INTO food_entries (date, meal, name, calories, photo) VALUES (?, 'lunch', 'Soup', 100, ?)").run(date, name);
  return name;
};
const remove = (name) => { db.prepare('DELETE FROM food_entries WHERE photo = ?').run(name); unlinkSync(path.join(photoDir, name)); };
const age = (file, days) => { const t = new Date(Date.now() - days * 864e5); utimesSync(file, t, t); };

const a = addPhoto('2026-06-01', 'aaa');
const b = addPhoto('2026-06-02', 'bbbb');
await check('photos are backed up once, without using space', async () => {
  await backupNow();
  await backupNow();
  assert.deepEqual(saved(), [a, b].sort());
  assert.equal(statSync(path.join(photoDir, a)).ino, statSync(path.join(backupDir, 'photos', a)).ino);
  const o = (await call('GET /api/admin/overview')).backups;
  assert.deepEqual([o.photo_files, o.photo_extra_bytes], [2, 0]);
});
await check('a deleted photo stays while a recent backup needs it', async () => {
  const today = readdirSync(backupDir).find((f) => f.endsWith('.db'));
  renameSync(path.join(backupDir, today), path.join(backupDir, 'workshop-2026-06-02.db')); // yesterday's backup has both photos
  remove(a);
  await backupNow();
  assert.deepEqual(saved(), [a, b].sort());
  assert.equal(readFileSync(path.join(backupDir, 'photos', a), 'utf8'), 'aaa');
  assert.equal((await call('GET /api/admin/overview')).backups.photo_extra_bytes, 3);
  rmSync(path.join(backupDir, 'workshop-2026-06-02.db')); // that backup expired
  await backupNow();
  assert.deepEqual(saved(), [b]);
});
await check('clean-up keeps its photos for 14 days', async () => {
  const c = addPhoto('2026-06-03', 'cc'); // newer than today's daily backup
  const r = await call('POST /api/admin/cleanup', { from: '2026-06-03', to: '2026-06-03', food: true, confirm: 'DELETE' });
  assert.equal(r.deleted.photos, 1);
  await backupNow();
  assert.ok(saved().includes(c) && !existsSync(path.join(photoDir, c)));
  age(path.join(backupDir, r.backup), 15);
  await backupNow();
  assert.deepEqual(saved(), [b]);
});
await check('a backup that cannot be read deletes nothing', async () => {
  remove(b);
  writeFileSync(path.join(backupDir, 'workshop-2026-06-01.db'), 'not a database, but long enough to be looked at'.repeat(100));
  await backupNow();
  assert.deepEqual(saved(), [b]);
});

const STATUS = process.env.UPDATE_STATUS_FILE;
const REQUEST = path.join(dataDir, 'update-request');
const get = () => call('GET /api/admin/update');
await check('update button: only where the updater is installed', async () => {
  assert.equal((await get()).available, false);
  await assert.rejects(call('POST /api/admin/update'), { status: 409 });
  assert.equal(existsSync(REQUEST), false);
  writeFileSync(process.env.UPDATE_UNIT_FILE, '');
  assert.deepEqual([(await get()).available, (await get()).state], [true, 'idle']);
});
await check('update button: asked, running, done, failed', async () => {
  const [code, u] = await call('POST /api/admin/update', { command: 'ignored' });
  assert.deepEqual([code, u.state], [202, 'waiting']);
  assert.equal(readFileSync(REQUEST, 'utf8'), '');
  await assert.rejects(call('POST /api/admin/update'), { status: 409 });
  age(REQUEST, 1);
  assert.equal((await get()).state, 'failed'); // nobody picked it up
  rmSync(REQUEST);
  writeFileSync(STATUS, 'running\n\n');
  assert.equal((await get()).state, 'running');
  await assert.rejects(call('POST /api/admin/update'), { status: 409 });
  age(STATUS, 1);
  assert.equal((await get()).state, 'failed'); // stopped halfway
  writeFileSync(STATUS, 'done\nUpdated.\n');
  assert.deepEqual([(await get()).state, (await get()).message], ['done', 'Updated.']);
});

rmSync(dir, { recursive: true, force: true });
console.log(`${n} checks passed`);
process.exit(0);

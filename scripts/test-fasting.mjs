// Checks for the fast timer (server/fasting.js) and the badge ladders (server/fun.js), on a throwaway database.
// Run: node scripts/test-fasting.mjs
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const dir = mkdtempSync(path.join(os.tmpdir(), 'workshop-test-'));
process.env.DATA_DIR = dir;
const { db, saveSettings } = await import('../server/db.js');
const { registerFastingRoutes, fastSpans, longestSpan } = await import('../server/fasting.js');
const { registerFunRoutes, BADGES } = await import('../server/fun.js');

class HttpError extends Error { constructor(status, message) { super(message); this.status = status; } }
const bad = (m) => new HttpError(400, m);
const helpers = {
  HttpError, bad, notFound: (w) => new HttpError(404, `${w} not found.`), obj: (v) => v,
  reqDate: (v) => { if (!/^\d{4}-\d{2}-\d{2}$/.test(v ?? '')) throw bad('date'); return v; },
  reqId: (v) => Number(v),
};
const routes = new Map();
const route = (m, p, fn) => routes.set(`${m} ${p}`, fn);
registerFastingRoutes(route, helpers);
registerFunRoutes(route, helpers);
const post = (body) => routes.get('POST /api/fasts')({ body })[1];
const patch = (id, body) => routes.get('PATCH /api/fasts/:id')({ params: { id }, body });
const del = (id) => routes.get('DELETE /api/fasts/:id')({ params: { id } });
const trophies = () => routes.get('GET /api/fun/trophies')({ query: new URLSearchParams({ today: '2026-06-30' }) });
const marks = () => db.prepare('SELECT date FROM fasted_days ORDER BY date').all().map((r) => r.date);
const food = (date) => db.prepare("INSERT INTO food_entries (date, meal, name, calories) VALUES (?, 'dinner', 'Toast', 100)").run(date);
const hours = (tz = 0) => Math.round((longestSpan(fastSpans('2026-06-30', tz))?.seconds ?? 0) / 360) / 10;
const fails = (fn, status, text) => assert.throws(fn, (e) => e.status === status && text.test(e.message));

let n = 0;
function check(name, fn) {
  db.exec('DELETE FROM fasts; DELETE FROM fasted_days; DELETE FROM food_entries;');
  fn();
  n++;
  console.log(`ok  ${name}`);
}
const at = (s) => `2026-06-${s}:00Z`; // at('10T20:00')

check('start, then end', () => {
  const start = new Date(Date.now() - 16.5 * 36e5).toISOString();
  const f = post({ date: '2026-06-10', started_at: start, goal_hours: 16 });
  assert.equal(f.ended_at, null);
  fails(() => post({ date: '2026-06-10', started_at: start }), 409, /already running/);
  assert.equal(hours(), 0); // a running fast is not a result yet
  const done = patch(f.id, { ended_at: new Date().toISOString() });
  assert.equal(Math.round(done.duration_s / 360) / 10, 16.5);
  fails(() => patch(f.id, { ended_at: null }), 400, /cannot be restarted/);
});
check('bad times are refused', () => {
  const ok = { date: '2026-06-10', started_at: at('10T20:00') };
  fails(() => post({ ...ok, ended_at: at('10T19:00') }), 400, /after the start/);
  fails(() => post({ ...ok, ended_at: '2026-06-28T20:00:00Z' }), 400, /more than 14 days/);
  fails(() => post({ ...ok, started_at: new Date(Date.now() + 36e5).toISOString() }), 400, /future/);
  fails(() => post({ ...ok, ended_at: at('11T12:00'), goal_hours: 100 }), 400, /target/);
  fails(() => post({ ...ok, ended_at: at('11T12:00'), days: ['2026-06-10'] }), 400, /does not match/);
  post({ ...ok, ended_at: at('11T12:00') });
  fails(() => post({ ...ok, started_at: at('11T11:00'), ended_at: at('12T11:00') }), 409, /overlaps/);
  post({ ...ok, started_at: at('11T12:00'), ended_at: at('11T18:00') }); // back to back is fine
});
check('full days inside a fast are marked, and unmarked with it', () => {
  db.prepare("INSERT INTO fasted_days (date) VALUES ('2026-06-12')").run(); // marked by hand: must survive
  food('2026-06-13');
  const f = post({ date: '2026-06-10', started_at: at('10T20:00'), ended_at: at('14T08:00'), days: ['2026-06-11', '2026-06-12', '2026-06-13'] });
  assert.deepEqual(marks(), ['2026-06-11', '2026-06-12']);
  patch(f.id, { started_at: at('11T09:00'), days: ['2026-06-12', '2026-06-13'] });
  assert.deepEqual(marks(), ['2026-06-12']);
  del(f.id);
  assert.deepEqual(marks(), ['2026-06-12']);
});
check('longest fast joins marked days and timed fasts', () => {
  for (const d of ['2026-06-02', '2026-06-03', '2026-06-29', '2026-06-30']) db.prepare('INSERT INTO fasted_days (date) VALUES (?)').run(d);
  assert.equal(hours(), 48); // 2nd + 3rd; today (30th) is not over
  assert.equal(longestSpan(fastSpans('2026-06-30', 0)).days, true);
  const f = post({ date: '2026-06-03', started_at: at('03T21:00'), ended_at: at('04T09:00') });
  assert.equal(hours(), 57);
  assert.equal(hours(240), 53); // four hours west of UTC the 3rd ends at 04:00Z
  assert.equal(Math.round(longestSpan(fastSpans('2026-06-30', 0, { except: f.id })).seconds / 3600), 48);
});
check('a record is celebrated, a repeat is just a finished fast', () => {
  const run = (id) => routes.get('POST /api/fun/check')({ body: { today: '2026-06-30', tz: 0, after: 'fast', fast_id: id } }).moments.map((m) => m.kind).filter((k) => k.startsWith('fast'));
  routes.get('POST /api/fun/check')({ body: { today: '2026-06-30', tz: 0 } }); // first run is quiet
  const a = post({ date: '2026-06-05', started_at: at('05T20:00'), ended_at: at('06T12:00'), goal_hours: 16 });
  assert.deepEqual(run(a.id), ['fast_done']); // nothing to beat yet
  const b = post({ date: '2026-06-08', started_at: at('08T20:00'), ended_at: at('09T15:00') });
  assert.deepEqual(run(b.id), ['fast_best']);
  assert.deepEqual(run(b.id), []);
  const c = post({ date: '2026-06-10', started_at: at('10T20:00'), ended_at: at('11T10:00') });
  assert.deepEqual(run(c.id), ['fast_done']);
  const d = post({ date: '2026-06-12', started_at: at('12T20:00'), ended_at: at('13T01:00') });
  assert.deepEqual(run(d.id), []); // short ones pass without comment
  const get = (id) => trophies().badges.find((x) => x.id === id);
  assert.equal(get('longest_fast').progress.value, 19);
  assert.equal(get('longest_fast').tier_name, 'Platinum');
  assert.equal(get('fast_targets').tier, 1);
});
check('badge ladders: rising, 10 tiers at most, same length in pounds, a name for every tier', () => {
  for (const b of BADGES) for (const l of [b.tiers, b.lb?.tiers ?? []]) assert.ok(l.every((v, i) => !i || v > l[i - 1]), b.id);
  const lens = {};
  for (const unit of ['kg', 'lb']) {
    saveSettings({ weight_unit: unit });
    for (const b of trophies().badges) {
      if (!b.ladder) continue;
      assert.ok(b.ladder.length <= 10, b.id);
      assert.ok(b.ladder.every((t) => t.name && t.at), b.id);
      assert.equal(lens[b.id] ??= b.ladder.length, b.ladder.length, b.id);
    }
  }
});

db.close();
rmSync(dir, { recursive: true, force: true });
console.log(`${n} checks passed`);

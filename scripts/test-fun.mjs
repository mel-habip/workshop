// Checks for "How you got it" and the XP history (server/fun.js), on a throwaway database.
// Run: node scripts/test-fun.mjs
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const dir = mkdtempSync(path.join(os.tmpdir(), 'workshop-fun-'));
process.env.DATA_DIR = dir;
const { db } = await import('../server/db.js');
const { registerFunRoutes, BADGES } = await import('../server/fun.js');

const routes = new Map();
registerFunRoutes((m, p, fn) => routes.set(`${m} ${p}`, fn), { bad: (m) => new Error(m), obj: (v) => v, reqDate: (v) => v });
const get = (p, today = '2026-06-30') => routes.get(`GET /api/fun/${p}`)({ query: new URLSearchParams({ today }) });
const badge = (id) => get('trophies').badges.find((b) => b.id === id);
const food = (date, name, calories, protein = 0) => db.prepare(
  "INSERT INTO food_entries (date, meal, name, calories, protein) VALUES (?, 'dinner', ?, ?, ?)",
).run(date, name, calories, protein);

let n = 0;
const check = (name, fn) => { fn(); n++; console.log(`ok  ${name}`); };

food('2026-06-01', 'Toast', 200);
food('2026-06-03', 'Pizza', 2500, 90);
food('2026-06-03', 'Ice cream', 1200, 70);
food('2026-06-05', 'Toast', 200);
db.prepare("INSERT INTO body_weight (date, kg) VALUES ('2026-06-02', 80)").run();
db.prepare("INSERT INTO workouts (id, date, name, started_at, finished_at) VALUES (1, '2026-06-04', 'Push day', '2026-06-04 17:00:00', '2026-06-04 18:00:00')").run();
db.prepare('INSERT INTO workout_sets (workout_id, exercise_id, weight, reps) VALUES (1, 1, 100, 5)').run();

check('a single badge says what it asked for, the day and what did it', () => {
  const how = badge('big_day').how;
  assert.equal(how.need, 'Have a 3,500+ kcal day.');
  assert.equal(how.date, '2026-06-03');
  assert.match(how.note, /3,700 kcal that day\. Biggest: Pizza \(2,500\), Ice cream \(1,200\)\./);
});

check('every earned badge can explain itself', () => {
  for (const b of get('trophies').badges.filter((x) => x.tier)) {
    assert.ok(b.how?.need && b.how.date && b.how.note, b.id);
    assert.doesNotMatch(b.how.need, /\{n\}|\b1 (days|workouts|weeks)\b/, b.id);
  }
});

check('every secret badge has a "how" and ordinary ones have a hint', () => {
  for (const b of BADGES) assert.ok(b.secret ? b.how : b.hint, b.id);
});

check('XP history adds up to the level, day by day', () => {
  const h = get('xp');
  assert.equal(h.level.xp, get('trophies').level.xp);
  assert.equal(h.sources.reduce((a, s) => a + s.xp, 0), h.level.xp);
  assert.equal(h.days[0].total, h.level.xp);
  assert.equal(h.days.reduce((a, d) => a + d.xp, 0), h.level.xp);
  for (const d of h.days) assert.equal(d.xp, d.items.reduce((a, i) => a + i.xp, 0));
  assert.deepEqual(h.days.flatMap((d) => d.level_ups.map((u) => u.level)).sort((a, b) => a - b), Array.from({ length: h.level.level - 1 }, (_, i) => i + 2));
});

check('a badge stays, and says so, when the entry behind it is deleted', () => {
  db.exec("DELETE FROM food_entries WHERE name = 'Ice cream'");
  const b = badge('big_day');
  assert.equal(b.tier, 1);
  assert.equal(b.how.note, null);
  assert.equal(get('xp').level.xp, get('trophies').level.xp);
});

rmSync(dir, { recursive: true, force: true });
console.log(`${n} checks passed`);

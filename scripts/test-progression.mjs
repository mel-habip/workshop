// Unit tests for server/progression.js with constructed histories. Run: node test-progression.mjs <repo>
import assert from 'node:assert/strict';
import { pathToFileURL } from 'node:url';
import path from 'node:path';

const repo = process.argv[2];
const { suggestProgression, weightStep } = await import(pathToFileURL(path.join(repo, 'server', 'progression.js')).href);

const S = (w, r, warmup = false) => ({ weight: w, reps: r, minutes: null, distance: null, warmup });
const C = (min, km) => ({ weight: null, reps: null, minutes: min, distance: km, warmup: false });
const sess = (date, sets) => ({ date, sets });
let n = 0;
const t = (name, args, check) => {
  const out = suggestProgression(args);
  try { check(out); n++; console.log('ok  ', name.padEnd(46), out ? `${out.type}: ${out.text}  fill=${JSON.stringify(out.fill)}` : 'null'); }
  catch (e) { console.log('FAIL', name, out); throw e; }
};

// --- no history / warm-ups only
t('no history', { kind: 'strength', name: 'Bench Press', sessions: [], today: '2026-12-17' }, (o) => assert.equal(o, null));
t('warm-ups only -> null', { kind: 'strength', name: 'Bench Press', sessions: [sess('2026-12-10', [S(40, 8, true)])], today: '2026-12-17' }, (o) => assert.equal(o, null));

// --- up: same weight, hit twice (warm-ups ignored)
t('up: 4x8 @70 twice, bench +2.5', {
  kind: 'strength', name: 'Bench Press', today: '2026-12-17',
  sessions: [sess('2026-12-08', [S(40, 8, true), S(70, 8), S(70, 8), S(70, 8), S(70, 8)]), sess('2026-12-12', [S(50, 5, true), S(70, 8), S(70, 8), S(70, 8), S(70, 8)])],
}, (o) => { assert.equal(o.type, 'up'); assert.deepEqual(o.fill, { weight: 72.5, reps: 8 }); });

t('up: squat jumps 5', {
  kind: 'strength', name: 'Squat', today: '2026-12-17',
  sessions: [sess('2026-12-08', [S(100, 5), S(100, 5), S(100, 5)]), sess('2026-12-12', [S(100, 5), S(100, 5), S(100, 5)])],
}, (o) => { assert.equal(o.type, 'up'); assert.equal(o.fill.weight, 105); });

t('up: bulgarian split squat is not "big"', {
  kind: 'strength', name: 'Bulgarian Split Squat', today: '2026-12-17',
  sessions: [sess('2026-12-08', [S(40, 10), S(40, 10)]), sess('2026-12-12', [S(40, 10), S(40, 10)])],
}, (o) => assert.equal(o.fill.weight, 42.5));

t('up: lateral raise 8 kg -> +1', {
  kind: 'strength', name: 'Lateral Raise', today: '2026-12-17',
  sessions: [sess('2026-12-08', [S(8, 15), S(8, 15)]), sess('2026-12-12', [S(8, 15), S(8, 15)])],
}, (o) => assert.equal(o.fill.weight, 9));

t('up: dumbbell 22 kg -> +2', {
  kind: 'strength', name: 'Incline Dumbbell Press', today: '2026-12-17',
  sessions: [sess('2026-12-08', [S(22, 10), S(22, 10)]), sess('2026-12-12', [S(22, 10), S(22, 10)])],
}, (o) => assert.equal(o.fill.weight, 24));

t('up: micro-plate history (1.25 jumps) respected', {
  kind: 'strength', name: 'Overhead Press', today: '2026-12-17',
  sessions: [sess('2026-12-01', [S(45, 5)]), sess('2026-12-08', [S(46.25, 5)]), sess('2026-12-12', [S(46.25, 5)])],
}, (o) => assert.equal(o.fill.weight, 47.5));

t('up: plan target used (planned 8, did 8s)', {
  kind: 'strength', name: 'Bench Press', today: '2026-12-17',
  plan: [{ weight: 30, reps: 10, warmup: true }, { weight: 70, reps: 8, warmup: false }],
  sessions: [sess('2026-12-08', [S(70, 8), S(70, 9)]), sess('2026-12-12', [S(70, 8), S(70, 8)])],
}, (o) => { assert.equal(o.type, 'up'); assert.equal(o.fill.reps, 8); });

t('not up when plan target missed', {
  kind: 'strength', name: 'Bench Press', today: '2026-12-17',
  plan: [{ weight: 70, reps: 10, warmup: false }],
  sessions: [sess('2026-12-08', [S(70, 8), S(70, 8)]), sess('2026-12-12', [S(70, 8), S(70, 8)])],
}, (o) => { assert.equal(o.type, 'hold'); assert.deepEqual(o.fill, { weight: 70, reps: 10 }); });

t('not up when rep target fell (10s then 8s)', {
  kind: 'strength', name: 'Bench Press', today: '2026-12-17',
  sessions: [sess('2026-12-08', [S(70, 10), S(70, 10)]), sess('2026-12-12', [S(70, 8), S(70, 8)])],
}, (o) => assert.equal(o.type, 'hold'));

// --- hold: reps fell
t('hold: reps dipped at same weight', {
  kind: 'strength', name: 'Bench Press', today: '2026-12-17',
  sessions: [sess('2026-12-08', [S(70, 8), S(70, 8), S(70, 8)]), sess('2026-12-12', [S(70, 8), S(70, 7), S(70, 6)])],
}, (o) => { assert.equal(o.type, 'hold'); assert.match(o.text, /dipped 8,8,8 → 8,7,6/); assert.deepEqual(o.fill, { weight: 70, reps: 8 }); });

t('hold: weight dropped', {
  kind: 'strength', name: 'Bench Press', today: '2026-12-17',
  sessions: [sess('2026-12-08', [S(72.5, 8)]), sess('2026-12-12', [S(70, 8)])],
}, (o) => { assert.equal(o.type, 'hold'); assert.match(o.text, /down from 72.5/); });

// --- repeat: hit once after going up
t('repeat: hit new weight once', {
  kind: 'strength', name: 'Bench Press', today: '2026-12-17',
  sessions: [sess('2026-12-08', [S(70, 8), S(70, 8)]), sess('2026-12-12', [S(72.5, 8), S(72.5, 8)])],
}, (o) => { assert.equal(o.type, 'repeat'); assert.deepEqual(o.fill, { weight: 72.5, reps: 8 }); });

t('repeat: single session hit', {
  kind: 'strength', name: 'Bench Press', today: '2026-12-17',
  sessions: [sess('2026-12-12', [S(60, 10), S(60, 10)])],
}, (o) => assert.equal(o.type, 'repeat'));

// --- hold (build): missed reps after going up
t('hold/build: went up, missed reps', {
  kind: 'strength', name: 'Bench Press', today: '2026-12-17',
  sessions: [sess('2026-12-08', [S(70, 8), S(70, 8)]), sess('2026-12-12', [S(72.5, 8), S(72.5, 6)])],
}, (o) => { assert.equal(o.type, 'hold'); assert.match(o.text, /chase 8s · last 8,6/); });

// --- ease: long gap
t('ease: 4 weeks off -> 90%', {
  kind: 'strength', name: 'Bench Press', today: '2026-12-17',
  sessions: [sess('2026-11-15', [S(80, 8), S(80, 8)])],
}, (o) => { assert.equal(o.type, 'ease'); assert.deepEqual(o.fill, { weight: 72.5, reps: 8 }); });

t('ease: 8 weeks off -> 80%', {
  kind: 'strength', name: 'Squat', today: '2026-12-17',
  sessions: [sess('2026-10-15', [S(100, 5)])],
}, (o) => { assert.equal(o.type, 'ease'); assert.equal(o.fill.weight, 80); });

t('ease beats up', {
  kind: 'strength', name: 'Bench Press', today: '2026-12-17',
  sessions: [sess('2026-11-01', [S(70, 8)]), sess('2026-11-10', [S(70, 8)])],
}, (o) => assert.equal(o.type, 'ease'));

// --- plateau
t('plateau: e1RM flat over 3 sessions', {
  kind: 'strength', name: 'Overhead Press', today: '2026-12-17',
  sessions: [
    sess('2026-11-10', [S(47.5, 8), S(47.5, 8)]),
    sess('2026-11-20', [S(50, 6), S(50, 5)]),
    sess('2026-11-30', [S(47.5, 7), S(47.5, 7)]),
    sess('2026-12-10', [S(47.5, 8), S(47.5, 6)]),
  ],
}, (o) => { assert.equal(o.type, 'plateau'); assert.deepEqual(o.fill, { weight: 42.5, reps: 8 }); });

t('no plateau when e1RM rose recently', {
  kind: 'strength', name: 'Overhead Press', today: '2026-12-17',
  sessions: [
    sess('2026-11-10', [S(45, 8)]), sess('2026-11-20', [S(47.5, 8), S(47.5, 7)]),
    sess('2026-11-30', [S(47.5, 8), S(47.5, 7)]), sess('2026-12-10', [S(47.5, 8), S(47.5, 6)]),
  ],
}, (o) => assert.notEqual(o.type, 'plateau'));

// --- following the reset advice must not ask for another reset straight away
const stuck = [100, 100, 100, 100].map((w, i) => sess(`2026-11-0${i + 1}`, [S(w, 5), S(w, 5), S(w, 4)]));
const sim = (weights, reps = [5, 5, 4]) => [...stuck, ...weights.map((w, i) => sess(`2026-11-1${i}`, reps.map((r) => S(w, r))))];
const bench = (sessions) => ({ kind: 'strength', name: 'Bench Press', today: '2026-11-20', sessions });
t('plateau on a long stall', bench(stuck), (o) => { assert.equal(o.type, 'plateau'); assert.equal(o.fill.weight, 90); });
t('reset taken and hit -> repeat it, not "down from"', bench(sim([90], [5, 5, 5])), (o) => { assert.equal(o.type, 'repeat'); assert.equal(o.fill.weight, 90); });
for (let k = 1; k <= 6; k++) {
  t(`${k} sessions after the reset, still missing reps: no lower weight`, bench(sim(Array(k).fill(90))),
    (o) => { assert.notEqual(o.type, 'plateau'); assert.equal(o.fill.weight, 90); });
}
t('built back and stalled again -> plateau again', bench(sim([90, 95, 100, 100, 100, 100])), (o) => assert.equal(o.type, 'plateau'));

// --- bodyweight
t('bodyweight up: one more rep', {
  kind: 'strength', name: 'Pull-Up', today: '2026-12-17',
  sessions: [sess('2026-12-08', [S(null, 8), S(null, 8)]), sess('2026-12-12', [S(null, 8), S(null, 8), S(null, 8)])],
}, (o) => { assert.equal(o.type, 'up'); assert.deepEqual(o.fill, { weight: null, reps: 9 }); assert.match(o.text, /9 reps a set/); });

t('bodyweight hold: reps fell', {
  kind: 'strength', name: 'Pull-Up', today: '2026-12-17',
  sessions: [sess('2026-12-08', [S(null, 8), S(null, 8)]), sess('2026-12-12', [S(null, 8), S(null, 6)])],
}, (o) => { assert.equal(o.type, 'hold'); assert.match(o.text, /^Hold BW × 8/); });

t('bodyweight plateau', {
  kind: 'strength', name: 'Dip', today: '2026-12-17',
  sessions: [sess('2026-11-10', [S(0, 12)]), sess('2026-11-20', [S(0, 10), S(0, 9)]), sess('2026-11-30', [S(0, 11), S(0, 10)]), sess('2026-12-10', [S(0, 12), S(0, 9)])],
}, (o) => { assert.equal(o.type, 'plateau'); assert.match(o.text, /stuck at 12 reps/); });

t('bodyweight ease', {
  kind: 'strength', name: 'Push-Up', today: '2026-12-17',
  sessions: [sess('2026-11-01', [S(null, 20)])],
}, (o) => { assert.equal(o.type, 'ease'); assert.deepEqual(o.fill, { weight: null, reps: 16 }); });

// --- cardio
t('cardio repeat: one session', { kind: 'cardio', name: 'Running', today: '2026-12-17', sessions: [sess('2026-12-10', [C(30, 5)])] },
  (o) => { assert.equal(o.type, 'repeat'); assert.deepEqual(o.fill, { minutes: 30, distance: 5 }); });
t('cardio up: +10% at same pace', { kind: 'cardio', name: 'Running', today: '2026-12-17', sessions: [sess('2026-12-03', [C(30, 5)]), sess('2026-12-10', [C(30, 5)])] },
  (o) => { assert.equal(o.type, 'up'); assert.deepEqual(o.fill, { minutes: 33, distance: 5.5 }); assert.match(o.text, /6:00\/km/); });
t('cardio repeat: just jumped >10%', { kind: 'cardio', name: 'Running', today: '2026-12-17', sessions: [sess('2026-12-03', [C(30, 5)]), sess('2026-12-10', [C(37, 6)])] },
  (o) => assert.equal(o.type, 'repeat'));
t('cardio hold: pace slipped', { kind: 'cardio', name: 'Running', today: '2026-12-17', sessions: [sess('2026-12-03', [C(30, 5)]), sess('2026-12-10', [C(33, 5)])] },
  (o) => { assert.equal(o.type, 'hold'); assert.equal(o.fill.minutes, 30); assert.match(o.text, /6:00 → 6:36/); });
t('cardio ease', { kind: 'cardio', name: 'Running', today: '2026-12-17', sessions: [sess('2026-11-10', [C(30, 5)])] },
  (o) => { assert.equal(o.type, 'ease'); assert.equal(o.fill.distance, 4); assert.equal(o.fill.minutes, 24); });
t('cardio plateau', {
  kind: 'cardio', name: 'Running', today: '2026-12-17',
  sessions: [sess('2026-11-20', [C(30, 5)]), sess('2026-11-27', [C(31, 5)]), sess('2026-12-03', [C(30, 4.9)]), sess('2026-12-10', [C(30.5, 5)])],
}, (o) => { assert.equal(o.type, 'plateau'); assert.equal(o.fill.distance, 5.5); });
t('cardio time-only up', { kind: 'cardio', name: 'Elliptical', today: '2026-12-17', sessions: [sess('2026-12-03', [C(20, null)]), sess('2026-12-10', [C(20, null)])] },
  (o) => { assert.equal(o.type, 'up'); assert.deepEqual(o.fill, { minutes: 22, distance: null }); });
t('cardio time-only plateau', {
  kind: 'cardio', name: 'Elliptical', today: '2026-12-17',
  sessions: [sess('2026-11-20', [C(20, null)]), sess('2026-11-27', [C(20, null)]), sess('2026-12-03', [C(19, null)]), sess('2026-12-10', [C(20, null)])],
}, (o) => { assert.equal(o.type, 'plateau'); assert.equal(o.fill.minutes, 22); });
t('cardio warm-up set ignored', { kind: 'cardio', name: 'Running', today: '2026-12-17', sessions: [sess('2026-12-10', [{ ...C(10, 1), warmup: true }])] },
  (o) => assert.equal(o, null));

// --- step function directly
assert.equal(weightStep('Deadlift', 140), 5);
assert.equal(weightStep('Deadlift', 30), 2.5); // light pull: no 5 kg jumps
assert.equal(weightStep('Leg Press', 120), 5);
assert.equal(weightStep('Barbell Curl', 30), 2.5);
assert.equal(weightStep('Hammer Curl', 14), 2);
assert.equal(weightStep('Lateral Raise', 6), 1);
assert.equal(weightStep('Bench Press', 80, [75, 77.5, 78.75, 80]), 1.25);
assert.equal(weightStep('Bench Press', 80, [75, 80]), 2.5); // last jump bigger than default: keep default
n += 8;

// --- pounds: stored kg in, pound steps and text out, kg fill back
const KG = 0.45359237;
const lbSess = (date, lb, reps) => sess(date, [S(lb * KG, reps), S(lb * KG, reps)]);
t('lb: bench 135 twice -> 140', { kind: 'strength', name: 'Bench Press', unit: 'lb', today: '2026-12-17', sessions: [lbSess('2026-12-08', 135, 8), lbSess('2026-12-12', 135, 8)] },
  (o) => { assert.match(o.text, /^Try 140 /); assert.equal(o.fill.weight, Math.round(140 * KG * 10000) / 10000); });
t('lb: squat jumps 10', { kind: 'strength', name: 'Squat', unit: 'lb', today: '2026-12-17', sessions: [lbSess('2026-12-08', 225, 5), lbSess('2026-12-12', 225, 5)] },
  (o) => assert.match(o.text, /^Try 235 /));
console.log(`\n${n} checks passed`);

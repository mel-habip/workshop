// Checks for food amounts (public/js/food/amount.js), supersets and plates (public/js/gym/superset.js, plates.js).
// Run: node scripts/test-amounts.mjs
import assert from 'node:assert/strict';
import {
  parseAmount, formatAmount, withCount, withGrams, stepAmount, compareAmounts, tidyAmount, isCorrection, matchRemembered, scaleNutrients,
} from '../public/js/food/amount.js';
import { loadBar, sideText, isBarLift, PLATES } from '../public/js/gym/plates.js';
import { tidySupersets, moveInList, toggleLink, setGroup, supersetLabels, afterSet } from '../public/js/gym/superset.js';

let n = 0;
function check(name, fn) { fn(); n++; console.log(`ok  ${name}`); }
const round = (x) => Math.round(x * 1000) / 1000;
const k = (a, b) => { const c = compareAmounts(a, b); return c && (c.redefined ? [round(c.k), 'fix'] : round(c.k)); };
const count = (q, c) => formatAmount(withCount(parseAmount(q), c));
const weigh = (q, g) => formatAmount(withGrams(parseAmount(q), g));

check('amounts read and written back unchanged', () => {
  for (const q of ['1 block (500 g)', '2 large (100 g)', '200 g', '1 cup (240 ml)', '2 x 50 g', '3 slices (30 g each)', '1.5 cups', '200 g cooked', '1 bowl of soup']) {
    assert.equal(formatAmount(parseAmount(q)), q);
  }
  assert.equal(parseAmount('2 x 50 g').g, 100);
  assert.equal(parseAmount('3 slices (30 g each)').g, 90);
  assert.equal(parseAmount('1.5 kg').g, 1500);
  assert.equal(parseAmount('1 1/2 cups').n, 1.5);
  assert.equal(parseAmount('1½ cups').n, 1.5);
  assert.equal(parseAmount('half a pizza').n, 0.5);
});
check('more or fewer pieces', () => {
  assert.equal(count('1 egg', 3), '3 eggs');
  assert.equal(count('3 eggs (150 g)', 1), '1 egg (50 g)');
  assert.equal(count('1 large (50 g)', 2), '2 large (100 g)');
  assert.equal(count('1 slice of bread (40 g)', 2), '2 slices of bread (80 g)');
  assert.equal(count('2 x 50 g', 3), '3 x 50 g');
  assert.equal(count('3 slices (30 g each)', 2), '2 slices (30 g each)');
  assert.equal(count('a handful', 2), '2 handfuls');
  assert.equal(count('some', 2), '2 × some');
  assert.equal(count('', 2), '2 servings');
  assert.equal(formatAmount(parseAmount('1 block (500 g)'), { short: true }), '1 block');
  assert.equal(formatAmount(parseAmount('2 x 50 g'), { short: true }), '2');
});
check('another weight', () => {
  assert.equal(weigh('1 block (500 g)', 100), '1 block (100 g)');
  assert.equal(weigh('200 g', 150), '150 g');
  assert.equal(weigh('1 cup (240 ml)', 120), '1 cup (120 ml)');
});
check('the - and + buttons', () => {
  const walk = (q, ...dirs) => dirs.reduce((p, d) => stepAmount(p, d), parseAmount(q));
  assert.equal(formatAmount(walk('1 egg', 1, 1)), '3 eggs');
  assert.equal(walk('1 egg', -1).n, 0.5);
  assert.equal(walk('1 egg', -1, -1, -1).n, 0.25);
  assert.equal(walk('1 egg', -1, -1, 1, 1).n, 1);
  assert.equal(walk('1.5 cups', 1).n, 2);
  assert.equal(formatAmount(walk('200 g', 1)), '225 g');
  assert.equal(formatAmount(walk('200 g', -1)), '190 g');
  assert.equal(formatAmount(walk('187 g', 1)), '190 g');
  assert.equal(walk('5 g', -1, -1).g, 5);
});
check('how much more is it', () => {
  assert.equal(k('2 eggs', '3 eggs'), 1.5);
  assert.equal(k('1 egg (50 g)', '3'), 3);
  assert.equal(k('200 g', '150'), 0.75);
  assert.equal(k('1 block (500 g)', '100 g'), 0.2);
  assert.deepEqual(k('1 block (500 g)', '1 block (100 g)'), [0.2, 'fix']);
  assert.equal(k('1 block (500 g)', '2 blocks (500 g)'), 2); // bracket left behind
  assert.equal(k('3 pieces (25 g)', '1 piece (8.3 g)'), round(1 / 3));
  assert.equal(k('1 large', '2 eggs'), 2);
  assert.equal(k('1 small', '1 large'), null);
  assert.equal(k('1 bowl', '2 slices'), null);
  assert.equal(k('1 bowl', '300 g'), null);
  assert.equal(k('200 g', '200 ml'), null);
  assert.equal(k('1 kg', '500 g'), 0.5);
});
check('typed amounts are tidied', () => {
  assert.equal(tidyAmount('3', '1 egg (50 g)'), '3 eggs (150 g)');
  assert.equal(tidyAmount('150', '200 g'), '150 g');
  assert.equal(tidyAmount('2 blocks (500 g)', '1 block (500 g)'), '2 blocks (1000 g)');
  assert.equal(tidyAmount('100 g', '1 block (500 g)'), '100 g');
});
check('only fixes count as corrections', () => {
  const tofu = { name: 'Tofu', quantity: '1 block (500 g)', calories: 720, protein: 80, carbs: 10, fat: 43, fiber: 5, sugar: null };
  const now = (quantity, f, more = {}) => ({ ...tofu, quantity, ...scaleNutrients(tofu, f), ...more });
  assert.equal(isCorrection(tofu, tofu), false);
  assert.equal(isCorrection(tofu, now('2 blocks (1000 g)', 2)), false);
  assert.equal(isCorrection(tofu, now('100 g', 0.2)), false);
  assert.equal(isCorrection(tofu, now('1 block (100 g)', 0.2)), true);
  assert.equal(isCorrection(tofu, now('1 block (500 g)', 1, { calories: 600 })), true);
  assert.equal(isCorrection(tofu, now('1 block (500 g)', 1, { name: 'Smoked tofu' })), true);
  assert.equal(isCorrection(tofu, now('2 blocks (1000 g)', 1)), true); // amount doubled, numbers did not follow
});
check('a remembered block is Mel\'s block', () => {
  assert.deepEqual(matchRemembered('1 block (100 g)', '1 block (500 g)', 'one block of tofu'), { k: 1, quantity: '1 block (100 g)' });
  assert.deepEqual(matchRemembered('1 block (100 g)', '2 blocks (1000 g)', '2 blocks of tofu'), { k: 2, quantity: '2 blocks (200 g)' });
  assert.deepEqual(matchRemembered('1 block (100 g)', '1 block (500 g)', 'a 500g block of tofu'), { k: 5, quantity: '1 block (500 g)' });
  assert.deepEqual(matchRemembered('1 block (100 g)', '250 g', '250 g tofu'), { k: 2.5, quantity: '250 g' });
  assert.deepEqual(matchRemembered('1 scoop', '2 scoops (60 g)', ''), { k: 2, quantity: '2 scoops (60 g)' });
  assert.equal(matchRemembered('1 bowl', '2 slices', ''), null);
});

const list = (s) => s.split(' ').map((x) => ({ exercise_id: x[0], superset: x[1] ? Number(x[1]) : null }));
const show = (l) => l && l.map((x) => x.exercise_id + (x.superset ?? '')).join(' ');
check('superset groups', () => {
  assert.equal(show(tidySupersets(list('a5 b5 c d7 e2 f2'))), 'a1 b1 c d e2 f2');
  assert.equal(show(tidySupersets(list('a1 b c1'))), 'a b c');
  assert.equal(show(toggleLink(list('a b c'), 0)), 'a1 b1 c');
  assert.equal(show(toggleLink(list('a1 b1 c'), 1)), 'a1 b1 c1');
  assert.equal(show(toggleLink(list('a1 b1 c2 d2'), 1)), 'a1 b1 c1 d1');
  assert.equal(show(toggleLink(list('a1 b1 c1'), 0)), 'a b1 c1');
  assert.equal(show(toggleLink(list('a1 b1'), 0)), 'a b');
  assert.equal(show(setGroup(list('a b c d'), ['a', 'd'])), 'a1 d1 b c');
  assert.equal(show(setGroup(list('a1 b1 c1 d'), ['b'])), 'a1 c1 b d');
  assert.equal(show(setGroup(list('a1 b1 c d'), ['b', 'd'])), 'a b1 d1 c');
  assert.deepEqual(supersetLabels(list('a1 b1 c d2 e2')), ['A1', 'A2', null, 'B1', 'B2']);
});
check('moving keeps supersets together', () => {
  assert.equal(show(moveInList(list('a1 b1 c'), 0, 1)), 'b1 a1 c');
  assert.equal(show(moveInList(list('a1 b1 c'), 1, 1)), 'c a1 b1');
  assert.equal(show(moveInList(list('a1 b1 c'), 2, -1)), 'c a1 b1');
  assert.equal(show(moveInList(list('a1 b1 c2 d2'), 2, -1)), 'c2 d2 a1 b1');
  assert.equal(moveInList(list('a1 b1 c'), 0, -1), null);
  assert.equal(moveInList(list('a b'), 1, 1), null);
});
check('rest only after a round', () => {
  const l = list('a1 b1 c');
  const step = (ex, done, plan) => {
    const r = afterSet(l, ex, (x) => done[x.exercise_id] || 0, (x) => (plan ? plan[x.exercise_id] - (done[x.exercise_id] || 0) : null));
    return r && [r.next?.exercise_id ?? null, r.rest];
  };
  assert.equal(step('c', { c: 1 }), null);
  assert.deepEqual(step('a', { a: 1 }), ['b', false]);
  assert.deepEqual(step('b', { a: 1, b: 1 }), ['a', true]);
  assert.deepEqual(step('a', { a: 2, b: 1 }), ['b', false]);
  assert.deepEqual(step('b', { b: 1 }), ['a', false]); // started with the second one
  assert.deepEqual(step('b', { a: 2, b: 3 }, { a: 2, b: 4 }), ['b', true]); // a has no sets left
  assert.deepEqual(step('b', { a: 3, b: 3 }, { a: 3, b: 3 }), [null, true]);
});
check('plates on each side', () => {
  const lb = (w, bar = 45, plates = PLATES.lb) => { const r = loadBar(w, bar, plates, 'lb'); return r && [sideText(r.side), r.total, r.exact]; };
  assert.deepEqual(lb(185), ['45 + 25', 185, true]);
  assert.deepEqual(lb(225), ['2 × 45', 225, true]);
  assert.deepEqual(lb(135), ['45', 135, true]);
  assert.deepEqual(lb(45), ['', 45, true]);
  assert.deepEqual(lb(20), ['', 45, false]);
  assert.deepEqual(lb(187), ['45 + 25', 185, false]);
  assert.deepEqual(lb(189), ['45 + 25 + 2.5', 190, false]);
  assert.deepEqual(lb(115, 45, [45, 25, 10, 5, 2.5]), ['25 + 10', 115, true]);
  assert.deepEqual(lb(185, 45, []), ['', 45, false]);
  assert.deepEqual(lb(95, 45, [45, 10]), ['2 × 10', 85, false]);
  const kg = loadBar(82.5, 20, PLATES.kg, 'kg');
  assert.deepEqual([sideText(kg.side), kg.total, kg.exact], ['25 + 5 + 1.25', 82.5, true]);
  for (const bad of [null, 0, -5, NaN, 99999]) assert.equal(loadBar(bad, 45, PLATES.lb, 'lb'), null);
  // Every loadable weight is loaded exactly.
  for (let w = 45; w <= 700; w += 5) assert.equal(loadBar(w, 45, PLATES.lb, 'lb').exact, true);
  assert.deepEqual(['Bench Press', 'Squat', 'Romanian Deadlift', 'Barbell Curl'].map(isBarLift), [true, true, true, true]);
  assert.deepEqual(['Dumbbell Bench Press', 'Bulgarian Split Squat', 'Leg Press', 'Lat Pulldown'].map(isBarLift), [false, false, false, false]);
});
console.log(`${n} checks passed`);

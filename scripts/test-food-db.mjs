// Checks for the numbers check (public/js/food/check.js), the food database step (server/usda.js), the search in
// "Add manually" (server/food-search.js) and what Pip's logging goes through (groundEstimates in server/food.js).
// Run: node scripts/test-food-db.mjs
import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { gunzipSync } from 'node:zlib';
import { checkNumbers } from '../public/js/food/check.js';
import { scoreFood, healthNote } from '../public/js/food/health.js';
import { allFoods, buildIndex, checkAgainstReference, fromReference, parseData, DATA_FILE } from '../server/usda.js';
import { buildSearch } from '../server/food-search.js';
import { formatAmount, parseAmount, stepAmount } from '../public/js/food/amount.js';

let n = 0;
const check = async (name, fn) => { await fn(); n++; console.log(`ok  ${name}`); };
const food = (name, quantity, calories, protein, carbs, fat, fiber = 0, sugar = 0) => ({ name, quantity, calories, protein, carbs, fat, fiber, sugar });

await check('ordinary foods pass, including drinks with alcohol and high-fibre foods', () => {
  for (const x of [
    food('Chicken breast', '150 g', 248, 46.5, 0, 5.4),
    food('Banana', '1 medium (118 g)', 105, 1.3, 27, 0.4, 3.1, 14),
    food('Beer', '1 can (355 ml)', 153, 1.6, 13, 0),
    food('Vodka soda', '1 glass (250 ml)', 97, 0, 0, 0),
    food('Chia seeds', '30 g', 146, 5, 12.6, 9.2, 10.3),
    food('Lettuce', '50 g', 8, 0.6, 1.5, 0.1, 0.9, 0.6),
    food('Diet cola', '1 can (355 ml)', 1, 0.3, 0.4, 0),
    food('Water', '1 glass (250 ml)', 0, 0, 0, 0),
  ]) assert.equal(checkNumbers(x), null, x.name);
});

await check('numbers that cannot be right are pointed out', () => {
  assert.match(checkNumbers(food('Bagel', '1 bagel (100 g)', 80, 10, 55, 2)), /look low/);
  assert.match(checkNumbers(food('Rice', '200 g', 900, 5, 56, 1)), /look high/);
  assert.match(checkNumbers(food('Ginger tea', '200 g', 300, 0, 2, 0)), /look high/); // "gin" inside a word is not alcohol
  assert.match(checkNumbers(food('Protein bar', '1 bar (50 g)', 400, 30, 30, 18)), /weighs/);
  assert.match(checkNumbers(food('Oil', '10 g', 150, 0, 0, 10)), /weight can hold/);
  assert.match(checkNumbers(food('Jam', '20 g', 50, 0, 12, 0, 0, 15)), /sugar/);
});

const FOODS = parseData([
  '# name, calories, protein, carbs, fat, fiber, sugar per 100 g',
  'Rice, white, long-grain, regular, cooked\t130\t2.69\t28.17\t0.28\t0.4\t0.05',
  'Rice, white, long-grain, regular, raw, enriched\t365\t7.13\t79.95\t0.66\t1.3\t0.12',
  'Chicken, broilers or fryers, breast, meat only, cooked, roasted\t165\t31.02\t0\t3.57\t0\t0',
  'Chicken, broilers or fryers, breast, meat only, raw\t120\t22.5\t0\t2.62\t\t',
  'Soup, chicken noodle, canned\t25\t1.3\t2.9\t0.9\t0.2\t0.3',
  'Egg, whole, cooked, fried\t196\t13.61\t0.83\t14.84\t0\t0.4',
].join('\n'));
const find = buildIndex(FOODS);

await check('the search puts the matching foods first, plurals and word order aside', () => {
  assert.equal(find('cooked white rice')[0].name, 'Rice, white, long-grain, regular, cooked');
  assert.match(find('chicken breasts roasted')[0].name, /roasted/);
  assert.match(find('fried eggs')[0].name, /^Egg/);
  assert.deepEqual(find('tiramisu'), []);
  assert.deepEqual(find(''), []);
  assert.equal(FOODS[3].fiber, null);
});

const rice = { ...food('Rice', '1 cup (200 g)', 240, 5, 52, 1, 1, 0), lookup: 'rice white cooked', grams: 200, usual: false };
const chooseRaw = async (list) => [{ item: list[0].item, choice: list[0].candidates.findIndex((c) => /raw/.test(c.name)) + 1 }];
const chooseFirst = async (list) => list.map((x) => ({ item: x.item, choice: 1 }));

await check('the chosen entry gives the numbers for the weight eaten', async () => {
  const [out] = await checkAgainstReference([rice], chooseFirst, find);
  assert.equal(out.calories, 260);
  assert.equal(out.carbs, 56.3);
  assert.equal(out.reference, 'Rice, white, long-grain, regular, cooked');
  assert.ok(!('lookup' in out) && !('grams' in out));
});

await check('a wrong form (raw for cooked) is refused and the estimate kept', async () => {
  const [out] = await checkAgainstReference([rice], chooseRaw, find);
  assert.equal(out.calories, 240);
  assert.ok(!out.reference);
  assert.equal(fromReference({ calories: 10 }, { name: 'x', calories: 30 }, 100).calories, 30); // small gaps are fine
});

await check('a value the database lacks keeps the estimate', async () => {
  const out = fromReference(food('Chicken', '100 g', 130, 23, 0, 3, 0.5, 0), FOODS[3], 100);
  assert.equal(out.fiber, 0.5);
  assert.equal(out.protein, 22.5);
});

await check('usual foods, branded foods and foods without a weight are not asked about', async () => {
  let calls = 0;
  const items = [{ ...rice, usual: true }, { ...rice, lookup: '' }, { ...rice, quantity: '1 cup', grams: 0 }];
  const out = await checkAgainstReference(items, async () => { calls++; return []; }, find);
  assert.equal(calls, 0);
  assert.deepEqual(out.map((x) => x.calories), [240, 240, 240]);
});

await check('if the second call fails or answers nonsense, the estimate stands', async () => {
  const quiet = console.error;
  console.error = () => {};
  const [failed] = await checkAgainstReference([rice], async () => { throw new Error('rate limited'); }, find);
  console.error = quiet;
  const [odd] = await checkAgainstReference([rice], async () => [{ item: 1, choice: 99 }, { item: 7, choice: 1 }], find);
  assert.equal(failed.calories, 240);
  assert.equal(odd.calories, 240);
});

await check('the shipped USDA list loads and finds everyday foods', () => {
  const all = parseData(gunzipSync(readFileSync(DATA_FILE)).toString('utf8'));
  assert.ok(all.length > 12000);
  const real = buildIndex(all);
  for (const [query, expect] of [
    ['chicken breast meat roasted', /breast, meat only, cooked, roasted/], ['rice white long grain cooked', /^Rice, white.*cooked/],
    ['egg whole fried', /^Egg, whole.*fried/], ['coffee black', /^Coffee/], ['almonds', /^Almonds|^Nuts, almonds/],
    ['olive oil', /olive/i], ['yogurt greek plain nonfat', /^Yogurt, Greek.*plain/],
  ]) assert.ok(real(query).some((f) => expect.test(f.name)), query);
  assert.ok(all.filter((f) => checkNumbers({ ...f, quantity: '100 g' })).length < all.length / 200, 'the numbers check cries wolf');
});

const all = parseData(gunzipSync(readFileSync(DATA_FILE)).toString('utf8'));
const lookUp = buildSearch(all);
const names = (q) => lookUp(q, 8).foods.map((f) => f.name);

await check('search forgives typos, half-typed words and other names', () => {
  for (const [query, expect] of [
    ['chicken breast', /^Chicken breast/], ['chiken brest', /^Chicken breast/], ['chicken brea', /^Chicken breast/],
    ['eggs', /^Egg, whole/], ['yoghurt greek', /^Yogurt, Greek/], ['porridge', /^Oat/], ['soda', /^Soft drink/],
    ['banana', /^Banana, raw/], ['salmon', /^Fish, salmon/], ['white bread', /^Bread, white/], ['coffee', /^Coffee, (NS|brewed)/],
  ]) assert.ok(names(query).slice(0, 4).some((x) => expect.test(x)), `${query}: ${names(query).slice(0, 4).join(' | ')}`);
  assert.deepEqual(names('zzzzqq'), []);
  assert.deepEqual(names(''), []);
  assert.equal(lookUp('banana qqqq').partial, true);
  assert.equal(lookUp('banana').partial, false);
  assert.match(names('diet coke')[0], /^Soft drink, cola, diet/);
  assert.ok(!names('coke').some((x) => /^Cake/.test(x)));
  assert.equal(names('200g chicken breast')[0], names('chicken breast')[0]);
  assert.equal(names('1 cup rice')[0], names('rice')[0]);
  assert.match(names('milk 2%')[0], /2%/);
});

await check('a size named inside a portion survives the + button', () => {
  assert.equal(formatAmount(stepAmount(parseAmount('1 6 oz container (170 g)'), 1)), '2 6 oz containers (340 g)');
});

await check('every portion reads back as its own weight', () => {
  let count = 0;
  for (const f of all) {
    for (const p of f.portions) {
      const g = parseAmount(`${p.label} (${Math.round(p.grams)} g)`).g;
      assert.ok(Math.abs(g - p.grams) <= Math.max(2, p.grams * 0.04), `${f.name}: ${p.label} ${p.grams} read as ${g}`);
      count++;
    }
  }
  assert.ok(count > 20000);
  assert.ok(lookUp('egg whole raw').foods[0].portions.length);
});

const dir = mkdtempSync(path.join(tmpdir(), 'food-db-'));
process.env.DATA_DIR = dir;
delete process.env.ANTHROPIC_API_KEY; // the second model call fails here, so no network is used
delete process.env.ANTHROPIC_AUTH_TOKEN;
const { groundEstimates, foodKey } = await import('../server/food.js');
const { db } = await import('../server/db.js');

await check("Pip's foods get Mel's saved numbers, and numbers Mel said are left alone", async () => {
  db.prepare(`INSERT INTO food_memory (key, name, quantity, calories, protein, carbs, fat, source, last_used)
    VALUES (?, 'Protein bar', '1 bar (60 g)', 210, 21, 20, 6, 'corrected', '2026-01-01')`).run(foodKey('Protein bar'));
  const bar = { ...food('protein bar', '2 bars (120 g)', 500, 30, 50, 20), lookup: '', grams: 120 };
  const quiet = console.error;
  console.error = () => {};
  const [mine, said, plain] = await groundEstimates([bar, { ...bar, stated: true }, { ...rice, usual: undefined }]);
  console.error = quiet;
  assert.equal(mine.calories, 420);
  assert.equal(mine.name, 'Protein bar');
  assert.equal(said.calories, 500);
  assert.ok(!('lookup' in said) && !('stated' in said));
  assert.equal(plain.calories, 240); // no model to choose an entry: the estimate stands
});

await check('the health score rubric ranks everyday foods as expected', () => {
  const score = (name) => {
    const f = allFoods().find((x) => x.name === name);
    assert.ok(f, `not in the list: ${name}`);
    return f.health_score;
  };
  const range = (name, low, high) => { const s = score(name); assert.ok(s >= low && s <= high, `${name}: ${s}, wanted ${low}-${high}`); };
  range('Broccoli, raw', 9, 10);
  range('Apple, raw', 8, 10);
  range('Chicken, broilers or fryers, breast, meat only, cooked, roasted', 8, 10);
  range('Bread, whole wheat', 7, 9);
  range('Bread, white', 4, 6);
  range('Potato, french fries, fast food', 3, 5);
  range('Pork bacon, NS as to fresh, smoked or cured, cooked', 1, 2);
  range('Doughnut, NFS', 1, 2);
  range('Water, tap', 10, 10);
  range('Coffee, brewed', 9, 9);
  range('Soft drink, cola', 1, 3);
  range('Soft drink, cola, diet', 5, 5);
  range('Rice, brown, cooked, NS as to fat', 6, 8);
});

await check('every listed food has a score from 1 to 10 and says why', () => {
  for (const f of allFoods()) {
    assert.ok(Number.isInteger(f.health_score) && f.health_score >= 1 && f.health_score <= 10, f.name);
    assert.ok(f.health_note, f.name);
  }
});

await check('unmeasured values neither help nor hurt, and the reasons add up', () => {
  const plain = scoreFood({ name: 'Thing', kind: 'other', per100: { calories: 100, protein: 1, carbs: 20, fat: 1, fiber: null, sugar: null }, satFat: null, sodium: null });
  assert.equal(plain.score, 6);
  assert.match(healthNote(plain), /starts at 6/);
  const ham = scoreFood({ name: 'Ham', kind: 'processed', per100: { calories: 110, protein: 18, carbs: 1, fat: 3, fiber: 0, sugar: 1 }, satFat: 1, sodium: 1200 });
  assert.equal(ham.score, 6 + ham.reasons.reduce((a, [points]) => a + points, 0));
  assert.match(healthNote(ham), /processed meat/);
});

await check('a food picked from the list brings its own score in place of the estimate\'s', () => {
  const food = allFoods().find((x) => x.name === 'Broccoli, raw');
  const out = fromReference({ name: 'Broccoli', quantity: '100 g', calories: 35, protein: 3, carbs: 7, fat: 0, fiber: 2, sugar: 2, health_score: 4, health_note: 'guess' }, food, 100);
  assert.equal(out.health_score, food.health_score);
  assert.equal(out.health_note, food.health_note);
});

rmSync(dir, { recursive: true, force: true });
console.log(`${n} checks passed`);

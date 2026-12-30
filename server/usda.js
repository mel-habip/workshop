// USDA FoodData Central, shipped with the app (public domain, no key, no network): values per 100 g for generic foods.
// The data file is built by scripts/build-food-db.mjs. An estimate is checked against it in three steps: search the
// list by words here, let the model say which candidate (if any) is the same food, then do the sums here.
// Anything that fails leaves the AI's own estimate as it was.
import { readFileSync } from 'node:fs';
import { gunzipSync } from 'node:zlib';
import { parseAmount } from '../public/js/food/amount.js';
import { scoreFood, healthNote } from '../public/js/food/health.js';

export const DATA_FILE = new URL('./usda-foods.tsv.gz', import.meta.url);
/** Columns of the data file, after the description. Per 100 g; empty = not measured. */
export const NUTRIENTS = ['calories', 'protein', 'carbs', 'fat', 'fiber', 'sugar'];
/** After those in the file: saturated fat, sodium, the kind of food, the survey flag, the portions. */
const AT = { satFat: 7, sodium: 8, kind: 9, survey: 10, portions: 11 };

const CANDIDATES = 12;
// Words that say nothing about which food it is. "raw", "cooked", "fried" and the like do, so they stay.
const STOP = new Set('a an the of with and or in on to from as for ns nfs type made'.split(' '));

export function words(text) {
  return String(text || '').toLowerCase().normalize('NFD').replace(/[\u0300-\u036f]/g, '').replace(/['\u2019]/g, '')
    .split(/[^a-z0-9%]+/).filter((w) => w && !STOP.has(w)).map(singular);
}
function singular(w) {
  if (w.length > 4 && w.endsWith('ies')) return `${w.slice(0, -3)}y`;
  if (w.length > 4 && /(ches|shes|sses|xes|oes)$/.test(w)) return w.slice(0, -2);
  if (w.length > 3 && w.endsWith('s') && !w.endsWith('ss') && !w.endsWith('us')) return w.slice(0, -1);
  return w;
}

/** Index over [{ name, calories, ... }]. Exported for tests; the app uses search(). */
export function buildIndex(foods) {
  const posts = new Map(); // word -> indexes of the foods that have it
  const entries = foods.map((food, i) => {
    const list = words(food.name);
    const set = new Set(list);
    for (const w of set) {
      if (!posts.has(w)) posts.set(w, []);
      posts.get(w).push(i);
    }
    return { food, set, head: list[0], size: set.size };
  });
  const weight = (w) => Math.log(1 + entries.length / (1 + (posts.get(w)?.length || 0))); // rare words count more

  /** The foods that share the most of the query's words, best first. The query's first word should be the food itself. */
  return function find(query, limit = CANDIDATES) {
    const q = [...new Set(words(query))];
    if (!q.length) return [];
    const total = q.reduce((a, w) => a + weight(w), 0);
    const hits = new Map();
    for (const w of q) for (const i of posts.get(w) || []) hits.set(i, (hits.get(i) || 0) + weight(w));
    return [...hits]
      .map(([i, got]) => {
        const e = entries[i];
        const cover = got / total;
        // USDA names lead with the food itself ("Chicken, breast, roasted"); shorter names are the plainer food.
        const lead = (e.set.has(q[0]) ? 0.2 : 0) + (q.includes(e.head) ? 0.15 : 0);
        return { food: e.food, cover, score: cover + lead - Math.min(e.size, 30) * 0.004 };
      })
      .filter((x) => x.cover >= 0.4)
      .sort((a, b) => b.score - a.score || a.food.name.length - b.food.name.length)
      .slice(0, limit)
      .map((x) => x.food);
  };
}

export function parseData(tsv) {
  return tsv.split('\n').filter((line) => line && !line.startsWith('#')).map((line) => {
    const cells = line.split('\t');
    const food = { name: cells[0] };
    NUTRIENTS.forEach((k, i) => { food[k] = cells[i + 1] === '' || cells[i + 1] === undefined ? null : Number(cells[i + 1]); });
    const number = (i) => (cells[i] === '' || cells[i] === undefined ? null : Number(cells[i]));
    const health = scoreFood({ name: food.name, kind: cells[AT.kind], per100: food, satFat: number(AT.satFat), sodium: number(AT.sodium) });
    food.health_score = health.score;
    food.health_note = healthNote(health);
    food.survey = cells[AT.survey] === '1'; // a food as people eat it (FNDDS), not an ingredient
    food.portions = (cells[AT.portions] || '').split('~').filter(Boolean).map((p) => {
      const [label, grams] = p.split('|');
      return { label, grams: Number(grams) };
    });
    return food;
  });
}

let foods; // read on first use, not at startup
export function allFoods() {
  if (!foods) {
    try {
      foods = parseData(gunzipSync(readFileSync(DATA_FILE)).toString('utf8'));
    } catch (err) {
      console.error('Food database not loaded:', err.message);
      foods = [];
    }
  }
  return foods;
}
let find;
function search(query) {
  find ??= buildIndex(allFoods());
  return find(query);
}

const round1 = (n) => Math.round(n * 10) / 10;

/**
 * The database numbers for `grams` of `food`, or null when they are too far from the estimate to be the same food
 * (dry pasta for cooked, say). Values the database lacks keep the estimate.
 */
export function fromReference(item, food, grams) {
  const ours = (item.calories * 100) / grams;
  const theirs = food.calories;
  if (theirs == null || Math.abs(theirs - ours) > 30 && (theirs > ours * 1.7 || theirs < ours / 1.7)) return null;
  const out = { ...item, reference: food.name };
  for (const k of NUTRIENTS) {
    if (food[k] == null) continue;
    out[k] = k === 'calories' ? Math.round((food[k] * grams) / 100) : round1((food[k] * grams) / 100);
  }
  if (out.sugar > out.carbs) out.sugar = out.carbs;
  // A food from the list is scored by the rubric, so the same food always gets the same score.
  if (food.health_score != null) Object.assign(out, { health_score: food.health_score, health_note: food.health_note });
  return out;
}

/**
 * items: analysed foods, each with `lookup` (database-style search words, '' for none) and `grams`.
 * pick(list) asks the model: list [{ item, name, quantity, per100, candidates: [food] }] -> [{ item, choice }],
 * choice counting candidates from 1, 0 = none. Returns the items, without lookup and grams.
 * Foods Mel already has numbers for (`usual`) are left alone.
 */
export async function checkAgainstReference(items, pick, finder = search) {
  const list = [];
  const weights = items.map((it) => parseAmount(it.quantity).g || Number(it.grams) || 0);
  items.forEach((it, i) => {
    if (it.usual || !it.lookup || !(weights[i] > 0)) return;
    const candidates = finder(it.lookup);
    if (!candidates.length) return;
    const per100 = Object.fromEntries(NUTRIENTS.map((k) => [k, round1((it[k] * 100) / weights[i])]));
    list.push({ item: i + 1, name: it.name, quantity: it.quantity, lookup: it.lookup, per100, candidates });
  });
  const out = items.map(({ lookup, grams, ...item }) => item);
  if (!list.length) return out;
  let picks = [];
  try {
    picks = await pick(list);
  } catch (err) {
    console.error('Food database check skipped:', err.message);
  }
  for (const { item, choice } of picks) {
    const asked = list.find((x) => x.item === item);
    const food = asked?.candidates[choice - 1];
    if (!food) continue;
    const i = item - 1;
    out[i] = fromReference(out[i], food, weights[i]) || out[i];
  }
  return out;
}

// Food API handlers. index.js calls registerFoodRoutes(route, helpers). Contract: CLAUDE.md -> "API contract" -> Food.
import { writeFile, unlink } from 'node:fs/promises';
import { randomUUID } from 'node:crypto';
import path from 'node:path';
import { db, photoDir } from './db.js';
import { analyzeFood, pickReferences, AiError } from './ai.js';
import { allFoods, checkAgainstReference, NUTRIENTS } from './usda.js';
import { buildSearch } from './food-search.js';
import { isCorrection, matchRemembered, scaleNutrients } from '../public/js/food/amount.js';

const MEALS = ['breakfast', 'lunch', 'dinner', 'snack'];
const SOURCES = ['ai', 'barcode', 'manual', 'relog', 'database'];
const FOOD_COLS = 'id, date, meal, name, quantity, calories, protein, carbs, fat, fiber, sugar, health_score, health_note, source, created_at, photo';
const PHOTO_EXT = { 'image/jpeg': 'jpg', 'image/png': 'png', 'image/webp': 'webp' };
const NUTRI_SCORE = { a: 9, b: 7, c: 5, d: 3, e: 2 };

/* ---------- Food memory: matching helpers ----------
 * A remembered food is keyed by its "core words": lower case, accents and punctuation removed, simple plurals
 * singular, numbers, units, filler and parenthetical details dropped, sorted. "Eggs, scrambled" and
 * "scrambled egg" share a key. Matching a description against a memory is word overlap with a little
 * tolerance for dictation (one letter off in longer words), so "my usual protein shakes" finds "Protein shake".
 */
const MAX_USUALS = 8; // injected into one analysis prompt (cost: ~25 tokens each)
const STOP = new Set(`a an the of with and or in on for to from my our some any i im ive had have ate eaten eat eating just
  about around like little bit few couple usual usually normal regular typical same again also then plus x
  half quarter whole one two three four five six seven eight nine ten twice double single small medium large big
  g gr gram grams kg ml l litre liter cl oz lb cup cups tbsp tsp tablespoon teaspoon spoon spoonful piece pieces
  slice slices serving servings portion portions bowl bowls plate plates glass glasses mug mugs can cans bottle
  bottles handful handfuls scoop scoops pack packet bar bars today yesterday breakfast lunch dinner snack
  this that it was were is be been some lot lots kind sort extra side
  cooked plain fresh homemade home made style assorted mixed prepared generic average standard simple`.split(/\s+/).filter(Boolean));

// Same food, different word (British/American and common dictation variants).
const CANON = { porridge: 'oatmeal', oats: 'oatmeal', yoghurt: 'yogurt', yogourt: 'yogurt', aubergine: 'eggplant', courgette: 'zucchini',
  coriander: 'cilantro', expresso: 'espresso', capuccino: 'cappuccino', donut: 'doughnut', omelette: 'omelet', bbq: 'barbecue' };

function singular(w) {
  if (CANON[w]) return CANON[w];
  if (w.length > 4 && w.endsWith('ies')) return `${w.slice(0, -3)}y`;
  if (w.length > 4 && /(ches|shes|sses|xes|oes)$/.test(w)) return w.slice(0, -2);
  if (w.length > 3 && w.endsWith('s') && !w.endsWith('ss') && !w.endsWith('us')) return w.slice(0, -1);
  return w;
}

/** Significant words of a food name or description. */
export function foodWords(s, { dropParens = false } = {}) {
  let t = String(s || '').toLowerCase().normalize('NFD').replace(/[\u0300-\u036f]/g, '');
  if (dropParens) t = t.replace(/\([^)]*\)/g, ' ');
  return t.replace(/['\u2019]/g, '').replace(/[^a-z0-9]+/g, ' ').split(' ')
    .filter((w) => w && !/\d/.test(w) && !STOP.has(w)).map(singular).filter((w) => w.length > 1 && !STOP.has(w));
}

export function foodKey(name) {
  const words = [...new Set(foodWords(name, { dropParens: true }))].sort();
  return words.length ? words.join(' ') : String(name || '').trim().toLowerCase();
}

function close(a, b) {
  if (a === b) return true;
  if (Math.min(a.length, b.length) < 5 || Math.abs(a.length - b.length) > 1) return false;
  // Levenshtein distance <= 1
  let i = 0;
  while (i < a.length && a[i] === b[i]) i += 1;
  if (a.length === b.length) return a.slice(i + 1) === b.slice(i + 1);
  return a.length > b.length ? a.slice(i + 1) === b.slice(i) : a.slice(i) === b.slice(i + 1);
}

/**
 * The head noun of a food name: the last core word before "with", "and" or a comma ("Chicken burrito" ->
 * burrito, "Greek yogurt with berries" -> yogurt).
 */
export function headWord(name) {
  const main = String(name || '').replace(/\([^)]*\)/g, ' ').split(/\s+with\s+|\s+and\s+|\s*[,&+]\s*/i)[0];
  const w = foodWords(main);
  return w[w.length - 1] || '';
}

/**
 * 0 (no match) to 1 (every core word of the memory is in the description). Needs every word of a 1-2 word
 * name (2/3 of longer ones), or half of them when the head noun is there ("burrito" finds "Chicken burrito",
 * "chicken wrap" does not find "Chicken salad").
 */
export function matchScore(memoryWords, textWords, head = '') {
  if (!memoryWords.length || !textWords.length) return 0;
  const has = (m) => textWords.some((t) => close(m, t));
  const hits = memoryWords.filter(has).length;
  let need = memoryWords.length <= 2 ? memoryWords.length : Math.ceil(memoryWords.length * 0.67);
  if (head && has(head)) need = Math.ceil(memoryWords.length / 2);
  return hits >= need ? hits / memoryWords.length : 0;
}

const sameQty = (a, b) => String(a || '').trim().toLowerCase().replace(/\s+/g, ' ') === String(b || '').trim().toLowerCase().replace(/\s+/g, ' ');
const MEM_COLS = 'id, key, name, quantity, calories, protein, carbs, fat, fiber, sugar, health_score, health_note, source, times_used, last_used';

/**
 * Mark AI items that came from a remembered food. Same quantity -> exactly the remembered numbers;
 * "2 scoops" vs a remembered "1 scoop" -> scaled here, so the result never drifts, and "1 block" weighs what
 * Mel's block weighs (unless `said`, Mel's own words, gives the weight); otherwise the AI's own scaling stands.
 */
function applyUsuals(items, usuals, said, notApplied = new Set()) {
  const byId = new Map(usuals.map((u) => [u.id, u]));
  const byKey = new Map(usuals.map((u) => [u.key, u]));
  return items.map((it) => {
    const mem = byId.get(it.usual) || byKey.get(foodKey(it.name));
    const out = { ...it, usual: Boolean(mem) };
    if (!mem) return out;
    out.memory_id = mem.id;
    out.name = mem.name; // Mel's name for it, so the log (and the memory key) stays consistent
    let factor = null;
    if (!it.quantity || sameQty(it.quantity, mem.quantity)) {
      factor = 1;
      out.quantity = mem.quantity;
    } else {
      const m = matchRemembered(mem.quantity, it.quantity, said);
      if (m) { factor = m.k; out.quantity = m.quantity; }
    }
    if (factor != null) {
      Object.assign(out, scaleNutrients(mem, factor));
      if (mem.health_score != null) out.health_score = mem.health_score;
      if (mem.health_note) out.health_note = mem.health_note;
    } else {
      notApplied.add(out); // the amounts cannot be compared, so these are still the estimate's numbers
    }
    return out;
  });
}

/**
 * The Food tab's two steps for estimates that come from somewhere else (Pip): Mel's own numbers for foods Mel has
 * saved, then the food database. An item Mel gave numbers for (`stated`) is left exactly as it is.
 */
export async function groundEstimates(items, { said = '', onCost } = {}) {
  const out = items.map(({ stated, lookup, grams, ...item }) => item);
  const open = items.map((it, i) => ({ it, i })).filter(({ it }) => !it.stated);
  if (!open.length) return out;
  const find = db.prepare(`SELECT ${MEM_COLS} FROM food_memory WHERE key = ?`);
  const usuals = open.map(({ it }) => find.get(foodKey(it.name))).filter(Boolean).map((row) => ({ ...row }));
  const notApplied = new Set();
  const known = applyUsuals(open.map(({ it }) => ({ ...it, usual: 0 })), usuals, said, notApplied);
  // Pip did not necessarily see Mel's numbers, so an estimate they could not replace is still checked.
  const checked = await checkAgainstReference(known.map((it) => (notApplied.has(it) ? { ...it, usual: false } : it)),
    (list) => pickReferences(list, { onCost }));
  open.forEach(({ i }, n) => {
    const { stated, ...item } = checked[n];
    out[i] = item;
  });
  return out;
}

export function registerFoodRoutes(route, h) {
  const { HttpError, bad, notFound, reqDate, reqId, num, str, obj, plain } = h;
  const getFood = (id) => db.prepare(`SELECT ${FOOD_COLS} FROM food_entries WHERE id = ?`).get(id);

  // Keys depend on the word lists above; if those change, re-key old memories (skip any that would collide).
  for (const r of db.prepare('SELECT id, key, name FROM food_memory').all()) {
    const k = foodKey(r.name);
    if (k !== r.key && !db.prepare('SELECT 1 FROM food_memory WHERE key = ?').get(k)) {
      db.prepare('UPDATE food_memory SET key = ? WHERE id = ?').run(k, r.id);
    }
  }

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
    return { date, entries, totals: dayTotals(entries), fasted: isFasted(date) };
  }

  const isFasted = (date) => Boolean(db.prepare('SELECT 1 FROM fasted_days WHERE date = ?').get(date));

  // A fasted day is an explicit "I ate nothing" mark, so trends can tell it apart from a day that was
  // simply not logged. It cannot coexist with food entries: logging food clears it (see createFood).
  function putDay({ params, body }) {
    const date = reqDate(params.date);
    const { fasted } = obj(body);
    if (typeof fasted !== 'boolean') throw bad('fasted must be true or false.');
    if (fasted) {
      const has = db.prepare('SELECT 1 FROM food_entries WHERE date = ? LIMIT 1').get(date);
      if (has) throw new HttpError(409, 'This day already has food logged, so it cannot be marked as fasted.');
      db.prepare('INSERT OR IGNORE INTO fasted_days (date) VALUES (?)').run(date);
    } else {
      db.prepare('DELETE FROM fasted_days WHERE date = ?').run(date);
    }
    return { date, fasted };
  }

  /* ---------- Food memory ---------- */

  const memRow = (r) => (r ? { ...plain(r), key: undefined } : r);

  /**
   * The remembered foods worth showing the AI for this description: those whose core words appear in it,
   * Mel's corrections first, at most MAX_USUALS, then sorted by id so the same description always produces
   * the same prompt bytes. A photo with no words gets Mel's most used corrections (at most 6).
   */
  function selectUsuals(text) {
    const rows = db.prepare(`SELECT ${MEM_COLS} FROM food_memory`).all().map(plain);
    const corrected = (r) => (r.source === 'corrected' ? 1 : 0);
    let picked;
    if (text) {
      const tw = foodWords(text);
      picked = rows
        .map((r) => ({ r, s: matchScore(foodWords(r.name, { dropParens: true }), tw, headWord(r.name)) }))
        .filter((x) => x.s > 0)
        .sort((a, b) => corrected(b.r) - corrected(a.r) || b.s - a.s || b.r.times_used - a.r.times_used || a.r.id - b.r.id)
        .slice(0, MAX_USUALS)
        .map((x) => x.r);
    } else {
      picked = rows.filter(corrected).sort((a, b) => b.times_used - a.times_used || a.id - b.id).slice(0, 6);
    }
    return picked.sort((a, b) => a.id - b.id);
  }

  /**
   * Remember a logged food. corrected = Mel's own numbers (edited AI estimate, manual entry, edited entry):
   * they replace whatever was remembered. An accepted AI estimate only creates a memory when none exists,
   * so a correction is never overwritten by a later estimate.
   */
  function remember(item, date, corrected) {
    const key = foodKey(item.name);
    if (!key) return;
    const cur = db.prepare('SELECT id FROM food_memory WHERE key = ?').get(key);
    const vals = [item.name, item.quantity, item.calories, item.protein, item.carbs, item.fat, item.fiber, item.sugar, item.health_score, item.health_note ?? ''];
    if (cur && corrected) {
      db.prepare(
        `UPDATE food_memory SET name = ?, quantity = ?, calories = ?, protein = ?, carbs = ?, fat = ?, fiber = ?, sugar = ?,
           health_score = ?, health_note = ?, source = 'corrected', times_used = times_used + 1, last_used = MAX(last_used, ?),
           updated_at = datetime('now') WHERE id = ?`,
      ).run(...vals, date, cur.id);
    } else if (cur) {
      db.prepare('UPDATE food_memory SET times_used = times_used + 1, last_used = MAX(last_used, ?) WHERE id = ?').run(date, cur.id);
    } else {
      db.prepare(
        `INSERT INTO food_memory (key, name, quantity, calories, protein, carbs, fat, fiber, sugar, health_score, health_note, source, last_used)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      ).run(key, ...vals, corrected ? 'corrected' : 'accepted', date);
    }
  }

  function listMemory() {
    const rows = db.prepare(`SELECT ${MEM_COLS} FROM food_memory ORDER BY source = 'corrected' DESC, last_used DESC, id DESC LIMIT 500`).all();
    return { foods: rows.map(memRow) };
  }

  function deleteMemory({ params }) {
    const id = reqId(params.id, 'Remembered food');
    const r = db.prepare('DELETE FROM food_memory WHERE id = ?').run(id);
    if (!r.changes) throw notFound('Remembered food');
    return { ok: true };
  }

  function cleanAnswers(raw) {
    if (raw == null) return [];
    if (!Array.isArray(raw) || raw.length > 4) throw bad('answers must be a short list.');
    return raw.map((a) => {
      const o = obj(a);
      const question = str(o.question ?? '', 'question').slice(0, 100);
      const answer = str(o.answer ?? '', 'answer').slice(0, 60);
      if (!question || !answer) throw bad('Each answer needs a question and an answer.');
      return { question, answer };
    });
  }

  /* ---------- Search, for "Add manually" (no AI) ---------- */

  let searchList; // the USDA list, indexed on the first search
  function searchFoods({ query }) {
    const q = String(query.get('q') || '').trim().slice(0, 80);
    if (q.length < 2) return { mine: [], foods: [], partial: false };
    searchList ??= buildSearch(allFoods());
    const saved = db.prepare(`SELECT ${MEM_COLS} FROM food_memory ORDER BY source = 'corrected' DESC, times_used DESC, id DESC`).all().map(memRow);
    const mine = buildSearch(saved)(q, 5);
    const listed = searchList(q, 25);
    return {
      mine: mine.partial ? [] : mine.foods,
      foods: listed.foods.map((f) => ({ name: f.name, per100: Object.fromEntries(NUTRIENTS.map((k) => [k, f[k]])), portions: f.portions, health_score: f.health_score, health_note: f.health_note })),
      partial: listed.partial,
    };
  }

  async function analyze({ body }) {
    const { text, image, answers } = obj(body);
    const hasText = typeof text === 'string' && text.trim() !== '';
    const hasImage = typeof image === 'string' && image !== '';
    if (!hasText && !hasImage) throw bad('Describe the food or add a photo first.');
    const usuals = selectUsuals(hasText ? text : '');
    const replies = cleanAnswers(answers);
    const said = [hasText ? text : '', ...replies.map((a) => a.answer)].join(' ');
    try {
      const res = await analyzeFood({ text: hasText ? text : undefined, image: hasImage ? image : undefined, answers: replies, usuals });
      // Mel's own numbers come first; whatever is not one of his usuals is checked against the food database.
      const items = await checkAgainstReference(applyUsuals(res.items, usuals, said), pickReferences);
      return { items, questions: res.questions };
    } catch (err) {
      if (err instanceof AiError) throw new HttpError(err.status, err.message);
      throw err;
    }
  }

  // Meal photos are kept as plain files in data/photos; entries store just the file name.
  async function savePhoto(image) {
    if (image == null || image === '') return null;
    const m = typeof image === 'string' ? /^data:(image\/(?:jpeg|png|webp));base64,([A-Za-z0-9+/=]+)$/.exec(image) : null;
    if (!m) throw bad('The photo could not be read.');
    const name = `${randomUUID()}.${PHOTO_EXT[m[1]]}`;
    await writeFile(path.join(photoDir, name), Buffer.from(m[2], 'base64'));
    return name;
  }

  async function deleteFood({ params }) {
    const id = reqId(params.id, 'Food entry');
    const cur = getFood(id);
    if (!cur) throw notFound('Food entry');
    db.prepare('DELETE FROM food_entries WHERE id = ?').run(id);
    // One photo can belong to several entries from the same meal; remove the file with the last one.
    if (cur.photo && !db.prepare('SELECT 1 FROM food_entries WHERE photo = ? LIMIT 1').get(cur.photo)) {
      await unlink(path.join(photoDir, cur.photo)).catch(() => {});
    }
    return { ok: true };
  }

  async function createFood({ body }) {
    const b = obj(body);
    const date = reqDate(b.date);
    if (!MEALS.includes(b.meal)) throw bad('Meal must be breakfast, lunch, dinner or snack.');
    const source = b.source ?? 'manual';
    if (!SOURCES.includes(source)) throw bad('Source must be ai, barcode, manual, relog or database.');
    if (!Array.isArray(b.items) || b.items.length === 0) throw bad('Add at least one food to save.');
    const items = b.items.map(cleanItem);
    // AI items Mel edited in the review sheet arrive with corrected: true; manual entries are always his numbers.
    const corrected = b.items.map((raw) => source === 'manual' || raw?.corrected === true);
    const photo = await savePhoto(b.image);
    const entries = insertEntries(date, b.meal, source, items, photo, () => {
      if (!['ai', 'manual', 'database'].includes(source)) return;
      items.forEach((it, i) => remember(it, date, corrected[i]));
    });
    return [201, { entries }];
  }

  /** Insert entries in one transaction (clears a fasted mark on that day). `also` runs inside it. */
  function insertEntries(date, meal, source, items, photo, also) {
    const ins = db.prepare(
      `INSERT INTO food_entries (date, meal, name, quantity, calories, protein, carbs, fat, fiber, sugar, health_score, health_note, source, photo)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    );
    const ids = [];
    db.exec('BEGIN');
    try {
      for (const i of items) {
        const r = ins.run(date, meal, i.name, i.quantity, i.calories, i.protein, i.carbs, i.fat, i.fiber, i.sugar, i.health_score, i.health_note, source, photo);
        ids.push(Number(r.lastInsertRowid));
      }
      db.prepare('DELETE FROM fasted_days WHERE date = ?').run(date);
      also?.();
      db.exec('COMMIT');
    } catch (err) {
      db.exec('ROLLBACK');
      throw err;
    }
    return ids.map((id) => plain(getFood(id)));
  }

  /* ---------- Favourites (one-tap re-log, no AI) ---------- */

  const MAX_FAV_ITEMS = 20;
  const favOut = (r) => {
    if (!r) return r;
    let items = [];
    try { items = JSON.parse(r.items); } catch { /* corrupt row: show it empty rather than fail */ }
    if (!Array.isArray(items)) items = [];
    return {
      id: r.id, name: r.name, items, times_used: r.times_used, last_used: r.last_used, created_at: r.created_at,
      calories: Math.round(items.reduce((s, it) => s + (Number(it.calories) || 0), 0)),
    };
  };
  const getFav = (id) => favOut(db.prepare('SELECT * FROM food_favorites WHERE id = ?').get(id));

  function favName(v) {
    const name = str(v ?? '', 'name').slice(0, 60);
    if (!name) throw bad('Give the favourite a name.');
    return name;
  }
  function favItems(raw) {
    if (!Array.isArray(raw) || !raw.length) throw bad('A favourite needs at least one food.');
    if (raw.length > MAX_FAV_ITEMS) throw bad(`A favourite can hold up to ${MAX_FAV_ITEMS} foods.`);
    return raw.map(cleanItem);
  }
  const dupName = (name, exceptId = 0) => db.prepare('SELECT 1 FROM food_favorites WHERE name = ? AND id != ?').get(name, exceptId);

  function listFavorites() {
    const rows = db.prepare('SELECT * FROM food_favorites ORDER BY times_used DESC, id ASC').all();
    return { favorites: rows.map(favOut) };
  }

  function createFavorite({ body }) {
    const b = obj(body);
    const name = favName(b.name);
    let items;
    if (b.entry_ids != null) {
      if (!Array.isArray(b.entry_ids) || !b.entry_ids.length || b.entry_ids.length > MAX_FAV_ITEMS) throw bad('Pick between 1 and 20 entries.');
      items = b.entry_ids.map((id) => {
        const e = getFood(reqId(id, 'Food entry'));
        if (!e) throw notFound('Food entry');
        return cleanItem(plain(e));
      });
    } else {
      items = favItems(b.items);
    }
    if (dupName(name)) throw new HttpError(409, `You already have a favourite called "${name}".`);
    const r = db.prepare('INSERT INTO food_favorites (name, items) VALUES (?, ?)').run(name, JSON.stringify(items));
    return [201, getFav(Number(r.lastInsertRowid))];
  }

  function patchFavorite({ params, body }) {
    const id = reqId(params.id, 'Favourite');
    if (!getFav(id)) throw notFound('Favourite');
    const b = obj(body);
    if ('name' in b) {
      const name = favName(b.name);
      if (dupName(name, id)) throw new HttpError(409, `You already have a favourite called "${name}".`);
      db.prepare('UPDATE food_favorites SET name = ? WHERE id = ?').run(name, id);
    }
    if ('items' in b) db.prepare('UPDATE food_favorites SET items = ? WHERE id = ?').run(JSON.stringify(favItems(b.items)), id);
    return getFav(id);
  }

  function deleteFavorite({ params }) {
    const id = reqId(params.id, 'Favourite');
    const r = db.prepare('DELETE FROM food_favorites WHERE id = ?').run(id);
    if (!r.changes) throw notFound('Favourite');
    return { ok: true };
  }

  function logFavorite({ params, body }) {
    const id = reqId(params.id, 'Favourite');
    const fav = getFav(id);
    if (!fav) throw notFound('Favourite');
    const b = obj(body);
    const date = reqDate(b.date);
    if (!MEALS.includes(b.meal)) throw bad('Meal must be breakfast, lunch, dinner or snack.');
    if (!fav.items.length) throw bad('This favourite has no foods in it.');
    const items = fav.items.map(cleanItem);
    const entries = insertEntries(date, b.meal, 'relog', items, null, () => {
      db.prepare(`UPDATE food_favorites SET times_used = times_used + 1,
        last_used = CASE WHEN last_used IS NULL OR last_used < ? THEN ? ELSE last_used END WHERE id = ?`).run(date, date, id);
    });
    return [201, { entries, favorite: getFav(id) }];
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
      if (!SOURCES.includes(b.source)) throw bad('Source must be ai, barcode, manual, relog or database.');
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
    // Changing what the food is or its numbers is a correction: remember it for next time. Just having more or
    // less of it (the nutrition moved with the amount) is not.
    const changed = ['name', 'quantity', ...NUTRIENTS].some((k) => k in next && next[k] !== cur[k])
      && isCorrection(cur, { ...cur, ...next });
    db.exec('BEGIN');
    try {
      if (keys.length) {
        db.prepare(`UPDATE food_entries SET ${keys.map((k) => `${k} = ?`).join(', ')} WHERE id = ?`).run(...keys.map((k) => next[k]), id);
      }
      if (changed) {
        const e = getFood(id);
        remember(cleanItem(plain(e)), e.date, true);
      }
      db.exec('COMMIT');
    } catch (err) {
      db.exec('ROLLBACK');
      throw err;
    }
    return { ...plain(getFood(id)), remembered: changed };
  }

  function recentFood() {
    const rows = db.prepare(
      `SELECT name, quantity, calories, protein, carbs, fat, fiber, sugar, health_score, health_note
       FROM food_entries WHERE id IN (SELECT MAX(id) FROM food_entries GROUP BY name, quantity)
       ORDER BY id DESC LIMIT 15`,
    ).all();
    return { items: rows.map(plain) };
  }

  /** Everything ever logged, added up (Trends sheet). */
  function lifetime() {
    const r = db.prepare(
      `SELECT COALESCE(SUM(calories), 0) AS calories, COALESCE(SUM(protein), 0) AS protein, COUNT(*) AS entries,
              COUNT(DISTINCT date) AS days, MIN(date) AS since FROM food_entries`,
    ).get();
    return { ...plain(r), calories: Math.round(r.calories), protein: Math.round(r.protein) };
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
      `SELECT date, COUNT(*) AS entries, SUM(calories) AS calories, SUM(protein) AS protein, SUM(carbs) AS carbs, SUM(fat) AS fat
       FROM food_entries WHERE date >= ? AND date <= ? GROUP BY date`,
    ).all(dates[0], end);
    const byDate = new Map(rows.map((r) => [r.date, r]));
    const fasted = new Set(
      db.prepare('SELECT date FROM fasted_days WHERE date >= ? AND date <= ?').all(dates[0], end).map((r) => r.date),
    );
    const r1 = (n) => Math.round(n * 10) / 10;
    return {
      days: dates.map((date) => {
        const r = byDate.get(date);
        return {
          date,
          entries: r ? r.entries : 0,
          fasted: !r && fasted.has(date),
          calories: r ? r1(r.calories) : 0, protein: r ? r1(r.protein) : 0, carbs: r ? r1(r.carbs) : 0, fat: r ? r1(r.fat) : 0,
        };
      }),
    };
  }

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
    const known = (k) => (n[k] !== undefined && n[k] !== '' && Number.isFinite(Number(n[k])) ? Number(n[k]) : null);
    // Many products list no energy, or only kJ. Unknown stays null: the app asks, rather than logging 0 kcal.
    const kj = known('energy-kj_100g') ?? known('energy_100g');
    let energy = known('energy-kcal_100g') ?? (kj == null ? null : Math.round((kj / 4.184) * 10) / 10);
    if (energy === 0 && val('proteins_100g') + val('carbohydrates_100g') + val('fat_100g') > 1) energy = null;
    const grade = String(p.nutriscore_grade || '').toLowerCase();
    const score = NUTRI_SCORE[grade] ?? null;
    const serving = Number(p.serving_quantity);
    return {
      name: p.product_name || 'Unnamed product',
      brand: p.brands || '',
      serving_g: Number.isFinite(serving) && serving > 0 ? serving : null,
      per100: {
        calories: energy,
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

  route('GET', '/api/food', listFood);
  route('POST', '/api/food/analyze', analyze);
  route('POST', '/api/food', createFood);
  route('GET', '/api/food/recent', recentFood);
  route('GET', '/api/food/search', searchFoods);
  route('GET', '/api/food/history', foodHistory);
  route('GET', '/api/food/lifetime', lifetime);
  route('GET', '/api/food/barcode/:code', barcode);
  route('PUT', '/api/food/day/:date', putDay);
  route('GET', '/api/food/memory', listMemory);
  route('DELETE', '/api/food/memory/:id', deleteMemory);
  route('GET', '/api/food/favorites', listFavorites);
  route('POST', '/api/food/favorites', createFavorite);
  route('PATCH', '/api/food/favorites/:id', patchFavorite);
  route('DELETE', '/api/food/favorites/:id', deleteFavorite);
  route('POST', '/api/food/favorites/:id/log', logFavorite);
  route('PATCH', '/api/food/:id', patchFood);
  route('DELETE', '/api/food/:id', deleteFood);
}

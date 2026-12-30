// Shared bits of the food screens: constants, icons, formatters, item normalising and the food fields form.
// Everything from the user, the AI or Open Food Facts goes through esc() before it reaches innerHTML.
import { esc, $, $$, toast, fmtNum, healthClass } from '../core.js';
import './health-sheet.js';
import { parseAmount, formatAmount, fmtGrams, withGrams, stepAmount, compareAmounts, tidyAmount, scaleNutrients } from './amount.js';
import { checkNumbers } from './check.js';

export const MEALS = ['breakfast', 'lunch', 'dinner', 'snack'];
export const MEAL_LABEL = { breakfast: 'Breakfast', lunch: 'Lunch', dinner: 'Dinner', snack: 'Snack' };

export const ICON = {
  prev: '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M15 18l-6-6 6-6"/></svg>',
  next: '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M9 18l6-6-6-6"/></svg>',
  send: '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M12 19V5M5 12l7-7 7 7"/></svg>',
  camera: '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M3 8.5A2.5 2.5 0 0 1 5.5 6H7l1.6-2h6.8L17 6h1.5A2.5 2.5 0 0 1 21 8.5v9a2.5 2.5 0 0 1-2.5 2.5h-13A2.5 2.5 0 0 1 3 17.5z"/><circle cx="12" cy="13" r="3.5"/></svg>',
  gallery: '<svg viewBox="0 0 24 24" aria-hidden="true"><rect x="3" y="4" width="18" height="16" rx="2.5"/><circle cx="8.5" cy="9.5" r="1.5"/><path d="M4 18l5-5 3.5 3.5L16 13l5 5"/></svg>',
  barcode: '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M3 7V5a2 2 0 0 1 2-2h2M17 3h2a2 2 0 0 1 2 2v2M21 17v2a2 2 0 0 1-2 2h-2M7 21H5a2 2 0 0 1-2-2v-2M7 8v8M10.5 8v8M14 8v8M17 8v8"/></svg>',
  minus: '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M5 12h14"/></svg>',
  plus: '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M12 5v14M5 12h14"/></svg>',
  close: '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M6 6l12 12M18 6L6 18"/></svg>',
  plate: '<svg viewBox="0 0 24 24" aria-hidden="true"><circle cx="12" cy="12" r="9"/><circle cx="12" cy="12" r="5"/></svg>',
  mic: '<svg viewBox="0 0 24 24" aria-hidden="true"><rect x="9" y="3" width="6" height="11" rx="3"/><path d="M5.5 11a6.5 6.5 0 0 0 13 0M12 17.5V21"/></svg>',
  box: '<svg viewBox="0 0 24 24" aria-hidden="true"><rect x="4" y="4" width="16" height="16" rx="4"/></svg>',
  check: '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M5 12.5l4.5 4.5L19 7.5"/></svg>',
  star: '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M12 3.5l2.6 5.3 5.9.9-4.3 4.1 1 5.8L12 16.9l-5.2 2.7 1-5.8-4.3-4.1 5.9-.9z"/></svg>',
  pencil: '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M4 20h4L19 9l-4-4L4 16zM13.5 6.5l4 4"/></svg>',
};

/** Calories: integer with thousands separators. */
export const kcal = (n) => Math.round(Number(n) || 0).toLocaleString();
/** Macro grams: at most one decimal. */
export const grams = (n) => fmtNum(Number(n) || 0);

/** The score chip; tapping it explains the score (health-sheet.js). about: { name, note } of what was scored. */
export function healthBadge(score, digits = 0, about = {}) {
  if (score === null || score === undefined || score === '' || !Number.isFinite(Number(score))) return '';
  const s = Number(score);
  return `<span class="badge health-tap ${healthClass(s)}" role="button" tabindex="0" data-health="${esc(s)}" data-health-name="${esc(about.name || '')}"
    data-health-note="${esc(about.note || '')}" aria-label="Health score ${esc(fmtNum(s, digits))} out of 10. Why?">${esc(fmtNum(s, digits))}</span>`;
}

// Protein = drumstick, carbs = slice of bread, fat = avocado. Filled in the colour of the matching bar.
const MACRO_ART = {
  protein: ['Protein', '<path d="M14.6 2.6a6.8 6.8 0 0 1 4.8 11.6c-2 2-4.9 2.3-7.8 1.9l-3.7-3.7c-.4-2.9-.1-5.8 1.9-7.8a6.8 6.8 0 0 1 4.8-2z"/><path d="M8.2 13.6l2.2 2.2-2.7 2.7a2.3 2.3 0 1 1-3.3 1.1 2.3 2.3 0 1 1 1.1-3.3z"/>'],
  carbs: ['Carbs', '<path d="M7.2 3.5h9.6a4.4 4.4 0 0 1 2.7 7.9V18a2.5 2.5 0 0 1-2.5 2.5H7A2.5 2.5 0 0 1 4.5 18v-6.6a4.4 4.4 0 0 1 2.7-7.9z"/>'],
  fat: ['Fat', '<path fill-rule="evenodd" d="M12 2c2.7 0 3.8 2.4 4.6 5 .8 2.5 2.9 4.2 2.9 7.5a7.5 7.5 0 0 1-15 0c0-3.3 2.1-5 2.9-7.5C8.2 4.4 9.3 2 12 2zm0 9.3a3.4 3.4 0 1 0 0 6.8 3.4 3.4 0 0 0 0-6.8z"/>'],
};
/** The little picture for 'protein' | 'carbs' | 'fat'. `alone`: nothing next to it says which one it is. */
export function macroIcon(key, alone = false) {
  const [label, art] = MACRO_ART[key];
  return `<svg class="food-mi food-mi-${key}" viewBox="0 0 24 24" ${alone ? `role="img" aria-label="${label}"` : 'aria-hidden="true"'}>${art}</svg>`;
}

export function macroLine(x) {
  return `<span class="food-pcf num">`
    + `<span>${macroIcon('protein', true)}${grams(x.protein)}</span>`
    + `<span>${macroIcon('carbs', true)}${grams(x.carbs)}</span>`
    + `<span>${macroIcon('fat', true)}${grams(x.fat)}</span>`
    + `</span>`;
}

/** Meal to suggest for something eaten right now. */
export function defaultMeal(now = new Date()) {
  const m = now.getHours() * 60 + now.getMinutes();
  if (m < 10 * 60 + 30) return 'breakfast';
  if (m < 15 * 60) return 'lunch';
  if (m < 21 * 60) return 'dinner';
  return 'snack';
}
export const mealOf = (entry) => (MEALS.includes(entry.meal) ? entry.meal : 'snack');

/** Normalise anything item-shaped (AI result, recent item, entry) into a clean item for POST /api/food. */
export function toItem(src) {
  const num = (v, digits = 1) => {
    const x = Number(v);
    return Number.isFinite(x) && x > 0 ? Math.round(x * 10 ** digits) / 10 ** digits : 0;
  };
  const opt = (v, digits = 1) => (v === null || v === undefined || v === '' || !Number.isFinite(Number(v)) ? null : num(v, digits));
  return {
    name: String(src.name ?? '').trim() || 'Food',
    quantity: String(src.quantity ?? '').trim(),
    calories: num(src.calories, 0),
    protein: num(src.protein),
    carbs: num(src.carbs),
    fat: num(src.fat),
    fiber: opt(src.fiber),
    sugar: opt(src.sugar),
    health_score: opt(src.health_score),
    health_note: src.health_note === null || src.health_note === undefined ? null : String(src.health_note),
  };
}

export function mealChipsHtml(selected) {
  return `
    <div class="food-meals" role="group" aria-label="Meal">
      ${MEALS.map((m) => `<button class="chip${m === selected ? ' active' : ''}" type="button" data-meal="${m}" aria-pressed="${m === selected}">${MEAL_LABEL[m]}</button>`).join('')}
    </div>`;
}
export function wireMealChips(sheet) {
  sheet.addEventListener('click', (e) => {
    const chip = e.target.closest('[data-meal]');
    if (!chip) return;
    for (const c of $$('[data-meal]', sheet)) {
      c.classList.toggle('active', c === chip);
      c.setAttribute('aria-pressed', String(c === chip));
    }
  });
}
export const readMeal = (sheet) => $('[data-meal].active', sheet)?.dataset.meal || defaultMeal();

export function busyButton(btn, label) {
  btn.disabled = true;
  btn.innerHTML = `<span class="spinner"></span><span>${esc(label)}</span>`;
}

/* ---------- The name / quantity / kcal / P / C / F form (manual, edit, review) ---------- */

export const NUM_FIELDS = [
  ['calories', 'Calories', 'numeric', ''],
  ['protein', 'Protein g', 'decimal', 'protein'],
  ['carbs', 'Carbs g', 'decimal', 'carbs'],
  ['fat', 'Fat g', 'decimal', 'fat'],
];

export function foodFieldsHtml(v = {}) {
  const numValue = (k) => {
    if (v[k] === null || v[k] === undefined || v[k] === '') return '';
    return k === 'calories' ? String(Math.round(Number(v[k]) || 0)) : grams(v[k]);
  };
  return `
    <label class="field"><span>Name</span>
      <input class="input" data-f="name" type="text" maxlength="120" autocapitalize="sentences" placeholder="e.g. Chicken wrap" value="${esc(v.name ?? '')}">
    </label>
    <div class="food-amount-fields">
      <div class="field grow"><span>Amount</span>
        <div class="food-amount-in">
          <button class="btn btn-icon" type="button" data-amt="-1" aria-label="Less">${ICON.minus}</button>
          <input class="input" data-f="quantity" type="text" maxlength="100" placeholder="e.g. 1 wrap, 200 g" aria-label="Amount" value="${esc(v.quantity ?? '')}">
          <button class="btn btn-icon" type="button" data-amt="1" aria-label="More">${ICON.plus}</button>
        </div>
      </div>
      <label class="field food-weight-field" data-weight-field hidden><span data-weight-label>Weight g</span>
        <input class="input num" data-weight type="text" inputmode="decimal" autocomplete="off">
      </label>
    </div>
    <p class="small muted" data-amount-hint hidden></p>
    <p class="food-check small" data-check hidden></p>
    <div class="food-fields-grid">
      ${NUM_FIELDS.map(([k, label, mode, dot]) => `
        <label class="field"><span>${dot ? macroIcon(dot) : ''}${label}</span>
          <input class="input num" data-f="${k}" type="text" inputmode="${mode}" placeholder="0" value="${esc(numValue(k))}">
        </label>`).join('')}
    </div>`;
}

/** A typed positive number (comma decimals allowed), or null. */
export function typedNumber(v) {
  const n = Number(String(v).trim().replace(',', '.'));
  return Number.isFinite(n) && n > 0 && n <= 20000 ? n : null;
}

/**
 * Make the nutrition in a food form follow its amount: the - / + buttons, the weight, or a typed amount.
 * Numbers Mel types himself become the new starting point. `v` is the food being edited ({} for a new one).
 * onScale(nutrients) runs after each change. Returns { read } = the validated fields plus fibre and sugar.
 */
export function wireFoodForm(root, v = {}, { onScale } = {}) {
  const field = (k) => $(`[data-f="${k}"]`, root);
  const qty = field('quantity');
  const weight = $('[data-weight]', root);
  const hint = $('[data-amount-hint]', root);
  let base = { calories: v.calories, protein: v.protein, carbs: v.carbs, fat: v.fat, fiber: v.fiber ?? null, sugar: v.sugar ?? null };
  let k = 1; // the form shows base x k
  let amt = parseAmount(qty.value);
  let ref = { text: qty.value.trim(), k: 1 }; // the last settled amount, which typed text is compared with
  const hasNumbers = () => NUM_FIELDS.some(([key]) => Number(base[key]) > 0);

  function showWeight() {
    const show = amt.g != null && !amt.pure;
    $('[data-weight-field]', root).hidden = !show;
    if (!show) return;
    $('[data-weight-label]', root).textContent = `Weight ${amt.ml ? 'ml' : 'g'}`;
    if (document.activeElement !== weight) weight.value = fmtGrams(amt.g);
  }
  function showNumbers() {
    if (!hasNumbers()) return;
    const now = scaleNutrients(base, k);
    for (const [key] of NUM_FIELDS) field(key).value = key === 'calories' ? String(now.calories) : grams(now[key] ?? 0);
    onScale?.(now);
  }
  function say(text) { hint.textContent = text; hint.hidden = !text; }
  /** Point out numbers that do not add up, as they are typed. */
  function check() {
    const typed = (key) => typedNumber(field(key).value) ?? 0;
    const now = scaleNutrients(base, k);
    const warning = checkNumbers({
      name: field('name').value, quantity: qty.value, fiber: now.fiber, sugar: now.sugar,
      calories: typed('calories'), protein: typed('protein'), carbs: typed('carbs'), fat: typed('fat'),
    });
    const el = $('[data-check]', root);
    el.textContent = warning ? `Check this: ${warning}` : '';
    el.hidden = !warning || !typed('calories'); // nothing to judge while the form is still being filled in
  }
  /** The amount was changed with a button or the weight field. */
  function settle(next, factor) {
    amt = next;
    k *= factor;
    qty.value = formatAmount(amt);
    ref = { text: qty.value, k };
    say('');
    showWeight();
    showNumbers();
  }
  /** Finish a typed amount: "3" becomes "3 eggs (150 g)". */
  function commit() {
    const text = tidyAmount(qty.value, ref.text);
    if (text === ref.text) return;
    qty.value = text;
    amt = parseAmount(text);
    ref = { text, k };
    showWeight();
  }

  for (const b of $$('[data-amt]', root)) {
    b.onclick = () => {
      commit();
      const next = stepAmount(amt, Number(b.dataset.amt));
      settle(next, next.n / amt.n);
    };
  }
  weight.oninput = () => {
    const g = typedNumber(weight.value);
    if (g && amt.g) settle(withGrams(amt, g), g / amt.g);
  };
  weight.onblur = showWeight;
  weight.onfocus = () => weight.select?.();
  qty.oninput = () => {
    const text = qty.value.trim();
    const c = text && text !== ref.text ? compareAmounts(ref.text, text) : { k: 1 };
    k = ref.k * (c ? c.k : 1);
    amt = parseAmount(text);
    showWeight();
    showNumbers();
    say(!c && hasNumbers() ? 'Can\'t tell how that compares, so check the numbers below.' : '');
  };
  qty.onblur = commit;
  for (const [key] of NUM_FIELDS) {
    field(key).oninput = () => {
      const now = scaleNutrients(base, k);
      for (const [f] of NUM_FIELDS) now[f] = typedNumber(field(f).value) ?? 0;
      base = now;
      k = 1;
      ref = { ...ref, k: 1 };
      say('');
    };
  }
  showWeight();
  check();
  root.addEventListener('input', check);
  root.addEventListener('click', check);

  return {
    read() {
      commit();
      const out = readFoodFields(root);
      if (!out) return null;
      const { fiber, sugar } = scaleNutrients(base, k);
      return { ...out, fiber, sugar };
    },
  };
}

/** Read and validate the shared fields inside `root`. Returns null (after a toast) when something is wrong. */
function readFoodFields(root) {
  const input = (k) => $(`[data-f="${k}"]`, root);
  const name = input('name').value.trim();
  if (!name) {
    toast('Give the food a name.', { error: true });
    input('name').focus();
    return null;
  }
  const out = { name, quantity: input('quantity').value.trim() };
  for (const [k, label] of NUM_FIELDS) {
    const raw = input(k).value.trim().replace(',', '.');
    const n = raw === '' ? 0 : Number(raw);
    if (!Number.isFinite(n) || n < 0 || n > 20000) {
      toast(`${label.replace(' g', '')} needs to be a number.`, { error: true });
      input(k).focus();
      return null;
    }
    out[k] = k === 'calories' ? Math.round(n) : Math.round(n * 10) / 10;
  }
  return out;
}

// Shared bits of the food screens: constants, icons, formatters, item normalising and the food fields form.
// Everything from the user, the AI or Open Food Facts goes through esc() before it reaches innerHTML.
import { esc, $, $$, toast, fmtNum, healthClass } from '../core.js';

export const MEALS = ['breakfast', 'lunch', 'dinner', 'snack'];
export const MEAL_LABEL = { breakfast: 'Breakfast', lunch: 'Lunch', dinner: 'Dinner', snack: 'Snack' };

export const ICON = {
  prev: '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M15 18l-6-6 6-6"/></svg>',
  next: '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M9 18l6-6-6-6"/></svg>',
  send: '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M12 19V5M5 12l7-7 7 7"/></svg>',
  camera: '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M3 8.5A2.5 2.5 0 0 1 5.5 6H7l1.6-2h6.8L17 6h1.5A2.5 2.5 0 0 1 21 8.5v9a2.5 2.5 0 0 1-2.5 2.5h-13A2.5 2.5 0 0 1 3 17.5z"/><circle cx="12" cy="13" r="3.5"/></svg>',
  gallery: '<svg viewBox="0 0 24 24" aria-hidden="true"><rect x="3" y="4" width="18" height="16" rx="2.5"/><circle cx="8.5" cy="9.5" r="1.5"/><path d="M4 18l5-5 3.5 3.5L16 13l5 5"/></svg>',
  barcode: '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M3 7V5a2 2 0 0 1 2-2h2M17 3h2a2 2 0 0 1 2 2v2M21 17v2a2 2 0 0 1-2 2h-2M7 21H5a2 2 0 0 1-2-2v-2M7 8v8M10.5 8v8M14 8v8M17 8v8"/></svg>',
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

export function healthBadge(score, digits = 0) {
  if (score === null || score === undefined || score === '' || !Number.isFinite(Number(score))) return '';
  const s = Number(score);
  return `<span class="badge ${healthClass(s)}" title="Healthiness ${esc(fmtNum(s, digits))} out of 10">${esc(fmtNum(s, digits))}</span>`;
}

export function macroLine(x) {
  return `<span class="food-pcf num">`
    + `<span><b class="food-p">P</b>${grams(x.protein)}</span>`
    + `<span><b class="food-c">C</b>${grams(x.carbs)}</span>`
    + `<span><b class="food-f">F</b>${grams(x.fat)}</span>`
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

/** "2 scoops" -> { n: 2, rest: "scoops" } (leading number only), else null. */
export function parseQty(q) {
  const s = String(q || '').trim().toLowerCase().replace(/½/g, '.5').replace(/¼/g, '.25').replace(/¾/g, '.75');
  const m = /^(\d+(?:[.,]\d+)?|\d+\/\d+|\.\d+)\s*(.*)$/.exec(s);
  if (!m) return null;
  const n = m[1].includes('/') ? Number(m[1].split('/')[0]) / Number(m[1].split('/')[1]) : Number(m[1].replace(',', '.'));
  return Number.isFinite(n) && n > 0 ? { n, rest: m[2].replace(/s\b/g, '').replace(/\s+/g, ' ').trim() } : null;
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
    <label class="field"><span>Quantity</span>
      <input class="input" data-f="quantity" type="text" maxlength="60" placeholder="e.g. 1 wrap, 200 g" value="${esc(v.quantity ?? '')}">
    </label>
    <div class="food-fields-grid">
      ${NUM_FIELDS.map(([k, label, mode, dot]) => `
        <label class="field"><span>${dot ? `<i class="food-dot food-dot-${dot}"></i>` : ''}${label}</span>
          <input class="input num" data-f="${k}" type="text" inputmode="${mode}" placeholder="0" value="${esc(numValue(k))}">
        </label>`).join('')}
    </div>`;
}

/** Read and validate the shared fields inside `root`. Returns null (after a toast) when something is wrong. */
export function readFoodFields(root) {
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

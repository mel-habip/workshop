// Food amounts ("1 block (500 g)", "2 large", "200 g"), shared by the server and the screens. Pure functions.
// The amount stays one text field everywhere; this module reads it as a count plus, when known, a total
// weight, so a change of either can scale the nutrition with it.

const WEIGHTS = {
  g: 1, gr: 1, gram: 1, grams: 1, kg: 1000, oz: 28.35, ounce: 28.35, ounces: 28.35, lb: 453.6, lbs: 453.6,
  ml: 1, cl: 10, dl: 100, l: 1000, litre: 1000, litres: 1000, liter: 1000, liters: 1000,
};
const VOLUMES = new Set(['ml', 'cl', 'dl', 'l', 'litre', 'litres', 'liter', 'liters']);
const UNIT = Object.keys(WEIGHTS).sort((a, b) => b.length - a.length).join('|');
const WORDS = { a: 1, an: 1, one: 1, two: 2, three: 3, four: 4, five: 5, six: 6, seven: 7, eight: 8, nine: 9, ten: 10, half: 0.5 };
const FRACTIONS = { '½': 0.5, '¼': 0.25, '¾': 0.75, '⅓': 1 / 3, '⅔': 2 / 3 };
const SIZES = new Set(['small', 'medium', 'large', 'big', 'extra', 'xl', 'regular', 'whole']);
// Things that are counted: they get a plural "s" when the count changes.
const COUNTED = new Set(`egg block slice piece cup scoop bowl plate serving portion can bottle glass mug handful wrap cookie banana
  apple bar pack packet spoon spoonful tablespoon teaspoon fillet filet breast thigh wing strip square cube ball stick roll bun pancake
  waffle meatball nugget taco burger sausage cracker biscuit chip date almond nut carrot tomato potato clove pot tub tin carton
  shot pint patty sandwich container package`.split(/\s+/));

const singular = (w) => {
  if (w === 'patties') return 'patty';
  if (/(sses|shes|ches|xes|toes)$/.test(w)) return w.slice(0, -2);
  return w.length > 3 && w.endsWith('s') && !w.endsWith('ss') ? w.slice(0, -1) : w;
};
const plural = (w) => (w === 'patty' ? 'patties' : /(ss|sh|ch|x|to)$/.test(w) ? `${w}es` : `${w}s`);
const toNum = (s) => Number(String(s).replace(',', '.'));
const near = (a, b, tol) => Math.abs(a - b) <= tol;

/** Leading number: "2", "1.5", "1/2", "1 1/2", "1½", "a", "half a". Returns [n, rest] or null. */
function leadingNumber(s) {
  let m = /^(\d+)?\s*([½¼¾⅓⅔])\s*(.*)$/s.exec(s);
  if (m) return [Number(m[1] || 0) + FRACTIONS[m[2]], m[3]];
  m = /^(?:(\d+)\s+)?(\d+)\/(\d+)\s*(.*)$/s.exec(s);
  if (m && Number(m[3])) return [Number(m[1] || 0) + Number(m[2]) / Number(m[3]), m[4]];
  m = /^(\d+(?:[.,]\d+)?|[.,]\d+)\s*(.*)$/s.exec(s);
  if (m) return /^(%|[-–]\s*\d)/.test(m[2]) ? null : [toNum(m[1]), m[2]]; // "2% milk" and "1-2 slices" are not counts
  m = /^([a-z]+)\s+(.*)$/is.exec(s);
  if (m && WORDS[m[1].toLowerCase()]) {
    return [WORDS[m[1].toLowerCase()], m[1].toLowerCase() === 'half' ? m[2].replace(/^(an?|of an?)\s+/i, '') : m[2]];
  }
  return null;
}

/**
 * Read an amount. Never fails: text without a number counts as one of whatever it says.
 *   n     how many (of `tail`), or the weight itself in its own unit when `pure`
 *   g     total weight in grams (or ml, see `ml`), null when the text does not say
 *   pure  the amount is just a weight ("200 g")
 */
export function parseAmount(text) {
  const s = String(text ?? '').trim().replace(/^(about|approx\.?|approximately|around|roughly|ca\.?|~)\s*/i, '');
  const lead = leadingNumber(s);
  const found = lead && lead[0] > 0 ? lead : null;
  const n = found ? found[0] : 1;
  let tail = found ? found[1].trim() : s || 'serving';
  const own = found && new RegExp(`^(${UNIT})\\b\\.?\\s*(.*)$`, 'is').exec(tail);
  if (own) {
    const unit = own[1].toLowerCase();
    // A bracket with its own number ("200 g (1 block)") would go stale as soon as the weight changes.
    const note = own[2].replace(/\s*\([^)]*\d[^)]*\)/g, '').trim();
    return { n, g: n * WEIGHTS[unit], ml: VOLUMES.has(unit), pure: true, unit, tail: note, key: '', bare: false, counted: true };
  }
  let g = null;
  let ml = false;
  let each = false;
  // A weight in brackets is the total; otherwise the first one. "6 oz container (170 g)" keeps its "6 oz".
  const weightIn = (open, close) => new RegExp(`${open}(\\d+(?:[.,]\\d+)?)\\s*(${UNIT})\\b(\\s+each)?${close}`, 'i').exec(tail);
  const w = weightIn('(?<=\\()', '(?=\\s*\\))') || weightIn('', '');
  if (w) {
    const unit = w[2].toLowerCase();
    each = Boolean(w[3]) || /^[x×]\s*$/i.test(tail.slice(0, w.index));
    g = toNum(w[1]) * WEIGHTS[unit] * (each ? n : 1);
    ml = VOLUMES.has(unit);
    tail = `${tail.slice(0, w.index)}\u0000${tail.slice(w.index + w[0].length)}`;
    if (!(g > 0)) g = null;
  }
  const key = tail.toLowerCase().replace(/\([^)]*\)/g, ' ').replace(/^[x×]\s/, ' ').replace(/[^\p{L}]+/gu, ' ').trim()
    .split(' ').filter(Boolean).map(singular).join(' ');
  return { n, g, ml, pure: false, unit: null, tail, each, key, bare: Boolean(found) && tail === '', counted: Boolean(found) || !s };
}

const fmtN = (n) => String(Math.round(n * 100) / 100);
/** Grams as shown: whole numbers, one decimal below 10. */
export const fmtGrams = (g) => String(g < 10 ? Math.round(g * 10) / 10 : Math.round(g));

function countText(p, withWeight) {
  const weight = p.g == null ? '' : `${fmtGrams(p.each ? p.g / p.n : p.g)} ${p.ml ? 'ml' : 'g'}${p.each && !/^[x×]/i.test(p.tail) ? ' each' : ''}`;
  let tail = withWeight
    ? p.tail.replace('\u0000', weight)
    : p.tail.replace(/\s*\([^()]*\u0000[^()]*\)/, '').replace(/\s*\u0000/, '').replace(/^[x×]$/i, '').trim();
  let done = false;
  tail = tail.replace(/^[^(]*/, (head) => head.replace(/\p{L}+/gu, (word) => {
    const one = singular(word.toLowerCase());
    if (done || !COUNTED.has(one)) return word;
    done = true;
    if (p.n > 1) return word.toLowerCase() === one ? plural(word) : word;
    return word.toLowerCase() === one ? word : word.slice(0, 1) + one.slice(1);
  }));
  if (p.counted || p.n !== 1) {
    const known = p.counted || done || SIZES.has(p.key.split(' ')[0]);
    return `${fmtN(p.n)}${known || !tail ? '' : ' ×'} ${tail}`.trim();
  }
  return tail;
}

/** Back to text. `short` leaves the weight out ("1 block"), for places that show it separately. */
export function formatAmount(p, { short = false } = {}) {
  if (p.pure) return short ? `${fmtN(p.n)} ${p.unit}` : `${fmtN(p.n)} ${p.unit}${p.tail ? ` ${p.tail}` : ''}`;
  return countText(p, !short);
}

/** Another count of the same thing: the weight goes along. */
export const withCount = (p, n) => ({ ...p, n, g: p.g == null ? null : (p.g * n) / p.n });
/** Another total weight (g or ml) for the same count: "1 block" turns out to weigh 100 g, not 500. */
export const withGrams = (p, g) => (p.pure ? { ...p, g, n: g / WEIGHTS[p.unit] } : { ...p, g });

/** One tap on - or +. Counts go by one (halves and quarters below one), weights by a step that fits their size. */
export function stepAmount(p, dir) {
  if (p.pure) {
    const step = p.g + dir * 0.001 < 50 ? 5 : p.g + dir * 0.001 < 200 ? 10 : 25;
    const g = dir > 0 ? (Math.floor(p.g / step + 1e-6) + 1) * step : (Math.ceil(p.g / step - 1e-6) - 1) * step;
    return withGrams(p, Math.max(g, 5));
  }
  let n;
  if (dir > 0) n = p.n < 0.5 ? 0.5 : p.n < 1 ? 1 : Math.floor(p.n + 1e-6) + 1;
  else n = p.n > 1 ? Math.ceil(p.n - 1e-6) - 1 : p.n > 0.5 ? 0.5 : 0.25;
  return withCount(p, n);
}

const noSizes = (key) => key.split(' ').filter((w) => !SIZES.has(w)).join(' ');
const hasSize = (key) => key.split(' ').some((w) => SIZES.has(w));
function sameThing(a, b) {
  if (a.key === b.key) return true;
  if (hasSize(a.key) && hasSize(b.key)) return false;
  const [x, y] = [noSizes(a.key), noSizes(b.key)];
  return x === y || (!x && a.counted) || (!y && b.counted);
}

/**
 * How much more (or less) is `to` than `from`? { k, redefined } or null when the two cannot be compared
 * ("1 bowl" and "2 slices"). redefined: the same thing now weighs something else ("1 block (500 g)" ->
 * "1 block (100 g)"), which is a correction worth remembering rather than a bigger or smaller helping.
 */
export function compareAmounts(from, to) {
  const a = parseAmount(from);
  const b = parseAmount(to);
  if (b.bare) return { k: b.n / a.n, redefined: false }; // just a number: the same unit
  const weights = a.g && b.g && a.ml === b.ml ? b.g / a.g : null;
  if (!a.pure && !b.pure && sameThing(a, b)) {
    const count = b.n / a.n;
    if (weights === null) return { k: count, redefined: false };
    if (near(b.g, a.g * count, Math.max(0.6, a.g * count * 0.02))) return { k: count, redefined: false };
    if (near(weights, 1, 0.001)) return { k: count, redefined: false }; // only the count was retyped
    return { k: weights, redefined: true };
  }
  return weights === null ? null : { k: weights, redefined: false };
}

/** Tidy a typed amount: "3" after "1 egg (50 g)" is "3 eggs (150 g)", and a bracket left behind follows the count. */
export function tidyAmount(text, before) {
  const s = String(text ?? '').trim();
  const a = parseAmount(before);
  const b = parseAmount(s);
  if (!s || s === String(before ?? '').trim()) return s;
  if (b.bare) return formatAmount(a.pure ? withGrams(a, b.n * WEIGHTS[a.unit]) : withCount(a, b.n));
  if (!a.pure && !b.pure && a.g && b.g === a.g && a.ml === b.ml && b.n !== a.n && sameThing(a, b)) {
    return formatAmount({ ...b, g: (a.g * b.n) / a.n });
  }
  return s;
}

const REST = ['protein', 'carbs', 'fat', 'fiber', 'sugar'];
/** The nutrients of `item` times k (unknown ones stay unknown). */
export function scaleNutrients(item, k) {
  const out = { calories: Math.round((Number(item.calories) || 0) * k) };
  for (const key of REST) out[key] = item[key] == null ? null : Math.round(Number(item[key]) * k * 10) / 10;
  return out;
}

/** Did Mel fix the food itself (name, weight per piece, nutrition), or just have more or less of it? Only fixes are remembered. */
export function isCorrection(before, after) {
  if (String(before.name).trim() !== String(after.name).trim()) return true;
  const c = compareAmounts(before.quantity, after.quantity);
  if (!c || c.redefined) return true;
  const off = (key, unit) => Math.abs((Number(after[key]) || 0) - (Number(before[key]) || 0) * c.k) > unit * (0.5 * c.k + 0.6);
  return off('calories', 1) || REST.some((key) => off(key, 0.1));
}

/**
 * A remembered food against a new estimate of it: { k, quantity } to use the remembered numbers, or null.
 * "1 block" means Mel's block, whatever the AI thinks one weighs, unless Mel said the weight (`said`).
 */
export function matchRemembered(mem, quantity, said = '') {
  const a = parseAmount(mem);
  const b = parseAmount(quantity);
  if (!a.pure && !b.pure && sameThing(a, b)) {
    const saidWeight = b.g && (String(said).match(/\d+(?:[.,]\d+)?/g) || []).some((x) => near(toNum(x), b.g, 0.5));
    if (!(saidWeight && a.g && a.ml === b.ml)) {
      return { k: b.n / a.n, quantity: a.g || !b.g ? formatAmount(withCount(a, b.n)) : quantity };
    }
    return { k: b.g / a.g, quantity };
  }
  const c = compareAmounts(mem, quantity);
  return c && { k: c.k, quantity };
}

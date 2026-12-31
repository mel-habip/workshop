// Barbell plate maths: what to load on each side for a weight. Pure functions; numbers are in the gym unit
// as typed (kg or lb), never converted, because plates only exist in their own unit.

export const PLATES = { lb: [45, 35, 25, 10, 5, 2.5], kg: [25, 20, 15, 10, 5, 2.5, 1.25] };
export const BARS = { lb: [45, 35, 25, 15], kg: [20, 15, 10] };
const MAX = { lb: 1500, kg: 700 };
const Q = 4; // work in quarters, so 1.25 and 2.5 stay whole numbers

/**
 * { side: [plates for one side, heaviest first], total, exact }. When the weight cannot be made with these plates,
 * the closest one that can (the lighter one on a tie). Fewest plates win, then the heaviest. Null for a weight that makes no sense.
 */
export function loadBar(weight, bar, plates, unit = 'lb') {
  if (!(weight > 0) || weight > MAX[unit]) return null;
  const sizes = [...plates].sort((a, b) => b - a).map((p) => Math.round(p * Q));
  const want = Math.max(0, ((weight - bar) / 2) * Q);
  const top = Math.ceil(want) + (sizes[0] || 0);
  const count = [0]; // fewest plates that add up to i quarters
  const first = [0]; // the heaviest plate of that set
  for (let i = 1; i <= top; i++) {
    count[i] = Infinity;
    for (const p of sizes) if (p <= i && count[i - p] + 1 < count[i]) { count[i] = count[i - p] + 1; first[i] = p; }
  }
  let best = 0;
  for (let i = 1; i <= top; i++) if (count[i] < Infinity && Math.abs(i - want) < Math.abs(best - want)) best = i;
  const side = [];
  for (let i = best; i > 0; i -= first[i]) side.push(first[i] / Q);
  const total = bar + (best / Q) * 2;
  return { side, total, exact: Math.abs(total - weight) < 0.01 };
}

/** [45, 45, 10] -> "2 × 45 + 10" */
export function sideText(side) {
  const n = new Map();
  for (const p of side) n.set(p, (n.get(p) || 0) + 1);
  return [...n].map(([p, c]) => (c > 1 ? `${c} × ${p}` : String(p))).join(' + ');
}

const BAR_LIFT = /barbell|bench press|squat|deadlift|overhead press|military press|push press|hip thrust|t-bar|skull crusher|good morning|\bclean\b|snatch/i;
const NO_BAR = /dumbbell|\bdb\b|kettlebell|goblet|cable|machine|bulgarian|split squat|hack|bodyweight|\bband/i;
/** Is this usually done with a barbell? Only decides whether the button is on the card; the menu always has it. */
export const isBarLift = (name) => BAR_LIFT.test(name) && !NO_BAR.test(name);

// The health score rubric (1-10): one written rule, used in three places so they cannot drift apart. It scores every
// food in the USDA list (server/usda.js), it is told to the AI for foods that are not on that list, and the app shows
// it when a score is tapped (health-sheet.js). Pure functions, imported by the server too. No AI here.
// Everything is per 100 g, so the score never depends on how much was eaten. Change a number here and in RULES below.

/** kind: what sort of food it is, worked out from USDA's categories by scripts/build-food-db.mjs. */
const KIND_BONUS = {
  veg: [3, 'vegetables'], fruit: [2, 'fruit'], legume: [2, 'beans or lentils'], nut: [2, 'nuts or seeds'], fish: [2, 'fish'],
  oil: [2, 'plant oil'], wholegrain: [1, 'whole grain'], dairy: [1, 'plain milk or yogurt'], cheese: [1, 'cheese'], egg: [1, 'egg'],
  poultry: [1, 'poultry'], potato: [1, 'potato'], dried_fruit: [1, 'dried fruit'],
};
const KIND_PENALTY = {
  processed: [-3, 'processed meat'], sweet: [-1, 'sweets or dessert'], snack: [-1, 'snack food'], fast: [-1, 'fast food'],
  refined: [-1, 'refined grain'],
};
// Their sugar comes with the food itself (fruit, vegetables), so it does not count against them.
const OWN_SUGAR = new Set(['fruit', 'veg', 'potato', 'legume']);
const LACTOSE = 7; // g per 100 g of milk's own sugar in plain dairy
const DRINKS = new Set(['water', 'drink', 'juice', 'vegjuice', 'alcohol']);

const at = (value, steps) => steps.find(([min]) => value >= min)?.[1] ?? 0;
const DEEP_FRIED = /\b(deep[- ]?fried|french[- ]?fri(es|ed)|(potato|tater) (fries|puffs|tots)|breaded|batter(ed|-fried)?|tempura|nuggets?|fritters?|onion rings?|hash ?browns?)\b/i;
const FAST_FOOD = /\bfast food\b|\brestaurant\b/i;
const COATED = /\bfried,? coated\b(?!.*coating (not eaten|removed))/i;
const PAN_FRIED = /\bfried\b/i;

/** Drinks go by what is in them: water, coffee and tea at the top, sugar and alcohol pull down. */
function scoreDrink({ name, kind, per100 }) {
  const sugar = per100.sugar ?? per100.carbs ?? 0;
  if (kind === 'alcohol') return sugar >= 5 ? [2, 'sweet alcoholic drink'] : [3, 'alcoholic drink'];
  if (kind === 'water') return [10, 'water'];
  if (kind === 'vegjuice') return [7, 'vegetable juice'];
  if (kind === 'juice') return [5, 'fruit juice: the sugar without the fibre'];
  if (/protein/i.test(name) && sugar <= 6) return [7, 'protein drink, little sugar'];
  if ((per100.protein ?? 0) >= 2 && sugar <= 6) return [7, 'mostly milk, little sugar'];
  const coffeeOrTea = /\b(coffee|tea|espresso|americano)\b/i.test(name);
  if (sugar < 0.5) {
    if (/\b(diet|zero|sugar[- ]free|low[- ]calorie|sweetener|energy drink)\b/i.test(name) && !coffeeOrTea) return [5, 'diet drink'];
    if (coffeeOrTea) return [9, 'coffee or tea without sugar'];
    return /\bwater\b/i.test(name) ? [10, 'water'] : [5, 'diet drink'];
  }
  if (sugar <= 2.5) return [6, 'a little sugar'];
  if (sugar <= 5) return [4, 'some sugar'];
  return sugar <= 8 ? [3, 'sugary drink'] : [2, 'very sugary drink'];
}

/**
 * food: { name, kind, per100: { calories, protein, carbs, fat, fiber, sugar }, satFat (g), sodium (mg) }.
 * A value that was not measured (null) neither helps nor hurts. -> { score: 1-10, reasons: [[points, why]] }
 */
export function scoreFood(food) {
  const { name, kind, per100, satFat, sodium } = food;
  if (DRINKS.has(kind)) {
    const [score, why] = scoreDrink(food);
    return { score, reasons: [[null, why]] };
  }
  const reasons = [];
  const add = (points, why) => { if (points) reasons.push([points, why]); };
  const calories = per100.calories ?? 0;
  const protein = per100.protein ?? 0;
  const deep = DEEP_FRIED.test(name) || COATED.test(name);

  const share = protein >= 3 && calories > 0 ? (protein * 4) / calories : 0;
  add(at(share, [[0.45, 2], [0.25, 1]]), share >= 0.45 ? 'mostly protein' : 'good protein');
  add(at(per100.fiber ?? 0, [[5, 2], [2, 1]]), (per100.fiber ?? 0) >= 5 ? 'lots of fibre' : 'some fibre');
  if (!deep && KIND_BONUS[kind]) add(...KIND_BONUS[kind]); // deep-frying undoes what the food had going for it

  add(at(satFat ?? 0, [[25, -3], [8, -2], [3, -1]]), 'saturated fat');
  if (!OWN_SUGAR.has(kind)) {
    const sugar = (per100.sugar ?? 0) - (kind === 'dairy' ? LACTOSE : 0);
    add(at(sugar, [[35, -3], [20, -2], [10, -1]]), 'sugar');
  }
  add(at(sodium ?? 0, [[1500, -3], [800, -2], [400, -1]]), 'salt');
  if (calories >= 400 && kind !== 'nut' && kind !== 'oil') add(-1, 'very calorie-dense');
  if (KIND_PENALTY[kind]) add(...KIND_PENALTY[kind]);
  if (kind !== 'fast' && FAST_FOOD.test(name)) add(-1, 'fast food');
  if (deep) add(-2, 'deep-fried or breaded');
  else if (PAN_FRIED.test(name)) add(-1, 'fried');

  const score = Math.min(10, Math.max(1, reasons.reduce((s, [points]) => s + points, 6)));
  return { score, reasons };
}

/** The reasons in one short line, stored as the food's health note. */
export function healthNote({ reasons }) {
  if (!reasons.length) return 'Nothing for or against: starts at 6';
  const text = reasons.map(([points, why]) => (points == null ? why : `${points > 0 ? '+' : '\u2212'}${Math.abs(points)} ${why}`)).join(' · ');
  return text[0].toUpperCase() + text.slice(1);
}

/** What the app shows. Keep in step with the numbers above. */
export const RULES = {
  bands: [['9-10', 'Whole, everyday foods'], ['7-8', 'Good choices'], ['4-6', 'Fine in balance'], ['1-3', 'Now and then']],
  up: [
    ['+3', 'Vegetables'],
    ['+2', 'Fruit, beans and lentils, nuts and seeds, fish, plant oils'],
    ['+1', 'Whole grains, plain dairy and cheese, eggs, poultry, potatoes, dried fruit'],
    ['+1 to +2', 'Protein: a quarter of the calories or more'],
    ['+1 to +2', 'Fibre: 2 g or 5 g per 100 g'],
  ],
  down: [
    ['\u22121 to \u22123', 'Saturated fat: from 3 g, 8 g, 25 g per 100 g'],
    ['\u22121 to \u22123', 'Sugar: from 10 g, 20 g, 35 g (not the sugar in fruit, vegetables or plain milk)'],
    ['\u22121 to \u22123', 'Salt: from 400, 800, 1500 mg of sodium'],
    ['\u22121', 'Very calorie-dense (400 kcal per 100 g), except nuts and oils'],
    ['\u22123', 'Processed meat'],
    ['\u22122', 'Deep-fried or breaded (and no bonus for what it is made of); pan-fried \u22121'],
    ['\u22121', 'Sweets and desserts, snack foods, fast food, refined grains'],
  ],
  drinks: 'Water 10. Coffee or tea without sugar 9. Vegetable juice, milk drinks 7. Diet drinks, fruit juice 5. Sugary drinks 2 to 6, the more sugar the lower. Alcohol 2 to 3.',
};

/** The same rule in words, for the AI's prompts. */
export const AI_RUBRIC = 'health_score (1-10) follows one rubric, per 100 g so the amount never changes it. Start at 6. Add: vegetables +3; fruit, legumes, nuts, fish, plant oils +2; whole grains, plain dairy, cheese, eggs, poultry, potatoes +1; protein a quarter of calories +1, nearly half +2; fibre 2 g +1, 5 g +2. Subtract: saturated fat from 3/8/25 g -1/-2/-3; added sugar from 10/20/35 g -1/-2/-3; sodium from 400/800/1500 mg -1/-2/-3; 400+ kcal -1 (not nuts or oils); processed meat -3; deep-fried or breaded -2 (and no bonus), pan-fried -1; sweets, snack foods, fast food, refined grains -1. Drinks: water 10, unsweetened coffee or tea 9, milk drinks 7, diet drinks and juice 5, sugary drinks 2-4, alcohol 2-3. For a mixed dish, judge what is in it. health_note: the main reasons, in a few words.';

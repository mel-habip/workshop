// Builds server/usda-foods.tsv.gz from USDA FoodData Central (public domain). Only needed to refresh the data.
// DEVELOPMENT ONLY. From https://fdc.nal.usda.gov/download-datasets/ take the CSV downloads of "SR Legacy" (plain
// ingredients) and "FNDDS" (also called Survey: foods as eaten), unzip both (keep "survey" in that folder's name), then:
//   node scripts/build-food-db.mjs <sr_legacy folder> <survey folder>
import { createReadStream, readFileSync, writeFileSync } from 'node:fs';
import { createInterface } from 'node:readline';
import path from 'node:path';
import { gzipSync } from 'node:zlib';
import { parseAmount } from '../public/js/food/amount.js';

const folders = process.argv.slice(2);
if (folders.length !== 2) {
  console.error('Usage: node scripts/build-food-db.mjs <sr_legacy folder> <survey folder>');
  process.exit(1);
}

// food_nutrient.csv uses the nutrient id in SR Legacy and the older nutrient number in the survey files.
// Order: calories, protein, carbs, fat, fiber, sugar, saturated fat, sodium in mg (server/usda.js).
const COLUMN = { 1008: 0, 208: 0, 1003: 1, 203: 1, 1005: 2, 205: 2, 1004: 3, 204: 3, 1079: 4, 291: 4, 2000: 5, 269: 5, 1258: 6, 606: 6, 1093: 7, 307: 7 };
const VALUES = 8;

/** One CSV line. Every field in these files is quoted and none spans two lines. */
const cells = (line) => [...line.matchAll(/"((?:[^"]|"")*)"/g)].map((m) => m[1].replaceAll('""', '"'));

const PORTIONS = 6;
// Kitchen measures nobody logs with, and labels that are about raw ingredients rather than what was eaten.
const SKIP = /guideline|yield|cubic inch|surface inch|not specified|no ice|with ice/i;

/** "1 large", "1 cup, chopped": the label of one portion row, or '' for one that is no use. */
function portionLabel(amount, description, modifier) {
  const n = Number(amount);
  const text = description || (modifier && n > 0 && !/^\d+$/.test(modifier) ? `${Math.round(n * 100) / 100} ${modifier}` : '');
  if (SKIP.test(text)) return '';
  return text.replace(/\([^()]*\)/g, '').replace(/\s*(serving size varied|, excluding).*$/i, '')
    .replace(/[|~\t]/g, ' ').replace(/\s+/g, ' ').replace(/ ,/g, ',').trim();
}

/** Would the app read this amount back as the same weight? */
function readsBack(label, g) {
  const read = parseAmount(`${label} (${Math.round(g)} g)`).g;
  return read != null && Math.abs(read - g) <= Math.max(2, g * 0.04);
}

function portions(file) {
  const byFood = new Map(); // fdc id -> [{ seq, label, g, typical }]
  const [head, ...lines] = readFileSync(file, 'utf8').split(/\r?\n/).filter(Boolean);
  const at = Object.fromEntries(cells(head).map((name, i) => [name, i]));
  for (const line of lines) {
    const c = cells(line);
    const g = Math.round(Number(c[at.gram_weight]) * 10) / 10;
    if (!(g > 0 && g <= 3000)) continue;
    const description = c[at.portion_description];
    // The survey's "Quantity not specified" is the amount it assumes someone ate: a good first choice.
    const typical = /quantity not specified/i.test(description);
    const label = typical ? '1 serving' : portionLabel(c[at.amount], description, c[at.modifier]);
    if (!label || !readsBack(label, g)) continue;
    const id = c[at.fdc_id];
    if (!byFood.has(id)) byFood.set(id, []);
    byFood.get(id).push({ seq: typical ? -1 : Number(c[at.seq_num]) || 99, label, g, typical });
  }
  for (const [id, list] of byFood) {
    list.sort((a, b) => a.seq - b.seq);
    const typical = list.find((x) => x.typical);
    const out = [];
    for (const x of list) {
      // A named portion of the same weight says more than "1 serving".
      if (x.typical && list.some((y) => !y.typical && y.g === x.g)) continue;
      if (out.some((y) => y.label === x.label || y.g === x.g)) continue;
      if (out.length < PORTIONS) out.push(x);
    }
    // The first one is what the app suggests.
    if (typical) out.sort((a, b) => (b.g === typical.g) - (a.g === typical.g));
    byFood.set(id, out.map((x) => `${x.label}|${x.g}`).join('~'));
  }
  return byFood;
}

// What sort of food it is, which the health score rubric needs (public/js/food/health.js). From USDA's own categories:
// numbers 1-28 in SR Legacy, the four-digit "What We Eat in America" codes in the survey files.
const WHOLE = /whole[- ]?(wheat|grain|meal)|\b(brown|wild) rice\b|\brice, (brown|wild)\b|\boat(s|meal)?\b|quinoa|barley|bulgur|buckwheat|millet|\bbran\b|multigrain|shredded wheat|\brye\b/i;
const grain = (name) => (WHOLE.test(name) ? 'wholegrain' : 'refined');
const PROCESSED = /\b(bacon|sausages?|salami|pepperoni|bologna|frankfurters?|hot ?dogs?|ham|pastrami|corned beef|jerky|luncheon|cured|chorizo|bratwurst|prosciutto|spam)\b/i;
const meat = (name, kind) => (PROCESSED.test(name) && !/\bfresh\b/i.test(name) ? 'processed' : kind);
const fruit = (name) => {
  if (/\b(juice|nectar)\b/i.test(name) && !/juice pack|in juice/i.test(name)) return /drink|cocktail|added sugar/i.test(name) ? 'drink' : 'juice';
  if (/syrup|sweetened(?! *with)|candied|pie filling|sauce/i.test(name) && !/unsweetened/i.test(name)) return 'other';
  return /\bdried\b|dehydrated|raisins?/i.test(name) ? 'dried_fruit' : 'fruit';
};
const drink = (name) => (/^(water|beverages, water)\b/i.test(name) && !/sweeten|flavor|tonic/i.test(name) ? 'water'
  : /alcoholic|\b(beer|wine|liqueur|whiskey|vodka|rum|gin)\b/i.test(name) && !/non-?alcoholic|root beer|ginger (beer|ale)/i.test(name) ? 'alcohol'
    : /powder|dry mix|concentrate, not/i.test(name) ? 'other' : 'drink');
const dairy = (name) => (/^egg/i.test(name) ? 'egg' : /ice cream|dessert|pudding|frozen yogurt|shake|chocolate|sweetened condensed|whipped/i.test(name) ? 'sweet'
  : /^cheese,? (cottage|ricotta)/i.test(name) ? 'dairy' : /^cheese/i.test(name) ? 'cheese' : /butter(?!milk)|^cream\b|sour cream|half and half/i.test(name) ? 'other'
    : /^(milk|yogurt|kefir|buttermilk)/i.test(name) ? 'dairy' : 'other');
const fats = (name) => (/\boil\b/i.test(name) && !/coconut|palm|hydrogenated|mayonnaise|dressing/i.test(name) && /^oil/i.test(name) ? 'oil' : 'other');
const baked = (name) => (/cookie|cake|\bpie\b|doughnut|donut|pastry|danish|brownie|sweet roll|cinnamon|muffin(?!s?, english)|strudel|wafer|cream puff|eclair/i.test(name) && !/pancake|cracker|rice cake|crab ?cake/i.test(name) ? 'sweet'
  : /cracker|chips?\b|pretzel|breadsticks?/i.test(name) ? 'snack' : grain(name));

const SR_KIND = {
  1: dairy, 2: () => 'other', 4: fats, 5: (n) => meat(n, 'poultry'), 6: () => 'other', 7: () => 'processed', 8: grain, 9: fruit,
  10: (n) => meat(n, 'meat'), 11: (n) => (/potato/i.test(n) && !/sweet potato/i.test(n) ? (/chips|sticks/i.test(n) ? 'snack' : 'potato') : /pickle|relish|catsup|sauce|powder|\bsalt\b/i.test(n) ? 'other' : 'veg'),
  12: () => 'nut', 13: (n) => meat(n, 'meat'), 14: drink, 15: () => 'fish',
  16: (n) => (/soy sauce|miso|sauce/i.test(n) ? 'other' : /^peanut/i.test(n) ? 'nut' : meat(n, 'legume')), 17: (n) => meat(n, 'meat'), 18: baked,
  19: (n) => (/sweetener|sugar substitute/i.test(n) ? 'other' : /coffee|beverage/i.test(n) ? 'drink' : 'sweet'), 20: (n) => (/flour|starch|bran\b/i.test(n) ? (WHOLE.test(n) ? 'wholegrain' : 'refined') : grain(n)),
  21: () => 'fast', 22: () => 'other', 23: (n) => (/popcorn/i.test(n) && !/caramel|butter|oil/i.test(n) ? 'wholegrain' : 'snack'), 25: () => 'fast',
};

function surveyKind(code, name) {
  const two = Math.floor(code / 100);
  if (code >= 1200 && code < 1400) return 'other'; // flavoured milk: its sugar decides
  if (code >= 1400 && code < 1500) return 'sweet';
  if (two === 10 || code === 1902 || code === 1904) return /sweetened|chocolate/i.test(name) && !/unsweetened/i.test(name) ? 'other' : 'dairy';
  if (code === 1602) return 'cheese';
  if (code === 1604 || code === 1820 || code === 1822) return 'dairy';
  if (two === 20) return meat(name, 'meat');
  if (two === 22) return meat(name, 'poultry');
  if (two === 24) return 'fish';
  if (two === 25) return 'egg';
  if (two === 26) return 'processed';
  if (code === 2802) return meat(name, 'legume');
  if (code === 2804) return 'nut';
  if (code === 2806) return 'legume';
  if (code === 3602 || code === 3702 || code === 3704 || code === 3706) return 'fast';
  if (code === 3703 || code === 3740) return 'processed';
  if (two >= 30 && two <= 38) return 'other'; // mixed dishes, sandwiches, soups: their numbers decide
  if (two === 40 || two === 42 || two === 44 || two === 46 || two === 48) return grain(name);
  if (code === 5006) return /caramel|butter|cheese|kettle/i.test(name) ? 'snack' : 'wholegrain';
  if (two >= 50 && two <= 54) return 'snack';
  if (two >= 55 && two <= 58) return 'sweet';
  if (code === 6016) return 'dried_fruit';
  if (two === 60) return fruit(name);
  if (two === 68 || code === 6416 || code === 6418) return /sweet potato/i.test(name) ? 'veg' : 'potato';
  if (two === 64) return 'veg';
  if (code === 7008) return 'vegjuice';
  if (two === 70) return 'juice';
  if (code === 7208 || code === 7220) return 'other';
  if (two >= 71 && two <= 73) return 'drink';
  if (two === 75) return 'alcohol';
  if (code === 7702 || code === 7704) return 'water';
  if (two === 77 || two === 78) return /sweetened|enhanced|flavor/i.test(name) ? 'drink' : 'water';
  if (code === 8012) return /\boil\b/i.test(name) && !/dressing|coconut|palm/i.test(name) ? 'oil' : 'other';
  if (two === 88) return code === 8804 ? 'other' : 'sweet';
  return 'other';
}

const foods = new Map(); // lower-case name -> [name, ...values, kind, survey flag, portions]
for (const folder of folders) {
  const served = portions(path.join(folder, 'food_portion.csv'));
  const survey = /survey/i.test(folder);
  const byId = new Map();
  for (const line of readFileSync(path.join(folder, 'food.csv'), 'utf8').split(/\r?\n/).slice(1)) {
    const [id, , description, category] = cells(line);
    const name = String(description || '').replace(/\s+/g, ' ').trim();
    if (!name || /^(babyfood|baby food|infant formula|formula,)/i.test(name)) continue;
    const kind = survey ? surveyKind(Number(category), name) : SR_KIND[Number(category)]?.(name) || 'other';
    byId.set(id, [name, ...Array(VALUES).fill(''), kind, survey ? '1' : '', served.get(id) || '']);
  }
  let header = true;
  for await (const line of createInterface({ input: createReadStream(path.join(folder, 'food_nutrient.csv')), crlfDelay: Infinity })) {
    if (header) { header = false; continue; }
    const [, id, nutrient, amount] = cells(line);
    const column = COLUMN[nutrient];
    const row = byId.get(id);
    if (row && column !== undefined && amount !== '') row[column + 1] = String(Math.round(Number(amount) * 100) / 100);
  }
  for (const row of byId.values()) {
    if (row.slice(1, 5).every((v) => v !== '')) foods.set(row[0].toLowerCase(), row);
  }
}

const rows = [...foods.values()].sort((a, b) => (a[0] < b[0] ? -1 : 1));
const tsv = `# USDA FoodData Central, public domain. name, per 100 g: calories, protein, carbs, fat, fiber, sugar, saturated fat, sodium mg; kind; 1 = survey (FNDDS); portions as label|grams~label|grams.\n${rows.map((r) => r.join('\t')).join('\n')}\n`;
const out = new URL('../server/usda-foods.tsv.gz', import.meta.url);
writeFileSync(out, gzipSync(tsv, { level: 9 }));
console.log(`${rows.length} foods, ${Math.round(gzipSync(tsv, { level: 9 }).length / 1024)} KB`);

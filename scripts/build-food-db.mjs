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
// Order: calories, protein, carbs, fat, fiber, sugar (server/usda.js).
const COLUMN = { 1008: 0, 208: 0, 1003: 1, 203: 1, 1005: 2, 205: 2, 1004: 3, 204: 3, 1079: 4, 291: 4, 2000: 5, 269: 5 };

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

const foods = new Map(); // lower-case name -> [name, ...six values, survey flag, portions]
for (const folder of folders) {
  const served = portions(path.join(folder, 'food_portion.csv'));
  const survey = /survey/i.test(folder);
  const byId = new Map();
  for (const line of readFileSync(path.join(folder, 'food.csv'), 'utf8').split(/\r?\n/).slice(1)) {
    const [id, , description] = cells(line);
    const name = String(description || '').replace(/\s+/g, ' ').trim();
    if (name && !/^(babyfood|baby food|infant formula|formula,)/i.test(name)) byId.set(id, [name, '', '', '', '', '', '', survey ? '1' : '', served.get(id) || '']);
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
const tsv = `# USDA FoodData Central, public domain. name, per 100 g: calories, protein, carbs, fat, fiber, sugar; 1 = survey (FNDDS); portions as label|grams~label|grams.\n${rows.map((r) => r.join('\t')).join('\n')}\n`;
const out = new URL('../server/usda-foods.tsv.gz', import.meta.url);
writeFileSync(out, gzipSync(tsv, { level: 9 }));
console.log(`${rows.length} foods, ${Math.round(gzipSync(tsv, { level: 9 }).length / 1024)} KB`);

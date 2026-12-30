// Builds server/usda-foods.tsv.gz from USDA FoodData Central (public domain). Only needed to refresh the data.
// DEVELOPMENT ONLY. From https://fdc.nal.usda.gov/download-datasets/ take the CSV downloads of "SR Legacy" (plain
// ingredients) and "FNDDS" (also called Survey: foods as eaten), unzip both, then:
//   node scripts/build-food-db.mjs <sr_legacy folder> <survey folder>
import { createReadStream, readFileSync, writeFileSync } from 'node:fs';
import { createInterface } from 'node:readline';
import path from 'node:path';
import { gzipSync } from 'node:zlib';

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

const foods = new Map(); // lower-case name -> [name, ...six values]
for (const folder of folders) {
  const byId = new Map();
  for (const line of readFileSync(path.join(folder, 'food.csv'), 'utf8').split(/\r?\n/).slice(1)) {
    const [id, , description] = cells(line);
    const name = String(description || '').replace(/\s+/g, ' ').trim();
    if (name && !/^(babyfood|baby food|infant formula|formula,)/i.test(name)) byId.set(id, [name, '', '', '', '', '', '']);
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
const tsv = `# USDA FoodData Central, public domain. Per 100 g: name, calories, protein, carbs, fat, fiber, sugar.\n${rows.map((r) => r.join('\t')).join('\n')}\n`;
const out = new URL('../server/usda-foods.tsv.gz', import.meta.url);
writeFileSync(out, gzipSync(tsv, { level: 9 }));
console.log(`${rows.length} foods, ${Math.round(gzipSync(tsv, { level: 9 }).length / 1024)} KB`);

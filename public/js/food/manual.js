// "Add manually": type the numbers, or search Mel's own foods and the USDA list and pick a size. No AI, unless
// nothing fits and Mel asks for an estimate.
import { api, esc, $, $$, openSheet, closeSheet } from '../core.js';
import {
  ICON, kcal, grams, macroLine, defaultMeal, toItem, mealChipsHtml, wireMealChips, readMeal, busyButton,
  foodFieldsHtml, wireFoodForm, healthBadge,
} from './common.js';
import { isCorrection, scaleNutrients } from './amount.js';

const FIRST = 8; // results shown before "Show more"

/** The list's wording in plainer words: "NFS" is its "any kind", and three ways of dry cooking are one here. */
const readable = (name) => name
  .replace(/\bbaked, broiled, or roasted\b|\bbaked or broiled\b/i, 'roasted')
  .replace(/,\s*from raw(?=,|$)/i, '')
  .replace(/,\s*cooked, dry heat(?=,|$)/i, ', cooked')
  .replace(/, NFS\b/g, ' (any kind)')
  .replace(/\bNS as to\b/g, 'any');

/** A short name for the log: without the parts that only matter to the list. */
function logName(name) {
  const short = readable(name
    .replace(/\s*\([^)]*\b(includes|formerly)\b[^)]*\)/gi, '')
    .replace(/^(Fish|Nuts|Seeds|Beverages|Cereals|Spices|Snacks|Sweets|Candies),\s*/i, '')
    .replace(/,\s*(NFS|NS as to [^,]*|broilers? or fryers|all commercial varieties|with(out)? added vitamin[^,]*|fluid)(?=,|$)/gi, ''))
    .trim().slice(0, 80);
  return short.charAt(0).toUpperCase() + short.slice(1);
}

/** The sizes a listed food can be logged in: a weight Mel typed with the search, the ones USDA names, plain 100 g. */
function sizesOf(food, typed) {
  const g = Number(/(\d+(?:[.,]\d+)?)\s*(?:g|gr|grams?)\b/i.exec(typed)?.[1].replace(',', '.'));
  const asked = g > 0 && g <= 3000 && g !== 100 ? [{ chip: `${g} g`, quantity: `${g} g`, g }] : [];
  const named = food.portions.map((p) => ({ chip: `${p.label} · ${Math.round(p.grams)} g`, quantity: `${p.label} (${Math.round(p.grams)} g)`, g: p.grams }));
  const hundred = { chip: '100 g', quantity: '100 g', g: 100 };
  return g === 100 ? [hundred, ...named] : [...asked, ...named, hundred];
}

/** A listed food in one size, shaped like any other food. */
function atSize(food, size) {
  return {
    name: logName(food.name), quantity: size.quantity, ...scaleNutrients(food.per100, size.g / 100),
    health_score: food.health_score, health_note: food.health_note,
  };
}

/** ctx: { save(items, meal, source), done(sheet, message), usuals(), estimate(words) } */
export function openManualSheet(ctx) {
  let saving = false;
  let form = null;
  let picked = null; // { item: the food as picked, mine: from Mel's own foods, food: the listed food, sizes, size }
  let found = { mine: [], foods: [], partial: false };
  let searched = ''; // the words `found` belongs to
  let showAll = false;
  let timer;
  let asked = 0;

  const sheet = openSheet(`
    <div class="food-sheet-head">
      <h2 class="food-sheet-title grow">Add manually</h2>
      <button class="btn btn-ghost food-recent-more" type="button" data-usuals>Your usuals${ICON.next}</button>
    </div>
    <input class="input" data-search type="search" maxlength="80" placeholder="Search foods, e.g. chicken breast" aria-label="Search foods" autocomplete="off" enterkeyhint="search">
    <div class="food-results" data-results hidden></div>
    <div class="food-manual-entry" data-entry>
      <div class="chips food-sizes" data-sizes hidden></div>
      <div data-form></div>
      <div class="food-sheet-group"><span class="subtitle">Meal</span>${mealChipsHtml(defaultMeal())}</div>
      <button class="btn btn-primary btn-block" type="button" data-save>Log it</button>
      <p class="small muted food-manual-note" data-note></p>
    </div>`);
  wireMealChips(sheet);
  const search = $('[data-search]', sheet);
  const results = $('[data-results]', sheet);
  const entry = $('[data-entry]', sheet);
  const sizesEl = $('[data-sizes]', sheet);
  $('[data-usuals]', sheet).onclick = () => ctx.usuals();

  function showForm(item) {
    const box = document.createElement('div'); // a new box each time, so old listeners go with the old one
    box.className = 'food-manual-form';
    box.innerHTML = foodFieldsHtml(item);
    $('[data-form]', sheet).replaceChildren(box);
    form = wireFoodForm(box, item);
    const sizes = picked?.sizes || [];
    sizesEl.hidden = sizes.length < 2;
    sizesEl.innerHTML = sizes.map((s, i) => `<button class="chip${i === picked.size ? ' active' : ''}" type="button" data-size="${i}" aria-pressed="${i === picked.size}">${esc(s.chip)}</button>`).join('');
    const about = !picked ? 'Your numbers are remembered, so the AI uses them next time.'
      : picked.mine ? 'One of your own foods.'
        : `USDA: ${readable(picked.food.name)}. Saved to your usuals when you log it.`;
    $('[data-note]', sheet).innerHTML = `${picked ? healthBadge(picked.item.health_score, 0, { name: item.name, note: picked.item.health_note }) : ''}<span>${esc(about)}</span>`;
  }

  function showResults(on) {
    results.hidden = !on;
    entry.hidden = on;
  }

  function row(kind, i, name, detail, food) {
    return `
      <button class="food-result" type="button" data-pick="${kind}" data-i="${i}">
        <span class="food-result-name">${healthBadge(food.health_score, 0, { name, note: food.health_note })} ${esc(name)}${kind === 'mine' ? ' <span class="food-tag is-usual">yours</span>' : ''}</span>
        <span class="small muted food-result-meta"><span>${esc(detail)}</span>${macroLine(food)}</span>
      </button>`;
  }

  function drawResults() {
    const { mine, foods, partial } = found;
    const shown = showAll ? foods : foods.slice(0, FIRST);
    const none = !mine.length && !foods.length;
    results.innerHTML = `
      ${none ? `<p class="small muted">Nothing found for "${esc(searched)}".</p>` : ''}
      ${partial && !none && !mine.length ? '<p class="small muted">No exact match. Closest foods:</p>' : ''}
      ${mine.map((f, i) => row('mine', i, f.name, `${f.quantity ? `${f.quantity} · ` : ''}${kcal(f.calories)} kcal`, f)).join('')}
      ${shown.map((f, i) => row('list', i, readable(f.name), `${kcal(f.per100.calories)} kcal per 100 g`, { ...f.per100, health_score: f.health_score, health_note: f.health_note })).join('')}
      ${foods.length > shown.length ? '<button class="btn btn-ghost btn-block" type="button" data-more>Show more</button>' : ''}
      <button class="btn btn-ghost btn-block" type="button" data-estimate>Not here? Estimate it with AI</button>`;
  }

  async function lookUp() {
    const q = search.value.trim();
    if (q.length < 2) { asked++; showResults(false); return; }
    if (q === searched) { showResults(true); return; }
    const n = ++asked;
    let res;
    try {
      res = await api('GET', `/api/food/search?q=${encodeURIComponent(q)}`);
    } catch (err) {
      if (n === asked) { results.innerHTML = `<p class="small muted">${esc(err.message)}</p>`; showResults(true); }
      return;
    }
    if (n !== asked || !sheet.isConnected) return; // Mel has typed more since
    found = res;
    searched = q;
    showAll = false;
    drawResults();
    showResults(true);
  }

  search.addEventListener('input', () => {
    clearTimeout(timer);
    timer = setTimeout(lookUp, 180);
  });
  search.addEventListener('focus', () => { if (search.value.trim().length >= 2) lookUp(); });
  search.addEventListener('keydown', (e) => {
    if (e.key === 'Enter') { e.preventDefault(); clearTimeout(timer); lookUp(); search.blur(); }
  });

  results.addEventListener('click', (e) => {
    if (e.target.closest('[data-more]')) { showAll = true; drawResults(); return; }
    if (e.target.closest('[data-estimate]')) {
      const words = search.value.trim();
      closeSheet();
      ctx.estimate(words);
      return;
    }
    const hit = e.target.closest('[data-pick]');
    if (!hit) return;
    const i = Number(hit.dataset.i);
    if (hit.dataset.pick === 'mine') {
      picked = { item: toItem(found.mine[i]), mine: true, sizes: [] };
    } else {
      const food = found.foods[i];
      const sizes = sizesOf(food, searched);
      picked = { item: atSize(food, sizes[0]), mine: false, food, sizes, size: 0 };
    }
    search.blur();
    showForm(picked.item);
    showResults(false);
    sheet.scrollTop = 0;
  });

  sizesEl.addEventListener('click', (e) => {
    const chip = e.target.closest('[data-size]');
    if (!chip) return;
    // Another size starts from the list's numbers again, under whatever name Mel has given it.
    const name = $('[data-f="name"]', sheet).value.trim();
    const renamed = name && name !== picked.item.name ? name : null;
    picked.size = Number(chip.dataset.size);
    picked.item = atSize(picked.food, picked.sizes[picked.size]);
    showForm(renamed ? { ...picked.item, name: renamed } : picked.item);
  });

  const saveBtn = $('[data-save]', sheet);
  saveBtn.onclick = async () => {
    if (saving) return;
    const fields = form.read();
    if (!fields) return;
    saving = true;
    busyButton(saveBtn, 'Saving...');
    const item = toItem({ ...fields, health_score: picked?.item.health_score, health_note: picked?.item.health_note });
    let source = 'manual';
    if (picked) {
      // Only more or less of the food that was picked is not a fix of its numbers.
      item.corrected = isCorrection(toItem(picked.item), item);
      if (!picked.mine) source = 'database';
      else if (!item.corrected) source = 'relog';
    }
    const res = await ctx.save([item], readMeal(sheet), source);
    saving = false;
    if (!res) { saveBtn.disabled = false; saveBtn.textContent = 'Log it'; return; }
    ctx.done(sheet, `Logged ${item.name} · ${kcal(item.calories)} kcal · ${grams(item.protein)} g protein`);
  };

  showForm({});
}

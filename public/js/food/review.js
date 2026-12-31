// Review sheet for an AI estimate: change how much of each food there was right on its line (the nutrition
// follows), tap a food to fix anything else before logging (fixes are remembered by the server),
// "your usual" tags on foods that came from Mel's memory, and up to 2 clarifying questions with tappable
// answers. An answer re-runs the analysis once, only when tapped; ignoring the questions and logging is fine.
// "Add a food" is for what the AI missed: typed or spoken, estimated on its own (one AI call), logged with the rest.
import { esc, $, toast, openSheet, closeSheet } from '../core.js';
import {
  ICON, kcal, healthBadge, macroLine, toItem, defaultMeal, mealChipsHtml, wireMealChips, readMeal,
  busyButton, foodFieldsHtml, wireFoodForm, typedNumber,
} from './common.js';
import { wireMic, abortDictation } from '../dictate.js';
import {
  parseAmount, formatAmount, fmtGrams, stepAmount, withGrams, scaleNutrients, isCorrection,
} from './amount.js';
import { checkNumbers } from './check.js';

/**
 * A food in the sheet. orig: as estimated, to tell a fix from a bigger or smaller helping. amt: the amount, read.
 * The numbers shown are base x k, so tapping - and + back and forth never drifts.
 */
function reviewItem(it, orig = null, origUsual = false) {
  const item = { ...toItem(it) };
  item.amt = parseAmount(item.quantity);
  item.base = { ...item };
  item.k = 1;
  item.orig = orig || { ...toItem(it) };
  item.reference = it.reference || null; // the USDA food its numbers come from
  item.origUsual = orig ? origUsual : it.usual === true;
  return mark(item);
}
function mark(item) {
  item.corrected = isCorrection(item.orig, item);
  item.usual = item.origUsual && !item.corrected;
  item.warning = checkNumbers(item);
  return item;
}
function setAmount(item, amt, factor) {
  item.amt = amt;
  item.k *= factor;
  item.quantity = formatAmount(amt);
  Object.assign(item, scaleNutrients(item.base, item.k));
  mark(item);
}
const fromAi = (it) => reviewItem(it);

/**
 * res: { items, questions } from POST /api/food/analyze, or what keep() was given earlier. draft: { text, image }.
 * ctx: { analyse(body) -> res | undefined, save(items, meal, image) -> res | undefined, saved(sheet, draft, items),
 *        keep(res | null): the sheet's contents so far, so closing it loses nothing; null = logged or cancelled }
 */
export function openReviewSheet(res, draft, ctx) {
  // A kept sheet brings each food back with its first estimate, so fixes still count as fixes.
  let items = (res.items || []).map((it) => (it.orig ? Object.assign(reviewItem(it, it.orig, it.origUsual), { added: it.added }) : fromAi(it)));
  let done = false; // logged or cancelled
  let questions = Array.isArray(res.questions) ? res.questions : [];
  const answers = new Map(); // question index -> chosen option
  let answered = res.answered || []; // [{ question, answer }] already applied
  let saving = false;
  let rerunning = false;
  let adding = false; // a food typed under "Add a food" is being estimated
  let editing = -1;
  let editForm = null;

  const srcText = draft.text ? `"${draft.text}"` : 'From your photo';
  const sheet = openSheet(`
    <div class="food-sheet-head">
      ${draft.image ? `<img class="food-review-thumb" src="${esc(draft.image)}" alt="Your meal photo">` : ''}
      <div class="grow">
        <h2 class="food-sheet-title">Review and log</h2>
        <p class="small muted food-review-src" data-src>${esc(srcText)}</p>
      </div>
    </div>
    <div data-qs></div>
    <div class="food-review-list" data-list></div>
    <div data-add></div>
    <div class="food-review-total" data-total></div>
    <div class="food-sheet-group"><span class="subtitle">Meal</span>${mealChipsHtml(defaultMeal())}</div>
    <div class="row">
      <button class="btn btn-ghost" type="button" data-cancel>Cancel</button>
      <button class="btn btn-primary grow" type="button" data-save>Log</button>
    </div>`, { onClose: () => { abortDictation(); keep(); }, sticky: true });
  wireMealChips(sheet);
  const saveBtn = $('[data-save]', sheet);
  const qsEl = $('[data-qs]', sheet);
  const listEl = $('[data-list]', sheet);
  const addEl = $('[data-add]', sheet);

  /** Hand what the sheet holds to the caller, fixes and all. */
  function keep() {
    if (done) return;
    ctx.keep(items.length ? {
      items: items.map((it) => ({ ...toItem(it), reference: it.reference, orig: it.orig, origUsual: it.origUsual, added: it.added })),
      questions, answered,
    } : null);
  }

  /* ----- questions ----- */
  function drawQs() {
    if (rerunning) {
      qsEl.innerHTML = '<div class="food-qs is-busy" role="status"><span class="spinner"></span><span>Re-estimating with your answer...</span></div>';
      return;
    }
    if (!questions.length) {
      qsEl.innerHTML = answered.length
        ? `<p class="food-qs-done small muted">${ICON.check}<span>${esc(answered.map((a) => a.answer).join(' · '))}</span></p>`
        : '';
      return;
    }
    const partial = questions.length > 1 && answers.size > 0 && answers.size < questions.length;
    qsEl.innerHTML = `
      <div class="food-qs">
        ${questions.map((q, qi) => `
          <div class="food-q">
            <span class="food-q-text">${esc(q.question)}</span>
            <div class="food-q-opts">
              ${q.options.map((o, oi) => `<button class="chip${answers.get(qi) === o ? ' active' : ''}" type="button" data-q="${qi}" data-o="${oi}">${esc(o)}</button>`).join('')}
            </div>
          </div>`).join('')}
        ${partial ? '<button class="btn food-q-go" type="button" data-q-go>Update with this answer</button>' : ''}
      </div>`;
  }

  async function rerun() {
    if (rerunning || adding || saving) return;
    const list = [...answers].map(([qi, answer]) => ({ question: questions[qi].question, answer }));
    if (!list.length) return;
    rerunning = true;
    drawQs();
    draw();
    const body = { answers: list };
    if (draft.text) body.text = draft.text;
    if (draft.image) body.image = draft.image;
    const next = await ctx.analyse(body);
    rerunning = false;
    if (!sheet.isConnected) return;
    if (next && Array.isArray(next.items) && next.items.length) {
      // The answer is about the first analysis: foods Mel added stay.
      items = [...next.items.map(fromAi), ...items.filter((it) => it.added)];
      questions = [];
      answers.clear();
      answered = list;
      editing = -1;
    } else if (next) {
      toast('That answer gave no foods back. Kept the first estimate.', { error: true });
    }
    drawQs();
    draw();
  }

  /* ----- add a food the AI missed ----- */
  const addInput = () => $('[data-add-text]', addEl);
  function drawAdd(open) {
    abortDictation();
    if (!open) {
      addEl.innerHTML = `<button class="btn btn-ghost btn-block food-add-btn" type="button" data-add-open>${ICON.plus}<span>Add a food</span></button>`;
      return;
    }
    addEl.innerHTML = `
      <form class="food-ask food-add" autocomplete="off">
        <input class="food-ask-input" data-add-text type="text" enterkeyhint="done" autocapitalize="sentences" maxlength="500"
          placeholder="e.g. 50 g gravy" aria-label="What is missing?">
        <button class="btn btn-ghost btn-icon food-ask-mic" data-add-mic type="button" aria-label="Dictate" aria-pressed="false">${ICON.mic}</button>
        <button class="btn btn-primary btn-icon food-ask-send" data-add-go type="submit" aria-label="Add this food">${ICON.plus}</button>
      </form>`;
    const input = addInput();
    wireMic($('[data-add-mic]', addEl), input, {
      maxLength: 500,
      onState: (on) => { input.placeholder = on ? 'Listening...' : 'e.g. 50 g gravy'; },
    });
    $('form', addEl).onsubmit = (e) => { e.preventDefault(); addFood(); };
    input.focus();
  }

  /** Estimate the typed food by itself and put it under the others. */
  async function addFood() {
    if (adding || rerunning || saving) return;
    abortDictation(); // what was heard so far is already in the box
    const input = addInput();
    const text = input.value.trim();
    if (!text) { input.focus(); return; }
    adding = true;
    const go = $('[data-add-go]', addEl);
    go.innerHTML = '<span class="spinner"></span>';
    for (const el of addEl.querySelectorAll('input, button')) el.disabled = true;
    drawTotal();
    const next = await ctx.analyse({ text });
    adding = false;
    if (!sheet.isConnected) return;
    const found = next?.items || [];
    if (found.length) {
      const wasEmpty = !items.length;
      for (const raw of found) {
        items.push(Object.assign(fromAi(raw), { added: true }));
        // Added to the end instead of redrawn: an open edit form above keeps what was typed.
        if (!wasEmpty) {
          listEl.insertAdjacentHTML('beforeend', itemHtml(items.at(-1), items.length - 1));
          paintItem(items.length - 1);
        }
      }
      if (wasEmpty) draw();
      drawAdd(false);
    } else {
      go.innerHTML = ICON.plus;
      for (const el of addEl.querySelectorAll('input, button')) el.disabled = false;
      if (next) toast('No food found in that. Try describing it differently.', { error: true });
    }
    drawTotal();
  }

  /* ----- items ----- */
  function itemHtml(it, i) {
    if (i === editing) {
      return `
        <div class="food-review-item is-editing">
          <div class="grow food-review-edit" data-edit-form>
            ${foodFieldsHtml(it)}
            <div class="row">
              <button class="btn btn-ghost" type="button" data-edit-cancel>Cancel</button>
              <button class="btn grow" type="button" data-edit-done>Done</button>
            </div>
          </div>
        </div>`;
    }
    const { amt } = it;
    const box = amt.g == null ? '' : `
          <label class="food-amt-weight"><input class="input num" data-grams="${i}" type="text" inputmode="decimal" autocomplete="off"
            value="${fmtGrams(amt.pure ? amt.n : amt.g)}" aria-label="${esc(`Weight of ${it.name}`)}"><span class="small muted">${amt.pure ? esc(amt.unit) : amt.ml ? 'ml' : 'g'}</span></label>`;
    return `
      <div class="food-review-item" data-item="${i}">
        <button class="food-review-main grow" type="button" data-edit="${i}" aria-label="${esc(`Fix ${it.name}`)}">
          <span class="food-review-line">
            <strong class="food-entry-name">${esc(it.name)}</strong><span class="food-tag" data-tag></span>
            <span class="num food-review-kcal"><strong data-kcal></strong> <span class="small muted">kcal</span></span>
          </span>
          <span class="food-entry-meta small" data-macros></span>
          <span class="food-check small" data-check hidden></span>
          <span class="food-ref small muted" data-ref hidden></span>
          ${it.health_score !== null || it.health_note ? `
            <span class="food-review-note small">${healthBadge(it.health_score, 0, { name: it.name, note: it.health_note })}<span class="muted">${esc(it.health_note || '')}</span></span>` : ''}
        </button>
        <button class="btn btn-ghost btn-icon food-review-rm" type="button" data-remove="${i}" aria-label="Remove ${esc(it.name)}">${ICON.close}</button>
        <div class="food-amt" role="group" aria-label="${esc(`Amount of ${it.name}`)}">
          <button class="btn btn-icon" type="button" data-step="-1" data-i="${i}" aria-label="Less ${esc(it.name)}">${ICON.minus}</button>
          ${amt.pure ? box : '<span class="food-amt-n num" data-count aria-live="polite"></span>'}
          <button class="btn btn-icon" type="button" data-step="1" data-i="${i}" aria-label="More ${esc(it.name)}">${ICON.plus}</button>
          ${amt.pure ? (amt.tail ? `<span class="small muted">${esc(amt.tail)}</span>` : '') : box}
        </div>
      </div>`;
  }

  /** The parts of a line that change with its amount. Never redraws the input being typed in. */
  function paintItem(i) {
    const it = items[i];
    const row = $(`[data-item="${i}"]`, listEl);
    if (!row) return;
    $('[data-kcal]', row).textContent = kcal(it.calories);
    $('[data-macros]', row).innerHTML = macroLine(it);
    const check = $('[data-check]', row);
    check.hidden = !it.warning;
    check.textContent = it.warning ? `Check this: ${it.warning}` : '';
    // Once Mel changes the food, the numbers are no longer the database's.
    const ref = $('[data-ref]', row);
    ref.hidden = !it.reference || it.corrected;
    ref.textContent = it.reference ? `USDA: ${it.reference}` : '';
    const tag = $('[data-tag]', row);
    tag.hidden = !it.corrected && !it.usual;
    tag.className = `food-tag ${it.corrected ? 'is-edited' : 'is-usual'}`;
    tag.textContent = it.corrected ? 'edited' : 'your usual';
    const n = $('[data-count]', row);
    if (n) n.textContent = formatAmount(it.amt, { short: true });
    const g = $('[data-grams]', row);
    if (g && g !== document.activeElement) g.value = fmtGrams(it.amt.pure ? it.amt.n : it.amt.g);
  }

  function draw() {
    listEl.innerHTML = items.length
      ? items.map(itemHtml).join('')
      : '<p class="empty small">Everything removed. Add a food, or cancel.</p>';
    items.forEach((_, i) => paintItem(i));
    const form = $('[data-edit-form]', listEl);
    editForm = form ? wireFoodForm(form, items[editing]) : null;
    drawTotal();
  }

  function drawTotal() {
    const sum = (k) => items.reduce((s, it) => s + (Number(it[k]) || 0), 0);
    const anyFixed = items.some((it) => it.corrected);
    $('[data-total]', sheet).innerHTML = items.length
      ? `<span class="small muted">${anyFixed ? 'Fixes will be remembered' : editing < 0 ? 'Tap a food to fix it' : 'Total'}</span>
         <span class="food-entry-meta small">${macroLine({ protein: sum('protein'), carbs: sum('carbs'), fat: sum('fat') })}</span>`
      : '';
    saveBtn.disabled = !items.length || saving || rerunning || adding;
    if (!saving) saveBtn.textContent = items.length ? `Log ${kcal(sum('calories'))} kcal` : 'Log';
    keep(); // on every change: the phone may close the app without telling us
  }

  /** Apply the open edit form. Returns false (after a toast) when a field is invalid. */
  function applyEdit() {
    if (editing < 0) return true;
    const f = editForm?.read();
    if (!f) return false;
    const it = items[editing];
    items[editing] = Object.assign(reviewItem({ ...it, ...f }, it.orig, it.origUsual), { added: it.added });
    editing = -1;
    return true;
  }

  sheet.addEventListener('click', (e) => {
    if (saving) return;
    if (e.target.closest('[data-add-open]')) { drawAdd(true); return; }
    const opt = e.target.closest('[data-q]');
    if (opt && !rerunning && !adding) {
      const qi = Number(opt.dataset.q);
      const q = questions[qi];
      if (!q) return;
      answers.set(qi, q.options[Number(opt.dataset.o)]);
      if (answers.size === questions.length) rerun();
      else drawQs();
      return;
    }
    if (e.target.closest('[data-q-go]')) { rerun(); return; }
    const step = e.target.closest('[data-step]');
    if (step && !rerunning) {
      const i = Number(step.dataset.i);
      const next = stepAmount(items[i].amt, Number(step.dataset.step));
      setAmount(items[i], next, next.n / items[i].amt.n);
      paintItem(i);
      drawTotal();
      return;
    }
    const rm = e.target.closest('[data-remove]');
    if (rm) {
      const i = Number(rm.dataset.remove);
      if (editing >= 0 && !applyEdit()) return;
      items.splice(i, 1);
      draw();
      return;
    }
    const ed = e.target.closest('[data-edit]');
    if (ed && !rerunning) {
      if (editing >= 0 && !applyEdit()) return;
      editing = Number(ed.dataset.edit);
      draw();
      return;
    }
    if (e.target.closest('[data-edit-done]')) { if (applyEdit()) draw(); return; }
    if (e.target.closest('[data-edit-cancel]')) { editing = -1; draw(); }
  });
  listEl.addEventListener('input', (e) => {
    const box = e.target.closest('[data-grams]');
    if (!box || rerunning || saving) return;
    const i = Number(box.dataset.grams);
    const { amt } = items[i];
    const typed = typedNumber(box.value);
    if (!typed) return; // empty while typing: keep the last good weight
    const g = amt.pure ? (typed * amt.g) / amt.n : typed;
    setAmount(items[i], withGrams(amt, g), g / amt.g);
    paintItem(i);
    drawTotal();
  });
  listEl.addEventListener('focusin', (e) => { if (e.target.matches('[data-grams]')) e.target.select(); });
  listEl.addEventListener('focusout', (e) => {
    const box = e.target.closest('[data-grams]');
    if (box) setTimeout(() => { if (sheet.isConnected) paintItem(Number(box.dataset.grams)); });
  });
  // Enter in the edit form = Done.
  listEl.addEventListener('keydown', (e) => {
    if (e.key === 'Enter' && e.target.closest('[data-edit-form]')) { e.preventDefault(); if (applyEdit()) draw(); }
  });

  $('[data-cancel]', sheet).onclick = () => {
    done = true;
    ctx.keep(null);
    closeSheet();
  };
  saveBtn.onclick = async () => {
    if (saving || rerunning || adding || !items.length) return;
    if (!applyEdit()) return;
    // Typed but not added yet: add it now rather than lose it, and let Mel see the numbers before logging.
    if (addInput()?.value.trim()) { draw(); addFood(); return; }
    saving = true;
    busyButton(saveBtn, 'Saving...');
    const payload = items.map((it) => (it.corrected ? { ...toItem(it), corrected: true } : toItem(it)));
    const out = await ctx.save(payload, readMeal(sheet), draft.image || null);
    saving = false;
    if (!out) { draw(); return; }
    done = true;
    ctx.keep(null);
    ctx.saved(sheet, draft, items);
  };

  drawQs();
  draw();
  drawAdd(false);
}

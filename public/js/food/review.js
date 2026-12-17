// Review sheet for an AI estimate: fix any food before logging (fixes are remembered by the server),
// "your usual" tags on foods that came from Mel's memory, and up to 2 clarifying questions with tappable
// answers. An answer re-runs the analysis once, only when tapped; ignoring the questions and logging is fine.
import { esc, $, toast, openSheet, closeSheet } from '../core.js';
import {
  ICON, kcal, healthBadge, macroLine, toItem, parseQty, defaultMeal, mealChipsHtml, wireMealChips, readMeal,
  busyButton, foodFieldsHtml, readFoodFields,
} from './common.js';

const fromAi = (it) => ({ ...toItem(it), usual: it.usual === true, corrected: false });

/**
 * res: { items, questions } from POST /api/food/analyze. draft: { text, image } that was analysed.
 * ctx: { reanalyse(body) -> res | undefined, save(items, meal, image) -> res | undefined, saved(sheet, draft, items) }
 */
export function openReviewSheet(res, draft, ctx) {
  let items = (res.items || []).map(fromAi);
  let questions = Array.isArray(res.questions) ? res.questions : [];
  const answers = new Map(); // question index -> chosen option
  let answered = []; // [{ question, answer }] already applied
  let saving = false;
  let rerunning = false;
  let editing = -1;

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
    <div class="food-review-total" data-total></div>
    <div class="food-sheet-group"><span class="subtitle">Meal</span>${mealChipsHtml(defaultMeal())}</div>
    <div class="row">
      <button class="btn btn-ghost" type="button" data-cancel>Cancel</button>
      <button class="btn btn-primary grow" type="button" data-save>Log</button>
    </div>`);
  wireMealChips(sheet);
  const saveBtn = $('[data-save]', sheet);
  const qsEl = $('[data-qs]', sheet);
  const listEl = $('[data-list]', sheet);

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
    if (rerunning || saving) return;
    const list = [...answers].map(([qi, answer]) => ({ question: questions[qi].question, answer }));
    if (!list.length) return;
    rerunning = true;
    drawQs();
    draw();
    const body = { answers: list };
    if (draft.text) body.text = draft.text;
    if (draft.image) body.image = draft.image;
    const next = await ctx.reanalyse(body);
    rerunning = false;
    if (!sheet.isConnected) return;
    if (next && Array.isArray(next.items) && next.items.length) {
      items = next.items.map(fromAi);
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
    const tag = it.corrected ? '<span class="food-tag is-edited">edited</span>'
      : it.usual ? '<span class="food-tag is-usual">your usual</span>' : '';
    return `
      <div class="food-review-item">
        <button class="food-review-main grow" type="button" data-edit="${i}" aria-label="${esc(`Fix ${it.name}`)}">
          <span class="food-review-line">
            <strong class="food-entry-name">${esc(it.name)}</strong>${tag}
            <span class="num food-review-kcal"><strong>${kcal(it.calories)}</strong> <span class="small muted">kcal</span></span>
          </span>
          <span class="food-entry-meta small">
            ${it.quantity ? `<span class="food-entry-qty muted">${esc(it.quantity)}</span>` : ''}
            ${macroLine(it)}
          </span>
          ${it.health_score !== null || it.health_note ? `
            <span class="food-review-note small">${healthBadge(it.health_score)}<span class="muted">${esc(it.health_note || '')}</span></span>` : ''}
        </button>
        <button class="btn btn-ghost btn-icon" type="button" data-remove="${i}" aria-label="Remove ${esc(it.name)}">${ICON.close}</button>
      </div>`;
  }

  function draw() {
    listEl.innerHTML = items.length
      ? items.map(itemHtml).join('')
      : '<p class="empty small">Everything removed. Cancel and try again.</p>';
    const sum = (k) => items.reduce((s, it) => s + (Number(it[k]) || 0), 0);
    const anyFixed = items.some((it) => it.corrected);
    $('[data-total]', sheet).innerHTML = items.length
      ? `<span class="small muted">${anyFixed ? 'Fixes will be remembered' : editing < 0 ? 'Tap a food to fix it' : 'Total'}</span>
         <span class="food-entry-meta small">${macroLine({ protein: sum('protein'), carbs: sum('carbs'), fat: sum('fat') })}</span>`
      : '';
    saveBtn.disabled = !items.length || saving || rerunning;
    if (!saving) saveBtn.textContent = items.length ? `Log ${kcal(sum('calories'))} kcal` : 'Log';
  }

  /** Apply the open edit form. Returns false (after a toast) when a field is invalid. */
  function applyEdit() {
    if (editing < 0) return true;
    const form = $('[data-edit-form]', listEl);
    const f = form && readFoodFields(form);
    if (!f) return false;
    const it = items[editing];
    const numsSame = ['calories', 'protein', 'carbs', 'fat'].every((k) => Number(it[k]) === f[k]);
    let next = { ...it, ...f };
    // Only the amount changed ("2 eggs" -> "3 eggs"): scale every number with it.
    if (numsSame && f.quantity !== it.quantity) {
      const a = parseQty(it.quantity);
      const b = parseQty(f.quantity);
      if (a && b && a.rest === b.rest) {
        const k = b.n / a.n;
        next = { ...next, calories: Math.round(it.calories * k) };
        for (const key of ['protein', 'carbs', 'fat', 'fiber', 'sugar']) {
          if (it[key] != null) next[key] = Math.round(it[key] * k * 10) / 10;
        }
      }
    }
    const changed = f.name !== it.name || f.quantity !== it.quantity || !numsSame;
    if (changed) items[editing] = { ...next, corrected: true, usual: false };
    editing = -1;
    return true;
  }

  sheet.addEventListener('click', (e) => {
    if (saving) return;
    const opt = e.target.closest('[data-q]');
    if (opt && !rerunning) {
      const qi = Number(opt.dataset.q);
      const q = questions[qi];
      if (!q) return;
      answers.set(qi, q.options[Number(opt.dataset.o)]);
      if (answers.size === questions.length) rerun();
      else drawQs();
      return;
    }
    if (e.target.closest('[data-q-go]')) { rerun(); return; }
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
  // Enter in the edit form = Done.
  listEl.addEventListener('keydown', (e) => {
    if (e.key === 'Enter' && e.target.closest('[data-edit-form]')) { e.preventDefault(); if (applyEdit()) draw(); }
  });

  $('[data-cancel]', sheet).onclick = closeSheet;
  saveBtn.onclick = async () => {
    if (saving || rerunning || !items.length) return;
    if (!applyEdit()) return;
    saving = true;
    busyButton(saveBtn, 'Saving...');
    const payload = items.map((it) => (it.corrected ? { ...toItem(it), corrected: true } : toItem(it)));
    const out = await ctx.save(payload, readMeal(sheet), draft.image || null);
    saving = false;
    if (!out) { draw(); return; }
    ctx.saved(sheet, draft, items);
  };

  drawQs();
  draw();
}

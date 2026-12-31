// Workout screen (#workout/ID): exercise cards with logged sets, planned "ghost" sets, PR badges,
// warm-ups, supersets, rest timer, workout clock, time editing, routines and the finish summary.
import {
  api, esc, $, $$, toast, attempt, openSheet, closeSheet, confirmSheet,
  todayStr, toDateStr, fmtDate, fmtNum, getSettings, navigate, fun, gymUnit, gymW, gymKg,
} from '../core.js';
import {
  ICON, REST_CHOICES, num, plural, setVolume, fmtVol, setText, prText, prBadge, backHeader,
  fmtDur, workoutWhen, liveClock, parseTs, localInputValue, pickExercise, invalidateExercises,
} from './common.js';
import { startRest, stopRest } from './rest.js';
import { openVoiceLog } from './voice.js';
import { openPlateSheet } from './plate-sheet.js';
import { isBarLift } from './plates.js';
import { tidySupersets, moveInList, setGroup, supersetLabels, afterSet, blockAt } from './superset.js';
import { MIC_ICON } from '../dictate.js';

export async function renderWorkout(view, params) {
  const id = Number(params[0]);
  if (!id) { navigate('#gym'); return; }
  view.innerHTML = '<div class="row"><div class="spinner muted"></div></div>';
  const [settings, data] = await Promise.all([getSettings(), api('GET', `/api/workouts/${id}`)]);
  const st = {
    id, view, settings,
    workout: data.workout,
    exercises: data.exercises || [], // [{exercise_id, position, plan, superset, name, muscle, kind, note, rest_seconds}]
    sets: data.sets || [],
    last: new Map(), // exercise_id -> {workout, sets} from the previous time
    hints: new Map(), // exercise_id -> progression hint {type, text, fill} (server rules, no AI)
    override: new Map(), // exercise_id -> fill: a tapped hint replaces the planned working sets' values
  };
  build(st);
  await Promise.all([loadHints(st), ...st.exercises.map((we) => loadLast(st, we.exercise_id))]);
}

/* ---------- state helpers ---------- */

const isOpen = (st) => !st.workout.finished_at;
// Sets can be added while in progress, or on a finished workout put into edit mode (see reopenWorkout).
const canEdit = (st) => isOpen(st) || Boolean(st.editing);
const weOf = (st, exId) => st.exercises.find((x) => x.exercise_id === exId);
const setsOf = (st, exId) => st.sets.filter((s) => s.exercise_id === exId);
const cardOf = (st, exId) => $(`[data-ex="${exId}"]`, st.view);
const planShape = (s) => ({ weight: s.weight ?? null, reps: s.reps ?? null, minutes: s.minutes ?? null, distance: s.distance ?? null, warmup: Boolean(s.warmup) });

function applyPrs(st, map) {
  for (const s of st.sets) s.pr = map?.[s.id] || [];
  for (const we of st.exercises) renderSets(st, we.exercise_id);
  updateSummary(st);
}

function summaryText(st) {
  const working = st.sets.filter((s) => !s.warmup);
  const vol = st.sets.reduce((a, s) => a + setVolume(s), 0);
  const km = working.reduce((a, s) => a + (Number(s.distance) || 0), 0);
  const prs = working.filter((s) => s.pr?.length).length;
  const done = new Set(st.sets.map((s) => s.exercise_id)).size;
  const total = st.exercises.length;
  const exText = isOpen(st) && done < total ? `${done} of ${plural(total, 'exercise')}` : plural(done, 'exercise');
  const parts = [exText, plural(working.length, 'set')];
  if (vol) parts.push(`${fmtVol(vol)} ${gymUnit()}`);
  if (km) parts.push(`${fmtNum(km, 2)} km`);
  if (prs) parts.push(plural(prs, 'PR'));
  return parts.join(' · ');
}
function updateSummary(st) {
  const el = $('[data-summary]', st.view);
  if (el) el.textContent = summaryText(st);
}

/* ---------- shell ---------- */

function build(st) {
  const { view } = st;
  const w = st.workout;
  const open = isOpen(st);
  const edit = canEdit(st);
  view.innerHTML = `
    ${backHeader(
      `<input class="g-name" data-name value="${esc(w.name || '')}" placeholder="Workout name" maxlength="80" aria-label="Workout name">`,
      `${open ? '<button class="btn btn-primary g-finish" data-finish>Finish</button>' : st.editing ? '<button class="btn btn-primary g-finish" data-done-edit>Done</button>' : ''}
       <button class="btn btn-ghost btn-icon g-menu" data-menu aria-label="Workout options">${ICON.more}</button>`,
    )}
    <button class="g-when" data-when aria-label="Edit start time and duration">
      <span class="grow">${esc(workoutWhen(w))}${open ? ' · <span class="g-clock num" data-clock></span>' : ''}</span>
      <span class="g-pill ${open || edit ? '' : 'done'}">${open ? 'In progress' : edit ? 'Editing' : 'Finished'}</span>
    </button>
    <div class="muted small num g-summary" data-summary></div>
    <div class="stack g-cards" data-cards></div>
    ${edit ? `<div class="g-add-ex-row">
      <button class="btn g-add-ex" data-add-ex>${ICON.plus} Add exercise</button>
      <button class="btn g-add-ex g-voice-btn" data-voice>${MIC_ICON} Say sets</button>
    </div>` : ''}
    ${!edit && !st.sets.length ? '<div class="card empty">Nothing was logged in this workout.</div>' : ''}
    <textarea class="textarea g-notes" data-notes rows="2" placeholder="Notes (how it felt, what to change)">${esc(w.notes || '')}</textarea>
    ${edit ? '' : `<div class="row">
      <button class="btn grow" data-show-summary>Summary</button>
      <button class="btn grow" data-repeat>Repeat</button>
    </div>`}`;

  $('[data-back]', view).onclick = () => navigate('#gym');
  const clock = $('[data-clock]', view);
  if (clock) liveClock(clock, w.started_at);

  const cards = $('[data-cards]', view);
  // A finished workout only shows what was actually done (planned-but-skipped exercises come back on reopen).
  for (const we of st.exercises) if (edit || setsOf(st, we.exercise_id).length) cards.append(buildCard(st, we));
  paintSupersets(st);
  updateSummary(st);

  const nameEl = $('[data-name]', view);
  nameEl.onkeydown = (e) => { if (e.key === 'Enter') nameEl.blur(); };
  nameEl.onblur = async () => {
    const val = nameEl.value.trim();
    if (val === (st.workout.name || '')) return;
    const updated = await attempt(() => api('PATCH', `/api/workouts/${st.id}`, { name: val }));
    if (updated) { st.workout = updated; nameEl.value = updated.name; } else nameEl.value = st.workout.name || '';
  };
  const notesEl = $('[data-notes]', view);
  notesEl.onblur = async () => {
    if (notesEl.value === (st.workout.notes || '')) return;
    const updated = await attempt(() => api('PATCH', `/api/workouts/${st.id}`, { notes: notesEl.value }));
    if (updated) st.workout = updated;
  };

  $('[data-when]', view).onclick = () => openTimeSheet(st);
  $('[data-menu]', view).onclick = () => openMenu(st);
  const add = $('[data-add-ex]', view);
  if (add) add.onclick = () => addExercise(st);
  const voice = $('[data-voice]', view);
  if (voice) voice.onclick = () => voiceLog(st);
  const finish = $('[data-finish]', view);
  if (finish) finish.onclick = () => finishWorkout(st, finish);
  const doneEdit = $('[data-done-edit]', view);
  if (doneEdit) doneEdit.onclick = () => { document.activeElement?.blur?.(); st.editing = false; rebuild(st); };
  const sum = $('[data-show-summary]', view);
  if (sum) sum.onclick = () => openSummary(st, false);
  const rep = $('[data-repeat]', view);
  if (rep) rep.onclick = () => repeatWorkout(st, rep);
}

/* ---------- exercise cards ---------- */

function field(name, unit, mode, inc) {
  return `<div class="g-field">
    <button class="btn g-step" data-field="${name}" data-step="-1" data-inc="${inc}" aria-label="Less ${unit}">${ICON.minus}</button>
    <label class="g-inwrap"><input class="input g-input" data-in="${name}" inputmode="${mode}" autocomplete="off" placeholder="-" aria-label="${unit}"><span class="g-unit">${unit}</span></label>
    <button class="btn g-step" data-field="${name}" data-step="1" data-inc="${inc}" aria-label="More ${unit}">${ICON.plus}</button>
  </div>`;
}

function buildCard(st, we) {
  const exId = we.exercise_id;
  const cardio = we.kind === 'cardio';
  const open = canEdit(st);
  const card = document.createElement('section');
  card.className = `card g-card${open ? '' : ' done'}`;
  card.dataset.ex = exId;
  card.innerHTML = `
    <div class="g-ss-head small" data-ss-head hidden></div>
    <div class="g-card-head">
      <span class="g-ss-tag num" data-ss hidden></span>
      <a class="g-ex-name grow" href="#exercise/${exId}">${esc(we.name)}</a>
      ${we.muscle ? `<span class="g-muscle">${esc(we.muscle)}</span>` : ''}
      <button class="btn btn-ghost btn-icon g-card-menu" data-card-menu aria-label="Options for ${esc(we.name)}">${ICON.more}</button>
    </div>
    <div class="g-note small" data-note ${we.note ? '' : 'hidden'}>${esc(we.note || '')}</div>
    <div class="muted small g-last" data-last hidden></div>
    <button class="g-hint" data-hint hidden></button>
    <div class="g-sets" data-sets></div>
    ${open ? `
      <div class="g-add">
        <div class="g-fields">
          ${cardio ? field('minutes', 'min', 'decimal', 1) + field('distance', 'km', 'decimal', 0.5)
                   : field('weight', gymUnit(), 'decimal', gymUnit() === 'lb' ? 5 : 2.5) + field('reps', 'reps', 'numeric', 1)}
        </div>
        <div class="g-add-row">
          <button class="chip g-warm" data-warm aria-pressed="false" title="Mark as warm-up">Warm-up</button>
          ${!cardio && isBarLift(we.name) ? `<button class="btn btn-icon" data-plates aria-label="Which plates to load">${ICON.plates}</button>` : ''}
          <button class="btn btn-primary grow g-add-btn" data-addset>Add set</button>
        </div>
      </div>` : ''}`;

  $('[data-card-menu]', card).onclick = () => openCardMenu(st, exId);
  for (const btn of $$('[data-step]', card)) {
    btn.onclick = () => {
      const input = $(`[data-in="${btn.dataset.field}"]`, card);
      const cur = num(input.value);
      const next = Math.max(0, (Number.isNaN(cur) || cur === null ? 0 : cur) + Number(btn.dataset.step) * Number(btn.dataset.inc));
      input.value = fmtNum(next, 2);
      card._touched = true;
    };
  }
  for (const input of $$('[data-in]', card)) {
    input.oninput = () => { card._touched = true; };
    input.onkeydown = (e) => { if (e.key === 'Enter') { e.preventDefault(); $('[data-addset]', card).click(); } };
    input.onfocus = () => input.select?.();
  }
  const warm = $('[data-warm]', card);
  if (warm) warm.onclick = () => { setWarm(card, warm.getAttribute('aria-pressed') !== 'true'); card._touched = true; };
  const plates = $('[data-plates]', card);
  if (plates) plates.onclick = () => showPlates(st, exId);
  const addBtn = $('[data-addset]', card);
  if (addBtn) addBtn.onclick = () => addFromInputs(st, exId, card);

  $('[data-hint]', card).onclick = () => applyHint(st, exId);

  // Paint now with whatever "last time" data is already known; loadLast() repaints when it arrives.
  queueMicrotask(() => {
    renderSets(st, exId);
    paintLast(st, exId);
    paintHint(st, exId);
    prefill(st, exId, false);
  });
  return card;
}

/* ---------- supersets ---------- */

/** Label the cards of each superset (A1, A2) and tie them together visually. */
function paintSupersets(st) {
  const shown = tidySupersets(st.exercises.filter((x) => cardOf(st, x.exercise_id)));
  const labels = supersetLabels(shown);
  shown.forEach((x, i) => {
    const card = cardOf(st, x.exercise_id);
    const [a, b] = blockAt(shown, i);
    const on = x.superset != null;
    card.classList.toggle('g-ss', on);
    card.classList.toggle('g-ss-more', on && i < b - 1);
    const tag = $('[data-ss]', card);
    tag.hidden = !on;
    tag.textContent = labels[i] || '';
    const head = $('[data-ss-head]', card);
    head.hidden = !on || i !== a;
    head.textContent = on ? `Superset ${labels[a][0]} · ${isOpen(st) ? 'rest after each round' : plural(b - a, 'exercise')}` : '';
  });
}

/** Save a new order / grouping, then repaint. `list` is st.exercises rearranged. */
async function saveOrder(st, list) {
  const groups = new Map();
  for (const x of list) if (x.superset != null) groups.set(x.superset, [...(groups.get(x.superset) || []), x.exercise_id]);
  const res = await attempt(() => api('PUT', `/api/workouts/${st.id}/exercises`, {
    exercise_ids: list.map((x) => x.exercise_id), supersets: [...groups.values()],
  }));
  if (!res) return false;
  const saved = new Map(res.exercises.map((x) => [x.exercise_id, x]));
  st.exercises = list.map((x) => Object.assign(weOf(st, x.exercise_id), { superset: saved.get(x.exercise_id)?.superset ?? null }));
  const box = $('[data-cards]', st.view);
  for (const x of st.exercises) { const card = cardOf(st, x.exercise_id); if (card) box.append(card); }
  paintSupersets(st);
  return true;
}

function openSupersetSheet(st, exId) {
  const we = weOf(st, exId);
  const chosen = new Set(we.superset == null ? [] : st.exercises.filter((x) => x.superset === we.superset && x !== we).map((x) => x.exercise_id));
  const was = chosen.size > 0;
  const others = st.exercises.filter((x) => x !== we);
  const sheet = openSheet(`
    <h2 class="g-sheet-title">Superset with ${esc(we.name)}</h2>
    <p class="muted small">Pick what you do back to back with it. The rest timer waits until the round is done.</p>
    ${others.length ? `<div class="row wrap g-tight">
      ${others.map((x) => `<button class="chip${chosen.has(x.exercise_id) ? ' active' : ''}" data-pick="${x.exercise_id}" aria-pressed="${chosen.has(x.exercise_id)}">${esc(x.name)}</button>`).join('')}
    </div>` : '<p class="small">Add another exercise to this workout first.</p>'}
    <div class="row">
      <button class="btn grow" data-cancel>Cancel</button>
      <button class="btn btn-primary grow" data-save></button>
    </div>`);
  const save = $('[data-save]', sheet);
  const paint = () => {
    save.disabled = !chosen.size && !was;
    save.textContent = was && !chosen.size ? 'Take it out' : 'Save superset';
  };
  paint();
  for (const b of $$('[data-pick]', sheet)) {
    b.onclick = () => {
      const id = Number(b.dataset.pick);
      if (!chosen.delete(id)) chosen.add(id);
      b.classList.toggle('active', chosen.has(id));
      b.setAttribute('aria-pressed', String(chosen.has(id)));
      paint();
    };
  }
  $('[data-cancel]', sheet).onclick = closeSheet;
  save.onclick = async () => {
    save.disabled = true;
    if (!(await saveOrder(st, setGroup(st.exercises, [exId, ...chosen])))) { paint(); return; }
    closeSheet();
    cardOf(st, exId)?.scrollIntoView({ block: 'nearest', behavior: 'smooth' });
  };
}

/** After a working set in a superset: on to the next exercise. Returns the afterSet() answer, or null outside one. */
function continueSuperset(st, exId) {
  const done = (x) => setsOf(st, x.exercise_id).filter((s) => !s.warmup).length;
  const left = (x) => {
    const plan = x.plan?.length ? x.plan : st.last.get(x.exercise_id)?.sets || [];
    return plan.length ? plan.filter((s) => !s.warmup).length - done(x) : null;
  };
  const step = afterSet(st.exercises, exId, done, left);
  const card = step?.next && step.next.exercise_id !== exId ? cardOf(st, step.next.exercise_id) : null;
  if (card) {
    card.scrollIntoView({ block: 'center', behavior: 'smooth' });
    card.classList.add('g-up-next');
    setTimeout(() => card.classList.remove('g-up-next'), 1600);
  }
  return step;
}

/* ---------- progression hints (rules on the server, no AI) ---------- */

const HINT_MARK = { up: '▲', repeat: '↻', hold: '=', ease: '◐', plateau: '~' };

async function loadHints(st, exId = null) {
  try {
    const res = await api('GET', `/api/workouts/${st.id}/suggestions${exId ? `?exercise_id=${exId}` : ''}`);
    for (const [k, v] of Object.entries(res.suggestions || {})) if (v) st.hints.set(Number(k), v);
  } catch (err) {
    console.error(err); // a hint is a nicety: never bother Mel with a toast for it
    return;
  }
  for (const we of st.exercises) if (!exId || we.exercise_id === exId) paintHint(st, we.exercise_id);
}

function paintHint(st, exId) {
  const card = cardOf(st, exId);
  const el = card && $('[data-hint]', card);
  if (!el) return;
  const h = st.hints.get(exId);
  el.hidden = !h || !canEdit(st);
  if (el.hidden) return;
  const applied = st.override.has(exId);
  el.className = `g-hint ${h.type}${applied ? ' applied' : ''}`;
  el.innerHTML = `<span class="g-hint-mark" aria-hidden="true">${HINT_MARK[h.type] || '•'}</span><span class="g-hint-t">${esc(h.text)}</span>${applied ? `<span class="g-hint-ok">${ICON.check}</span>` : ''}`;
  el.setAttribute('aria-label', `${h.text}. ${applied ? 'Applied to the planned sets. Tap to undo.' : 'Tap to use it for the planned sets.'}`);
}

/** Tap a hint: its numbers go into the inputs and replace the planned working sets. Tap again to undo. */
function applyHint(st, exId) {
  const h = st.hints.get(exId);
  const card = cardOf(st, exId);
  const we = weOf(st, exId);
  if (!h || !card || !we) return;
  if (st.override.has(exId)) {
    st.override.delete(exId);
    renderSets(st, exId);
    prefill(st, exId, true);
  } else {
    st.override.set(exId, h.fill);
    renderSets(st, exId);
    if ($('[data-in]', card)) {
      fillInputs(card, we, { ...h.fill, warmup: false });
      card._touched = true;
    }
  }
  paintHint(st, exId);
}

function setWarm(card, on) {
  const warm = $('[data-warm]', card);
  if (!warm) return;
  warm.setAttribute('aria-pressed', String(on));
  warm.classList.toggle('active', on);
}

/** Planned sets not yet logged: the workout's plan (from a routine or repeat), else last time's sets.
    Values come from last time's set at the same position when there is one, else from the plan. If Mel's latest
    working set today was heavier or lighter than that position called for, the sets still to do follow it. */
function ghostsFor(st, we) {
  const mine = setsOf(st, we.exercise_id);
  const last = st.last.get(we.exercise_id)?.sets || [];
  const plan = we.plan?.length ? we.plan : last.map(planShape);
  const over = st.override.get(we.exercise_id); // a tapped progression hint wins for working sets
  const suggested = (i) => {
    const p = plan[i];
    if (!p) return null;
    if (over && !p.warmup) return { weight: null, reps: null, minutes: null, distance: null, ...over, warmup: false };
    const l = last[i];
    const src = l && Boolean(l.warmup) === Boolean(p.warmup) ? l : p;
    const pickV = (key) => src[key] ?? p[key] ?? null;
    return { weight: pickV('weight'), reps: pickV('reps'), minutes: pickV('minutes'), distance: pickV('distance'), warmup: Boolean(p.warmup) };
  };
  const done = mine.findLastIndex((s) => !s.warmup);
  const did = done >= 0 ? mine[done].weight : null;
  const expected = done >= 0 ? (suggested(done) || suggested(plan.length - 1))?.weight : null;
  const follow = (g) => {
    if (g.warmup || g.weight == null || did == null || expected == null) return g;
    if (did > expected) return { ...g, weight: Math.max(g.weight, did) };
    if (did < expected) return { ...g, weight: Math.min(g.weight, did) };
    return g;
  };
  return plan.slice(mine.length).map((p, k) => follow(suggested(mine.length + k)));
}

const blankPlan = (g, kind) => (kind === 'cardio' ? g.minutes == null && g.distance == null : g.reps == null);

function renderSets(st, exId) {
  const card = cardOf(st, exId);
  const we = weOf(st, exId);
  if (!card || !we) return;
  const box = $('[data-sets]', card);
  let n = 0;
  const rows = setsOf(st, exId).map((s) => `
    <button class="g-set${s.warmup ? ' warm' : ''}" data-set="${s.id}">
      <span class="g-set-n">${s.warmup ? 'W' : ++n}</span>
      <span class="g-set-v num">${esc(setText(s, we.kind, true))}</span>
      ${prBadge(s.pr)}
    </button>`);
  const ghosts = isOpen(st) ? ghostsFor(st, we) : [];
  card._ghosts = ghosts;
  ghosts.forEach((g, k) => {
    rows.push(`
      <div class="g-set ghost${g.warmup ? ' warm' : ''}">
        <button class="g-ghost-fill" data-ghost="${k}" aria-label="Copy into the inputs">
          <span class="g-set-n">${g.warmup ? 'W' : ++n}</span>
          <span class="g-set-v num">${esc(blankPlan(g, we.kind) ? 'Planned set' : setText(g, we.kind, true))}</span>
        </button>
        <button class="btn g-ghost-ok" data-ghost-ok="${k}" aria-label="Log this set">${ICON.check}</button>
      </div>`);
  });
  box.innerHTML = rows.join('') || (canEdit(st) ? '' : '<div class="muted small">Not done</div>');
  for (const b of $$('[data-set]', box)) b.onclick = () => openSetSheet(st, Number(b.dataset.set));
  for (const b of $$('[data-ghost]', box)) {
    b.onclick = () => {
      const g = ghosts[Number(b.dataset.ghost)];
      fillInputs(card, we, g);
      card._touched = true;
      $('[data-in]', card)?.focus();
    };
  }
  for (const b of $$('[data-ghost-ok]', box)) {
    b.onclick = () => {
      const g = ghosts[Number(b.dataset.ghostOk)];
      if (we.kind === 'cardio' ? !g.minutes : !g.reps) { fillInputs(card, we, g); toast('Fill in this set first.', { error: true }); return; }
      const body = we.kind === 'cardio'
        ? { minutes: g.minutes, distance: g.distance, warmup: g.warmup }
        : { weight: g.weight, reps: g.reps, warmup: g.warmup };
      logSet(st, exId, body, b);
    };
  }
}

/** Plate calculator for the weight now in the inputs. */
function showPlates(st, exId) {
  const input = $('[data-in="weight"]', cardOf(st, exId));
  openPlateSheet({
    weight: num(input?.value) || null,
    title: weOf(st, exId).name,
    onUse: input && ((w) => { input.value = fmtNum(w, 2); cardOf(st, exId)._touched = true; }),
  });
}

function fillInputs(card, we, src) {
  const keys = we.kind === 'cardio' ? ['minutes', 'distance'] : ['weight', 'reps'];
  for (const k of keys) {
    const input = $(`[data-in="${k}"]`, card);
    if (input) input.value = src[k] == null ? '' : fmtNum(k === 'weight' ? gymW(src[k]) : src[k], 2);
  }
  setWarm(card, Boolean(src.warmup));
}

/** Put the next planned set (or the last logged one) into the inputs. `force` overwrites typed values. */
function prefill(st, exId, force) {
  const card = cardOf(st, exId);
  const we = weOf(st, exId);
  if (!card || !we || !$('[data-in]', card)) return;
  const mine = setsOf(st, exId);
  const lastWorking = (st.last.get(exId)?.sets || []).find((s) => !s.warmup);
  const src = card._ghosts?.[0] || mine[mine.length - 1] || lastWorking;
  if (!src) return;
  if (force || !card._touched) {
    fillInputs(card, we, { ...src, warmup: card._ghosts?.[0]?.warmup ?? false });
    card._touched = false;
  }
}

function paintLast(st, exId) {
  const card = cardOf(st, exId);
  const data = st.last.get(exId);
  const we = weOf(st, exId);
  if (!card || !we || !data?.workout || !data.sets?.length) return;
  const working = data.sets.filter((s) => !s.warmup);
  const warm = data.sets.length - working.length;
  const el = $('[data-last]', card);
  const unit = we.kind !== 'cardio' && working.some((s) => s.weight) ? ` ${gymUnit()}` : '';
  el.textContent = `Last · ${fmtDate(data.workout.date)}: ${working.map((s) => setText(s, we.kind)).join(', ')}${unit}${warm ? ` (+${warm} W)` : ''}`;
  el.hidden = false;
}

async function loadLast(st, exId) {
  try {
    st.last.set(exId, await api('GET', `/api/exercises/${exId}/last?exclude=${st.id}`));
  } catch (err) {
    console.error(err);
    return;
  }
  paintLast(st, exId);
  renderSets(st, exId);
  prefill(st, exId, false);
}

/* ---------- logging ---------- */

function readInputs(card, we) {
  const warmup = $('[data-warm]', card)?.getAttribute('aria-pressed') === 'true';
  if (we.kind === 'cardio') {
    const minutes = num($('[data-in="minutes"]', card).value);
    const distance = num($('[data-in="distance"]', card).value);
    if (!minutes || Number.isNaN(minutes) || minutes <= 0) throw new Error('Enter the minutes first.');
    if (Number.isNaN(distance)) throw new Error('Distance is not a number.');
    return { minutes, distance, warmup };
  }
  const reps = num($('[data-in="reps"]', card).value);
  const weight = num($('[data-in="weight"]', card).value);
  if (!reps || Number.isNaN(reps) || reps <= 0) throw new Error('Enter the reps first.');
  if (Number.isNaN(weight)) throw new Error('Weight is not a number.');
  return { weight: gymKg(weight), reps: Math.round(reps), warmup };
}

function addFromInputs(st, exId, card) {
  let body;
  try {
    body = readInputs(card, weOf(st, exId));
  } catch (err) {
    toast(err.message, { error: true });
    return;
  }
  logSet(st, exId, body, $('[data-addset]', card));
}

async function logSet(st, exId, body, btn) {
  if (btn) btn.disabled = true;
  const res = await attempt(() => api('POST', `/api/workouts/${st.id}/sets`, { exercise_id: exId, ...body }));
  if (btn) btn.disabled = false;
  if (!res) return;
  const { workout_prs: prs, ...set } = res;
  const we = weOf(st, exId);
  st.sets.push({ ...set, exercise_name: we.name, exercise_kind: we.kind, exercise_muscle: we.muscle });
  applyPrs(st, prs);
  prefill(st, exId, true);
  const card = cardOf(st, exId);
  const flash = $('[data-addset]', card);
  if (flash) { flash.classList.add('g-flash'); setTimeout(() => flash.classList.remove('g-flash'), 300); }
  if (set.pr?.length) fun('pr', { name: we.name, text: prText(set.pr), el: flash }); // celebration card replaces the old toast
  if (!isOpen(st)) return;
  const restOf = (x) => x.rest_seconds || st.settings.rest_seconds || 90;
  const step = set.warmup ? null : continueSuperset(st, exId);
  if (step && !step.rest) { stopRest(); return; } // mid-round: straight on to the next exercise
  const seconds = step ? Math.max(...st.exercises.filter((x) => x.superset === we.superset).map(restOf)) : restOf(we);
  startRest(seconds, step?.next ? `Next: ${step.next.name}` : we.name, `#workout/${st.id}`);
}

/* ---------- set edit sheet ---------- */

function openSetSheet(st, setId) {
  const s = st.sets.find((x) => x.id === setId);
  if (!s) return;
  const we = weOf(st, s.exercise_id);
  const cardio = we.kind === 'cardio';
  let warmup = Boolean(s.warmup);
  const shown = (key, digits) => fmtNum(key === 'weight' ? gymW(s.weight) : s[key], digits);
  const input = (key, label, mode, digits) => `<label class="field"><span>${label}</span>
    <input class="input g-input" data-e="${key}" inputmode="${mode}" value="${esc(shown(key, digits))}"></label>`;
  const sheet = openSheet(`
    <h2 class="g-sheet-title">${esc(we.name)}</h2>
    ${s.pr?.length ? `<div class="small">${prBadge(s.pr)} <span class="muted">${esc(prText(s.pr))}</span></div>` : ''}
    <div class="g-fields">
      ${cardio ? input('minutes', 'Minutes', 'decimal', 2) + input('distance', 'Distance (km)', 'decimal', 2)
               : input('weight', `Weight (${gymUnit()})`, 'decimal', 2) + input('reps', 'Reps', 'numeric', 0)}
    </div>
    <button class="chip g-warm${warmup ? ' active' : ''}" data-warm aria-pressed="${warmup}">Warm-up set (not counted in volume, PRs or charts)</button>
    <div class="row">
      <button class="btn btn-danger" data-del>Delete</button>
      <button class="btn btn-primary grow" data-save>Save</button>
    </div>`);
  const warmBtn = $('[data-warm]', sheet);
  warmBtn.onclick = () => {
    warmup = !warmup;
    warmBtn.classList.toggle('active', warmup);
    warmBtn.setAttribute('aria-pressed', String(warmup));
  };
  const after = (prs) => {
    closeSheet();
    applyPrs(st, prs);
  };
  $('[data-save]', sheet).onclick = async (e) => {
    const body = { warmup };
    for (const el of $$('[data-e]', sheet)) {
      const v = num(el.value);
      if (Number.isNaN(v)) return toast('Enter valid numbers.', { error: true });
      body[el.dataset.e] = el.dataset.e === 'reps' && v != null ? Math.round(v) : v;
      // An untouched weight keeps its exact stored value rather than making a round trip through the gym unit.
      if (el.dataset.e === 'weight') body.weight = el.value === shown('weight', 2) ? s.weight : gymKg(v);
    }
    if (cardio ? !body.minutes : !body.reps) return toast(cardio ? 'Minutes are required.' : 'Reps are required.', { error: true });
    const btn = e.currentTarget; // gone from the event once we wait
    btn.disabled = true;
    const res = await attempt(() => api('PATCH', `/api/sets/${setId}`, body));
    if (!res) { btn.disabled = false; return; }
    const { workout_prs: prs, ...updated } = res;
    Object.assign(s, updated);
    after(prs);
  };
  $('[data-del]', sheet).onclick = async (e) => {
    const btn = e.currentTarget;
    btn.disabled = true;
    const res = await attempt(() => api('DELETE', `/api/sets/${setId}`));
    if (!res) { btn.disabled = false; return; }
    st.sets = st.sets.filter((x) => x.id !== setId);
    after(res.workout_prs);
    prefill(st, s.exercise_id, false);
  };
}

/* ---------- per-exercise menu: order, rest, note, remove ---------- */

function openCardMenu(st, exId) {
  const we = weOf(st, exId);
  const idx = st.exercises.indexOf(we);
  const inSuperset = we.superset != null;
  const count = setsOf(st, exId).length;
  const def = st.settings.rest_seconds || 90;
  const sheet = openSheet(`
    <h2 class="g-sheet-title">${esc(we.name)}</h2>
    <div class="row">
      <button class="btn grow" data-move="-1" ${moveInList(st.exercises, idx, -1) ? '' : 'disabled'}>${ICON.up} Move up</button>
      <button class="btn grow" data-move="1" ${moveInList(st.exercises, idx, 1) ? '' : 'disabled'}>${ICON.down} Move down</button>
    </div>
    ${canEdit(st) ? `<button class="btn btn-block g-add-ex" data-superset>${ICON.link} ${inSuperset ? 'Change superset' : 'Superset with...'}</button>` : ''}
    ${we.kind === 'cardio' ? '' : `<button class="btn btn-block g-add-ex" data-plates-menu>${ICON.plates} Plate calculator</button>`}
    <div class="subtitle">Rest timer for this exercise</div>
    <div class="row wrap g-tight">
      <button class="chip${we.rest_seconds ? '' : ' active'}" data-rest="">Default (${def}s)</button>
      ${REST_CHOICES.map((r) => `<button class="chip${we.rest_seconds === r ? ' active' : ''}" data-rest="${r}">${r}s</button>`).join('')}
    </div>
    <label class="field"><span>Note (shows on this card, e.g. seat height)</span>
      <textarea class="textarea g-note-input" data-note-in rows="2" maxlength="300">${esc(we.note || '')}</textarea></label>
    <div class="row">
      <button class="btn btn-danger" data-remove>Remove</button>
      <a class="btn grow" href="#exercise/${exId}">History</a>
      <button class="btn btn-primary grow" data-save-note>Save note</button>
    </div>`);

  for (const b of $$('[data-move]', sheet)) b.onclick = () => { closeSheet(); moveExercise(st, exId, Number(b.dataset.move)); };
  const pl = $('[data-plates-menu]', sheet);
  if (pl) pl.onclick = () => showPlates(st, exId);
  const ss = $('[data-superset]', sheet);
  if (ss) ss.onclick = () => openSupersetSheet(st, exId);
  for (const b of $$('[data-rest]', sheet)) {
    b.onclick = async () => {
      const rest = b.dataset.rest ? Number(b.dataset.rest) : null;
      const ex = await attempt(() => api('PATCH', `/api/exercises/${exId}`, { rest_seconds: rest }));
      if (!ex) return;
      we.rest_seconds = ex.rest_seconds;
      invalidateExercises();
      for (const x of $$('[data-rest]', sheet)) x.classList.toggle('active', x === b);
    };
  }
  $('[data-save-note]', sheet).onclick = async () => {
    const note = $('[data-note-in]', sheet).value.trim();
    const ex = await attempt(() => api('PATCH', `/api/exercises/${exId}`, { note }));
    if (!ex) return;
    we.note = ex.note;
    invalidateExercises();
    closeSheet();
    const el = $('[data-note]', cardOf(st, exId));
    el.textContent = ex.note;
    el.hidden = !ex.note;
  };
  $('[data-remove]', sheet).onclick = async () => {
    if (count && !(await confirmSheet(`Remove ${we.name} and its ${plural(count, 'set')} from this workout?`, { confirmLabel: 'Remove' }))) return;
    closeSheet();
    const res = await attempt(() => api('DELETE', `/api/workouts/${st.id}/exercises/${exId}`));
    if (!res) return;
    st.sets = st.sets.filter((s) => s.exercise_id !== exId);
    st.exercises = tidySupersets(st.exercises.filter((x) => x.exercise_id !== exId));
    cardOf(st, exId)?.remove();
    paintSupersets(st);
    applyPrs(st, res.workout_prs);
  };
}

async function moveExercise(st, exId, dir) {
  const list = moveInList(st.exercises, st.exercises.findIndex((x) => x.exercise_id === exId), dir);
  if (!list || !(await saveOrder(st, list))) return;
  cardOf(st, exId)?.scrollIntoView({ block: 'nearest', behavior: 'smooth' });
}

async function addExercise(st) {
  pickExercise({
    exclude: new Set(st.exercises.map((x) => x.exercise_id)),
    onPick: async (ex) => {
      const we = await attempt(() => api('POST', `/api/workouts/${st.id}/exercises`, { exercise_id: ex.id }));
      if (!we) return;
      if (!weOf(st, ex.id)) st.exercises.push(we);
      const card = buildCard(st, we);
      $('[data-cards]', st.view).append(card);
      updateSummary(st);
      card.scrollIntoView({ behavior: 'smooth', block: 'center' });
      loadLast(st, ex.id);
      loadHints(st, ex.id);
    },
  });
}

/** Dictated / typed sets (AI parse, reviewed in a sheet), then repaint with the new sets and exercises. */
function voiceLog(st) {
  document.activeElement?.blur?.();
  openVoiceLog({
    workoutId: st.id,
    onLogged: async (res) => {
      const known = new Set(st.exercises.map((x) => x.exercise_id));
      const data = await attempt(() => api('GET', `/api/workouts/${st.id}`));
      if (!data || !st.view.isConnected) return;
      st.workout = data.workout;
      st.exercises = data.exercises || [];
      st.sets = data.sets || [];
      rebuild(st);
      const added = st.exercises.filter((x) => !known.has(x.exercise_id));
      await Promise.all([...added.map((x) => loadLast(st, x.exercise_id)), ...added.map((x) => loadHints(st, x.exercise_id))]);
      const pr = (res.sets || []).find((s) => s.pr?.length);
      if (pr) {
        const we = weOf(st, pr.exercise_id);
        fun('pr', { name: we?.name || 'That lift', text: prText(pr.pr), el: cardOf(st, pr.exercise_id) });
      }
    },
  });
}

/* ---------- workout menu, time, finish, routines ---------- */

function openMenu(st) {
  const open = isOpen(st);
  const sheet = openSheet(`
    <h2 class="g-sheet-title">${esc(st.workout.name || 'Workout')}</h2>
    <div class="list">
      ${open || st.editing ? '<button class="list-item" data-a="voice">Log sets by voice or text</button>' : ''}
      <button class="list-item" data-a="time">Edit start time and duration</button>
      <button class="list-item" data-a="routine">Save as new routine</button>
      ${st.workout.routine_id ? '<button class="list-item" data-a="update-routine">Update its routine from this workout</button>' : ''}
      <button class="list-item" data-a="repeat">Repeat this workout today</button>
      ${open || st.editing ? '' : '<button class="list-item" data-a="reopen">Add or change sets</button>'}
      <button class="list-item g-danger-text" data-a="delete">Delete workout</button>
    </div>`);
  const actions = {
    voice: () => voiceLog(st),
    time: () => openTimeSheet(st),
    routine: () => saveAsRoutine(st),
    'update-routine': () => updateRoutine(st),
    repeat: () => repeatWorkout(st),
    reopen: () => reopenWorkout(st),
    delete: () => deleteWorkout(st),
  };
  for (const b of $$('[data-a]', sheet)) b.onclick = () => { closeSheet(); actions[b.dataset.a](); };
}

function openTimeSheet(st) {
  const w = st.workout;
  const start = parseTs(w.started_at) || new Date();
  const finished = !isOpen(st);
  const sheet = openSheet(`
    <h2 class="g-sheet-title">Workout time</h2>
    <div class="g-fields">
      <label class="field"><span>Started</span><input class="input" type="datetime-local" data-start value="${esc(localInputValue(start))}"></label>
      ${finished
        ? `<label class="field"><span>Duration (min)</span><input class="input" data-dur inputmode="numeric" value="${esc(Math.round((w.duration_s || 0) / 60))}"></label>`
        : '<p class="muted small">Still in progress. The duration is set when you finish.</p>'}
    </div>
    <div class="row">
      <button class="btn grow" data-cancel>Cancel</button>
      <button class="btn btn-primary grow" data-save>Save</button>
    </div>`);
  $('[data-cancel]', sheet).onclick = closeSheet;
  $('[data-save]', sheet).onclick = async (e) => {
    const d = new Date($('[data-start]', sheet).value); // datetime-local without zone = local time
    if (Number.isNaN(d.getTime())) return toast('Pick a start date and time.', { error: true });
    const body = { date: toDateStr(d), started_at: d.toISOString() };
    if (finished) {
      const mins = num($('[data-dur]', sheet).value);
      if (mins == null || Number.isNaN(mins) || mins < 0 || mins > 24 * 60) return toast('Enter the duration in minutes.', { error: true });
      body.finished_at = new Date(d.getTime() + mins * 60000).toISOString();
    }
    const btn = e.currentTarget;
    btn.disabled = true;
    const updated = await attempt(() => api('PATCH', `/api/workouts/${st.id}`, body));
    if (!updated) { btn.disabled = false; return; }
    st.workout = updated;
    closeSheet();
    rebuild(st);
  };
}

function rebuild(st) {
  const y = window.scrollY;
  build(st);
  window.scrollTo(0, y);
}

async function finishWorkout(st, btn) {
  document.activeElement?.blur?.(); // saves a pending name/notes edit
  if (!st.sets.length) {
    if (await confirmSheet('Nothing is logged yet. Delete this empty workout?', { confirmLabel: 'Delete workout' })) {
      const ok = await attempt(() => api('DELETE', `/api/workouts/${st.id}`));
      if (ok) { stopRest(); navigate('#gym'); }
    }
    return;
  }
  btn.disabled = true;
  const updated = await attempt(() => api('PATCH', `/api/workouts/${st.id}`, { finished: true }));
  if (!updated) { btn.disabled = false; return; }
  st.workout = updated;
  stopRest();
  rebuild(st);
  openSummary(st, true);
  fun('finish', { workoutId: st.id });
}

/** Finished in the last two hours: really reopen it (clock runs again, finishing stamps a new end time).
    Older: only switch the screen into edit mode, so its recorded start and finish times stay as they were. */
async function reopenWorkout(st) {
  const end = parseTs(st.workout.finished_at)?.getTime() || 0;
  if (Date.now() - end < 2 * 3600 * 1000) {
    const updated = await attempt(() => api('PATCH', `/api/workouts/${st.id}`, { finished: false }));
    if (!updated) return;
    st.workout = updated;
  } else {
    st.editing = true;
  }
  rebuild(st);
}

async function deleteWorkout(st) {
  if (!(await confirmSheet('Delete this workout and all its sets? This cannot be undone.'))) return;
  const ok = await attempt(() => api('DELETE', `/api/workouts/${st.id}`));
  if (!ok) return;
  stopRest();
  toast('Workout deleted');
  navigate('#gym');
}

async function repeatWorkout(st, btn) {
  if (btn) btn.disabled = true;
  const w = await attempt(() => api('POST', '/api/workouts', { date: todayStr(), repeat_of: st.id }));
  if (btn) btn.disabled = false;
  if (w) navigate(`#workout/${w.id}`);
}

function saveAsRoutine(st) {
  const sheet = openSheet(`
    <h2 class="g-sheet-title">Save as routine</h2>
    <p class="muted small">Keeps these exercises in this order with their sets as targets. Starting the routine later pre-fills them.</p>
    <input class="input" data-rname maxlength="80" value="${esc(st.workout.name || '')}" placeholder="Routine name" aria-label="Routine name">
    <div class="row">
      <button class="btn grow" data-cancel>Cancel</button>
      <button class="btn btn-primary grow" data-save>Save routine</button>
    </div>`);
  const input = $('[data-rname]', sheet);
  input.focus();
  input.select();
  $('[data-cancel]', sheet).onclick = closeSheet;
  $('[data-save]', sheet).onclick = async (e) => {
    const btn = e.currentTarget;
    btn.disabled = true;
    const r = await attempt(() => api('POST', '/api/routines', { name: input.value, workout_id: st.id }));
    if (!r) { btn.disabled = false; return; }
    if (st.workout.routine_id == null) st.workout.routine_id = r.id;
    closeSheet();
    toast(`Saved routine "${r.name}"`);
  };
}

async function updateRoutine(st) {
  const exercises = st.exercises.map((we) => {
    const mine = setsOf(st, we.exercise_id);
    return { exercise_id: we.exercise_id, sets: mine.length ? mine.map(planShape) : (we.plan || []), superset: we.superset };
  });
  if (!(await confirmSheet('Replace the routine\'s exercises and targets with this workout\'s?', { confirmLabel: 'Update routine', danger: false }))) return;
  const r = await attempt(() => api('PATCH', `/api/routines/${st.workout.routine_id}`, { exercises }));
  if (r) toast(`Updated routine "${r.name}"`);
}

/* ---------- finish summary ---------- */

function delta(cur, prev, fmt, unit = '', neutral = false) {
  if (cur == null || prev == null) return '';
  const d = cur - prev;
  if (Math.abs(d) < 1e-9) return '<span class="muted">same</span>';
  return `<span class="${neutral ? 'muted' : d > 0 ? 'g-up' : 'g-down'}">${d > 0 ? '+' : '−'}${esc(fmt(Math.abs(d)))}${unit}</span>`;
}

export async function openSummary(st, justFinished) {
  const sheet = openSheet('<div class="row"><div class="spinner muted"></div><span class="muted">Summing up</span></div>');
  const s = await attempt(() => api('GET', `/api/workouts/${st.id}/summary`));
  if (!s) { closeSheet(); return; }
  if (!sheet.isConnected) return;
  const p = s.previous;
  const mins = (sec) => (sec == null ? null : Math.round(sec / 60));
  const stat = (label, value, cmp) => `<div class="g-stat"><div class="muted small">${label}</div><div class="g-stat-v num">${value}</div><div class="small num">${cmp || '&nbsp;'}</div></div>`;
  const showKm = !s.volume && s.distance;
  sheet.innerHTML = `
    <div class="sheet-handle"></div>
    <div>
      <div class="subtitle">${justFinished ? 'Workout complete' : 'Summary'}</div>
      <h2 class="g-sheet-title">${esc(s.workout.name || 'Workout')}</h2>
      <div class="muted small">${esc(workoutWhen(s.workout))}</div>
    </div>
    <div class="g-stats">
      ${stat('Duration', esc(fmtDur(s.duration_s) || '-'), p && delta(mins(s.duration_s), mins(p.duration_s), String, ' min', true))}
      ${showKm ? stat('Distance', `${esc(fmtNum(s.distance, 2))} km`, p && delta(s.distance, p.distance, (v) => fmtNum(v, 2), ' km'))
               : stat('Volume', `${esc(fmtVol(s.volume))} ${gymUnit()}`, p && delta(s.volume, p.volume, fmtVol, ` ${gymUnit()}`))}
      ${stat('Sets', `${s.sets}${s.warmup_sets ? `<span class="muted small"> +${s.warmup_sets}W</span>` : ''}`, p && delta(s.sets, p.sets, String))}
      ${stat('Exercises', s.exercises, p && delta(s.exercises, p.exercises, String))}
    </div>
    <div class="g-sum-prs">
      <div class="subtitle">${s.prs.length ? `${plural(s.prs.length, 'personal record')}` : 'No new records this time'}</div>
      ${s.prs.map((x) => `<div class="g-sum-pr"><span class="g-pr">PR</span><span class="grow"><span>${esc(x.exercise_name)} <b class="num">${esc(setText(x, x.exercise_kind, true))}</b></span><span class="muted small g-sum-pr-t">${esc(prText(x.pr))}</span></span></div>`).join('')}
    </div>
    <div class="muted small">${p ? `Compared with ${esc(p.name)} on ${esc(fmtDate(p.date))}.` : 'First time doing this workout: nothing to compare with yet.'}</div>
    <div class="row">
      ${s.workout.routine_id ? '' : '<button class="btn grow" data-save-routine>Save as routine</button>'}
      <button class="btn btn-primary grow" data-done>Done</button>
    </div>`;
  $('[data-done]', sheet).onclick = () => { closeSheet(); if (justFinished) navigate('#gym'); };
  const sr = $('[data-save-routine]', sheet);
  if (sr) sr.onclick = () => saveAsRoutine(st);
}

// Gym screens: home (#gym), workout logging (#workout/ID), exercise history (#exercise/ID).
import {
  api, esc, $, $$, toast, attempt, openSheet, closeSheet, confirmSheet,
  todayStr, fmtDate, fmtNum, getSettings, navigate,
} from './core.js';

/* ---------- Module state ---------- */

// Exercises added to a workout this session that have no sets yet: workoutId -> [exercise]
const pendingExercises = new Map();
let exerciseCache = null;

const ICON_MINUS = '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M5 12h14"/></svg>';
const ICON_PLUS = '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M12 5v14M5 12h14"/></svg>';
const ICON_BACK = '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M15 5l-7 7 7 7"/></svg>';

/* ---------- Helpers ---------- */

const num = (v) => {
  if (v === '' || v === null || v === undefined) return null;
  const n = Number(String(v).replace(',', '.'));
  return Number.isFinite(n) ? n : NaN;
};

function weightStep(settings) {
  return settings.weight_unit === 'kg' ? 2.5 : 5;
}

function setVolume(s) {
  return (Number(s.weight) || 0) * (Number(s.reps) || 0);
}

/** "135 x 8" or "BW x 8" (no unit) for strength, "30 min, 5" for cardio. */
function setText(s, kind, settings, withUnit = false) {
  if (kind === 'cardio') {
    const parts = [];
    if (s.minutes != null) parts.push(`${fmtNum(s.minutes)} min`);
    if (s.distance != null) parts.push(`${fmtNum(s.distance)} ${settings.distance_unit || ''}`.trim());
    return parts.join(' · ') || '-';
  }
  const w = s.weight != null && s.weight !== 0 ? `${fmtNum(s.weight)}${withUnit ? ' ' + settings.weight_unit : ''}` : 'BW';
  return `${w} × ${s.reps ?? '?'}`;
}

function backHeader(title, right = '') {
  return `<div class="g-top">
    <button class="btn btn-ghost btn-icon g-back" data-back aria-label="Back">${ICON_BACK}</button>
    <div class="grow">${title}</div>${right}
  </div>`;
}

async function loadExercises(force = false) {
  if (!exerciseCache || force) {
    exerciseCache = (await api('GET', '/api/exercises')).exercises || [];
  }
  return exerciseCache;
}

/* =====================================================================
   Gym home
   ===================================================================== */

export async function render(view) {
  view.innerHTML = '<div class="row"><div class="spinner muted"></div></div>';
  const [settings, data] = await Promise.all([getSettings(), api('GET', '/api/workouts')]);
  const workouts = data.workouts || [];
  const active = workouts.find((w) => !w.finished_at);
  const unit = settings.weight_unit;

  const rows = workouts.map((w) => `
    <a class="g-hist" href="#workout/${w.id}">
      <div class="grow">
        <div class="g-hist-name">${esc(w.name || 'Workout')}${w.finished_at ? '' : ' <span class="g-pill">In progress</span>'}</div>
        <div class="muted small">${esc(fmtDate(w.date))}</div>
      </div>
      <div class="g-hist-stats num small">
        <div>${w.exercise_count} ex · ${plural(w.set_count, 'set')}</div>
        <div class="muted">${w.volume ? `${esc(fmtNum(w.volume, 0))} ${esc(unit)}` : '-'}</div>
      </div>
    </a>`).join('');

  view.innerHTML = `
    <h1 class="title">Gym</h1>
    ${active ? `
      <a class="card g-resume" href="#workout/${active.id}">
        <div class="subtitle">Workout in progress</div>
        <div class="g-resume-name">${esc(active.name || 'Workout')}</div>
        <div class="muted small">${esc(fmtDate(active.date))} · ${plural(active.exercise_count, 'exercise')} · ${plural(active.set_count, 'set')}</div>
        <div class="btn btn-primary btn-block g-resume-btn">Resume workout</div>
      </a>` : `
      <button class="btn btn-primary btn-block g-start" data-start>Start workout</button>`}
    <div class="subtitle">History</div>
    ${workouts.length ? `<div class="card g-hist-card">${rows}</div>` : `
      <div class="card empty">No workouts yet.<br>Tap Start workout and log your first set.</div>`}`;

  const startBtn = $('[data-start]', view);
  if (startBtn) {
    startBtn.onclick = async () => {
      startBtn.disabled = true;
      const w = await attempt(() => api('POST', '/api/workouts', { date: todayStr() }));
      if (w) navigate(`#workout/${w.id}`);
      else startBtn.disabled = false;
    };
  }
}

/* =====================================================================
   Workout logging
   ===================================================================== */

export async function renderWorkout(view, params) {
  const id = Number(params[0]);
  if (!id) { navigate('#gym'); return; }
  view.innerHTML = '<div class="row"><div class="spinner muted"></div></div>';

  const [settings, data] = await Promise.all([getSettings(), api('GET', `/api/workouts/${id}`)]);
  const st = {
    id,
    settings,
    workout: data.workout,
    sets: data.sets || [],
    exercises: new Map(), // exId -> {id, name, muscle, kind}
    order: [],
    last: new Map(),      // exId -> {workout, sets}
  };

  for (const s of st.sets) {
    if (!st.exercises.has(s.exercise_id)) {
      st.exercises.set(s.exercise_id, {
        id: s.exercise_id, name: s.exercise_name, muscle: s.exercise_muscle, kind: s.exercise_kind,
      });
      st.order.push(s.exercise_id);
    }
  }
  for (const ex of pendingExercises.get(id) || []) {
    if (!st.exercises.has(ex.id)) {
      st.exercises.set(ex.id, ex);
      st.order.push(ex.id);
    }
  }

  buildWorkoutShell(view, st);
  // Load "last time" for every exercise in parallel; a failure just means no hint.
  await Promise.all(st.order.map((exId) => loadLast(view, st, exId)));
}

function volumeOf(st) {
  return st.sets.reduce((a, s) => a + setVolume(s), 0);
}

function summaryText(st) {
  const vol = volumeOf(st);
  return `${plural(st.order.length, 'exercise')} · ${plural(st.sets.length, 'set')}${vol ? ` · ${fmtNum(vol, 0)} ${st.settings.weight_unit}` : ''}`;
}

function buildWorkoutShell(view, st) {
  const w = st.workout;
  const done = !!w.finished_at;
  view.innerHTML = `
    ${backHeader(`<input class="g-name" data-name value="${esc(w.name || '')}" placeholder="Workout name" maxlength="80" aria-label="Workout name">`)}
    <div class="row between g-meta">
      <span class="muted">${esc(fmtDate(w.date))}</span>
      <span class="g-pill ${done ? 'done' : ''}" data-status>${done ? 'Finished' : 'In progress'}</span>
    </div>
    <div class="muted small num" data-summary>${esc(summaryText(st))}</div>
    <div class="stack g-cards" data-cards></div>
    <button class="btn btn-block g-add-ex" data-add-ex>${ICON_PLUS} Add exercise</button>
    <label class="field"><span>Notes</span>
      <textarea class="textarea" data-notes placeholder="How did it feel?">${esc(w.notes || '')}</textarea>
    </label>
    <div class="stack g-bottom">
      ${done
        ? '<button class="btn btn-block" data-reopen>Reopen workout</button>'
        : '<button class="btn btn-primary btn-block g-finish" data-finish>Finish workout</button>'}
      <button class="btn btn-ghost btn-block g-delete" data-delete>Delete workout</button>
    </div>`;

  $('[data-back]', view).onclick = () => navigate('#gym');

  const cards = $('[data-cards]', view);
  for (const exId of st.order) cards.append(buildCard(view, st, exId));

  // Name
  const nameEl = $('[data-name]', view);
  nameEl.onkeydown = (e) => { if (e.key === 'Enter') nameEl.blur(); };
  nameEl.onblur = async () => {
    const val = nameEl.value.trim();
    if (val === (st.workout.name || '')) return;
    const updated = await attempt(() => api('PATCH', `/api/workouts/${st.id}`, { name: val }));
    if (updated) st.workout = { ...st.workout, ...updated };
    else nameEl.value = st.workout.name || '';
  };

  // Notes
  const notesEl = $('[data-notes]', view);
  notesEl.onblur = async () => {
    const val = notesEl.value;
    if (val === (st.workout.notes || '')) return;
    const updated = await attempt(() => api('PATCH', `/api/workouts/${st.id}`, { notes: val }));
    if (updated) st.workout = { ...st.workout, ...updated };
  };

  $('[data-add-ex]', view).onclick = () => openExercisePicker(view, st);

  const finish = $('[data-finish]', view);
  if (finish) {
    finish.onclick = async () => {
      finish.disabled = true;
      // Save any unsaved name/notes edits first.
      document.activeElement?.blur?.();
      const updated = await attempt(() => api('PATCH', `/api/workouts/${st.id}`, { finished: true }));
      if (updated) {
        pendingExercises.delete(st.id);
        toast('Workout finished');
        navigate('#gym');
      } else finish.disabled = false;
    };
  }
  const reopen = $('[data-reopen]', view);
  if (reopen) {
    reopen.onclick = async () => {
      reopen.disabled = true;
      const updated = await attempt(() => api('PATCH', `/api/workouts/${st.id}`, { finished: false }));
      if (updated) {
        st.workout = { ...st.workout, ...updated, finished_at: updated.finished_at ?? null };
        const y = window.scrollY;
        buildWorkoutShell(view, st);
        await Promise.all(st.order.map((exId) => loadLast(view, st, exId)));
        window.scrollTo(0, y);
      } else reopen.disabled = false;
    };
  }
  $('[data-delete]', view).onclick = async () => {
    if (!(await confirmSheet('Delete this workout and all its sets? This cannot be undone.'))) return;
    const ok = await attempt(() => api('DELETE', `/api/workouts/${st.id}`));
    if (ok) {
      pendingExercises.delete(st.id);
      toast('Workout deleted');
      navigate('#gym');
    }
  };
}

function updateSummary(view, st) {
  const el = $('[data-summary]', view);
  if (el) el.textContent = summaryText(st);
}

/* ----- Exercise cards ----- */

const plural = (n, word) => `${n} ${word}${n === 1 ? '' : 's'}`;

function setsOf(st, exId) {
  return st.sets.filter((s) => s.exercise_id === exId);
}

function buildCard(view, st, exId) {
  const ex = st.exercises.get(exId);
  const cardio = ex.kind === 'cardio';
  const step = weightStep(st.settings);
  const wUnit = esc(st.settings.weight_unit);
  const dUnit = esc(st.settings.distance_unit || '');

  const card = document.createElement('section');
  card.className = 'card g-card';
  card.dataset.ex = exId;
  card.innerHTML = `
    <div class="row between g-card-head">
      <a class="g-ex-name" href="#exercise/${ex.id}">${esc(ex.name)}</a>
      ${ex.muscle ? `<span class="g-muscle">${esc(ex.muscle)}</span>` : ''}
    </div>
    <div class="muted small g-last" data-last hidden></div>
    <div class="g-sets" data-sets></div>
    ${cardio ? `
      <div class="g-add">
        <div class="g-fields">
          ${field('minutes', 'Minutes', 'decimal', 1)}
          ${field('distance', `Distance${dUnit ? ' (' + dUnit + ')' : ''}`, 'decimal', 0.5)}
        </div>
        <button class="btn btn-primary btn-block g-add-btn" data-addset>Add set</button>
      </div>` : `
      <div class="g-add">
        <div class="g-fields">
          ${field('weight', `Weight (${wUnit})`, 'decimal', step)}
          ${field('reps', 'Reps', 'numeric', 1)}
        </div>
        <button class="btn btn-primary btn-block g-add-btn" data-addset>Add set</button>
      </div>`}`;

  // Steppers
  for (const btn of $$('[data-step]', card)) {
    btn.onclick = () => {
      const input = $(`[data-in="${btn.dataset.field}"]`, card);
      const dir = Number(btn.dataset.step);
      const inc = Number(btn.dataset.inc);
      const cur = num(input.value);
      let next = (Number.isNaN(cur) || cur === null ? 0 : cur) + dir * inc;
      if (next < 0) next = 0;
      input.value = fmtNum(next, 2);
    };
  }
  // Enter in a field submits
  for (const input of $$('[data-in]', card)) {
    input.onkeydown = (e) => { if (e.key === 'Enter') { e.preventDefault(); $('[data-addset]', card).click(); } };
    input.onfocus = () => input.select?.();
  }

  $('[data-addset]', card).onclick = () => addSet(view, st, exId, card);
  renderSets(view, st, exId, card);
  prefill(st, exId, card);
  return card;
}

function field(name, label, mode, inc) {
  return `<div class="g-field">
    <label class="g-label" for="f-${name}">${esc(label)}</label>
    <input class="input g-input" id="f-${name}" data-in="${name}" inputmode="${mode}" autocomplete="off" placeholder="-">
    <div class="g-stepper">
      <button class="btn g-step" data-field="${name}" data-step="-1" data-inc="${inc}" aria-label="Decrease ${esc(label)}">${ICON_MINUS}</button>
      <button class="btn g-step" data-field="${name}" data-step="1" data-inc="${inc}" aria-label="Increase ${esc(label)}">${ICON_PLUS}</button>
    </div>
  </div>`;
}

/** Fill the add-set inputs from the last set in this workout, else last time's first set. Only empty fields. */
function prefill(st, exId, card) {
  const ex = st.exercises.get(exId);
  const mine = setsOf(st, exId);
  const src = mine.length ? mine[mine.length - 1] : st.last.get(exId)?.sets?.[0];
  if (!src) return;
  const keys = ex.kind === 'cardio' ? ['minutes', 'distance'] : ['weight', 'reps'];
  for (const k of keys) {
    const input = $(`[data-in="${k}"]`, card);
    if (input && input.value === '' && src[k] != null) input.value = fmtNum(src[k], 2);
  }
}

function renderSets(view, st, exId, card) {
  const ex = st.exercises.get(exId);
  const mine = setsOf(st, exId);
  const box = $('[data-sets]', card);
  box.innerHTML = mine.map((s, i) => `
    <button class="g-set" data-set="${s.id}">
      <span class="g-set-n">${i + 1}</span>
      <span class="g-set-v num">${esc(setText(s, ex.kind, st.settings, true))}</span>
      <span class="g-set-edit muted small">Edit</span>
    </button>`).join('');
  for (const btn of $$('[data-set]', box)) {
    btn.onclick = () => openSetSheet(view, st, Number(btn.dataset.set));
  }
}

async function loadLast(view, st, exId) {
  let data = null;
  try {
    data = await api('GET', `/api/exercises/${exId}/last?exclude=${st.id}`);
  } catch (err) {
    console.error(err);
    return;
  }
  st.last.set(exId, data);
  const card = $(`[data-ex="${exId}"]`, view);
  if (!card) return;
  const ex = st.exercises.get(exId);
  const el = $('[data-last]', card);
  if (data?.workout && data.sets?.length) {
    el.textContent = `Last time (${fmtDate(data.workout.date)}): ${data.sets.map((s) => setText(s, ex.kind, st.settings)).join(', ')}${ex.kind === 'cardio' ? '' : ' ' + st.settings.weight_unit}`;
    el.hidden = false;
  }
  prefill(st, exId, card);
}

async function addSet(view, st, exId, card) {
  const ex = st.exercises.get(exId);
  const btn = $('[data-addset]', card);
  let body;
  if (ex.kind === 'cardio') {
    const minutes = num($('[data-in="minutes"]', card).value);
    const distance = num($('[data-in="distance"]', card).value);
    if (!minutes || Number.isNaN(minutes) || minutes <= 0) return toast('Enter the minutes first.', { error: true });
    if (Number.isNaN(distance)) return toast('Distance is not a number.', { error: true });
    body = { exercise_id: exId, minutes, ...(distance != null ? { distance } : {}) };
  } else {
    const reps = num($('[data-in="reps"]', card).value);
    const weight = num($('[data-in="weight"]', card).value);
    if (!reps || Number.isNaN(reps) || reps <= 0) return toast('Enter the reps first.', { error: true });
    if (Number.isNaN(weight)) return toast('Weight is not a number.', { error: true });
    body = { exercise_id: exId, reps: Math.round(reps), ...(weight != null ? { weight } : {}) };
  }
  btn.disabled = true;
  const set = await attempt(() => api('POST', `/api/workouts/${st.id}/sets`, body));
  btn.disabled = false;
  if (!set) return;
  st.sets.push({
    exercise_name: ex.name, exercise_kind: ex.kind, exercise_muscle: ex.muscle, ...set,
  });
  pendingExercises.get(st.id) && pendingExercises.set(st.id, pendingExercises.get(st.id).filter((e) => e.id !== exId));
  renderSets(view, st, exId, card);
  updateSummary(view, st);
  btn.classList.add('g-flash');
  setTimeout(() => btn.classList.remove('g-flash'), 300);
}

/* ----- Edit set sheet ----- */

function openSetSheet(view, st, setId) {
  const s = st.sets.find((x) => x.id === setId);
  if (!s) return;
  const ex = st.exercises.get(s.exercise_id);
  const cardio = ex.kind === 'cardio';
  const sheet = openSheet(`
    <h2 class="g-sheet-title">${esc(ex.name)}</h2>
    <div class="g-fields">
      ${cardio
        ? `<label class="field"><span>Minutes</span><input class="input g-input" data-e="minutes" inputmode="decimal" value="${esc(fmtNum(s.minutes, 2))}"></label>
           <label class="field"><span>Distance (${esc(st.settings.distance_unit || '')})</span><input class="input g-input" data-e="distance" inputmode="decimal" value="${esc(fmtNum(s.distance, 2))}"></label>`
        : `<label class="field"><span>Weight (${esc(st.settings.weight_unit)})</span><input class="input g-input" data-e="weight" inputmode="decimal" value="${esc(fmtNum(s.weight, 2))}"></label>
           <label class="field"><span>Reps</span><input class="input g-input" data-e="reps" inputmode="numeric" value="${esc(fmtNum(s.reps, 0))}"></label>`}
    </div>
    <div class="row">
      <button class="btn btn-danger" data-del>Delete</button>
      <button class="btn btn-primary grow" data-save>Save</button>
    </div>`);

  $('[data-save]', sheet).onclick = async (e) => {
    const btn = e.currentTarget;
    const body = {};
    for (const input of $$('[data-e]', sheet)) {
      const v = num(input.value);
      if (Number.isNaN(v)) return toast('Enter valid numbers.', { error: true });
      body[input.dataset.e] = v;
    }
    if (cardio ? !body.minutes : !body.reps) return toast(cardio ? 'Minutes are required.' : 'Reps are required.', { error: true });
    btn.disabled = true;
    const updated = await attempt(() => api('PATCH', `/api/sets/${setId}`, body));
    btn.disabled = false;
    if (!updated) return;
    Object.assign(s, updated);
    closeSheet();
    const card = $(`[data-ex="${s.exercise_id}"]`, view);
    if (card) renderSets(view, st, s.exercise_id, card);
    updateSummary(view, st);
  };
  $('[data-del]', sheet).onclick = async (e) => {
    const btn = e.currentTarget;
    btn.disabled = true;
    const ok = await attempt(() => api('DELETE', `/api/sets/${setId}`));
    if (!ok) { btn.disabled = false; return; }
    st.sets = st.sets.filter((x) => x.id !== setId);
    closeSheet();
    const card = $(`[data-ex="${s.exercise_id}"]`, view);
    if (card) renderSets(view, st, s.exercise_id, card);
    updateSummary(view, st);
  };
}

/* ----- Exercise picker ----- */

async function openExercisePicker(view, st) {
  const sheet = openSheet('<div class="row"><div class="spinner muted"></div><span class="muted">Loading exercises</span></div>');
  const all = await attempt(() => loadExercises());
  if (!all) { closeSheet(); return; }
  showPicker(view, st, sheet, all);
}

function showPicker(view, st, sheet, all) {
  sheet.innerHTML = `
    <div class="sheet-handle"></div>
    <h2 class="g-sheet-title">Add exercise</h2>
    <input class="input g-search" data-q type="search" placeholder="Search name or muscle" autocomplete="off" aria-label="Search exercises">
    <div class="g-pick" data-results></div>`;
  const q = $('[data-q]', sheet);
  const results = $('[data-results]', sheet);

  const paint = () => {
    const text = q.value.trim();
    const low = text.toLowerCase();
    const list = all.filter((e) => !low || e.name.toLowerCase().includes(low) || (e.muscle || '').toLowerCase().includes(low));
    const exact = all.some((e) => e.name.toLowerCase() === low);
    const groups = new Map();
    for (const e of list) {
      const m = e.muscle || 'Other';
      if (!groups.has(m)) groups.set(m, []);
      groups.get(m).push(e);
    }
    let html = '';
    if (text && !exact) {
      html += `<button class="btn g-create" data-create>${ICON_PLUS} Create "${esc(text)}"</button>`;
    }
    for (const [muscle, items] of [...groups].sort((a, b) => a[0].localeCompare(b[0]))) {
      html += `<div class="subtitle g-group">${esc(muscle)}</div>`;
      html += items.map((e) => `<button class="list-item g-pick-item" data-pick="${e.id}">
        <span class="grow">${esc(e.name)}</span>${e.kind === 'cardio' ? '<span class="g-pill">Cardio</span>' : ''}</button>`).join('');
    }
    if (!html) html = '<div class="empty">No exercises yet. Type a name to create one.</div>';
    results.innerHTML = html;
    for (const b of $$('[data-pick]', results)) {
      b.onclick = () => chooseExercise(view, st, all.find((e) => e.id === Number(b.dataset.pick)));
    }
    const create = $('[data-create]', results);
    if (create) create.onclick = () => askKind(view, st, sheet, all, text);
  };
  q.oninput = paint;
  paint();
}

function askKind(view, st, sheet, all, name) {
  sheet.innerHTML = `
    <div class="sheet-handle"></div>
    <h2 class="g-sheet-title">New exercise</h2>
    <p class="muted">What kind of exercise is "${esc(name)}"?</p>
    <button class="btn btn-primary btn-block g-kind" data-kind="strength">Strength (weight × reps)</button>
    <button class="btn btn-block g-kind" data-kind="cardio">Cardio (minutes, distance)</button>
    <button class="btn btn-ghost btn-block" data-cancel>Back</button>`;
  $('[data-cancel]', sheet).onclick = () => showPicker(view, st, sheet, all);
  for (const b of $$('[data-kind]', sheet)) {
    b.onclick = async () => {
      for (const x of $$('button', sheet)) x.disabled = true;
      const ex = await attempt(() => api('POST', '/api/exercises', { name, kind: b.dataset.kind }));
      if (!ex) { for (const x of $$('button', sheet)) x.disabled = false; return; }
      exerciseCache = null;
      chooseExercise(view, st, ex);
    };
  }
}

function chooseExercise(view, st, ex) {
  closeSheet();
  if (!ex) return;
  const existing = $(`[data-ex="${ex.id}"]`, view);
  if (existing) {
    existing.scrollIntoView({ behavior: 'smooth', block: 'center' });
    existing.classList.add('g-highlight');
    setTimeout(() => existing.classList.remove('g-highlight'), 1200);
    return;
  }
  st.exercises.set(ex.id, ex);
  st.order.push(ex.id);
  const list = pendingExercises.get(st.id) || [];
  list.push(ex);
  pendingExercises.set(st.id, list);
  const card = buildCard(view, st, ex.id);
  $('[data-cards]', view).append(card);
  updateSummary(view, st);
  card.scrollIntoView({ behavior: 'smooth', block: 'center' });
  loadLast(view, st, ex.id);
}

/* =====================================================================
   Exercise history
   ===================================================================== */

export async function renderExercise(view, params) {
  const id = Number(params[0]);
  view.innerHTML = '<div class="row"><div class="spinner muted"></div></div>';
  const [settings, data] = await Promise.all([getSettings(), api('GET', `/api/exercises/${id}/history`)]);
  const ex = data.exercise;
  const sessions = data.sessions || [];
  const cardio = ex.kind === 'cardio';
  const wUnit = esc(settings.weight_unit);
  const dUnit = esc(settings.distance_unit || '');

  const allSets = sessions.flatMap((s) => s.sets);
  const maxOf = (arr, f) => arr.reduce((m, s) => Math.max(m, Number(f(s)) || 0), 0);

  let bests = '';
  if (allSets.length) {
    if (cardio) {
      const mins = maxOf(allSets, (s) => s.minutes);
      const dist = maxOf(allSets, (s) => s.distance);
      bests = `${best('Longest', mins ? `${fmtNum(mins)} min` : '-')}${best('Farthest', dist ? `${fmtNum(dist)} ${dUnit}` : '-')}`;
    } else {
      const heavy = maxOf(allSets, (s) => s.weight);
      const e1rm = maxOf(allSets, (s) => (s.weight && s.reps ? s.weight * (1 + s.reps / 30) : 0));
      bests = `${best('Heaviest', heavy ? `${fmtNum(heavy)} ${wUnit}` : '-')}${best('Est. 1RM', e1rm ? `${fmtNum(e1rm)} ${wUnit}` : '-')}`;
    }
  }

  view.innerHTML = `
    ${backHeader(`<h1 class="title g-ex-title">${esc(ex.name)}</h1>${ex.muscle ? `<div class="muted">${esc(ex.muscle)}</div>` : ''}`)}
    ${bests ? `<div class="subtitle">Personal bests</div><div class="g-bests">${bests}</div>` : ''}
    <div data-chart></div>
    <div class="subtitle">History</div>
    ${sessions.length ? sessions.map((s) => `
      <a class="card g-session" href="#workout/${s.workout_id}">
        <div class="row between"><strong>${esc(fmtDate(s.date))}</strong><span class="muted small">${s.sets.length} sets</span></div>
        <div class="g-session-sets num">${s.sets.map((x, i) => `<div><span class="g-set-n">${i + 1}</span> ${esc(setText(x, ex.kind, settings, true))}</div>`).join('')}</div>
      </a>`).join('') : '<div class="card empty">Not logged yet.</div>'}`;

  $('[data-back]', view).onclick = () => history.back();

  // Progress chart: one point per session, oldest first, with a metric switcher.
  const maxIn = (s, f) => s.sets.reduce((m, x) => Math.max(m, Number(f(x)) || 0), 0);
  const sumIn = (s, f) => s.sets.reduce((m, x) => m + (Number(f(x)) || 0), 0);
  const metrics = cardio
    ? [
        { label: 'Distance', unit: dUnit, value: (s) => sumIn(s, (x) => x.distance) },
        { label: 'Minutes', unit: 'min', value: (s) => sumIn(s, (x) => x.minutes) },
      ]
    : [
        { label: 'Top weight', unit: wUnit, value: (s) => maxIn(s, (x) => x.weight) },
        { label: 'Est. 1RM', unit: wUnit, value: (s) => maxIn(s, (x) => (x.weight && x.reps ? x.weight * (1 + x.reps / 30) : 0)) },
        { label: 'Volume', unit: wUnit, value: (s) => sumIn(s, (x) => (x.weight || 0) * (x.reps || 0)) },
        { label: 'Reps', unit: 'reps', value: (s) => sumIn(s, (x) => x.reps) },
      ];
  const ordered = [...sessions].reverse();
  const usable = metrics.filter((m) => ordered.filter((s) => m.value(s) > 0).length >= 2);
  const chartBox = $('[data-chart]', view);
  if (usable.length) {
    let current = usable[0];
    const draw = () => {
      const points = ordered.map((s) => ({ date: s.date, value: current.value(s) })).filter((p) => p.value > 0);
      chartBox.innerHTML = `
        <div class="subtitle">Progress</div>
        <div class="card g-chart">
          <div class="chips">${usable.map((m, i) => `<button class="chip${m === current ? ' active' : ''}" data-metric="${i}">${esc(m.label)}</button>`).join('')}</div>
          ${lineChart(points, current.unit)}
        </div>`;
      for (const chip of chartBox.querySelectorAll('[data-metric]')) {
        chip.onclick = () => { current = usable[Number(chip.dataset.metric)]; draw(); };
      }
    };
    draw();
  }
}

/** Inline SVG line chart. points: [{date, value}] oldest first (at least 2). `unit` is already escaped. */
function lineChart(points, unit) {
  const W = 320, H = 130, padX = 8, top = 22, bottom = 18;
  const values = points.map((p) => p.value);
  const lo = Math.min(...values), hi = Math.max(...values);
  const span = hi - lo || 1;
  const x = (i) => padX + (i * (W - padX * 2)) / (points.length - 1);
  const y = (v) => top + (1 - (v - lo) / span) * (H - top - bottom);
  const line = points.map((p, i) => `${i ? 'L' : 'M'}${x(i).toFixed(1)} ${y(p.value).toFixed(1)}`).join(' ');
  const area = `${line} L${x(points.length - 1).toFixed(1)} ${H - bottom} L${x(0).toFixed(1)} ${H - bottom} Z`;
  const first = points[0], last = points[points.length - 1];
  const change = last.value - first.value;
  const sign = change > 0 ? '+' : '';
  return `
    <div class="row between small">
      <span class="muted">${esc(fmtNum(lo))} – ${esc(fmtNum(hi))} ${unit}</span>
      <strong class="${change >= 0 ? 'g-up' : 'g-down'}">${sign}${esc(fmtNum(change))} ${unit}</strong>
    </div>
    <svg class="g-chart-svg" viewBox="0 0 ${W} ${H}" role="img" aria-label="Progress over time">
      <path class="g-chart-area" d="${area}"/>
      <path class="g-chart-line" d="${line}"/>
      ${points.map((p, i) => `<circle class="g-chart-dot" cx="${x(i).toFixed(1)}" cy="${y(p.value).toFixed(1)}" r="${i === points.length - 1 ? 4 : 2.5}"/>`).join('')}
      <text class="g-chart-label" x="${x(points.length - 1).toFixed(1)}" y="${Math.max(12, y(last.value) - 8).toFixed(1)}" text-anchor="end">${esc(fmtNum(last.value))}</text>
      <text class="g-chart-axis" x="${padX}" y="${H - 4}">${esc(fmtDate(first.date))}</text>
      <text class="g-chart-axis" x="${W - padX}" y="${H - 4}" text-anchor="end">${esc(fmtDate(last.date))}</text>
    </svg>`;
}

function best(label, value) {
  return `<div class="card g-best"><div class="muted small">${esc(label)}</div><div class="g-best-v num">${value}</div></div>`;
}

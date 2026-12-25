// Routines (#routines): saved workouts to start from. Edit name, exercise order, set counts, supersets.
// "Build" asks the AI to draft routines from a goal; each draft opens in the same editor and nothing is
// saved (not even a proposed new exercise) until Mel taps Save there.
import { api, esc, $, $$, toast, attempt, openSheet, closeSheet, confirmSheet, todayStr, fmtDate, fmtNum, navigate, gymW } from '../core.js';
import { ICON, plural, setText, backHeader, pickExercise, loadExercises, invalidateExercises } from './common.js';
import { tidySupersets, moveInList, toggleLink, supersetLabels } from './superset.js';
import { MIC_ICON, canDictate, wireMic, abortDictation } from '../dictate.js';

/** The last AI draft, kept while the app is open so closing a sheet by accident loses nothing. */
let draft = null; // { request, note, routines: [{ name, note, exercises, saved }] }

export async function renderRoutines(view) {
  view.innerHTML = '<div class="row"><div class="spinner muted"></div></div>';
  const { routines } = await api('GET', '/api/routines');
  const pending = draft ? draft.routines.filter((r) => !r.saved).length : 0;
  view.innerHTML = `
    ${backHeader('<h1 class="title">Routines</h1>', `
      <button class="btn g-head-btn g-build-btn" data-build>${ICON.spark} Build</button>
      <button class="btn g-head-btn" data-new>${ICON.plus} New</button>`)}
    ${pending ? `<button class="card g-draft-back" data-draft>
      <span class="grow"><span class="subtitle">AI draft</span><br>${plural(pending, 'routine')} not saved yet</span><span class="g-next-go">Open</span>
    </button>` : ''}
    ${routines.length ? routines.map(card).join('') : `<div class="card empty">No routines yet.<br>
      Finish a workout and choose "Save as routine", tap New to build one, or Build to have one drafted for you.</div>`}`;
  $('[data-back]', view).onclick = () => navigate('#gym');
  const reload = () => renderRoutines(view);
  $('[data-new]', view).onclick = () => openEditor({ id: null, name: '', exercises: [] }, reload);
  $('[data-build]', view).onclick = () => (pending ? openDraft(reload) : openBuilder(reload));
  const back = $('[data-draft]', view);
  if (back) back.onclick = () => openDraft(reload);
  for (const b of $$('[data-start]', view)) {
    b.onclick = async () => {
      b.disabled = true;
      const w = await attempt(() => api('POST', '/api/workouts', { date: todayStr(), routine_id: Number(b.dataset.start) }));
      if (w) navigate(`#workout/${w.id}`);
      else b.disabled = false;
    };
  }
  for (const b of $$('[data-edit]', view)) {
    b.onclick = () => openEditor(structuredClone(routines.find((r) => r.id === Number(b.dataset.edit))), reload);
  }
}

function setsSummary(x) {
  const work = x.sets.filter((s) => !s.warmup);
  const warm = x.sets.length - work.length;
  if (!work.length) return warm ? `${warm} warm-up` : 'no sets planned';
  const first = work[0];
  const same = work.every((s) => s.reps === first.reps && s.weight === first.weight && s.minutes === first.minutes && s.distance === first.distance);
  if (x.kind === 'cardio') return first.minutes || first.distance ? setText(first, 'cardio') : plural(work.length, 'set');
  const body = same && first.reps ? `${work.length}×${first.reps}${first.weight ? ` @ ${fmtNum(gymW(first.weight), 2)}` : ''}` : plural(work.length, 'set');
  return `${body}${warm ? ` +${warm}W` : ''}`;
}

function card(r) {
  const labels = supersetLabels(r.exercises);
  return `<section class="card g-routine">
    <div class="row between">
      <div class="grow">
        <div class="g-rt-name">${esc(r.name)}</div>
        <div class="muted small">${plural(r.exercises.length, 'exercise')} · ${r.times_done ? `${r.times_done}× · last ${esc(fmtDate(r.last_date).replace(/^\w+, /, ''))}` : 'not done yet'}</div>
      </div>
      <button class="btn" data-edit="${r.id}">Edit</button>
      <button class="btn btn-primary" data-start="${r.id}" ${r.exercises.length ? '' : 'disabled'}>Start</button>
    </div>
    <div class="g-rt-list small">${r.exercises.map((x, i) => `<span${x.archived ? ' class="muted"' : ''}>${labels[i] ? `<b class="g-ss-mark num">${labels[i]}</b> ` : ''}${esc(x.name)} <span class="muted num">${esc(setsSummary(x))}</span></span>`).join('')}</div>
  </section>`;
}

/* ---------- AI routine builder ---------- */

function openBuilder(onDone, text = '') {
  const sheet = openSheet(`
    <h2 class="g-sheet-title">Build me a routine</h2>
    <p class="muted small">Describe what you want: days, time, focus, kit, anything that hurts. The draft uses your exercise library and recent weights; you review every routine before it is saved.</p>
    <div class="g-say">
      <textarea class="textarea g-say-text" data-text rows="3" maxlength="1500" placeholder="e.g. 3-day push pull legs, 45 minutes each, go easy on my left shoulder">${esc(text)}</textarea>
      <button class="btn btn-icon g-mic" data-mic type="button" aria-label="Dictate" aria-pressed="false" ${canDictate ? '' : 'hidden'}>${MIC_ICON}</button>
    </div>
    <div class="row">
      <button class="btn grow" data-cancel>Cancel</button>
      <button class="btn btn-primary grow" data-go>Draft it</button>
    </div>`, { onClose: abortDictation });
  const input = $('[data-text]', sheet);
  wireMic($('[data-mic]', sheet), input);
  input.focus();
  $('[data-cancel]', sheet).onclick = closeSheet;
  const go = $('[data-go]', sheet);
  go.onclick = async () => {
    const request = input.value.trim();
    if (!request) { toast('Describe the routine you want first.', { error: true }); return; }
    abortDictation();
    go.disabled = true;
    go.innerHTML = '<span class="spinner"></span> Drafting';
    const res = await attempt(() => api('POST', '/api/routines/draft', { text: request, today: todayStr() }));
    if (!sheet.isConnected) return;
    go.disabled = false;
    go.textContent = 'Draft it';
    if (!res) return;
    if (!res.routines.length) { toast(res.note || 'No routine came out of that. Try describing it differently.', { error: true }); return; }
    draft = { request, note: res.note, routines: res.routines.map((r) => ({ ...r, saved: false })) };
    openDraft(onDone);
  };
}

function openDraft(onDone) {
  if (!draft) { openBuilder(onDone); return; }
  const sheet = openSheet(`
    <h2 class="g-sheet-title">Drafted ${plural(draft.routines.length, 'routine')}</h2>
    ${draft.note ? `<div class="g-rv-note small">${esc(draft.note)}</div>` : ''}
    <div class="stack g-drafts">${draft.routines.map((r, i) => `
      <section class="g-draft${r.saved ? ' saved' : ''}">
        <div class="row between">
          <div class="grow"><div class="g-rt-name">${esc(r.name)}</div>${r.note ? `<div class="muted small">${esc(r.note)}</div>` : ''}</div>
          ${r.saved ? `<span class="g-pill done">Saved</span>` : `<button class="btn btn-primary g-draft-go" data-review="${i}">Review</button>`}
        </div>
        <div class="g-rt-list small">${r.exercises.map((x) => `<span>${esc(x.name)}${x.is_new ? ' <span class="g-pill">new</span>' : ''} <span class="muted num">${esc(setsSummary(x))}</span></span>`).join('')}</div>
      </section>`).join('')}
    </div>
    ${draft.routines.some((r) => r.exercises.some((x) => x.is_new)) ? '<p class="muted small"><span class="g-pill">new</span> exercises are not in your library yet; saving the routine creates them.</p>' : ''}
    <div class="row">
      <button class="btn" data-discard>Discard</button>
      <button class="btn grow" data-again>Ask again</button>
      <button class="btn grow" data-done>Done</button>
    </div>`);
  for (const b of $$('[data-review]', sheet)) {
    b.onclick = () => {
      const i = Number(b.dataset.review);
      const r = draft.routines[i];
      openEditor(
        { id: null, name: r.name, exercises: structuredClone(r.exercises) },
        () => { r.saved = true; onDone(); if (draft.routines.some((x) => !x.saved)) openDraft(onDone); else draft = null; },
        { onBack: () => openDraft(onDone) },
      );
    };
  }
  $('[data-discard]', sheet).onclick = () => { draft = null; closeSheet(); onDone(); };
  $('[data-again]', sheet).onclick = () => openBuilder(onDone, draft.request);
  $('[data-done]', sheet).onclick = () => { closeSheet(); onDone(); };
}

/* ---------- editor ---------- */

/** Create the exercises a draft proposed (only when the routine is saved). Mutates the rows. */
async function createNewExercises(list) {
  for (const x of list) {
    if (x.exercise_id) continue;
    try {
      const ex = await api('POST', '/api/exercises', { name: x.name, muscle: x.muscle || '', kind: x.kind || 'strength' });
      x.exercise_id = ex.id;
    } catch (err) {
      const found = (await loadExercises(true)).find((e) => e.name.toLowerCase() === x.name.toLowerCase());
      if (!found) throw err;
      x.exercise_id = found.id;
    }
    x.is_new = false;
    invalidateExercises();
  }
}

/**
 * Editor sheet. `r` is a working copy: { id|null, name, exercises: [{exercise_id|null, name, kind, muscle, is_new?, sets}] }.
 * onSaved(routine) after a save. `onBack` (drafts) adds a Back button that returns to the draft list.
 */
function openEditor(r, onSaved, { onBack } = {}) {
  const sheet = openSheet(`
    <h2 class="g-sheet-title">${r.id ? 'Edit routine' : onBack ? 'Review draft' : 'New routine'}</h2>
    <input class="input" data-name maxlength="80" placeholder="Routine name" value="${esc(r.name)}" aria-label="Routine name">
    <div class="list g-rt-edit" data-list></div>
    <button class="btn btn-block g-add-ex" data-add>${ICON.plus} Add exercise</button>
    <div class="row">
      ${r.id ? '<button class="btn btn-danger" data-delete>Delete</button>' : ''}
      ${onBack ? '<button class="btn" data-goback>Back</button>' : ''}
      <button class="btn btn-primary grow" data-save>Save</button>
    </div>`);
  const nameEl = $('[data-name]', sheet);
  nameEl.oninput = () => { r.name = nameEl.value; };

  const paint = () => {
    const list = $('[data-list]', sheet);
    r.exercises = tidySupersets(r.exercises);
    const labels = supersetLabels(r.exercises);
    list.innerHTML = r.exercises.map((x, i) => {
      const work = x.sets.filter((s) => !s.warmup).length;
      const linked = x.superset != null && r.exercises[i + 1]?.superset === x.superset;
      return `<div class="g-rt-row${linked ? ' linked' : ''}">
        <div class="g-rt-move">
          <button class="btn btn-ghost g-mini" data-up="${i}" ${moveInList(r.exercises, i, -1) ? '' : 'disabled'} aria-label="Move up">${ICON.up}</button>
          <button class="btn btn-ghost g-mini" data-down="${i}" ${moveInList(r.exercises, i, 1) ? '' : 'disabled'} aria-label="Move down">${ICON.down}</button>
        </div>
        <div class="grow g-rt-ex"><div>${labels[i] ? `<b class="g-ss-mark num">${labels[i]}</b> ` : ''}${esc(x.name)}${x.is_new ? ' <span class="g-pill">new</span>' : ''}</div><div class="muted small num">${esc(setsSummary(x))}</div></div>
        <button class="btn g-mini" data-less="${i}" ${work ? '' : 'disabled'} aria-label="One set less">${ICON.minus}</button>
        <span class="num g-rt-n">${work}</span>
        <button class="btn g-mini" data-more="${i}" aria-label="One set more">${ICON.plus}</button>
        <button class="btn btn-ghost g-mini" data-rm="${i}" aria-label="Remove ${esc(x.name)}">${ICON.x}</button>
      </div>${i < r.exercises.length - 1 ? `<button class="g-rt-link small${linked ? ' on' : ''}" data-link="${i}" aria-pressed="${linked}"
        aria-label="${esc(`Superset ${x.name} with ${r.exercises[i + 1].name}`)}">${ICON.link}<span>${linked ? 'Superset' : 'Link as superset'}</span></button>` : ''}`;
    }).join('') || '<div class="muted small">No exercises yet.</div>';
    const move = (i, dir) => { r.exercises = moveInList(r.exercises, i, dir) || r.exercises; paint(); };
    for (const b of $$('[data-link]', list)) b.onclick = () => { r.exercises = toggleLink(r.exercises, Number(b.dataset.link)); paint(); };
    for (const b of $$('[data-up]', list)) b.onclick = () => move(Number(b.dataset.up), -1);
    for (const b of $$('[data-down]', list)) b.onclick = () => move(Number(b.dataset.down), 1);
    for (const b of $$('[data-rm]', list)) b.onclick = () => { r.exercises.splice(Number(b.dataset.rm), 1); paint(); };
    for (const b of $$('[data-more]', list)) {
      b.onclick = () => {
        const x = r.exercises[Number(b.dataset.more)];
        const work = x.sets.filter((s) => !s.warmup);
        const tpl = work[work.length - 1] || { weight: null, reps: null, minutes: null, distance: null };
        x.sets.push({ ...tpl, warmup: false });
        paint();
      };
    }
    for (const b of $$('[data-less]', list)) {
      b.onclick = () => {
        const x = r.exercises[Number(b.dataset.less)];
        for (let k = x.sets.length - 1; k >= 0; k--) if (!x.sets[k].warmup) { x.sets.splice(k, 1); break; }
        paint();
      };
    }
  };
  paint();

  $('[data-add]', sheet).onclick = () => {
    const reopen = () => { if (location.hash === '#routines') openEditor(r, onSaved, { onBack }); };
    pickExercise({
      title: 'Add to routine',
      exclude: new Set(r.exercises.map((x) => x.exercise_id).filter(Boolean)),
      onPick: (ex) => {
        // Empty targets: the workout pre-fills them from the last time this exercise was done.
        const blank = { weight: null, reps: null, minutes: null, distance: null, warmup: false };
        r.exercises.push({ exercise_id: ex.id, name: ex.name, kind: ex.kind, muscle: ex.muscle, sets: [blank, { ...blank }, { ...blank }] });
        reopen();
      },
      onCancel: reopen,
    });
  };
  const goBack = $('[data-goback]', sheet);
  if (goBack) goBack.onclick = onBack;
  $('[data-save]', sheet).onclick = async (e) => {
    const btn = e.currentTarget;
    btn.disabled = true;
    const saved = await attempt(async () => {
      await createNewExercises(r.exercises);
      const body = { name: nameEl.value, exercises: r.exercises.map((x) => ({ exercise_id: x.exercise_id, sets: x.sets, superset: x.superset ?? null })) };
      return r.id ? api('PATCH', `/api/routines/${r.id}`, body) : api('POST', '/api/routines', body);
    });
    if (!saved) { btn.disabled = false; paint(); return; }
    closeSheet();
    toast(`Routine "${saved.name}" saved`);
    onSaved(saved);
  };
  const del = $('[data-delete]', sheet);
  if (del) {
    del.onclick = async () => {
      const yes = await confirmSheet(`Delete the routine "${r.name}"? Past workouts are kept.`);
      if (!yes) { openEditor(r, onSaved); return; }
      if (await attempt(() => api('DELETE', `/api/routines/${r.id}`))) { toast('Routine deleted'); onSaved(); }
    };
  }
}

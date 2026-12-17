// Routines (#routines): saved workouts to start from. Edit name, exercise order, set counts.
import { api, esc, $, $$, toast, attempt, openSheet, closeSheet, confirmSheet, todayStr, fmtDate, fmtNum, navigate } from '../core.js';
import { ICON, plural, setText, backHeader, pickExercise } from './common.js';

export async function renderRoutines(view) {
  view.innerHTML = '<div class="row"><div class="spinner muted"></div></div>';
  const { routines } = await api('GET', '/api/routines');
  view.innerHTML = `
    ${backHeader('<h1 class="title">Routines</h1>', `<button class="btn g-head-btn" data-new>${ICON.plus} New</button>`)}
    ${routines.length ? routines.map(card).join('') : `<div class="card empty">No routines yet.<br>
      Finish a workout and choose "Save as routine", or tap New to build one.</div>`}`;
  $('[data-back]', view).onclick = () => navigate('#gym');
  const reload = () => renderRoutines(view);
  $('[data-new]', view).onclick = () => openEditor({ id: null, name: '', exercises: [] }, reload);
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
  const body = same && first.reps ? `${work.length}×${first.reps}${first.weight ? ` @ ${fmtNum(first.weight, 2)}` : ''}` : plural(work.length, 'set');
  return `${body}${warm ? ` +${warm}W` : ''}`;
}

function card(r) {
  return `<section class="card g-routine">
    <div class="row between">
      <div class="grow">
        <div class="g-rt-name">${esc(r.name)}</div>
        <div class="muted small">${plural(r.exercises.length, 'exercise')} · ${r.times_done ? `${r.times_done}× · last ${esc(fmtDate(r.last_date).replace(/^\w+, /, ''))}` : 'not done yet'}</div>
      </div>
      <button class="btn" data-edit="${r.id}">Edit</button>
      <button class="btn btn-primary" data-start="${r.id}" ${r.exercises.length ? '' : 'disabled'}>Start</button>
    </div>
    <div class="g-rt-list small">${r.exercises.map((x) => `<span${x.archived ? ' class="muted"' : ''}>${esc(x.name)} <span class="muted num">${esc(setsSummary(x))}</span></span>`).join('')}</div>
  </section>`;
}

/** Editor sheet. `r` is a working copy: { id|null, name, exercises: [{exercise_id, name, kind, sets}] }. */
function openEditor(r, onSaved) {
  const sheet = openSheet(`
    <h2 class="g-sheet-title">${r.id ? 'Edit routine' : 'New routine'}</h2>
    <input class="input" data-name maxlength="80" placeholder="Routine name" value="${esc(r.name)}" aria-label="Routine name">
    <div class="list g-rt-edit" data-list></div>
    <button class="btn btn-block g-add-ex" data-add>${ICON.plus} Add exercise</button>
    <div class="row">
      ${r.id ? '<button class="btn btn-danger" data-delete>Delete</button>' : ''}
      <button class="btn btn-primary grow" data-save>Save</button>
    </div>`);
  const nameEl = $('[data-name]', sheet);
  nameEl.oninput = () => { r.name = nameEl.value; };

  const paint = () => {
    const list = $('[data-list]', sheet);
    list.innerHTML = r.exercises.map((x, i) => {
      const work = x.sets.filter((s) => !s.warmup).length;
      const warm = x.sets.length - work;
      return `<div class="g-rt-row">
        <div class="g-rt-move">
          <button class="btn btn-ghost g-mini" data-up="${i}" ${i === 0 ? 'disabled' : ''} aria-label="Move up">${ICON.up}</button>
          <button class="btn btn-ghost g-mini" data-down="${i}" ${i === r.exercises.length - 1 ? 'disabled' : ''} aria-label="Move down">${ICON.down}</button>
        </div>
        <div class="grow g-rt-ex"><div>${esc(x.name)}</div><div class="muted small">${warm ? `${warm} warm-up + ` : ''}${plural(work, 'set')}</div></div>
        <button class="btn g-mini" data-less="${i}" ${work ? '' : 'disabled'} aria-label="One set less">${ICON.minus}</button>
        <span class="num g-rt-n">${work}</span>
        <button class="btn g-mini" data-more="${i}" aria-label="One set more">${ICON.plus}</button>
        <button class="btn btn-ghost g-mini" data-rm="${i}" aria-label="Remove ${esc(x.name)}">${ICON.x}</button>
      </div>`;
    }).join('') || '<div class="muted small">No exercises yet.</div>';
    const swap = (i, j) => { [r.exercises[i], r.exercises[j]] = [r.exercises[j], r.exercises[i]]; paint(); };
    for (const b of $$('[data-up]', list)) b.onclick = () => swap(Number(b.dataset.up), Number(b.dataset.up) - 1);
    for (const b of $$('[data-down]', list)) b.onclick = () => swap(Number(b.dataset.down), Number(b.dataset.down) + 1);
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
    const reopen = () => { if (location.hash === '#routines') openEditor(r, onSaved); };
    pickExercise({
      title: 'Add to routine',
      exclude: new Set(r.exercises.map((x) => x.exercise_id)),
      onPick: (ex) => {
        // Empty targets: the workout pre-fills them from the last time this exercise was done.
        const blank = { weight: null, reps: null, minutes: null, distance: null, warmup: false };
        r.exercises.push({ exercise_id: ex.id, name: ex.name, kind: ex.kind, sets: [blank, { ...blank }, { ...blank }] });
        reopen();
      },
      onCancel: reopen,
    });
  };
  $('[data-save]', sheet).onclick = async (e) => {
    const body = { name: nameEl.value, exercises: r.exercises.map((x) => ({ exercise_id: x.exercise_id, sets: x.sets })) };
    e.currentTarget.disabled = true;
    const saved = await attempt(() => (r.id ? api('PATCH', `/api/routines/${r.id}`, body) : api('POST', '/api/routines', body)));
    if (!saved) { e.currentTarget.disabled = false; return; }
    closeSheet();
    toast('Routine saved');
    onSaved();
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

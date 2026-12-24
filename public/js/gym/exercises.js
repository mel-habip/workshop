// Exercise library (#exercises) and one exercise's history and progress (#exercise/ID).
import { api, esc, $, $$, toast, attempt, openSheet, closeSheet, fmtDate, fmtNum, todayStr, addDays, navigate, gymUnit, gymW } from '../core.js';
import { ICON, MUSCLES, REST_CHOICES, plural, e1rm, setText, prBadge, backHeader, loadExercises, invalidateExercises } from './common.js';
import { lineChart } from './charts.js';

/* =====================================================================
   Library
   ===================================================================== */

let libFilter = { q: '', muscle: 'All' }; // kept while the app is open

export async function renderLibrary(view) {
  view.innerHTML = '<div class="row"><div class="spinner muted"></div></div>';
  const all = await loadExercises(true);
  const muscles = [...new Set(all.filter((e) => !e.archived).map((e) => e.muscle || 'Other'))].sort();
  const chips = ['All', ...muscles, ...(all.some((e) => e.archived) ? ['Archived'] : [])];
  if (!chips.includes(libFilter.muscle)) libFilter.muscle = 'All';

  view.innerHTML = `
    ${backHeader('<h1 class="title">Exercises</h1>', `<button class="btn g-head-btn" data-new>${ICON.plus} New</button>`)}
    <div class="g-searchwrap">${ICON.search}<input class="input g-hist-q" data-q type="search" placeholder="Search exercises" value="${esc(libFilter.q)}" aria-label="Search exercises"></div>
    <div class="chips" data-chips>${chips.map((c) => `<button class="chip${c === libFilter.muscle ? ' active' : ''}" data-m="${esc(c)}">${esc(c)}</button>`).join('')}</div>
    <div class="muted small" data-count></div>
    <div data-list></div>`;
  $('[data-back]', view).onclick = () => navigate('#gym');
  $('[data-new]', view).onclick = () => openExerciseSheet(null, (ex) => navigate(`#exercise/${ex.id}`));

  const listEl = $('[data-list]', view);
  const paint = () => {
    const low = libFilter.q.trim().toLowerCase();
    const list = all.filter((e) => {
      if (libFilter.muscle === 'Archived' ? !e.archived : e.archived) return false;
      if (libFilter.muscle !== 'All' && libFilter.muscle !== 'Archived' && (e.muscle || 'Other') !== libFilter.muscle) return false;
      return !low || e.name.toLowerCase().includes(low) || (e.muscle || '').toLowerCase().includes(low);
    });
    $('[data-count]', view).textContent = plural(list.length, 'exercise');
    listEl.innerHTML = list.length ? `<div class="card g-hist-card">${list.map(libRow).join('')}</div>` : '<div class="card empty">No exercises match.</div>';
  };
  $('[data-q]', view).oninput = (e) => { libFilter.q = e.target.value; paint(); };
  for (const b of $$('[data-m]', view)) {
    b.onclick = () => {
      libFilter.muscle = b.dataset.m;
      for (const x of $$('[data-m]', view)) x.classList.toggle('active', x === b);
      paint();
    };
  }
  paint();
}

function bestText(e) {
  if (e.kind === 'cardio') {
    if (e.best_distance) return `${fmtNum(e.best_distance, 2)} km`;
    return e.best_minutes ? `${fmtNum(e.best_minutes)} min` : '';
  }
  if (e.best_weight) return `${fmtNum(gymW(e.best_weight), 2)} ${gymUnit()}`;
  return e.best_reps ? `${e.best_reps} reps` : '';
}

function libRow(e) {
  const best = bestText(e);
  return `<a class="g-hist" href="#exercise/${e.id}">
    <div class="grow">
      <div class="g-hist-name">${esc(e.name)}${e.note ? ' <span class="g-note-dot" title="Has a note"></span>' : ''}</div>
      <div class="muted small">${esc(e.muscle || 'Other')}${e.kind === 'cardio' ? ' · cardio' : ''} · ${e.last_date ? esc(fmtDate(e.last_date)) : 'never done'}</div>
    </div>
    <div class="g-hist-stats num small">
      <div>${esc(best)}</div>
      <div class="muted">${e.best_e1rm ? `1RM ~${esc(fmtNum(gymW(e.best_e1rm), 0))}` : e.sessions ? plural(e.sessions, 'session') : '&nbsp;'}</div>
    </div>
  </a>`;
}

/* ---------- create / edit sheet ---------- */

/** Edit (or with ex = null, create) an exercise. onSaved(exercise) after a successful save. */
export function openExerciseSheet(ex, onSaved) {
  const isNew = !ex;
  const locked = !isNew && ex.sessions > 0; // kind is fixed once sets exist
  let kind = ex?.kind || 'strength';
  let rest = ex?.rest_seconds ?? null;
  const sheet = openSheet(`
    <h2 class="g-sheet-title">${isNew ? 'New exercise' : 'Edit exercise'}</h2>
    <label class="field"><span>Name</span><input class="input" data-name maxlength="80" value="${esc(ex?.name || '')}"></label>
    <label class="field"><span>Muscle group</span>
      <input class="input" data-muscle list="g-muscles" maxlength="40" value="${esc(ex?.muscle || '')}" placeholder="e.g. Chest">
      <datalist id="g-muscles">${MUSCLES.map((m) => `<option value="${esc(m)}">`).join('')}</datalist></label>
    <div class="g-seg">
      <button class="chip${kind === 'strength' ? ' active' : ''}" data-kind="strength" ${locked ? 'disabled' : ''}>Strength</button>
      <button class="chip${kind === 'cardio' ? ' active' : ''}" data-kind="cardio" ${locked ? 'disabled' : ''}>Cardio</button>
      ${locked ? '<span class="muted small">Has logged sets</span>' : ''}
    </div>
    <div class="subtitle">Rest timer</div>
    <div class="row wrap g-tight">
      <button class="chip${rest ? '' : ' active'}" data-rest="">Default</button>
      ${REST_CHOICES.map((r) => `<button class="chip${rest === r ? ' active' : ''}" data-rest="${r}">${r}s</button>`).join('')}
    </div>
    <label class="field"><span>Note (shown on the workout card)</span>
      <textarea class="textarea g-note-input" data-note rows="2" maxlength="300" placeholder="e.g. seat 4, grip width">${esc(ex?.note || '')}</textarea></label>
    <div class="row">
      ${isNew ? '' : `<button class="btn" data-archive>${ex.archived ? 'Unarchive' : 'Archive'}</button>`}
      <button class="btn btn-primary grow" data-save>${isNew ? 'Create' : 'Save'}</button>
    </div>
    ${isNew || ex.archived ? '' : '<p class="muted small">Archiving hides it from the picker and the library. Its history is kept.</p>'}`);

  for (const b of $$('[data-kind]', sheet)) {
    b.onclick = () => { kind = b.dataset.kind; for (const x of $$('[data-kind]', sheet)) x.classList.toggle('active', x === b); };
  }
  for (const b of $$('[data-rest]', sheet)) {
    b.onclick = () => { rest = b.dataset.rest ? Number(b.dataset.rest) : null; for (const x of $$('[data-rest]', sheet)) x.classList.toggle('active', x === b); };
  }
  const save = async (extra, btn) => {
    const body = {
      name: $('[data-name]', sheet).value,
      muscle: $('[data-muscle]', sheet).value,
      note: $('[data-note]', sheet).value.trim(),
      rest_seconds: rest,
      ...(locked ? {} : { kind }),
      ...extra,
    };
    btn.disabled = true;
    const saved = await attempt(() => (isNew ? api('POST', '/api/exercises', body) : api('PATCH', `/api/exercises/${ex.id}`, body)));
    btn.disabled = false;
    if (!saved) return;
    invalidateExercises();
    closeSheet();
    toast(isNew ? 'Exercise created' : extra.archived === true ? 'Archived' : extra.archived === false ? 'Restored' : 'Saved');
    onSaved(saved);
  };
  $('[data-save]', sheet).onclick = (e) => save({}, e.currentTarget);
  const arch = $('[data-archive]', sheet);
  if (arch) arch.onclick = (e) => save({ archived: !ex.archived }, e.currentTarget);
  if (isNew) $('[data-name]', sheet).focus();
}

/* =====================================================================
   One exercise: bests, progress chart, history
   ===================================================================== */

const RANGES = [
  { label: '3M', days: 91 },
  { label: '6M', days: 183 },
  { label: '1Y', days: 365 },
  { label: 'All', days: null },
];

export async function renderExercise(view, params) {
  const id = Number(params[0]);
  view.innerHTML = '<div class="row"><div class="spinner muted"></div></div>';
  const [data, all] = await Promise.all([api('GET', `/api/exercises/${id}/history`), loadExercises()]);
  const ex = data.exercise;
  const stats = all.find((e) => e.id === id) || {};
  const sessions = data.sessions || [];
  const cardio = ex.kind === 'cardio';
  const work = (s) => s.sets.filter((x) => !x.warmup);
  const allWork = sessions.flatMap(work);
  const maxOf = (arr, f) => arr.reduce((m, s) => Math.max(m, Number(f(s)) || 0), 0);

  let bests = '';
  if (allWork.length) {
    if (cardio) {
      bests = best('Longest', maxOf(allWork, (s) => s.minutes), 'min') + best('Farthest', maxOf(allWork, (s) => s.distance), 'km')
        + best('Sessions', sessions.length, '');
    } else {
      const heavy = allWork.reduce((b, s) => ((s.weight || 0) > (b?.weight || 0) ? s : b), null);
      const top = allWork.reduce((b, s) => (e1rm(s.weight, s.reps) > e1rm(b?.weight, b?.reps) ? s : b), null);
      bests = best('Heaviest', gymW(heavy?.weight || 0), gymUnit())
        + best('Est. 1RM', top ? gymW(e1rm(top.weight, top.reps)) : 0, gymUnit(), top ? setText(top, 'strength') : '')
        + best('Most reps', maxOf(allWork, (s) => s.reps), '');
    }
  }

  view.innerHTML = `
    ${backHeader(`<h1 class="title g-ex-title">${esc(ex.name)}</h1><div class="muted small">${esc(ex.muscle || 'Other')}${cardio ? ' · cardio' : ''}${ex.archived ? ' · archived' : ''}${ex.rest_seconds ? ` · rest ${ex.rest_seconds}s` : ''}</div>`,
      '<button class="btn g-head-btn" data-edit>Edit</button>')}
    ${ex.note ? `<div class="g-note">${esc(ex.note)}</div>` : ''}
    ${bests ? `<div class="g-bests">${bests}</div>` : ''}
    <div data-chart></div>
    <div class="row between"><div class="subtitle">History</div><span class="muted small">${plural(sessions.length, 'session')}</span></div>
    <div data-sessions></div>`;

  $('[data-back]', view).onclick = () => history.back();
  $('[data-edit]', view).onclick = () => openExerciseSheet({ ...ex, sessions: stats.sessions ?? sessions.length }, () => renderExercise(view, params));

  // History, paged.
  const sBox = $('[data-sessions]', view);
  let shown = 12;
  const paintSessions = () => {
    sBox.innerHTML = sessions.length ? `${sessions.slice(0, shown).map((s) => {
      let n = 0;
      return `<a class="card g-session" href="#workout/${s.workout_id}">
        <div class="row between"><strong>${esc(fmtDate(s.date))}</strong><span class="muted small">${esc(s.name || '')}</span></div>
        <div class="g-session-sets num">${s.sets.map((x) => `<span class="${x.warmup ? 'warm' : ''}"><span class="g-set-n">${x.warmup ? 'W' : ++n}</span>${esc(setText(x, ex.kind, true))}${prBadge(x.pr)}</span>`).join('')}</div>
      </a>`;
    }).join('')}${sessions.length > shown ? '<button class="btn btn-ghost btn-block" data-more>Show more</button>' : ''}`
      : '<div class="card empty">Not logged yet.</div>';
    const more = $('[data-more]', sBox);
    if (more) more.onclick = () => { shown += 20; paintSessions(); };
  };
  paintSessions();

  // Progress chart: one point per session (working sets only), oldest first, metric and range switches.
  const maxIn = (s, f) => work(s).reduce((m, x) => Math.max(m, Number(f(x)) || 0), 0);
  const sumIn = (s, f) => work(s).reduce((m, x) => m + (Number(f(x)) || 0), 0);
  const metrics = cardio
    ? [
        { label: 'Distance', unit: 'km', value: (s) => sumIn(s, (x) => x.distance) },
        { label: 'Minutes', unit: 'min', value: (s) => sumIn(s, (x) => x.minutes) },
        { label: 'Pace', unit: 'min/km', invert: true, value: (s) => { const d = sumIn(s, (x) => x.distance); return d ? sumIn(s, (x) => x.minutes) / d : 0; } },
      ]
    : [
        { label: 'Est. 1RM', unit: gymUnit(), value: (s) => gymW(maxIn(s, (x) => e1rm(x.weight, x.reps))) },
        { label: 'Top weight', unit: gymUnit(), value: (s) => gymW(maxIn(s, (x) => x.weight)) },
        { label: 'Volume', unit: gymUnit(), value: (s) => gymW(sumIn(s, (x) => (x.weight || 0) * (x.reps || 0))) },
        { label: 'Reps', unit: 'reps', value: (s) => sumIn(s, (x) => x.reps) },
      ];
  const ordered = [...sessions].reverse();
  const usable = metrics.filter((m) => ordered.filter((s) => m.value(s) > 0).length >= 2);
  if (!usable.length) return;
  const spanDays = ordered.length ? (Date.parse(ordered[ordered.length - 1].date) - Date.parse(ordered[0].date)) / 864e5 : 0;
  const ranges = RANGES.filter((r) => r.days === null || r.days < spanDays);
  let current = usable[0];
  let range = ranges[ranges.length - 1];
  const chartBox = $('[data-chart]', view);
  const draw = () => {
    const from = range.days ? addDays(todayStr(), -range.days) : '';
    let points = ordered.filter((s) => s.date >= from).map((s) => ({ date: s.date, value: Math.round(current.value(s) * 10) / 10 })).filter((p) => p.value > 0);
    if (points.length < 2) points = ordered.map((s) => ({ date: s.date, value: Math.round(current.value(s) * 10) / 10 })).filter((p) => p.value > 0).slice(-2);
    chartBox.innerHTML = `
      <div class="card g-chart">
        <div class="g-chart-ctl">
          <div class="chips grow">${usable.map((m, i) => `<button class="chip g-chip-s${m === current ? ' active' : ''}" data-metric="${i}">${esc(m.label)}</button>`).join('')}</div>
          ${ranges.length > 1 ? `<div class="g-seg-s">${ranges.map((r, i) => `<button class="${r === range ? 'active' : ''}" data-range="${i}">${r.label}</button>`).join('')}</div>` : ''}
        </div>
        ${lineChart(points, current.unit, { invertGood: current.invert })}
      </div>`;
    for (const chip of $$('[data-metric]', chartBox)) chip.onclick = () => { current = usable[Number(chip.dataset.metric)]; draw(); };
    for (const b of $$('[data-range]', chartBox)) b.onclick = () => { range = ranges[Number(b.dataset.range)]; draw(); };
  };
  draw();
}

function best(label, value, unit, sub = '') {
  return `<div class="card g-best"><div class="muted small">${esc(label)}</div>
    <div class="g-best-v num">${value ? `${esc(fmtNum(value, 1))}<span class="g-best-u"> ${esc(unit)}</span>` : '-'}</div>
    ${sub ? `<div class="muted small num">${esc(sub)}</div>` : ''}</div>`;
}

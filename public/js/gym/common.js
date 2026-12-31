// Helpers shared by the gym screens: formatting, time, the exercise cache and the exercise picker.
import { api, esc, $, $$, attempt, openSheet, closeSheet, fmtDate, fmtNum, gymUnit, gymW } from '../core.js';

export const ICON = {
  minus: '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M5 12h14"/></svg>',
  plus: '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M12 5v14M5 12h14"/></svg>',
  back: '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M15 5l-7 7 7 7"/></svg>',
  more: '<svg viewBox="0 0 24 24" aria-hidden="true"><circle cx="5" cy="12" r="1.3"/><circle cx="12" cy="12" r="1.3"/><circle cx="19" cy="12" r="1.3"/></svg>',
  check: '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M5 12.5l4.5 4.5L19 7.5"/></svg>',
  up: '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M6 15l6-6 6 6"/></svg>',
  down: '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M6 9l6 6 6-6"/></svg>',
  plates: '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M2 12h3M19 12h3M9 12h6M6.5 7v10M9 5v14M15 5v14M17.5 7v10"/></svg>',
  link: '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M10 14a4 4 0 0 0 5.7 0l3-3a4 4 0 0 0-5.7-5.7l-1 1M14 10a4 4 0 0 0-5.7 0l-3 3A4 4 0 0 0 11 18.7l1-1"/></svg>',
  x: '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M6 6l12 12M18 6L6 18"/></svg>',
  search: '<svg viewBox="0 0 24 24" aria-hidden="true"><circle cx="11" cy="11" r="6"/><path d="M20 20l-4.5-4.5"/></svg>',
  spark: '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M12 3.5l1.9 5.1 5.1 1.9-5.1 1.9-1.9 5.1-1.9-5.1-5.1-1.9 5.1-1.9z"/><path d="M18.5 15.5l.8 2.2 2.2.8-2.2.8-.8 2.2-.8-2.2-2.2-.8 2.2-.8z"/></svg>',
};

export const REST_CHOICES = [60, 90, 120, 180];
export const MUSCLES = ['Chest', 'Back', 'Shoulders', 'Arms', 'Legs', 'Core', 'Cardio'];

/** Parse a number typed by the user (comma decimals allowed). '' -> null, junk -> NaN. */
export function num(v) {
  if (v === '' || v === null || v === undefined) return null;
  const n = Number(String(v).replace(',', '.'));
  return Number.isFinite(n) ? n : NaN;
}

export const plural = (n, word) => `${n} ${word}${n === 1 ? '' : 's'}`;

/** Working-set volume (warm-ups never count). */
export const setVolume = (s) => (s.warmup ? 0 : (Number(s.weight) || 0) * (Number(s.reps) || 0));

/** A volume in kg, shown in the gym unit: 12450 -> "12,450", 123456 -> "123k". */
export function fmtVol(kg) {
  const n = Math.round(Number(gymW(kg)) || 0);
  if (n >= 100000) return `${Math.round(n / 1000)}k`;
  return n.toLocaleString();
}

/** "80 × 8" / "BW × 8" for strength (s.weight is kg, shown in the gym unit), "30 min · 5 km" for cardio. */
export function setText(s, kind, withUnit = false) {
  if (kind === 'cardio') {
    const parts = [];
    if (s.minutes != null) parts.push(`${fmtNum(s.minutes)} min`);
    if (s.distance != null) parts.push(`${fmtNum(s.distance, 2)} km`);
    return parts.join(' · ') || '-';
  }
  const w = s.weight != null && s.weight !== 0 ? `${fmtNum(gymW(s.weight), 2)}${withUnit ? ` ${gymUnit()}` : ''}` : 'BW';
  return `${w} × ${s.reps ?? '?'}`;
}

/** Epley estimated one-rep max (same formula as the server). */
export const e1rm = (w, r) => (w > 0 && r > 0 ? (r === 1 ? w : w * (1 + r / 30)) : 0);

const PR_NAMES = { weight: 'heaviest weight', e1rm: 'best est. 1RM', reps: 'most reps at this weight', distance: 'longest distance', minutes: 'longest time' };
export const prText = (types) => (types || []).map((t) => PR_NAMES[t] || t).join(', ');
export const prBadge = (types) => (types?.length ? `<span class="g-pr" title="${esc(prText(types))}">PR</span>` : '');

export function backHeader(title, right = '') {
  return `<div class="g-top">
    <button class="btn btn-ghost btn-icon g-back" data-back aria-label="Back">${ICON.back}</button>
    <div class="grow g-top-title">${title}</div>${right}
  </div>`;
}

/* ---------- time ---------- */

const pad = (n) => String(n).padStart(2, '0');

/** Server timestamps are UTC "YYYY-MM-DD HH:MM:SS" (no zone): parse them as UTC. */
export function parseTs(s) {
  if (!s) return null;
  const d = new Date(/^\d{4}-\d{2}-\d{2} \d{2}:\d{2}:\d{2}$/.test(s) ? `${s.replace(' ', 'T')}Z` : s);
  return Number.isNaN(d.getTime()) ? null : d;
}
export const fmtTime = (d) => d.toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' });

/** 2700 -> "45 min", 4500 -> "1 h 15 min". */
export function fmtDur(sec) {
  if (sec == null || !Number.isFinite(sec)) return '';
  const m = Math.round(sec / 60);
  if (m < 60) return `${m} min`;
  return `${Math.floor(m / 60)} h ${pad(m % 60)} min`;
}
/** Elapsed ms -> "4:05" or "1:02:03". */
export function fmtClock(ms) {
  const s = Math.max(0, Math.floor(ms / 1000));
  const h = Math.floor(s / 3600);
  const m = Math.floor((s % 3600) / 60);
  return h ? `${h}:${pad(m)}:${pad(s % 60)}` : `${m}:${pad(s % 60)}`;
}
/** A workout left open for longer than this is treated as forgotten: no running clock. */
export const STALE_MS = 12 * 3600 * 1000;

/** "Tue, Dec 15 · 8:30 AM · 45 min" (in-progress workouts leave the duration off). */
export function workoutWhen(w, { date = true } = {}) {
  const parts = [];
  if (date) parts.push(fmtDate(w.date));
  const start = parseTs(w.started_at);
  if (start) parts.push(fmtTime(start));
  if (w.finished_at && w.duration_s != null) parts.push(fmtDur(w.duration_s));
  return parts.join(' · ');
}

/** Keep el showing the time since `startedAt` until el leaves the page. */
export function liveClock(el, startedAt) {
  const start = parseTs(startedAt)?.getTime();
  if (!start) return;
  const tick = () => {
    if (!el.isConnected) { clearInterval(id); return; }
    const ms = Date.now() - start;
    el.textContent = ms > STALE_MS ? 'open' : fmtClock(ms);
  };
  const id = setInterval(tick, 1000);
  tick();
}

/** Date -> value for <input type="datetime-local"> in local time. */
export const localInputValue = (d) => `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}T${pad(d.getHours())}:${pad(d.getMinutes())}`;

/* ---------- exercise cache ---------- */

let exerciseCache = null;
export async function loadExercises(force = false) {
  if (!exerciseCache || force) exerciseCache = (await api('GET', '/api/exercises')).exercises || [];
  return exerciseCache;
}
export const invalidateExercises = () => { exerciseCache = null; };

/* ---------- exercise picker ---------- */

/**
 * Sheet to choose (or create) an exercise. Archived exercises are hidden. `exclude` is a Set of ids
 * already present. onPick(exercise) after a choice; onCancel() if the sheet closes without one.
 */
export async function pickExercise({ title = 'Add exercise', exclude = new Set(), onPick, onCancel }) {
  let picked = false;
  const sheet = openSheet('<div class="row"><div class="spinner muted"></div><span class="muted">Loading exercises</span></div>', {
    onClose: () => { if (!picked) onCancel?.(); },
  });
  const all = await attempt(() => loadExercises());
  if (!all) { closeSheet(); return; }
  if (!sheet.isConnected) return;
  const choose = (ex) => {
    picked = true;
    closeSheet();
    onPick(ex);
  };
  showPicker(sheet, title, all.filter((e) => !e.archived && !exclude.has(e.id)), all, choose);
}

function showPicker(sheet, title, list, all, choose) {
  sheet.innerHTML = `
    <div class="sheet-handle"></div>
    <h2 class="g-sheet-title">${esc(title)}</h2>
    <input class="input" data-q type="search" placeholder="Search name or muscle" autocomplete="off" aria-label="Search exercises">
    <div class="g-pick" data-results></div>`;
  const q = $('[data-q]', sheet);
  const results = $('[data-results]', sheet);
  const recent = [...list].filter((e) => e.last_date).sort((a, b) => b.last_date.localeCompare(a.last_date)).slice(0, 6);

  const row = (e) => `<button class="list-item g-pick-item" data-pick="${e.id}">
      <span class="grow">${esc(e.name)}</span>
      ${e.kind === 'cardio' ? '<span class="g-pill">Cardio</span>' : `<span class="muted small">${esc(e.muscle || '')}</span>`}</button>`;
  const paint = () => {
    const text = q.value.trim();
    const low = text.toLowerCase();
    const hits = list.filter((e) => !low || e.name.toLowerCase().includes(low) || (e.muscle || '').toLowerCase().includes(low));
    const exact = all.some((e) => e.name.toLowerCase() === low);
    let html = '';
    if (text && !exact) html += `<button class="btn g-create" data-create>${ICON.plus} Create "${esc(text)}"</button>`;
    if (!low && recent.length) html += `<div class="subtitle g-group">Recent</div>${recent.map(row).join('')}`;
    const groups = new Map();
    for (const e of hits) {
      const m = e.muscle || 'Other';
      if (!groups.has(m)) groups.set(m, []);
      groups.get(m).push(e);
    }
    for (const [muscle, items] of [...groups].sort((a, b) => a[0].localeCompare(b[0]))) {
      html += `<div class="subtitle g-group">${esc(muscle)}</div>${items.map(row).join('')}`;
    }
    if (!html) html = '<div class="empty">No match. Type a name to create a new exercise.</div>';
    results.innerHTML = html;
    for (const b of $$('[data-pick]', results)) b.onclick = () => choose(list.find((e) => e.id === Number(b.dataset.pick)));
    const create = $('[data-create]', results);
    if (create) create.onclick = () => askNew(sheet, text, () => showPicker(sheet, title, list, all, choose), choose);
  };
  q.oninput = paint;
  paint();
}

function askNew(sheet, name, back, choose) {
  let kind = 'strength';
  let muscle = '';
  sheet.innerHTML = `
    <div class="sheet-handle"></div>
    <h2 class="g-sheet-title">New exercise</h2>
    <div class="g-new-name">${esc(name)}</div>
    <div class="g-seg" data-kinds>
      <button class="chip active" data-kind="strength">Strength (${gymUnit()} × reps)</button>
      <button class="chip" data-kind="cardio">Cardio (min, km)</button>
    </div>
    <div class="subtitle">Muscle group</div>
    <div class="row wrap g-tight" data-muscles>${MUSCLES.map((m) => `<button class="chip" data-muscle="${esc(m)}">${esc(m)}</button>`).join('')}</div>
    <div class="row">
      <button class="btn" data-cancel>Back</button>
      <button class="btn btn-primary grow" data-save>Create</button>
    </div>`;
  for (const b of $$('[data-kind]', sheet)) {
    b.onclick = () => {
      kind = b.dataset.kind;
      for (const x of $$('[data-kind]', sheet)) x.classList.toggle('active', x === b);
    };
  }
  for (const b of $$('[data-muscle]', sheet)) {
    b.onclick = () => {
      muscle = muscle === b.dataset.muscle ? '' : b.dataset.muscle;
      for (const x of $$('[data-muscle]', sheet)) x.classList.toggle('active', x.dataset.muscle === muscle);
    };
  }
  $('[data-cancel]', sheet).onclick = back;
  $('[data-save]', sheet).onclick = async (e) => {
    const btn = e.currentTarget; // gone from the event once we wait
    btn.disabled = true;
    const ex = await attempt(() => api('POST', '/api/exercises', { name, kind, muscle }));
    if (!ex) { btn.disabled = false; return; }
    invalidateExercises();
    choose(ex);
  };
}

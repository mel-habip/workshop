// Log sets by voice or text (AI). Mel says or types what he did; the server's AI turns it into sets
// matched to his exercise library; a review sheet lets him fix everything before a single row is saved.
// Two modes: inside an open workout (sets are added to it), or from the gym home to log a whole workout
// that already happened (the workout is created with its sets in one go).
import { api, esc, $, $$, toast, attempt, openSheet, closeSheet, toDateStr, fmtNum, navigate, fun, gymUnit, gymW, gymKg } from '../core.js';
import { ICON, num, plural, localInputValue, pickExercise, loadExercises, invalidateExercises } from './common.js';
import { MIC_ICON, canDictate, wireMic, startDictation, abortDictation } from '../dictate.js';

const EXAMPLE = 'e.g. "bench three sets of eight at seventy, then overhead press sixty by six twice, the first one was a warm-up"';

/**
 * Open the sheet. `workoutId` set = add to that workout and call onLogged(result) after saving.
 * No workoutId = log a past workout from scratch; it navigates to the new workout when saved.
 */
export function openVoiceLog({ workoutId = null, onLogged, text = '' } = {}) {
  const past = !workoutId;
  const sheet = openSheet(`
    <h2 class="g-sheet-title">${past ? 'Log a workout you already did' : 'Log sets by voice'}</h2>
    <p class="muted small">${canDictate ? 'Tap the mic and say it' : 'Type it'} the way you'd text a friend. ${esc(EXAMPLE)}. Nothing is saved until you check it.</p>
    <div class="g-say">
      <textarea class="textarea g-say-text" data-text rows="3" maxlength="1500" placeholder="${canDictate ? 'Listening starts when you tap the mic' : 'What did you do?'}">${esc(text)}</textarea>
      <button class="btn btn-icon g-mic" data-mic type="button" aria-label="Dictate" aria-pressed="false">${MIC_ICON}</button>
    </div>
    <div class="row">
      <button class="btn grow" data-cancel>Cancel</button>
      <button class="btn btn-primary grow" data-read>Read my sets</button>
    </div>`, { onClose: abortDictation });
  const input = $('[data-text]', sheet);
  const mic = $('[data-mic]', sheet);
  wireMic(mic, input, { onState: (on) => { input.placeholder = on ? 'Listening...' : 'What did you do?'; } });
  $('[data-cancel]', sheet).onclick = closeSheet;
  const read = $('[data-read]', sheet);
  read.onclick = async () => {
    const value = input.value.trim();
    if (!value) { toast('Say or type what you did first.', { error: true }); return; }
    abortDictation();
    read.disabled = true;
    read.innerHTML = '<span class="spinner"></span> Reading';
    const res = await attempt(() => api('POST', '/api/gym/parse', { text: value, ...(workoutId ? { workout_id: workoutId } : {}) }));
    if (!sheet.isConnected) return;
    read.disabled = false;
    read.textContent = 'Read my sets';
    if (!res) return;
    if (!res.groups.length) {
      toast(res.note || "I couldn't find any sets in that. Try naming the exercise, weight and reps.", { error: true });
      return;
    }
    // The review sheet works in the gym unit; logAll turns the weights back into kg.
    for (const g of res.groups) for (const s of g.sets) s.weight = gymW(s.weight);
    const now = new Date();
    const mins = res.duration_min || 60;
    openReview({
      past, workoutId, onLogged, text: value,
      groups: res.groups, note: res.note,
      name: res.workout_name || '',
      start: past ? localInputValue(new Date(now.getTime() - mins * 60000)) : null,
      minutes: mins,
    });
  };
  if (canDictate && !text) startDictation(input, { onState: (on) => {
    mic.classList.toggle('is-listening', on);
    mic.setAttribute('aria-pressed', String(on));
    input.placeholder = on ? 'Listening...' : 'What did you do?';
  } });
  else input.focus();
}

/* ---------- review ---------- */

const blankSet = () => ({ weight: null, reps: null, minutes: null, distance: null, warmup: false, guessed: false });

function setCount(r) {
  return r.groups.reduce((a, g) => a + g.sets.length, 0);
}

function openReview(r) {
  const n = setCount(r);
  const sheet = openSheet(`
    <div class="row between g-rv-top">
      <h2 class="g-sheet-title">Check, then log</h2>
      <span class="muted small">${plural(n, 'set')}</span>
    </div>
    ${r.note ? `<div class="g-rv-note small">${esc(r.note)}</div>` : ''}
    <div class="g-rv" data-groups></div>
    ${r.past ? `
      <input class="input" data-wname maxlength="80" placeholder="Workout name (optional)" value="${esc(r.name)}" aria-label="Workout name">
      <div class="g-fields">
        <label class="field"><span>Started</span><input class="input" type="datetime-local" data-start value="${esc(r.start)}"></label>
        <label class="field"><span>Minutes</span><input class="input" data-mins inputmode="numeric" value="${esc(r.minutes)}"></label>
      </div>` : ''}
    <div class="row">
      <button class="btn" data-back>Edit text</button>
      <button class="btn btn-primary grow" data-log ${n ? '' : 'disabled'}>Log ${plural(n, 'set')}</button>
    </div>`);

  const box = $('[data-groups]', sheet);
  box.innerHTML = r.groups.map((g, gi) => groupHtml(g, gi)).join('');
  const reopen = () => openReview(r);
  const keepFields = () => {
    if (!r.past) return;
    r.name = $('[data-wname]', sheet).value;
    r.start = $('[data-start]', sheet).value;
    r.minutes = $('[data-mins]', sheet).value;
  };

  for (const el of $$('[data-v]', box)) {
    el.oninput = () => {
      const [gi, si, key] = el.dataset.v.split('.');
      const s = r.groups[gi].sets[si];
      const v = num(el.value);
      s[key] = Number.isNaN(v) ? s[key] : v;
      if (key === 'weight') { s.guessed = false; el.classList.remove('guess'); }
    };
    el.onfocus = () => el.select?.();
  }
  for (const b of $$('[data-warm]', box)) {
    b.onclick = () => {
      const [gi, si] = b.dataset.warm.split('.');
      const s = r.groups[gi].sets[si];
      s.warmup = !s.warmup;
      keepFields();
      reopen();
    };
  }
  for (const b of $$('[data-rms]', box)) {
    b.onclick = () => {
      const [gi, si] = b.dataset.rms.split('.').map(Number);
      r.groups[gi].sets.splice(si, 1);
      if (!r.groups[gi].sets.length) r.groups.splice(gi, 1);
      keepFields();
      reopen();
    };
  }
  for (const b of $$('[data-addset]', box)) {
    b.onclick = () => {
      const g = r.groups[Number(b.dataset.addset)];
      const lastWorking = [...g.sets].reverse().find((s) => !s.warmup) || g.sets[g.sets.length - 1];
      g.sets.push(lastWorking ? { ...lastWorking, warmup: false, guessed: false } : blankSet(g.kind));
      keepFields();
      reopen();
    };
  }
  for (const b of $$('[data-change]', box)) {
    b.onclick = () => {
      keepFields();
      const g = r.groups[Number(b.dataset.change)];
      pickExercise({
        title: `Instead of "${g.name}"`,
        onPick: (ex) => {
          if (ex.kind !== g.kind) g.sets = g.sets.map(() => blankSet(ex.kind));
          Object.assign(g, { exercise_id: ex.id, name: ex.name, muscle: ex.muscle || '', kind: ex.kind, is_new: false });
          reopen();
        },
        onCancel: reopen,
      });
    };
  }
  $('[data-back]', sheet).onclick = () => openVoiceLog({ workoutId: r.workoutId, onLogged: r.onLogged, text: r.text });
  $('[data-log]', sheet).onclick = (e) => { keepFields(); logAll(r, e.currentTarget); };
}

function groupHtml(g, gi) {
  const cardio = g.kind === 'cardio';
  let k = 0;
  const rows = g.sets.map((s, si) => {
    const id = `${gi}.${si}`;
    const inp = (key, unit, mode, cls = '') => `<label class="g-rv-in"><input class="input g-input ${cls}" data-v="${id}.${key}" inputmode="${mode}" autocomplete="off" placeholder="-" value="${esc(fmtNum(s[key], 2))}" aria-label="${unit}"><span class="g-unit">${unit}</span></label>`;
    return `<div class="g-rv-set${s.warmup ? ' warm' : ''}">
      <span class="g-set-n">${s.warmup ? 'W' : ++k}</span>
      ${cardio ? inp('minutes', 'min', 'decimal') + inp('distance', 'km', 'decimal')
               : inp('weight', gymUnit(), 'decimal', s.guessed ? 'guess' : '') + '<span class="muted">×</span>' + inp('reps', 'reps', 'numeric')}
      <button class="chip g-rv-w${s.warmup ? ' active' : ''}" data-warm="${id}" aria-pressed="${s.warmup}" title="Warm-up">W</button>
      <button class="btn btn-ghost g-mini" data-rms="${id}" aria-label="Remove this set">${ICON.x}</button>
    </div>`;
  }).join('');
  const guessed = g.sets.some((s) => s.guessed);
  return `<section class="g-rv-group">
    <div class="g-rv-head">
      <button class="g-rv-ex grow" data-change="${gi}" aria-label="Change exercise">
        <span class="g-rv-name">${esc(g.name)}</span>${g.is_new ? ' <span class="g-pill">New</span>' : ''}${ICON.down}
      </button>
      <span class="muted small">${esc(cardio ? 'Cardio' : g.muscle || '')}</span>
    </div>
    ${g.is_new ? `<div class="muted small">Not in your library: logging creates it (${esc(cardio ? 'cardio' : g.muscle || 'strength')}). Tap the name to pick an existing one.</div>` : ''}
    ${rows}
    <div class="row between g-rv-foot">
      <span class="muted small">${guessed ? '<span class="g-guess-dot"></span> weight from last time' : ''}</span>
      <button class="btn btn-ghost g-rv-add" data-addset="${gi}">${ICON.plus} Set</button>
    </div>
  </section>`;
}

async function logAll(r, btn) {
  // Validate everything first, so a half-typed set never sends anything.
  for (const g of r.groups) {
    for (const s of g.sets) {
      if (g.kind === 'cardio' ? !(s.minutes > 0 || s.distance > 0) : !(s.reps > 0)) {
        toast(g.kind === 'cardio' ? `${g.name}: add minutes or a distance.` : `${g.name}: every set needs reps.`, { error: true });
        return;
      }
    }
  }
  let started;
  let finished;
  if (r.past) {
    const d = new Date(r.start);
    const mins = num(r.minutes);
    if (Number.isNaN(d.getTime())) { toast('Pick when the workout started.', { error: true }); return; }
    if (mins == null || Number.isNaN(mins) || mins <= 0 || mins > 600) { toast('Enter how many minutes it took.', { error: true }); return; }
    started = d;
    finished = new Date(d.getTime() + mins * 60000);
  }
  btn.disabled = true;
  btn.innerHTML = '<span class="spinner"></span> Logging';
  const ok = await attempt(async () => {
    // New exercises are only created now, after Mel confirmed.
    for (const g of r.groups) {
      if (g.exercise_id) continue;
      try {
        const ex = await api('POST', '/api/exercises', { name: g.name, muscle: g.muscle || '', kind: g.kind });
        g.exercise_id = ex.id;
      } catch (err) {
        const found = (await loadExercises(true)).find((e) => e.name.toLowerCase() === g.name.toLowerCase());
        if (!found) throw err;
        g.exercise_id = found.id;
        g.kind = found.kind;
      }
      g.is_new = false;
      invalidateExercises();
    }
    const sets = r.groups.flatMap((g) => g.sets.map((s) => (g.kind === 'cardio'
      ? { exercise_id: g.exercise_id, minutes: s.minutes ?? null, distance: s.distance ?? null, warmup: s.warmup }
      : { exercise_id: g.exercise_id, weight: gymKg(s.weight || null), reps: Math.round(s.reps), warmup: s.warmup })));
    if (r.past) {
      return api('POST', '/api/workouts', {
        date: toDateStr(started), name: (r.name || '').trim() || 'Workout',
        started_at: started.toISOString(), finished_at: finished.toISOString(), sets,
      });
    }
    return api('POST', `/api/workouts/${r.workoutId}/sets/bulk`, { sets });
  });
  if (!ok) {
    if (btn.isConnected) { btn.disabled = false; btn.textContent = `Log ${plural(setCount(r), 'set')}`; }
    return;
  }
  closeSheet();
  toast(`Logged ${plural(setCount(r), 'set')}`);
  if (r.past) {
    fun('finish', { workoutId: ok.id });
    navigate(`#workout/${ok.id}`);
  } else {
    r.onLogged?.(ok);
  }
}

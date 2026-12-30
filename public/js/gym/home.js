// Gym home (#gym): start / resume, this week and consistency, last workout and PRs, muscle split,
// body weight, and the searchable history.
import {
  api, esc, $, $$, toast, attempt, openSheet, closeSheet, confirmSheet,
  todayStr, addDays, fmtDate, fmtNum, getSettings, navigate, fun, gymUnit, bodyUnit, bodyW, bodyKg,
} from '../core.js';
import { ICON, plural, fmtVol, setText, parseTs, workoutWhen, liveClock, STALE_MS } from './common.js';
import { consistencyGrid, weekBars, sparkline, lineChart } from './charts.js';
import { openVoiceLog } from './voice.js';
import { openCoach } from './coach.js';
import { MIC_ICON } from '../dictate.js';

const HISTORY_PAGE = 15;

export async function render(view) {
  view.innerHTML = '<div class="row"><div class="spinner muted"></div></div>';
  const today = todayStr();
  const [, wl, ov, bw, rl, coach] = await Promise.all([
    getSettings(),
    api('GET', '/api/workouts'),
    api('GET', `/api/gym/overview?today=${today}`),
    api('GET', '/api/bodyweight'),
    api('GET', '/api/routines'),
    api('GET', '/api/gym/coach').catch(() => null), // the cached review only: never calls the AI
  ]);
  const workouts = wl.workouts || [];
  const routines = rl.routines || [];
  const open = workouts.find((w) => !w.finished_at);
  const openFresh = open && Date.now() - (parseTs(open.started_at)?.getTime() || 0) < STALE_MS;
  const lastDone = workouts.find((w) => w.finished_at && w.set_count > 0);

  view.innerHTML = `
    <div class="g-head">
      <h1 class="title grow">Gym</h1>
      <a class="chip g-head-link" href="#routines">Routines</a>
      <a class="chip g-head-link" href="#exercises">Exercises</a>
    </div>
    ${open ? resumeCard(open, openFresh) : ''}
    ${openFresh ? '' : `<button class="btn btn-primary btn-block g-start" data-start>Start workout</button>`}
    ${!openFresh && ov.next_routine ? nextRow(ov.next_routine) : ''}
    ${weekCard(ov, today)}
    ${coachRow(coach, workouts.length)}
    ${lastCard(lastDone, ov.recent_prs)}
    ${muscleCard(ov.muscles)}
    ${bodyWeightCard(bw.entries || [])}
    <div class="row g-hist-head">
      <div class="subtitle grow">History <span class="g-hist-n">· ${workouts.length}</span></div>
      <button class="btn btn-ghost g-past" data-past>${MIC_ICON} Log a past workout</button>
    </div>
    ${workouts.length > 8 ? `<div class="g-searchwrap">${ICON.search}<input class="input g-hist-q" data-q type="search" placeholder="Filter by name or exercise" aria-label="Filter history"></div>` : ''}
    <div data-history></div>`;

  const clock = $('[data-clock]', view);
  if (clock && open) liveClock(clock, open.started_at);
  const start = $('[data-start]', view);
  if (start) start.onclick = () => openStartSheet(routines, ov.next_routine);
  const next = $('[data-next]', view);
  if (next) next.onclick = () => startWorkout({ routine_id: ov.next_routine.id }, next);
  const bwCard = $('[data-bw]', view);
  if (bwCard) bwCard.onclick = () => openBodyWeightSheet(bw.entries || [], () => render(view));
  const coachBtn = $('[data-coach]', view);
  if (coachBtn) coachBtn.onclick = () => openCoach({ onChange: () => { if (location.hash === '#gym') render(view); } });
  $('[data-past]', view).onclick = () => openVoiceLog();
  fun('gymScreen', view);

  // History with filter and paging.
  const box = $('[data-history]', view);
  const q = $('[data-q]', view);
  let shown = HISTORY_PAGE;
  const paint = () => {
    const low = (q?.value || '').trim().toLowerCase();
    const list = low
      ? workouts.filter((w) => (w.name || '').toLowerCase().includes(low) || w.exercise_names.some((n) => n.toLowerCase().includes(low)))
      : workouts;
    if (!workouts.length) {
      box.innerHTML = '<div class="card empty">No workouts yet. Tap Start workout and log your first set.</div>';
      return;
    }
    if (!list.length) {
      box.innerHTML = '<div class="card empty">No workout matches that.</div>';
      return;
    }
    box.innerHTML = `<div class="card g-hist-card">${list.slice(0, shown).map((w) => histRow(w, low)).join('')}</div>
      ${list.length > shown ? `<button class="btn btn-ghost btn-block" data-more>Show ${Math.min(HISTORY_PAGE, list.length - shown)} more</button>` : ''}`;
    const more = $('[data-more]', box);
    if (more) more.onclick = () => { shown += HISTORY_PAGE; paint(); };
  };
  if (q) q.oninput = () => { shown = HISTORY_PAGE; paint(); };
  paint();
}

/* ---------- start ---------- */

function resumeCard(w, fresh) {
  return `<a class="card g-resume${fresh ? '' : ' stale'}" href="#workout/${w.id}">
    <div class="grow">
      <div class="subtitle">${fresh ? 'In progress · <span class="g-clock num" data-clock></span>' : `Not finished · ${esc(fmtDate(w.date))}`}</div>
      <div class="g-resume-name">${esc(w.name || 'Workout')}</div>
      <div class="muted small">${plural(w.exercise_count, 'exercise')} · ${plural(w.set_count, 'set')}</div>
    </div>
    <span class="btn ${fresh ? 'btn-primary' : ''}">${fresh ? 'Resume' : 'Open'}</span>
  </a>`;
}

function nextRow(r) {
  return `<button class="g-next" data-next>
    <span class="muted small">Up next</span>
    <span class="g-next-name grow">${esc(r.name)}</span>
    <span class="muted small">${r.last_date ? `last ${esc(fmtDate(r.last_date))}` : 'not done yet'}</span>
    <span class="g-next-go">Start</span>
  </button>`;
}

async function startWorkout(extra, btn) {
  if (btn) btn.disabled = true;
  const w = await attempt(() => api('POST', '/api/workouts', { date: todayStr(), ...extra }));
  if (btn) btn.disabled = false;
  if (w) { closeSheet(); navigate(`#workout/${w.id}`); }
}

function openStartSheet(routines, next) {
  const usable = routines.filter((r) => r.exercises.length);
  const sorted = next ? [...usable.filter((r) => r.id === next.id), ...usable.filter((r) => r.id !== next.id)] : usable;
  const sheet = openSheet(`
    <h2 class="g-sheet-title">Start workout</h2>
    <div class="g-start-row">
      <button class="btn" data-empty>${ICON.plus} Empty workout</button>
      <button class="btn" data-past>${MIC_ICON} Already did one</button>
    </div>
    ${sorted.length ? `<div class="subtitle">From a routine</div>
      <div class="list">${sorted.map((r) => `
        <button class="list-item g-rt" data-routine="${r.id}">
          <span class="grow">
            <span class="g-rt-name">${esc(r.name)}</span>${next && r.id === next.id ? ' <span class="g-pill done">Next</span>' : ''}
            <span class="muted small g-rt-sub">${esc(r.exercises.map((x) => x.name).join(', '))}</span>
          </span>
          <span class="muted small">${r.last_date ? esc(fmtDate(r.last_date)) : 'new'}</span>
        </button>`).join('')}</div>`
      : '<p class="muted small">No routines yet. Finish a workout, then use "Save as routine" to reuse it.</p>'}
    <a class="btn btn-ghost btn-block" href="#routines">Manage routines</a>`);
  $('[data-empty]', sheet).onclick = (e) => startWorkout({}, e.currentTarget);
  $('[data-past]', sheet).onclick = () => openVoiceLog();
  for (const b of $$('[data-routine]', sheet)) b.onclick = () => startWorkout({ routine_id: Number(b.dataset.routine) }, b);
}

/* ---------- overview cards ---------- */

function coachRow(c, count) {
  if (!c?.review && count < 3) return ''; // nothing to review yet
  const fresh = c?.review && !c.workouts_since;
  return `<button class="g-next g-coach-row" data-coach>
    <span class="g-coach-tag">Coach</span>
    <span class="grow g-coach-line">${c?.review ? esc(c.review.headline) : 'Get a review of your last 8 weeks'}</span>
    <span class="muted small">${c?.review ? (fresh ? esc(fmtDate(c.ref_date)) : `+${plural(c.workouts_since, 'workout')}`) : ''}</span>
  </button>`;
}

function weekCard(ov, today) {
  const tw = ov.this_week;
  const dow = Math.round((Date.parse(`${today}T00:00:00Z`) - Date.parse(`${ov.week_start}T00:00:00Z`)) / 864e5);
  const sum = (from) => ov.days.slice(from, from + dow + 1).reduce((a, d) => a + d.volume, 0);
  const now = sum(77), before = sum(70);
  let cmp = '';
  if (before > 0) {
    const pct = Math.round(((now - before) / before) * 100);
    cmp = `<span class="${pct >= 0 ? 'g-up' : 'g-down'}">${pct >= 0 ? '+' : ''}${pct}%</span> vs last wk`;
  } else if (now > 0) cmp = 'none by now last wk';
  const met = tw.workouts >= ov.goal;
  return `<section class="card g-week">
    <div class="g-kpis">
      <div><div class="g-big num${met ? ' g-up' : ''}">${tw.workouts}<span class="muted g-of">/${ov.goal}</span></div><div class="muted small">this week</div></div>
      <div><div class="g-big num">${ov.streak}</div><div class="muted small">wk streak</div></div>
      <div><div class="g-big num">${tw.sets}</div><div class="muted small">sets</div></div>
      <div><div class="g-big num">${esc(fmtVol(tw.volume))}</div><div class="muted small">${cmp || `${gymUnit()} lifted`}</div></div>
    </div>
    <div class="g-week-charts">
      ${consistencyGrid(ov.days, today)}
      ${weekBars(ov.weeks)}
    </div>
    <div class="row between muted g-caption"><span>12 weeks · sets per day</span><span>${gymUnit()} per week</span></div>
  </section>`;
}

function lastCard(w, prs) {
  if (!w && !prs.length) return '';
  return `<section class="card g-lastcard">
    ${w ? `<a class="g-lastw" href="#workout/${w.id}">
      <div class="row between"><span class="subtitle">Last workout</span><span class="muted small">${esc(workoutWhen(w))}</span></div>
      <div class="row between"><b class="g-lastw-name">${esc(w.name)}</b>
        <span class="small num">${plural(w.set_count, 'set')}${w.volume ? ` · ${esc(fmtVol(w.volume))} ${gymUnit()}` : ''}${w.pr_count ? ` · <span class="g-up">${plural(w.pr_count, 'PR')}</span>` : ''}</span></div>
    </a>` : ''}
    ${prs.length ? `<div class="subtitle g-prs-title">Recent records · 30 days</div>
      ${prs.map((p) => `<a class="g-prrow" href="#exercise/${p.exercise_id}">
        <span class="g-pr">PR</span><span class="grow g-prrow-name">${esc(p.exercise_name)}</span>
        <b class="num">${esc(setText(p, p.exercise_kind, true))}</b><span class="muted small g-prrow-date">${esc(shortDay(p.date))}</span></a>`).join('')}` : ''}
  </section>`;
}

const shortDay = (s) => {
  const f = fmtDate(s);
  return f.includes(',') ? f.split(', ').slice(1).join(', ') : f;
};

function muscleCard(muscles) {
  const max = Math.max(1, ...muscles.map((m) => m.sets));
  return `<section class="card">
    <div class="subtitle g-card-title">Sets per muscle · this week</div>
    ${muscles.length ? `<div class="g-muscles">${muscles.map((m) => `
      <div class="g-mrow"><span class="g-mname">${esc(m.muscle)}</span><div class="bar"><i style="--pct:${(m.sets / max) * 100}"></i></div><span class="num small">${m.sets}</span></div>`).join('')}</div>`
      : '<div class="muted small">No working sets yet this week.</div>'}
  </section>`;
}

/* ---------- body weight ---------- */

function bwStats(entries) {
  if (!entries.length) return null;
  const latest = entries[0];
  const cutoff = addDays(latest.date, -30);
  const older = [...entries].reverse().find((e) => e.date >= cutoff && e.date !== latest.date);
  return { latest, change: older ? bodyW(latest.kg) - bodyW(older.kg) : null, since: older?.date };
}

function bodyWeightCard(entries) {
  const s = bwStats(entries);
  const recent = entries.filter((e) => s && e.date >= addDays(s.latest.date, -30)).reverse().map((e) => ({ date: e.date, value: bodyW(e.kg) }));
  return `<button class="card g-bw" data-bw aria-label="Body weight log">
    <div class="grow">
      <div class="subtitle">Body weight</div>
      ${s ? `<div><span class="g-big num">${esc(fmtNum(bodyW(s.latest.kg)))}</span> <span class="muted">${bodyUnit()}</span>
        ${s.change != null ? `<span class="small num g-bw-change">${s.change > 0 ? '+' : s.change < 0 ? '−' : '±'}${esc(fmtNum(Math.abs(s.change)))} / 30 d</span>` : ''}</div>
        <div class="muted small">${esc(fmtDate(s.latest.date))}</div>`
      : '<div class="muted small">Tap to log your weight.</div>'}
    </div>
    ${sparkline(recent)}
    <span class="btn btn-icon g-bw-add" aria-hidden="true">${ICON.plus}</span>
  </button>`;
}

function openBodyWeightSheet(initial, onChanged, alreadyChanged = false) {
  let entries = initial;
  let changed = alreadyChanged;
  const sheet = openSheet('', { onClose: () => { if (changed && location.hash === '#gym') onChanged(); } });
  const paint = (date = todayStr()) => {
    const existing = entries.find((e) => e.date === date);
    const unit = bodyUnit();
    const pts = entries.slice(0, 90).reverse().map((e) => ({ date: e.date, value: bodyW(e.kg) }));
    sheet.innerHTML = `
      <div class="sheet-handle"></div>
      <h2 class="g-sheet-title">Body weight</h2>
      <div class="g-bw-form">
        <input class="input" type="date" data-date value="${esc(date)}" max="${esc(todayStr())}" aria-label="Date">
        <input class="input g-input" data-kg inputmode="decimal" placeholder="${unit}" value="${esc(existing ? fmtNum(bodyW(existing.kg)) : '')}" aria-label="Weight in ${unit}">
        <button class="btn btn-primary" data-save>${existing ? 'Update' : 'Save'}</button>
      </div>
      ${pts.length >= 2 ? `<div class="g-chart">${lineChart(pts, unit, { height: 100, invertGood: true })}</div>` : ''}
      <div class="list g-bw-list">${entries.map((e, i) => {
        const prev = entries[i + 1];
        const d = prev ? bodyW(e.kg) - bodyW(prev.kg) : null;
        return `<div class="g-bw-row">
          <button class="list-item grow" data-edit="${esc(e.date)}">
            <span class="grow">${esc(fmtDate(e.date))}</span>
            <span class="muted small num">${d == null ? '' : `${d > 0 ? '+' : d < 0 ? '−' : '±'}${esc(fmtNum(Math.abs(d)))}`}</span>
            <b class="num g-bw-kg">${esc(fmtNum(bodyW(e.kg)))} ${unit}</b>
          </button>
          <button class="btn btn-ghost btn-icon" data-del="${esc(e.date)}" aria-label="Delete ${esc(fmtDate(e.date))}">${ICON.x}</button>
        </div>`;
      }).join('') || '<div class="muted small">No entries yet.</div>'}</div>`;

    const dateEl = $('[data-date]', sheet);
    const kgEl = $('[data-kg]', sheet);
    dateEl.onchange = () => paint(dateEl.value || todayStr());
    kgEl.onkeydown = (e) => { if (e.key === 'Enter') $('[data-save]', sheet).click(); };
    $('[data-save]', sheet).onclick = async (e) => {
      const v = Number(kgEl.value.replace(',', '.'));
      if (!kgEl.value.trim() || !Number.isFinite(v)) { toast(`Enter your weight in ${unit}.`, { error: true }); return; }
      const btn = e.currentTarget; // gone from the event once we wait
      btn.disabled = true;
      const saved = await attempt(() => api('PUT', `/api/bodyweight/${dateEl.value}`, { kg: bodyKg(v) }));
      if (!saved) { btn.disabled = false; return; }
      changed = true;
      fun('weight');
      entries = [saved, ...entries.filter((x) => x.date !== saved.date)].sort((a, b) => b.date.localeCompare(a.date));
      toast('Saved');
      paint();
    };
    for (const b of $$('[data-edit]', sheet)) b.onclick = () => paint(b.dataset.edit);
    for (const b of $$('[data-del]', sheet)) {
      b.onclick = async () => {
        const date = b.dataset.del;
        const yes = await confirmSheet(`Delete the weight for ${fmtDate(date)}?`);
        if (yes && (await attempt(() => api('DELETE', `/api/bodyweight/${date}`)))) {
          changed = true;
          entries = entries.filter((x) => x.date !== date);
        }
        // The confirmation replaced the weight sheet; bring it back either way.
        openBodyWeightSheet(entries, onChanged, changed);
      };
    }
  };
  paint();
}

/* ---------- history ---------- */

function histRow(w, low) {
  const open = !w.finished_at;
  const matched = low && !(w.name || '').toLowerCase().includes(low) ? w.exercise_names.filter((n) => n.toLowerCase().includes(low)) : [];
  return `<a class="g-hist" href="#workout/${w.id}">
    <div class="grow">
      <div class="g-hist-name">${esc(w.name || 'Workout')}${open ? ' <span class="g-pill">Open</span>' : ''}${w.pr_count ? ` <span class="g-pr">${w.pr_count > 1 ? `${w.pr_count} PR` : 'PR'}</span>` : ''}</div>
      <div class="muted small">${esc(workoutWhen(w))}${matched.length ? ` · ${esc(matched.join(', '))}` : ''}</div>
    </div>
    <div class="g-hist-stats num small">
      <div>${w.exercise_count} ex · ${w.set_count} ${w.set_count === 1 ? "set" : "sets"}</div>
      <div class="muted">${w.volume ? `${esc(fmtVol(w.volume))} ${gymUnit()}` : '&nbsp;'}</div>
    </div>
  </a>`;
}

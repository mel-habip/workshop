// The fast timer: a slim card on the Food screen (start, live clock, end) and the Fasting sheet behind it
// (stages, targets, history, longest fast, editing times). Server: server/fasting.js. No AI.
// Stage hours are rough averages and the copy says so; keep it factual and calm (no "push through" talk).
import { api, esc, $, $$, toast, attempt, openSheet, closeSheet, confirmSheet, todayStr, toDateStr, fmtDate, fun } from '../core.js';
import { parseTs, fmtTime, fmtDur, fmtClock, localInputValue } from '../gym/common.js';
import { ICON } from './common.js';

const HOUR = 3600 * 1000;
const TARGETS = [12, 14, 16, 18, 20, 24, 36, 48];
const GOAL_KEY = 'fast.goal';
const DISMISS_KEY = 'fast.eaten.dismissed';

const STAGES = [
  { from: 0, art: '🍽️', name: 'Unpacking', text: 'Your last meal is being put to work. Blood sugar rises, then settles.' },
  { from: 4, art: '🛶', name: 'Coasting', text: 'Digestion winds down. The body runs on the sugar it has stored.' },
  { from: 12, art: '🔋', name: 'Switching fuel', text: 'Stored sugar is running low, so more of the energy comes from fat.' },
  { from: 18, art: '🔥', name: 'Slow burn', text: 'Fat does most of the work now and ketones start to rise.' },
  { from: 24, art: '🌗', name: 'Full circle', text: 'A whole day. Ketones keep climbing. Water and a little salt help.' },
  { from: 48, art: '🌌', name: 'Deep quiet', text: 'Two days in, running mostly on fat and ketones. Take it easy, and stop whenever it feels wrong.' },
];
const stageAt = (ms) => STAGES.findLastIndex((s) => ms >= s.from * HOUR);

const store = {
  get(k) { try { return localStorage.getItem(k); } catch { return null; } },
  set(k, v) { try { localStorage.setItem(k, v); } catch { /* private mode */ } },
};

let data = null;    // last GET /api/fasts
let card = null;    // { el, onChange } of the mounted card
let ticker = null;

const startMs = (f) => parseTs(f.started_at).getTime();
const endMs = (f) => parseTs(f.ended_at).getTime();
/** "12:05 PM", with the weekday when it is not today. */
function when(ms) {
  const d = new Date(ms);
  return toDateStr(d) === todayStr() ? fmtTime(d) : `${d.toLocaleDateString(undefined, { weekday: 'short' })} ${fmtTime(d)}`;
}
/** Local calendar days that lie completely between two moments. */
function fullDays(start, end) {
  const days = [];
  const d = new Date(start);
  if (d.getHours() || d.getMinutes() || d.getSeconds() || d.getMilliseconds()) d.setHours(24, 0, 0, 0);
  for (;;) {
    const next = new Date(d);
    next.setDate(next.getDate() + 1);
    if (next.getTime() > end) return days;
    days.push(toDateStr(d));
    d.setTime(next.getTime());
  }
}

/* ---------- Card on the Food screen ---------- */

/** Show the card in `el`. `onChange` runs after a fast changed (it may have marked fasted days). */
export async function mountFastCard(el, onChange) {
  card = { el, onChange };
  if (data) paintCard(); // instant on tab switches; refreshed below
  await loadFasts();
}

async function loadFasts() {
  try {
    data = await api('GET', `/api/fasts?today=${todayStr()}&tz=${new Date().getTimezoneOffset()}`);
  } catch (err) {
    console.error(err); // the food list already reports a dead server
    return;
  }
  paintCard();
}

/** The first real food logged on its own day since the fast started, unless Mel waved it away. */
function eatenSince() {
  const e = (data?.eaten || []).find((x) => toDateStr(parseTs(x.created_at)) === x.date);
  return e && store.get(DISMISS_KEY) !== String(e.id) ? e : null;
}

function paintCard() {
  const el = card?.el;
  if (!el?.isConnected) return;
  el.hidden = false;
  const a = data.active;
  if (!a) {
    const last = data.fasts[0];
    const bits = [
      last ? `Last ${fmtDur(last.duration_s)}` : '',
      data.stats.longest_s ? `Longest ${longestText()}` : '',
    ].filter(Boolean).join(' · ') || 'See how long you go between meals';
    el.innerHTML = `
      <button class="fast-main" type="button" data-fast="open">
        <span class="fast-icon" aria-hidden="true">🌙</span>
        <span class="grow"><strong class="fast-title">Fast timer</strong><span class="small muted fast-sub">${esc(bits)}</span></span>
      </button>
      <button class="btn fast-btn" type="button" data-fast="start">Start</button>`;
  } else {
    const eaten = eatenSince();
    el.innerHTML = `
      <button class="fast-main" type="button" data-fast="open" aria-label="Fasting, open details">
        <span class="fast-ring" data-ring></span>
        <span class="grow"><strong class="fast-title num" data-clock></strong><span class="small muted fast-sub" data-sub></span></span>
      </button>
      <button class="btn fast-btn" type="button" data-fast="end">End</button>
      ${eaten ? `
        <div class="fast-eaten small">
          <span class="grow">You logged ${esc(eaten.name)} at ${esc(fmtTime(parseTs(eaten.created_at)))}</span>
          <button class="btn btn-ghost" type="button" data-fast="end-eaten">End it there</button>
          <button class="btn btn-ghost btn-icon" type="button" data-fast="dismiss" aria-label="Still fasting">${ICON.close}</button>
        </div>` : ''}`;
  }
  el.onclick = onCard;
  tick();
}

function onCard(e) {
  const act = e.target.closest('[data-fast]')?.dataset.fast;
  const eaten = eatenSince();
  if (act === 'open') openFastSheet();
  else if (act === 'start') openForm('start');
  else if (act === 'end') openForm('end', data.active);
  else if (act === 'end-eaten') openForm('end', data.active, { end: parseTs(eaten.created_at).getTime() });
  else if (act === 'dismiss') { store.set(DISMISS_KEY, eaten.id); paintCard(); }
}

/** Marked days are whole days and may have run longer: "24+ h", not "24 h 00 min". */
function longestText() {
  const { longest_s: s, longest_at_least: more } = data.stats;
  return s % 3600 ? `${fmtDur(s)}${more ? '+' : ''}` : `${s / 3600}${more ? '+' : ''} h`;
}

function ringHtml(ms, goalHours) {
  const stage = stageAt(ms);
  // Without a target the ring fills towards the next stage.
  const from = goalHours ? 0 : STAGES[stage].from * HOUR;
  const to = goalHours ? goalHours * HOUR : (STAGES[stage + 1]?.from ?? 72) * HOUR;
  const pct = Math.max(0, Math.min(1, (ms - from) / (to - from)));
  const c = 2 * Math.PI * 21;
  return `<svg viewBox="0 0 48 48" aria-hidden="true"><circle cx="24" cy="24" r="21"/>
    <circle cx="24" cy="24" r="21" class="on" stroke-dasharray="${(c * pct).toFixed(1)} ${c.toFixed(1)}" transform="rotate(-90 24 24)"/></svg>
    <span aria-hidden="true">${STAGES[stage].art}</span>`;
}
function targetText(ms, a) {
  if (!a.goal_hours) return '';
  const left = a.goal_hours * HOUR - ms;
  return left > 0 ? `${fmtDur(left / 1000)} to ${a.goal_hours} h (${when(startMs(a) + a.goal_hours * HOUR)})` : `${a.goal_hours} h target reached`;
}

/** Repaint every live element once a second while one of them is on screen. */
function tick() {
  clearTimeout(ticker);
  const a = data?.active;
  const roots = [card?.el, $('.fast-sheet')].filter((r) => r?.isConnected);
  if (!a || !roots.length) return;
  const ms = Math.max(0, Date.now() - startMs(a));
  const stage = stageAt(ms);
  for (const root of roots) {
    const set = (sel, fn) => { const n = $(sel, root); if (n) fn(n); };
    set('[data-clock]', (n) => { n.textContent = fmtClock(ms); });
    set('[data-sub]', (n) => { n.textContent = [STAGES[stage].name, targetText(ms, a)].filter(Boolean).join(' · '); });
    set('[data-ring]', (n) => { n.innerHTML = ringHtml(ms, a.goal_hours); });
    set('[data-record]', (n) => { n.hidden = !(data.stats.longest_s && ms / 1000 > data.stats.longest_s); });
    const list = $('[data-stages]', root);
    if (list && list.dataset.at !== String(stage)) { list.dataset.at = stage; list.innerHTML = stagesHtml(stage, startMs(a)); }
  }
  ticker = setTimeout(tick, 1000);
}

/* ---------- Fasting sheet ---------- */

function stagesHtml(at, start) {
  return STAGES.map((s, i) => `
    <li class="${i < at ? 'is-past' : i === at ? 'is-now' : ''}">
      <span class="fast-stage-art" aria-hidden="true">${s.art}</span>
      <span class="grow"><strong>${s.name}</strong>${i === at || at < 0 ? `<span class="small muted">${s.text}</span>` : ''}</span>
      <span class="small muted num">${start != null && i > at ? when(start + s.from * HOUR) : `${s.from} h`}</span>
    </li>`).join('');
}

function historyRow(f, longest) {
  const hit = f.goal_hours && f.duration_s >= f.goal_hours * 3600;
  return `
    <button class="list-item fast-row" type="button" data-id="${f.id}">
      <span class="grow">
        <span class="fast-row-top"><span>${esc(fmtDate(f.date))} <span class="small muted">from ${esc(fmtTime(parseTs(f.started_at)))}</span></span>
          <strong class="num">${hit ? '<span class="fast-hit" title="Target reached">✓</span> ' : ''}${esc(fmtDur(f.duration_s))}</strong></span>
        <span class="bar" style="--pct:${Math.min(100, (f.duration_s / longest) * 100).toFixed(1)};--bar-color:var(--fast)"><i></i></span>
      </span>
    </button>`;
}

function openFastSheet() {
  if (!data) return;
  const a = data.active;
  const s = data.stats;
  const longest = Math.max(1, ...data.fasts.map((f) => f.duration_s));
  const sheet = openSheet(`
    <div class="fast-sheet">
      ${a ? `
        <div class="fast-now">
          <span class="fast-ring is-big" data-ring></span>
          <div class="grow">
            <div class="subtitle">Fasting since ${esc(when(startMs(a)))}</div>
            <div class="fast-clock num" data-clock></div>
            <div class="small muted" data-sub></div>
            <div class="small fast-record" data-record hidden>🏔️ Longest one so far</div>
          </div>
        </div>
        <div class="row">
          <button class="btn grow" type="button" data-edit>Start &amp; target</button>
          <button class="btn btn-primary grow" type="button" data-end>End fast</button>
        </div>` : `
        <h2 class="food-sheet-title">Fasting</h2>
        <div class="row">
          <button class="btn grow" type="button" data-past>Log a past fast</button>
          <button class="btn btn-primary grow" type="button" data-start>Start a fast</button>
        </div>`}
      <div class="fast-stats">
        <div class="food-stat"><strong class="num is-fasted">${s.longest_s ? `${longestText()}` : '–'}</strong><span>Longest single fast</span></div>
        <div class="food-stat"><strong class="num">${s.average_s ? fmtDur(s.average_s) : '–'}</strong><span>Average, last 10</span></div>
        <div class="food-stat"><strong class="num">${Math.round(s.total_s / 3600).toLocaleString()} h</strong><span>Fasted in total</span></div>
        <div class="food-stat"><strong class="num">${s.targets_hit.toLocaleString()}</strong><span>Targets reached</span></div>
      </div>
      <details class="fast-stages-box"${a ? ' open' : ''}>
        <summary class="subtitle">What happens when</summary>
        <ol class="fast-stages" data-stages>${a ? '' : stagesHtml(-1, null)}</ol>
        <p class="food-trend-note">Rough averages, not medical advice. Your last meal, training and sleep all move these hours.</p>
      </details>
      ${data.fasts.length ? `
        <div>
          <div class="subtitle">History</div>
          <div class="list">${data.fasts.map((f) => historyRow(f, longest)).join('')}</div>
        </div>` : ''}
      ${a ? '<button class="btn btn-ghost" type="button" data-past>Log a past fast</button>' : ''}
      ${s.longest_at_least ? '<p class="food-trend-note">Days marked as fasted count as a full 24 hours each, so the longest fast may really be a little longer.</p>' : ''}
    </div>`);
  const on = (sel, fn) => { const n = $(sel, sheet); if (n) n.onclick = fn; };
  on('[data-start]', () => openForm('start'));
  on('[data-past]', () => openForm('past'));
  on('[data-end]', () => openForm('end', a));
  on('[data-edit]', () => openForm('running', a));
  for (const row of $$('.fast-row', sheet)) {
    row.onclick = () => openForm('edit', data.fasts.find((f) => String(f.id) === row.dataset.id));
  }
  tick();
}

/* ---------- One form for starting, ending, editing and past fasts ---------- */

const FORM = {
  start: { title: 'Start a fast', save: 'Start' },
  running: { title: 'Start & target', save: 'Save' },
  end: { title: 'End fast', save: 'End fast' },
  edit: { title: 'Edit fast', save: 'Save' },
  past: { title: 'Log a past fast', save: 'Save' },
};

function openForm(mode, fast = null, { end: endAt = null } = {}) {
  const now = Date.now();
  const hasEnd = mode === 'end' || mode === 'edit' || mode === 'past';
  const saved = store.get(GOAL_KEY);
  let goal = fast ? fast.goal_hours : saved === 'none' ? null : TARGETS.includes(Number(saved)) ? Number(saved) : 16;
  const init = {
    start: fast ? startMs(fast) : mode === 'past' ? now - 16 * HOUR : now,
    end: !hasEnd ? null : mode === 'edit' ? endMs(fast) : endAt ?? now,
  };
  // "Last meal": the newest food logged on the day it was eaten, if it can be the start of this fast.
  const lf = data.last_food;
  const meal = mode === 'start' && lf && toDateStr(parseTs(lf.created_at)) === lf.date ? parseTs(lf.created_at).getTime() : null;
  const mealOk = meal && now - meal > 5 * 60000 && now - meal < 24 * HOUR && !(data.fasts[0] && endMs(data.fasts[0]) > meal);

  const sheet = openSheet(`
    <h2 class="food-sheet-title">${FORM[mode].title}</h2>
    ${mealOk ? `<div class="chips"><button class="chip active" type="button" data-at="${now}">Now</button><button class="chip" type="button" data-at="${meal}">Last logged food, ${esc(when(meal))}</button></div>` : ''}
    <div class="fast-times">
      <label class="field"><span>Started</span><input class="input" type="datetime-local" data-s value="${localInputValue(new Date(init.start))}"></label>
      ${hasEnd ? `<label class="field"><span>Ended</span><input class="input" type="datetime-local" data-e value="${localInputValue(new Date(init.end))}"></label>` : ''}
    </div>
    <div class="field"><span>Target</span>
      <div class="fast-goals" role="group" aria-label="Target">
        ${[null, ...TARGETS].map((h) => `<button class="chip" type="button" data-goal="${h ?? ''}">${h ? `${h} h` : 'None'}</button>`).join('')}
      </div>
    </div>
    <p class="small muted" data-info></p>
    <div class="row">
      ${fast ? '<button class="btn btn-danger" type="button" data-del>Delete</button>' : '<button class="btn" type="button" data-cancel>Cancel</button>'}
      <button class="btn btn-primary grow" type="button" data-save>${FORM[mode].save}</button>
    </div>`);
  const inS = $('[data-s]', sheet);
  const inE = $('[data-e]', sheet);
  // The inputs only hold minutes: an untouched one keeps its exact time.
  const read = (input, ms) => (!input ? null : input.value === localInputValue(new Date(ms)) ? ms : new Date(input.value).getTime());

  function sync() {
    for (const c of $$('[data-goal]', sheet)) {
      const on = c.dataset.goal === String(goal ?? '');
      c.classList.toggle('active', on);
      c.setAttribute('aria-pressed', String(on));
    }
    const s = read(inS, init.start);
    const e = read(inE, init.end);
    for (const c of $$('[data-at]', sheet)) c.classList.toggle('active', Number(c.dataset.at) === s);
    const info = $('[data-info]', sheet);
    if (Number.isNaN(s) || Number.isNaN(e)) info.textContent = 'Pick a date and time';
    else if (hasEnd) info.textContent = e > s ? `${fmtDur((e - s) / 1000)}${goal ? (e - s >= goal * HOUR ? `, target of ${goal} h reached` : `, target ${goal} h`) : ''}` : 'The end must be after the start';
    else info.textContent = goal ? `Target reached ${toDateStr(new Date(s + goal * HOUR)) === todayStr() ? 'at' : 'on'} ${when(s + goal * HOUR)}` : 'No target: the clock just runs';
  }
  sheet.addEventListener('click', (e) => {
    const g = e.target.closest('[data-goal]');
    const at = e.target.closest('[data-at]');
    if (g) goal = g.dataset.goal ? Number(g.dataset.goal) : null;
    if (at) { init.start = Number(at.dataset.at); inS.value = localInputValue(new Date(init.start)); }
    if (g || at) sync();
  });
  sheet.addEventListener('input', sync);
  sync();

  const back = mode === 'edit' || mode === 'past' || mode === 'running'; // these came from the Fasting sheet
  const done = async (message) => {
    closeSheet();
    toast(message);
    await loadFasts();
    card?.onChange?.();
    if (back) openFastSheet();
  };
  const cancel = $('[data-cancel]', sheet);
  if (cancel) cancel.onclick = closeSheet;

  $('[data-save]', sheet).onclick = async (e) => {
    const s = read(inS, init.start);
    const en = read(inE, init.end);
    if (Number.isNaN(s) || Number.isNaN(en)) return toast('Pick a date and time.', { error: true });
    const btn = e.currentTarget;
    btn.disabled = true;
    const body = { date: toDateStr(new Date(s)), started_at: new Date(s).toISOString(), goal_hours: goal };
    if (hasEnd) Object.assign(body, { ended_at: new Date(en).toISOString(), days: en > s && en - s < 15 * 24 * HOUR ? fullDays(s, en) : [] });
    const res = await attempt(() => (fast ? api('PATCH', `/api/fasts/${fast.id}`, body) : api('POST', '/api/fasts', body)));
    if (!res) { btn.disabled = false; return undefined; }
    if (!hasEnd) store.set(GOAL_KEY, goal ?? 'none');
    await done(mode === 'start' ? 'Fast started' : mode === 'end' ? `Fast ended: ${fmtDur(res.duration_s)}` : 'Saved');
    if (mode === 'end' || mode === 'past') fun('fastEnd', { id: res.id });
    return undefined;
  };
  const del = $('[data-del]', sheet);
  if (del) {
    del.onclick = async () => {
      if (!await confirmSheet('Delete this fast? Its time is removed from your history.')) return;
      if (await attempt(() => api('DELETE', `/api/fasts/${fast.id}`))) await done('Fast deleted');
    };
  }
}

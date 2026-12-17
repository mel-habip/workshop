// Food tracker screen: day header, daily summary, quick add (text with optional dictation / photo /
// barcode / recent chips / manual), the day's entries grouped by meal (or a "fasted" mark on an empty
// day), a 7-day calories chart, and a Trends sheet for 7-120 days. Meal photos sent for analysis are
// saved with the entries and shown as thumbnails in the list and large in the edit sheet.
// Contract: CLAUDE.md -> "API contract" -> Food. Everything from the user, the AI or Open Food Facts
// goes through esc() before it reaches innerHTML.
import {
  api, esc, $, $$, toast, attempt, openSheet, closeSheet, confirmSheet,
  todayStr, addDays, parseDate, fmtDate, fmtNum, getSettings, healthClass, fun,
} from './core.js';

const MEALS = ['breakfast', 'lunch', 'dinner', 'snack'];
const MEAL_LABEL = { breakfast: 'Breakfast', lunch: 'Lunch', dinner: 'Dinner', snack: 'Snack' };
const BARCODE_FORMATS = ['ean_13', 'ean_8', 'upc_a', 'upc_e'];
// Used only if /api/settings fails, so the screen still renders something sensible.
const DEFAULT_GOALS = { goal_calories: 2000, goal_protein: 150, goal_carbs: 200, goal_fat: 70 };
// Photos are shrunk before upload: this is what keeps the AI cost per photo tiny.
const MAX_IMAGE_SIDE = 1024;
const JPEG_QUALITY = 0.8;
const DATE_RE = /^\d{4}-\d{2}-\d{2}$/;

const ICON = {
  prev: '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M15 18l-6-6 6-6"/></svg>',
  next: '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M9 18l6-6-6-6"/></svg>',
  send: '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M12 19V5M5 12l7-7 7 7"/></svg>',
  camera: '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M3 8.5A2.5 2.5 0 0 1 5.5 6H7l1.6-2h6.8L17 6h1.5A2.5 2.5 0 0 1 21 8.5v9a2.5 2.5 0 0 1-2.5 2.5h-13A2.5 2.5 0 0 1 3 17.5z"/><circle cx="12" cy="13" r="3.5"/></svg>',
  barcode: '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M3 7V5a2 2 0 0 1 2-2h2M17 3h2a2 2 0 0 1 2 2v2M21 17v2a2 2 0 0 1-2 2h-2M7 21H5a2 2 0 0 1-2-2v-2M7 8v8M10.5 8v8M14 8v8M17 8v8"/></svg>',
  plus: '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M12 5v14M5 12h14"/></svg>',
  close: '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M6 6l12 12M18 6L6 18"/></svg>',
  plate: '<svg viewBox="0 0 24 24" aria-hidden="true"><circle cx="12" cy="12" r="9"/><circle cx="12" cy="12" r="5"/></svg>',
  mic: '<svg viewBox="0 0 24 24" aria-hidden="true"><rect x="9" y="3" width="6" height="11" rx="3"/><path d="M5.5 11a6.5 6.5 0 0 0 13 0M12 17.5V21"/></svg>',
  box: '<svg viewBox="0 0 24 24" aria-hidden="true"><rect x="4" y="4" width="16" height="16" rx="4"/></svg>',
  check: '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M5 12.5l4.5 4.5L19 7.5"/></svg>',
};

// Web Speech API (Chrome on Android has it; audio goes to the browser's speech service, not the AI).
const SpeechRec = window.SpeechRecognition || window.webkitSpeechRecognition || null;

// Trends sheet ranges in days. One history request per sheet open fetches TREND_FETCH_DAYS (the
// server maximum) and every range is a slice of it, so switching ranges is instant and the streak can
// look back a whole year.
const TREND_RANGES = [7, 30, 90, 120];
const TREND_FETCH_DAYS = 366;
const ON_TARGET_BAND = 0.1; // "on target" = within +/-10% of goal_calories

/* ---------- Module state (survives re-renders and tab switches) ---------- */

const state = {
  date: todayStr(),
  followToday: true, // true while Mel is looking at "today", so the screen rolls over at midnight
  draftText: '',
  draftImage: null, // downscaled JPEG data URL waiting to be analysed
  analysing: false,
  trendDays: 30, // last range picked in the Trends sheet
};

/** Live dictation, if any. `rec` stays set until the recognizer ends so final words still land. */
const dictation = { rec: null, stopping: false };

/** Per-render UI handle. Replaced on every render(); `alive()` says whether it is still on screen. */
let ui = null;
const alive = (u = ui) => Boolean(u && u.root.isConnected);

/* ---------- Small formatters ---------- */

/** Calories: integer with thousands separators. */
const kcal = (n) => Math.round(Number(n) || 0).toLocaleString();
/** Macro grams: at most one decimal. */
const grams = (n) => fmtNum(Number(n) || 0);

function healthBadge(score, digits = 0) {
  if (score === null || score === undefined || score === '' || !Number.isFinite(Number(score))) return '';
  const s = Number(score);
  return `<span class="badge ${healthClass(s)}" title="Healthiness ${esc(fmtNum(s, digits))} out of 10">${esc(fmtNum(s, digits))}</span>`;
}

function macroLine(x) {
  return `<span class="food-pcf num">`
    + `<span><b class="food-p">P</b>${grams(x.protein)}</span>`
    + `<span><b class="food-c">C</b>${grams(x.carbs)}</span>`
    + `<span><b class="food-f">F</b>${grams(x.fat)}</span>`
    + `</span>`;
}

/** Meal to suggest for something eaten right now. */
function defaultMeal(now = new Date()) {
  const m = now.getHours() * 60 + now.getMinutes();
  if (m < 10 * 60 + 30) return 'breakfast';
  if (m < 15 * 60) return 'lunch';
  if (m < 21 * 60) return 'dinner';
  return 'snack';
}
const mealOf = (entry) => (MEALS.includes(entry.meal) ? entry.meal : 'snack');

/** Entries on a history day (falls back to "has calories" if the server omits the count). */
function entriesOf(d) {
  const n = Number(d?.entries);
  if (Number.isFinite(n)) return n;
  return Number(d?.calories) > 0 ? 1 : 0;
}
/**
 * What a history day was: 'eat' (has entries; refined to on/over/under when a goal is set),
 * 'fasted' (marked, ate nothing) or 'none' (simply not logged - left out of averages).
 */
function dayKind(d, goal) {
  if (entriesOf(d) > 0) {
    if (!(goal > 0)) return 'eat';
    const cal = Number(d.calories) || 0;
    if (cal > goal * (1 + ON_TARGET_BAND)) return 'over';
    if (cal < goal * (1 - ON_TARGET_BAND)) return 'under';
    return 'on';
  }
  return d?.fasted ? 'fasted' : 'none';
}
const shortDate = (str) => parseDate(str).toLocaleDateString(undefined, { month: 'short', day: 'numeric' });

/** Normalise anything item-shaped (AI result, recent item, entry) into a clean item for POST /api/food. */
function toItem(src) {
  const num = (v, digits = 1) => {
    const x = Number(v);
    return Number.isFinite(x) && x > 0 ? Math.round(x * 10 ** digits) / 10 ** digits : 0;
  };
  const opt = (v, digits = 1) => (v === null || v === undefined || v === '' || !Number.isFinite(Number(v)) ? null : num(v, digits));
  return {
    name: String(src.name ?? '').trim() || 'Food',
    quantity: String(src.quantity ?? '').trim(),
    calories: num(src.calories, 0),
    protein: num(src.protein),
    carbs: num(src.carbs),
    fat: num(src.fat),
    fiber: opt(src.fiber),
    sugar: opt(src.sugar),
    health_score: opt(src.health_score),
    health_note: src.health_note === null || src.health_note === undefined ? null : String(src.health_note),
  };
}

/* ---------- Render ---------- */

export async function render(view) {
  const today = todayStr();
  if (state.followToday || state.date > today) state.date = today;
  abortDictation(); // a dictation from a previous render would write into a detached input

  const root = document.createElement('div');
  root.className = 'food-screen';
  root.innerHTML = shellHtml();
  view.append(root);

  ui = { root, token: 0, day: null, settings: null, recent: [], history: null, relogging: new Set(), fastBusy: false };

  root.addEventListener('click', onClick);
  $('[data-ask]', root).addEventListener('submit', (e) => { e.preventDefault(); analyse(); });
  const text = $('[data-text]', root);
  text.value = state.draftText;
  text.addEventListener('input', () => { state.draftText = text.value; });
  $('[data-file]', root).addEventListener('change', onPhotoPicked);
  // Tapping the mic must not steal focus from the text box (keeps the keyboard state as it was).
  $('[data-mic]', root).addEventListener('mousedown', (e) => e.preventDefault());

  syncQuick();
  renderHeader();
  renderSummary();
  fun('foodScreen', root);
  await refresh();
}

function shellHtml() {
  return `
    <header class="food-head" data-head></header>
    <section class="card food-summary" data-summary aria-live="polite"></section>
    <section class="card food-quick">
      <form class="food-ask" data-ask autocomplete="off">
        <input class="food-ask-input" data-text type="text" enterkeyhint="send" autocapitalize="sentences"
          maxlength="500" placeholder="What did you eat?" aria-label="What did you eat?">
        <button class="btn btn-ghost btn-icon food-ask-mic" data-mic data-act="mic" type="button"
          aria-label="Dictate what you ate" aria-pressed="false" hidden>${ICON.mic}</button>
        <button class="btn btn-primary btn-icon food-ask-send" data-send type="submit" aria-label="Work out nutrition">${ICON.send}</button>
      </form>
      <div class="food-photo" data-photo hidden>
        <img class="food-photo-img" data-photo-img alt="Meal photo">
        <div class="grow small">
          <strong>Photo attached</strong>
          <div class="muted">Add a note like "ate half" if you want, then send.</div>
        </div>
        <button class="btn btn-ghost btn-icon" type="button" data-act="photo-remove" aria-label="Remove photo">${ICON.close}</button>
      </div>
      <div class="food-busy" data-busy hidden role="status">
        <span class="spinner"></span><span>Working out the nutrition...</span>
      </div>
      <div class="food-tools">
        <button class="btn" type="button" data-act="photo">${ICON.camera}<span>Photo</span></button>
        <button class="btn" type="button" data-act="barcode">${ICON.barcode}<span>Barcode</span></button>
        <button class="btn" type="button" data-act="manual">${ICON.plus}<span>Manual</span></button>
      </div>
      <input type="file" accept="image/*" capture="environment" data-file hidden>
      <div class="food-recent" data-recent-wrap hidden>
        <div class="subtitle">Log again</div>
        <div class="chips food-chips" data-recent></div>
      </div>
    </section>
    <div class="food-entries" data-entries></div>
    <section class="card food-week" data-week hidden></section>`;
}

function onClick(e) {
  const el = e.target.closest('[data-act]');
  if (!el || !alive() || !ui.root.contains(el) || el.disabled) return;
  switch (el.dataset.act) {
    case 'prev': selectDate(addDays(state.date, -1)); break;
    case 'next': selectDate(addDays(state.date, 1)); break;
    case 'today': selectDate(todayStr()); break;
    case 'day': selectDate(el.dataset.date); break;
    case 'retry': refresh(); break;
    case 'photo': if (!state.analysing) $('[data-file]', ui.root).click(); break;
    case 'photo-remove': state.draftImage = null; syncQuick(); break;
    case 'barcode': openBarcodeSheet(); break;
    case 'manual': openManualSheet(); break;
    case 'relog': relog(Number(el.dataset.idx), el); break;
    case 'mic': toggleDictation(); break;
    case 'fast': setFasted(true); break;
    case 'unfast': setFasted(false); break;
    case 'trends': openTrendsSheet(); break;
    case 'entry': {
      const entry = ui.day?.entries?.find((x) => String(x.id) === el.dataset.id);
      if (entry) openEditSheet(entry);
      break;
    }
    default: break;
  }
}

function selectDate(date) {
  if (!DATE_RE.test(date || '')) return;
  const today = todayStr();
  if (date > today) date = today;
  if (date === state.date) return;
  state.date = date;
  state.followToday = date === today;
  refresh();
}

/** Load the selected day (plus recent foods and the week) and update the screen in place. */
async function refresh() {
  const u = ui;
  if (!alive(u)) return;
  const token = ++u.token;
  const date = state.date;
  renderHeader();
  u.root.classList.add('is-loading');

  // Recent and history are nice-to-have: their failures are logged, not toasted, so a dead server
  // produces one toast rather than three.
  const recentP = api('GET', '/api/food/recent').catch((err) => { console.error(err); return null; });
  const historyP = api('GET', `/api/food/history?end=${date}&days=7`).catch((err) => { console.error(err); return null; });
  const settingsP = getSettings().catch((err) => { console.error(err); return null; });

  let day;
  try {
    day = await api('GET', `/api/food?date=${date}`);
  } catch (err) {
    if (token !== u.token || !alive(u)) return;
    console.error(err);
    toast(err.message || 'Could not load this day.', { error: true });
    u.root.classList.remove('is-loading');
    u.day = null;
    renderSummary();
    const label = fmtDate(date);
    $('[data-entries]', u.root).innerHTML = `
      <div class="card food-empty">
        <p>Couldn't load ${esc(label === 'Today' || label === 'Yesterday' ? label.toLowerCase() : label)}.</p>
        <button class="btn" type="button" data-act="retry">Try again</button>
      </div>`;
    return;
  }
  const settings = await settingsP;
  if (token !== u.token || !alive(u)) return;
  u.root.classList.remove('is-loading');
  const entries = Array.isArray(day?.entries) ? day.entries : [];
  u.day = { entries, totals: day?.totals || {}, fasted: Boolean(day?.fasted) && !entries.length };
  u.settings = settings;
  renderSummary();
  renderEntries();

  const [recent, history] = await Promise.all([recentP, historyP]);
  if (token !== u.token || !alive(u)) return;
  if (recent) { u.recent = Array.isArray(recent.items) ? recent.items : []; renderChips(); }
  if (history) { u.history = Array.isArray(history.days) ? history.days : []; renderWeek(); }
}

/* ---------- Sections ---------- */

function renderHeader() {
  const isToday = state.date === todayStr();
  const label = fmtDate(state.date);
  const sub = label === 'Today' || label === 'Yesterday'
    ? parseDate(state.date).toLocaleDateString(undefined, { weekday: 'long', month: 'short', day: 'numeric' })
    : 'Tap for today';
  $('[data-head]', ui.root).innerHTML = `
    <button class="btn btn-icon btn-ghost food-head-arrow" type="button" data-act="prev" aria-label="Previous day">${ICON.prev}</button>
    <button class="food-date" type="button" data-act="today" aria-label="${esc(label)}${isToday ? '' : ', jump to today'}">
      <span class="food-date-label">${esc(label)}</span>
      <span class="small muted">${esc(sub)}</span>
    </button>
    <button class="btn btn-icon btn-ghost food-head-arrow" type="button" data-act="next" aria-label="Next day" ${isToday ? 'disabled' : ''}>${ICON.next}</button>`;
}

function goals() {
  return { ...DEFAULT_GOALS, ...(ui.settings || {}) };
}

function renderSummary() {
  const el = $('[data-summary]', ui.root);
  const t = ui.day?.totals;
  if (!t) {
    el.innerHTML = `
      <div class="food-sum-top">
        <div><div class="food-sum-eaten num muted">--</div><div class="small muted">kcal eaten</div></div>
      </div>
      <div class="bar food-sum-bar"><i></i></div>`;
    return;
  }
  const g = goals();
  const eaten = Math.round(Number(t.calories) || 0);
  const goal = Math.round(Number(g.goal_calories) || 0);
  const diff = goal - eaten;
  const over = goal > 0 && diff < 0;
  const pct = goal > 0 ? Math.min(100, (eaten / goal) * 100) : 0;
  const extras = [];
  if (Number(t.fiber) > 0) extras.push(`Fibre ${grams(t.fiber)} g`);
  if (Number(t.sugar) > 0) extras.push(`Sugar ${grams(t.sugar)} g`);
  const hasHealth = t.health_score !== null && t.health_score !== undefined && Number.isFinite(Number(t.health_score));

  el.innerHTML = `
    <div class="food-sum-top">
      <div>
        <div class="food-sum-eaten num">${kcal(eaten)}</div>
        <div class="small muted">${goal > 0 ? `of ${kcal(goal)} kcal` : 'kcal eaten'}</div>
      </div>
      ${ui.day?.fasted ? `
        <div class="food-sum-left is-fasted">
          <div class="food-sum-left-num">Fasted</div>
          <div class="small">0 kcal day</div>
        </div>` : goal > 0 ? `
        <div class="food-sum-left ${over ? 'is-over' : ''}">
          <div class="food-sum-left-num num">${kcal(Math.abs(diff))}</div>
          <div class="small">${over ? 'kcal over' : 'kcal left'}</div>
        </div>` : ''}
    </div>
    <div class="bar food-sum-bar" style="--pct:${pct.toFixed(1)};${over ? '--bar-color:var(--danger)' : ''}"><i></i></div>
    <div class="food-macros">
      ${macroHtml('Protein', t.protein, g.goal_protein, 'protein')}
      ${macroHtml('Carbs', t.carbs, g.goal_carbs, 'carbs')}
      ${macroHtml('Fat', t.fat, g.goal_fat, 'fat')}
    </div>
    ${hasHealth || extras.length ? `
      <div class="food-sum-foot">
        <span class="small muted">${esc(extras.join(' · '))}</span>
        ${hasHealth ? `<span class="food-sum-health small muted">Healthiness ${healthBadge(t.health_score, 1)}</span>` : ''}
      </div>` : ''}`;
}

function macroHtml(label, value, goal, key) {
  const v = Number(value) || 0;
  const gl = Number(goal) || 0;
  const pct = gl > 0 ? Math.min(100, (v / gl) * 100) : 0;
  return `
    <div class="food-macro">
      <div class="food-macro-label small"><i class="food-dot food-dot-${key}"></i>${label}</div>
      <div class="food-macro-val num"><strong>${grams(v)}</strong><span class="muted small">${gl > 0 ? ` / ${fmtNum(gl, 0)}` : ''} g</span></div>
      <div class="bar" style="--pct:${pct.toFixed(1)};--bar-color:var(--${key})"><i></i></div>
    </div>`;
}

function renderChips() {
  const items = ui.recent || [];
  $('[data-recent-wrap]', ui.root).hidden = !items.length;
  $('[data-recent]', ui.root).innerHTML = items.map((it, i) => {
    const key = `${it.name}|${it.quantity}`;
    const label = `Log ${it.name}${it.quantity ? `, ${it.quantity}` : ''}, ${kcal(it.calories)} kcal`;
    return `
      <button class="chip food-chip" type="button" data-act="relog" data-idx="${i}" aria-label="${esc(label)}" ${ui.relogging.has(key) ? 'disabled' : ''}>
        <span class="food-chip-name">${esc(it.name)}</span>
        ${it.quantity ? `<span class="food-chip-qty">${esc(it.quantity)}</span>` : ''}
        <span class="food-chip-kcal num">${kcal(it.calories)}</span>
      </button>`;
  }).join('');
}

function renderEntries() {
  const el = $('[data-entries]', ui.root);
  const entries = ui.day?.entries || [];
  if (!entries.length) {
    const isToday = state.date === todayStr();
    const busy = ui.fastBusy;
    if (ui.day?.fasted) {
      // An intentional fast, not an empty day. Logging food clears the mark on the server.
      el.innerHTML = `
        <div class="card food-fasted">
          <span class="food-fasted-icon">${ICON.check}</span>
          <div class="grow">
            <p class="food-empty-title">${isToday ? 'Fasting today' : 'Fasted this day'}</p>
            <p class="small muted">Counts as a 0 kcal day. Logging food clears it.</p>
          </div>
          <button class="btn btn-ghost food-fast-undo" type="button" data-act="unfast" ${busy ? 'disabled' : ''}>
            ${busy ? '<span class="spinner"></span>' : 'Undo'}
          </button>
        </div>`;
      return;
    }
    el.innerHTML = `
      <div class="card food-empty">
        <span class="food-empty-icon">${ICON.plate}</span>
        <p class="food-empty-title">${isToday ? 'Nothing logged yet today' : `Nothing logged on ${esc(fmtDate(state.date))}`}</p>
        <p class="small muted">Type what you ate, snap a photo or scan a barcode above.</p>
        <button class="btn food-fast-btn" type="button" data-act="fast" aria-pressed="false" ${busy ? 'disabled' : ''}>
          ${busy ? '<span class="spinner"></span>' : ICON.box}<span>${isToday ? 'Fasting today' : 'Fasted this day'}</span>
        </button>
      </div>`;
    return;
  }
  el.innerHTML = MEALS.map((meal) => {
    const list = entries.filter((x) => mealOf(x) === meal);
    if (!list.length) return '';
    const subtotal = list.reduce((sum, x) => sum + (Number(x.calories) || 0), 0);
    // Several items from one photo share it: show the thumbnail on the first of them only.
    const seen = new Set();
    const rows = list.map((x) => {
      const thumb = Boolean(x.photo) && !seen.has(x.photo);
      if (x.photo) seen.add(x.photo);
      return entryRow(x, thumb);
    });
    return `
      <section class="card food-meal">
        <header class="food-meal-head">
          <h3>${MEAL_LABEL[meal]}</h3>
          <span class="num small muted"><strong class="food-meal-kcal">${kcal(subtotal)}</strong> kcal</span>
        </header>
        <div class="list">${rows.join('')}</div>
      </section>`;
  }).join('');
}

function entryRow(x, showThumb = false) {
  return `
    <button class="list-item food-entry" type="button" data-act="entry" data-id="${esc(x.id)}">
      ${showThumb ? `<img class="food-entry-thumb" src="${esc(photoUrl(x.photo))}" loading="lazy" alt="">` : ''}
      <div class="grow">
        <div class="food-entry-name">${esc(x.name)}</div>
        <div class="food-entry-meta small">
          ${x.quantity ? `<span class="food-entry-qty muted">${esc(x.quantity)}</span>` : ''}
          ${macroLine(x)}
        </div>
      </div>
      <div class="food-entry-side">
        ${healthBadge(x.health_score)}
        <div class="food-entry-kcal num"><strong>${kcal(x.calories)}</strong><span class="small muted">kcal</span></div>
      </div>
    </button>`;
}

function renderWeek() {
  const el = $('[data-week]', ui.root);
  const days = (ui.history || []).filter((d) => DATE_RE.test(d?.date || ''));
  if (!days.length) { el.hidden = true; return; }
  el.hidden = false;
  const goal = Math.round(Number(goals().goal_calories) || 0);
  const values = days.map((d) => Math.max(0, Number(d.calories) || 0));
  const top = Math.max(goal * 1.2, ...values, 1); // headroom so the goal line never hugs the top
  // Average per eating day: unlogged days (no entries, not fasted) and fasted days are left out,
  // matching the "per eating day" average in the Trends sheet.
  const eaten = days.filter((d) => entriesOf(d) > 0).map((d) => Math.max(0, Number(d.calories) || 0));
  const avg = eaten.length ? eaten.reduce((a, b) => a + b, 0) / eaten.length : 0;
  const today = todayStr();
  const isToday = state.date === today;

  const cols = days.map((d, i) => {
    const v = values[i];
    const selected = d.date === state.date;
    const over = goal > 0 && v > goal;
    const fasted = !entriesOf(d) && Boolean(d.fasted);
    const unlogged = !entriesOf(d) && !d.fasted && d.date < today; // today may simply not be logged yet
    const h = v > 0 ? Math.max(4, (v / top) * 100) : 0;
    const dt = parseDate(d.date);
    const letter = dt.toLocaleDateString(undefined, { weekday: 'narrow' });
    const long = dt.toLocaleDateString(undefined, { weekday: 'long', month: 'short', day: 'numeric' });
    const what = fasted ? 'fasted' : unlogged ? 'not logged' : `${kcal(v)} kcal`;
    const cls = `${selected ? ' is-selected' : ''}${over ? ' is-over' : ''}${fasted ? ' is-fasted' : ''}${unlogged ? ' is-unlogged' : ''}`;
    return `
      <button class="food-week-col${cls}" type="button"
        data-act="day" data-date="${esc(d.date)}" aria-label="${esc(long)}: ${what}" ${selected ? 'aria-current="date"' : ''}>
        <span class="food-week-val num">${selected && v > 0 ? kcal(v) : ''}</span>
        <span class="food-week-track"><i style="--h:${h.toFixed(1)}"></i></span>
        <span class="food-week-day">${esc(letter)}</span>
      </button>`;
  }).join('');

  el.innerHTML = `
    <div class="food-week-head">
      <span class="subtitle">${isToday ? 'Last 7 days' : `7 days to ${esc(fmtDate(state.date))}`}</span>
      <span class="food-week-side">
        <span class="small muted num">${avg > 0 ? `Avg ${kcal(avg)} kcal` : ''}</span>
        <button class="btn btn-ghost food-week-more" type="button" data-act="trends" aria-label="Open trends for longer periods">Trends${ICON.next}</button>
      </span>
    </div>
    <div class="food-week-chart">
      ${goal > 0 ? `<div class="food-week-goal" style="--goal:${((goal / top) * 100).toFixed(1)}"><span>${kcal(goal)}</span></div>` : ''}
      ${cols}
    </div>`;
}

/* ---------- Fasted days ---------- */
// Only offered on a day with no entries. The server refuses (409) if the day has food and clears the
// mark itself when food is saved, so the next refresh() always shows the truth.

async function setFasted(fasted) {
  const u = ui;
  if (!alive(u) || u.fastBusy || !u.day || u.day.entries.length) return;
  const date = state.date;
  u.fastBusy = true;
  renderEntries();
  let res;
  try {
    res = await attempt(() => api('PUT', `/api/food/day/${date}`, { fasted }));
  } finally {
    u.fastBusy = false;
  }
  if (!alive(u)) return;
  if (res) {
    const now = Boolean(res.fasted);
    if (state.date === date && u.day) u.day.fasted = now;
    const h = (u.history || []).find((d) => d.date === date);
    if (h) h.fasted = now && !entriesOf(h);
    toast(now ? 'Marked as a fasted day' : 'Fast mark removed');
    fun('fast', { date, fasted: now });
  }
  renderSummary();
  renderEntries();
  renderWeek();
}

/* ---------- Trends sheet (7 / 30 / 90 / 120 days) ---------- */

/** Stats for `days` (the chosen range). `all` is the full fetched window ending today, for the streak. */
function trendStats(days, all, goal) {
  const today = todayStr();
  const counted = (d) => entriesOf(d) > 0 || Boolean(d.fasted);
  // Days before the first-ever logged or fasted day are "before tracking started", not missed days.
  const firstDate = all.find(counted)?.date || '9999-99-99';
  const s = { on: 0, over: 0, under: 0, fasted: 0, unlogged: 0, eatDays: 0, cal: 0, protein: 0, streak: 0, streakCapped: false };
  for (const d of days) {
    const kind = dayKind(d, goal);
    if (kind === 'none') { if (d.date >= firstDate && d.date < today) s.unlogged += 1; continue; } // today may just not be logged yet
    if (kind === 'fasted') { s.fasted += 1; s.under += goal > 0 ? 1 : 0; continue; } // a 0 kcal day
    s.eatDays += 1;
    s.cal += Math.max(0, Number(d.calories) || 0);
    s.protein += Math.max(0, Number(d.protein) || 0);
    if (kind === 'on') s.on += 1;
    else if (kind === 'over') s.over += 1;
    else if (kind === 'under') s.under += 1;
  }
  s.avgCal = s.eatDays ? s.cal / s.eatDays : null;
  s.avgProtein = s.eatDays ? s.protein / s.eatDays : null;
  // Streak: consecutive logged-or-fasted days ending today, or yesterday if today isn't logged yet.
  let i = all.length - 1;
  if (i >= 0 && all[i].date === today && !counted(all[i])) i -= 1;
  while (i >= 0 && counted(all[i])) { s.streak += 1; i -= 1; }
  s.streakCapped = s.streak > 0 && i < 0;
  return s;
}

function openTrendsSheet() {
  if (!alive()) return;
  const u = ui;
  let all = null; // history days, oldest first, ending today
  let closed = false;
  let token = 0;

  const sheet = openSheet(`
    <div class="food-trend-head">
      <h2 class="food-sheet-title grow">Trends</h2>
      <div class="food-trend-ranges" role="group" aria-label="Time range">
        ${TREND_RANGES.map((n) => `<button class="chip" type="button" data-range="${n}">${n}d</button>`).join('')}
      </div>
    </div>
    <div class="food-trend-body" data-body></div>`,
  { onClose: () => { closed = true; } });
  const body = $('[data-body]', sheet);

  const syncChips = () => {
    for (const c of $$('[data-range]', sheet)) {
      const on = Number(c.dataset.range) === state.trendDays;
      c.classList.toggle('active', on);
      c.setAttribute('aria-pressed', String(on));
    }
  };

  const openDay = (date) => {
    closeSheet();
    if (!alive(u)) return;
    selectDate(date);
    window.scrollTo({ top: 0, behavior: 'smooth' });
  };

  async function load() {
    const t = ++token;
    body.innerHTML = '<div class="food-trend-state"><span class="spinner"></span><span>Loading...</span></div>';
    const res = await attempt(() => api('GET', `/api/food/history?end=${todayStr()}&days=${TREND_FETCH_DAYS}`));
    if (closed || t !== token) return;
    if (!res) {
      body.innerHTML = `
        <div class="food-trend-state">
          <span>Couldn't load your history.</span>
          <button class="btn" type="button" data-retry>Try again</button>
        </div>`;
      $('[data-retry]', body).onclick = load;
      return;
    }
    all = (Array.isArray(res.days) ? res.days : []).filter((d) => DATE_RE.test(d?.date || ''));
    draw();
  }

  function draw() {
    if (closed || !all) return;
    const n = state.trendDays;
    const days = all.slice(-n);
    if (!days.length) { body.innerHTML = '<p class="empty small">No history yet.</p>'; return; }
    const g = goals();
    const goal = Math.round(Number(g.goal_calories) || 0);
    const pGoal = Math.round(Number(g.goal_protein) || 0);
    const s = trendStats(days, all, goal);
    const top = Math.max(goal * 1.25, ...days.map((d) => Number(d.calories) || 0), 1);
    const dense = days.length > 45;

    const cols = days.map((d) => {
      const kind = dayKind(d, goal);
      const cal = Math.max(0, Number(d.calories) || 0);
      const h = entriesOf(d) > 0 ? Math.max(2, (cal / top) * 100) : 0;
      return `<span class="food-trend-col is-${kind}${d.date === state.date ? ' is-current' : ''}"><i style="--h:${h.toFixed(1)}"></i></span>`;
    }).join('');

    const mid = days[Math.floor((days.length - 1) / 2)].date;
    const last = days[days.length - 1].date;
    const pct = (v, gl) => (gl > 0 && v !== null ? Math.round(((v - gl) / gl) * 100) : null);
    const calPct = pct(s.avgCal, goal);
    const calCls = calPct === null ? '' : Math.abs(calPct) <= ON_TARGET_BAND * 100 ? 'is-on' : calPct > 0 ? 'is-over' : '';
    const protCls = s.avgProtein !== null && pGoal > 0 && s.avgProtein >= pGoal * (1 - ON_TARGET_BAND) ? 'is-on' : '';
    const count = (v) => (goal > 0 ? String(v) : '–');
    const signed = (p) => (p === null ? '' : ` · ${p > 0 ? '+' : ''}${p}%`);

    body.innerHTML = `
      <div class="food-trend-chart${dense ? ' is-dense' : ''}" data-chart role="img"
        aria-label="${esc(`Calories per day for the last ${n} days`)}" style="--n:${days.length}">
        <div class="food-trend-bars">${cols}</div>
        ${goal > 0 ? `<div class="food-trend-goal" style="--goal:${((goal / top) * 100).toFixed(1)}"></div>` : ''}
      </div>
      <div class="food-trend-axis num">
        <span>${esc(shortDate(days[0].date))}</span>
        ${days.length >= 14 ? `<span>${esc(shortDate(mid))}</span>` : ''}
        <span>${last === todayStr() ? 'Today' : esc(shortDate(last))}</span>
      </div>
      <button class="food-trend-readout" type="button" data-readout disabled>
        <span class="grow" data-readout-text>Tap a bar to open that day, or drag to inspect</span>
        <span class="food-trend-open" data-readout-open hidden>Open${ICON.next}</span>
      </button>
      <div class="food-trend-legend">
        ${goal > 0 ? `
          <span><i class="food-key is-on"></i>On target</span>
          <span><i class="food-key is-over"></i>Over</span>
          <span><i class="food-key is-under"></i>Under</span>` : '<span><i class="food-key is-on"></i>Eaten</span>'}
        <span><i class="food-key is-fasted"></i>Fasted</span>
        ${goal > 0 ? `<span><i class="food-key is-goal"></i>Goal ${kcal(goal)}</span>` : ''}
      </div>
      <div class="food-stats">
        <div class="food-stat food-stat-wide">
          <strong class="num ${calCls}">${s.avgCal === null ? '–' : kcal(s.avgCal)}<small>${goal > 0 ? ` / ${kcal(goal)}` : ''} kcal</small></strong>
          <span>avg per eating day${esc(signed(calPct))}</span>
        </div>
        <div class="food-stat food-stat-wide">
          <strong class="num ${protCls}">${s.avgProtein === null ? '–' : grams(Math.round(s.avgProtein))}<small>${pGoal > 0 ? ` / ${fmtNum(pGoal, 0)}` : ''} g</small></strong>
          <span>protein per eating day</span>
        </div>
        <div class="food-stat"><strong class="num is-on">${count(s.on)}</strong><span>On target</span></div>
        <div class="food-stat"><strong class="num is-over">${count(s.over)}</strong><span>Over</span></div>
        <div class="food-stat"><strong class="num">${count(s.under)}</strong><span>Under</span></div>
        <div class="food-stat"><strong class="num is-fasted">${s.fasted}</strong><span>Fasted</span></div>
        <div class="food-stat"><strong class="num${s.unlogged ? ' muted' : ''}">${s.unlogged}</strong><span>Not logged</span></div>
        <div class="food-stat"><strong class="num">${s.streak}${s.streakCapped ? '+' : ''}</strong><span>Streak</span></div>
      </div>
      <p class="food-trend-note">Day counts are out of the last ${n} days. ${goal > 0 ? `On target = within ±${ON_TARGET_BAND * 100}% of ${kcal(goal)} kcal; fasted days count as under. ` : ''}Averages leave out fasted and unlogged days. Streak = days in a row logged or fasted.</p>`;

    wireTrendChart(days);
  }

  function wireTrendChart(days) {
    const chart = $('[data-chart]', body);
    const cols = $$('.food-trend-col', chart);
    const readout = $('[data-readout]', body);
    const readText = $('[data-readout-text]', body);
    const readOpen = $('[data-readout-open]', body);
    let active = -1;
    let down = null; // { x } while a pointer is pressed
    let dragged = false;

    const idxAt = (x) => {
      const r = chart.getBoundingClientRect();
      return Math.min(days.length - 1, Math.max(0, Math.floor(((x - r.left) / r.width) * days.length)));
    };
    const setActive = (i) => {
      if (i === active) return;
      cols[active]?.classList.remove('is-active');
      active = i;
      if (i < 0) {
        readout.disabled = true;
        readText.textContent = 'Tap a bar to open that day, or drag to inspect';
        readOpen.hidden = true;
        return;
      }
      cols[i].classList.add('is-active');
      const d = days[i];
      const kind = dayKind(d, 0);
      const what = kind === 'fasted' ? 'Fasted'
        : kind === 'none' ? (d.date === todayStr() ? 'Nothing yet' : 'Not logged')
          : `${kcal(d.calories)} kcal · P ${grams(Math.round(Number(d.protein) || 0))} g`;
      readText.textContent = `${fmtDate(d.date)} · ${what}`;
      readout.disabled = false;
      readOpen.hidden = false;
    };

    chart.addEventListener('pointerdown', (e) => {
      down = { x: e.clientX };
      dragged = false;
      setActive(idxAt(e.clientX));
    });
    chart.addEventListener('pointermove', (e) => {
      if (down) {
        if (Math.abs(e.clientX - down.x) > 8) dragged = true;
        setActive(idxAt(e.clientX));
      } else if (e.pointerType === 'mouse') {
        setActive(idxAt(e.clientX));
      }
    });
    chart.addEventListener('pointerup', (e) => {
      if (!down) return;
      const wasDrag = dragged;
      down = null;
      if (!wasDrag) openDay(days[idxAt(e.clientX)].date); // a tap opens the day under the finger
    });
    chart.addEventListener('pointercancel', () => { down = null; }); // the sheet scrolled instead
    chart.addEventListener('pointerleave', (e) => { if (e.pointerType === 'mouse' && !down) setActive(-1); });
    readout.addEventListener('click', () => { if (active >= 0) openDay(days[active].date); });
  }

  sheet.addEventListener('click', (e) => {
    const chip = e.target.closest('[data-range]');
    if (!chip) return;
    const n = Number(chip.dataset.range);
    if (!TREND_RANGES.includes(n) || n === state.trendDays) return;
    state.trendDays = n;
    syncChips();
    draw();
  });

  if (!TREND_RANGES.includes(state.trendDays)) state.trendDays = 30;
  syncChips();
  load();
}

/* ---------- Quick add: text and photo -> AI ---------- */

function syncQuick() {
  if (!alive()) return;
  const r = ui.root;
  const busy = state.analysing;
  $('[data-photo]', r).hidden = !state.draftImage;
  const img = $('[data-photo-img]', r);
  if (state.draftImage && img.getAttribute('src') !== state.draftImage) img.src = state.draftImage;
  if (!state.draftImage) img.removeAttribute('src');
  $('[data-busy]', r).hidden = !busy;
  const text = $('[data-text]', r);
  text.disabled = busy;
  const listening = Boolean(dictation.rec) && !dictation.stopping;
  text.placeholder = listening ? 'Listening...' : state.draftImage ? 'Add a note (optional)' : 'What did you eat?';
  const send = $('[data-send]', r);
  send.disabled = busy;
  send.innerHTML = busy ? '<span class="spinner"></span>' : ICON.send;
  for (const b of $$('.food-tools .btn, [data-act="photo-remove"]', r)) b.disabled = busy;
  $('.food-quick', r).classList.toggle('is-busy', busy);

  const mic = $('[data-mic]', r);
  mic.hidden = !SpeechRec;
  mic.disabled = busy;
  mic.classList.toggle('is-listening', listening);
  mic.setAttribute('aria-pressed', String(listening));
  mic.setAttribute('aria-label', listening ? 'Stop dictation' : 'Dictate what you ate');
  $('.food-ask', r).classList.toggle('is-listening', listening);
}

/* ---------- Dictation (Web Speech API) ---------- */
// Words appear in the box as they are spoken, appended to anything already typed. It never
// auto-submits: analysis costs money and misheard words are common, so Mel reviews and taps send.

function toggleDictation() {
  if (dictation.rec && !dictation.stopping) stopDictation();
  else if (!dictation.rec) startDictation();
}

function startDictation() {
  if (!SpeechRec || state.analysing || dictation.rec || !alive()) return;
  const u = ui;
  const input = $('[data-text]', u.root);
  let rec;
  try {
    rec = new SpeechRec();
  } catch (err) {
    console.error(err);
    toast("Voice input isn't available in this browser.", { error: true });
    return;
  }
  rec.lang = navigator.language || 'en-US';
  rec.interimResults = true;
  // Single utterance: Chrome on Android duplicates words in continuous mode. It stops after a pause;
  // a second tap stops it early.
  rec.continuous = false;
  rec.maxAlternatives = 1;
  const base = input.value.replace(/\s+$/, '');

  rec.onresult = (e) => {
    if (dictation.rec !== rec || !alive(u)) return;
    let said = '';
    for (let i = 0; i < e.results.length; i += 1) said += e.results[i][0]?.transcript || '';
    said = said.replace(/\s+/g, ' ').trim();
    const value = (base && said ? `${base} ${said}` : base || said).slice(0, 500);
    input.value = value;
    state.draftText = value;
    input.scrollLeft = input.scrollWidth; // keep the newest words visible
  };
  rec.onerror = (e) => {
    if (dictation.rec !== rec) return; // aborted on purpose
    const code = e.error;
    console.warn('Speech recognition error:', code, e.message);
    if (code === 'not-allowed' || code === 'service-not-allowed') {
      toast('Voice input needs microphone permission. Allow the microphone for this app in Chrome, then try again.', { error: true });
    } else if (code === 'audio-capture') {
      toast("Couldn't use the microphone. Is another app using it?", { error: true });
    } else if (code === 'network') {
      toast('Voice input needs an internet connection on the phone.', { error: true });
    } else if (code !== 'no-speech' && code !== 'aborted') {
      toast('Voice input stopped. Try again or type it.', { error: true });
    }
  };
  rec.onend = () => {
    if (dictation.rec !== rec) return;
    dictation.rec = null;
    dictation.stopping = false;
    syncQuick();
  };

  try {
    rec.start();
  } catch (err) {
    console.error(err);
    toast("Couldn't start voice input. Try again.", { error: true });
    return;
  }
  dictation.rec = rec;
  dictation.stopping = false;
  syncQuick();
}

/** Stop listening but keep the final words (they arrive just before `end`). */
function stopDictation() {
  const rec = dictation.rec;
  if (!rec) return;
  dictation.stopping = true;
  syncQuick();
  try { rec.stop(); } catch { abortDictation(); }
}

/** Stop at once and ignore anything still in flight (navigation, analysis, re-render). */
function abortDictation() {
  const rec = dictation.rec;
  if (!rec) return;
  dictation.rec = null;
  dictation.stopping = false;
  try { rec.abort(); } catch { /* already stopped */ }
  syncQuick();
}

window.addEventListener('hashchange', abortDictation);
document.addEventListener('visibilitychange', () => { if (document.visibilityState === 'hidden') abortDictation(); });

async function onPhotoPicked(e) {
  const input = e.target;
  const file = input.files?.[0];
  input.value = ''; // allow picking the same file again
  if (!file) return;
  const dataUrl = await attempt(() => downscaleImage(file));
  if (!dataUrl) return;
  state.draftImage = dataUrl;
  syncQuick();
}

/** Shrink a photo so its longest side is <= MAX_IMAGE_SIDE and encode it as a JPEG data URL. */
async function downscaleImage(file) {
  let source;
  let width;
  let height;
  let cleanup = () => {};
  try {
    source = await createImageBitmap(file, { imageOrientation: 'from-image' });
    width = source.width;
    height = source.height;
    cleanup = () => source.close?.();
  } catch {
    const url = URL.createObjectURL(file);
    cleanup = () => URL.revokeObjectURL(url);
    try {
      source = await new Promise((resolve, reject) => {
        const img = new Image();
        img.onload = () => resolve(img);
        img.onerror = reject;
        img.src = url;
      });
    } catch {
      cleanup();
      throw new Error("That photo couldn't be read. Try taking it again.");
    }
    width = source.naturalWidth;
    height = source.naturalHeight;
  }
  try {
    if (!width || !height) throw new Error("That photo couldn't be read. Try taking it again.");
    const scale = Math.min(1, MAX_IMAGE_SIDE / Math.max(width, height));
    const canvas = document.createElement('canvas');
    canvas.width = Math.max(1, Math.round(width * scale));
    canvas.height = Math.max(1, Math.round(height * scale));
    const ctx = canvas.getContext('2d');
    ctx.fillStyle = '#fff'; // JPEG has no transparency; avoid black backgrounds on PNGs
    ctx.fillRect(0, 0, canvas.width, canvas.height);
    ctx.imageSmoothingQuality = 'high';
    ctx.drawImage(source, 0, 0, canvas.width, canvas.height);
    return canvas.toDataURL('image/jpeg', JPEG_QUALITY);
  } finally {
    cleanup();
  }
}

async function analyse() {
  if (state.analysing || !alive()) return;
  abortDictation(); // whatever was heard so far is already in the box
  const text = $('[data-text]', ui.root).value.trim();
  const image = state.draftImage;
  if (!text && !image) {
    $('[data-text]', ui.root).focus();
    toast('Type what you ate, or add a photo.');
    return;
  }
  state.analysing = true;
  syncQuick();
  let res;
  try {
    const body = {};
    if (text) body.text = text;
    if (image) body.image = image;
    res = await attempt(() => api('POST', '/api/food/analyze', body));
  } finally {
    state.analysing = false;
    syncQuick();
  }
  if (!res || !alive()) return;
  const items = Array.isArray(res.items) ? res.items : [];
  if (!items.length) {
    toast(image ? 'No food found in that photo. Try a closer shot or describe it.' : 'No food found in that. Try describing what you ate.', { error: true });
    return;
  }
  openReviewSheet(items, { text, image });
}

function mealChipsHtml(selected) {
  return `
    <div class="food-meals" role="group" aria-label="Meal">
      ${MEALS.map((m) => `<button class="chip${m === selected ? ' active' : ''}" type="button" data-meal="${m}" aria-pressed="${m === selected}">${MEAL_LABEL[m]}</button>`).join('')}
    </div>`;
}
function wireMealChips(sheet) {
  sheet.addEventListener('click', (e) => {
    const chip = e.target.closest('[data-meal]');
    if (!chip) return;
    for (const c of $$('[data-meal]', sheet)) {
      c.classList.toggle('active', c === chip);
      c.setAttribute('aria-pressed', String(c === chip));
    }
  });
}
const readMeal = (sheet) => $('[data-meal].active', sheet)?.dataset.meal || defaultMeal();

function busyButton(btn, label) {
  btn.disabled = true;
  btn.innerHTML = `<span class="spinner"></span><span>${esc(label)}</span>`;
}

/**
 * Save items for the selected day. `image` (the downscaled data URL that was analysed) is stored once
 * by the server and linked to every entry from this call. Returns the response or undefined (error
 * already toasted).
 */
function saveItems(items, meal, source, image) {
  const body = { date: state.date, meal, source, items };
  if (image) body.image = image;
  return attempt(() => api('POST', '/api/food', body));
}

/** URL of a saved meal photo (escape it again when it goes into an attribute). */
const photoUrl = (photo) => `/photos/${encodeURIComponent(photo)}`;

/** Full-size photo over everything (including an open sheet); any tap closes it. */
function openPhotoViewer(photo) {
  closePhotoViewer();
  const el = document.createElement('div');
  el.className = 'food-photo-viewer';
  el.setAttribute('role', 'dialog');
  el.setAttribute('aria-label', 'Meal photo, tap to close');
  el.innerHTML = `<img src="${esc(photoUrl(photo))}" alt="Meal photo">`;
  el.addEventListener('click', closePhotoViewer);
  document.body.append(el);
}
function closePhotoViewer() {
  for (const el of $$('.food-photo-viewer')) el.remove();
}
window.addEventListener('hashchange', closePhotoViewer);

/** After a successful save: close this sheet (if still open), confirm, and reload the day. */
function afterSave(sheet, message) {
  if (sheet.isConnected) closeSheet();
  toast(message);
  refresh();
  fun('food', { date: state.date });
}

function openReviewSheet(rawItems, draft) {
  const items = rawItems.map(toItem);
  let saving = false;
  const sheet = openSheet(`
    <div class="food-sheet-head">
      ${draft.image ? `<img class="food-review-thumb" src="${esc(draft.image)}" alt="Your meal photo">` : ''}
      <div class="grow">
        <h2 class="food-sheet-title">Review and log</h2>
        <p class="small muted food-review-src">${draft.text ? esc(`"${draft.text}"`) : 'From your photo'}</p>
      </div>
    </div>
    <div class="food-review-list" data-list></div>
    <div class="food-review-total" data-total></div>
    <div class="food-sheet-group"><span class="subtitle">Meal</span>${mealChipsHtml(defaultMeal())}</div>
    <div class="row">
      <button class="btn btn-ghost" type="button" data-cancel>Cancel</button>
      <button class="btn btn-primary grow" type="button" data-save>Log</button>
    </div>`);
  wireMealChips(sheet);
  const saveBtn = $('[data-save]', sheet);

  const draw = () => {
    const total = items.reduce((s, it) => s + it.calories, 0);
    $('[data-list]', sheet).innerHTML = items.length
      ? items.map((it, i) => `
        <div class="food-review-item">
          <div class="grow">
            <div class="food-review-line">
              <strong class="food-entry-name">${esc(it.name)}</strong>
              <span class="num food-review-kcal"><strong>${kcal(it.calories)}</strong> <span class="small muted">kcal</span></span>
            </div>
            <div class="food-entry-meta small">
              ${it.quantity ? `<span class="food-entry-qty muted">${esc(it.quantity)}</span>` : ''}
              ${macroLine(it)}
            </div>
            ${it.health_score !== null || it.health_note ? `
              <div class="food-review-note small">${healthBadge(it.health_score)}<span class="muted">${esc(it.health_note || '')}</span></div>` : ''}
          </div>
          <button class="btn btn-ghost btn-icon" type="button" data-remove="${i}" aria-label="Remove ${esc(it.name)}">${ICON.close}</button>
        </div>`).join('')
      : '<p class="empty small">Everything removed. Cancel and try again.</p>';
    const sum = (k) => items.reduce((s, it) => s + it[k], 0);
    $('[data-total]', sheet).innerHTML = items.length
      ? `<span class="small muted">Total</span><span class="food-entry-meta small">${macroLine({ protein: sum('protein'), carbs: sum('carbs'), fat: sum('fat') })}</span>`
      : '';
    saveBtn.disabled = !items.length || saving;
    if (!saving) saveBtn.textContent = items.length ? `Log ${kcal(total)} kcal` : 'Log';
  };
  draw();

  sheet.addEventListener('click', (e) => {
    const rm = e.target.closest('[data-remove]');
    if (!rm || saving) return;
    items.splice(Number(rm.dataset.remove), 1);
    draw();
  });
  $('[data-cancel]', sheet).onclick = closeSheet;
  saveBtn.onclick = async () => {
    if (saving || !items.length) return;
    saving = true;
    busyButton(saveBtn, 'Saving...');
    const total = items.reduce((s, it) => s + it.calories, 0);
    // The photo is kept only when these items came from an analysis that included it.
    const res = await saveItems(items, readMeal(sheet), 'ai', draft.image || null);
    saving = false;
    if (!res) { draw(); return; }
    // Clear the quick-add draft only if Mel hasn't started typing something new meanwhile.
    if (state.draftText.trim() === draft.text) {
      state.draftText = '';
      if (alive()) $('[data-text]', ui.root).value = '';
    }
    if (state.draftImage === draft.image) state.draftImage = null;
    syncQuick();
    afterSave(sheet, `Logged ${kcal(total)} kcal`);
  };
}

/* ---------- Recent chips: re-log without the AI ---------- */

async function relog(idx, btn) {
  const u = ui;
  const item = u.recent?.[idx];
  if (!item) return;
  const key = `${item.name}|${item.quantity}`;
  if (u.relogging.has(key)) return;
  u.relogging.add(key);
  btn.disabled = true;
  const meal = defaultMeal();
  const res = await saveItems([toItem(item)], meal, 'relog');
  u.relogging.delete(key);
  btn.disabled = false;
  if (!res) return;
  toast(`Logged ${item.name} to ${MEAL_LABEL[meal].toLowerCase()} · ${kcal(item.calories)} kcal`);
  refresh();
  fun('food', { date: state.date, from: btn });
}

/* ---------- Barcode ---------- */

function openBarcodeSheet() {
  const canScan = 'BarcodeDetector' in window && Boolean(navigator.mediaDevices?.getUserMedia);
  let stream = null;
  let detector = null;
  let timer = null;
  let closed = false;
  let looking = false;

  const stopCamera = () => {
    clearTimeout(timer);
    timer = null;
    stream?.getTracks().forEach((t) => t.stop());
    stream = null;
  };

  const sheet = openSheet(`
    <h2 class="food-sheet-title">Scan a barcode</h2>
    ${canScan ? `
      <div class="food-scan" data-scan>
        <video class="food-scan-video" playsinline muted autoplay></video>
        <div class="food-scan-frame" aria-hidden="true"></div>
        <div class="food-scan-msg small" data-scan-msg>Starting camera...</div>
        <button class="btn food-scan-again" type="button" data-again hidden>Scan again</button>
      </div>` : ''}
    <form class="row food-code-form" data-code-form autocomplete="off">
      <input class="input grow num" data-code type="text" inputmode="numeric" pattern="[0-9]*" maxlength="14"
        enterkeyhint="search" placeholder="${canScan ? 'Or type the number' : 'Type the barcode number'}" aria-label="Barcode number">
      <button class="btn btn-primary" type="submit" data-lookup>Look up</button>
    </form>
    ${canScan ? '' : '<p class="small muted">Live scanning is not available in this browser, so type the digits under the barcode.</p>'}`,
  { onClose: () => { closed = true; stopCamera(); } });

  const codeInput = $('[data-code]', sheet);
  const lookupBtn = $('[data-lookup]', sheet);
  const video = $('video', sheet);
  const msg = $('[data-scan-msg]', sheet);
  const againBtn = $('[data-again]', sheet);
  const setMsg = (text) => { if (msg) msg.textContent = text; };

  const cameraUnavailable = (text) => {
    stopCamera();
    const box = $('[data-scan]', sheet);
    if (box) box.hidden = true;
    codeInput.placeholder = 'Type the barcode number';
    toast(text);
    codeInput.focus();
  };

  async function startCamera() {
    if (closed) return;
    if (againBtn) againBtn.hidden = true;
    setMsg('Starting camera...');
    try {
      if (!detector) {
        const supported = await BarcodeDetector.getSupportedFormats();
        const formats = BARCODE_FORMATS.filter((f) => supported.includes(f));
        if (!formats.length) { cameraUnavailable("This phone can't read barcodes live. Type the number instead."); return; }
        detector = new BarcodeDetector({ formats });
      }
      const s = await navigator.mediaDevices.getUserMedia({ video: { facingMode: { ideal: 'environment' } }, audio: false });
      if (closed) { s.getTracks().forEach((t) => t.stop()); return; }
      stream = s;
      video.srcObject = s;
      await video.play().catch(() => {});
      setMsg('Point the camera at the barcode');
      scanLoop();
    } catch (err) {
      console.error(err);
      if (!closed) cameraUnavailable("Couldn't open the camera. Type the barcode number instead.");
    }
  }

  async function scanLoop() {
    if (closed || !stream) return;
    try {
      if (video.readyState >= 2) {
        const codes = await detector.detect(video);
        if (closed || !stream) return;
        const hit = codes.find((c) => /^\d{6,14}$/.test(c.rawValue || ''));
        if (hit) {
          stopCamera();
          navigator.vibrate?.(40);
          codeInput.value = hit.rawValue;
          setMsg(`Found ${hit.rawValue}`);
          lookup(hit.rawValue);
          return;
        }
      }
    } catch (err) {
      console.error(err);
    }
    timer = setTimeout(scanLoop, 200);
  }

  async function lookup(code) {
    if (looking || closed) return;
    looking = true;
    busyButton(lookupBtn, 'Looking...');
    const product = await attempt(() => api('GET', `/api/food/barcode/${encodeURIComponent(code)}`));
    looking = false;
    if (closed) return;
    if (product) { openProductSheet(product); return; }
    lookupBtn.disabled = false;
    lookupBtn.textContent = 'Look up';
    if (canScan && !stream && againBtn && !$('[data-scan]', sheet).hidden) {
      setMsg('Not found. Try again or log it another way.');
      againBtn.hidden = false;
    }
  }

  $('[data-code-form]', sheet).addEventListener('submit', (e) => {
    e.preventDefault();
    const code = codeInput.value.replace(/\D/g, '');
    if (code.length < 6) { toast('Barcodes are usually 8 or 13 digits.', { error: true }); codeInput.focus(); return; }
    stopCamera();
    lookup(code);
  });
  againBtn?.addEventListener('click', startCamera);

  if (canScan) startCamera();
  else codeInput.focus();
}

function productName(p) {
  const name = String(p.name || '').trim() || 'Unnamed product';
  const brand = String(p.brand || '').split(',')[0].trim();
  if (brand && !name.toLowerCase().includes(brand.toLowerCase())) return `${brand} ${name}`;
  return name;
}

function openProductSheet(p) {
  const per = p.per100 || {};
  const serving = Number(p.serving_g) > 0 ? Math.round(Number(p.serving_g) * 10) / 10 : null;
  const startGrams = serving || 100;
  const name = productName(p);
  let saving = false;

  const scaled = (g) => toItem({
    name,
    quantity: `${fmtNum(g)} g`,
    calories: ((Number(per.calories) || 0) * g) / 100,
    protein: ((Number(per.protein) || 0) * g) / 100,
    carbs: ((Number(per.carbs) || 0) * g) / 100,
    fat: ((Number(per.fat) || 0) * g) / 100,
    fiber: per.fiber === null || per.fiber === undefined ? null : (Number(per.fiber) * g) / 100,
    sugar: per.sugar === null || per.sugar === undefined ? null : (Number(per.sugar) * g) / 100,
    health_score: p.health_score,
    health_note: p.health_note,
  });

  const amountChips = [
    ...(serving ? [[serving, `1 serving · ${fmtNum(serving)} g`], [serving * 2, '2 servings']] : []),
    [100, '100 g'],
  ];

  const sheet = openSheet(`
    <div class="food-sheet-head">
      <div class="grow">
        <h2 class="food-sheet-title">${esc(p.name || 'Unnamed product')}</h2>
        ${p.brand ? `<p class="small muted">${esc(p.brand)}</p>` : ''}
      </div>
      ${healthBadge(p.health_score)}
    </div>
    ${p.health_note ? `<p class="small muted">${esc(p.health_note)}</p>` : ''}
    <label class="field">
      <span>Amount eaten</span>
      <span class="food-unit">
        <input class="input num" data-grams type="text" inputmode="decimal" value="${esc(fmtNum(startGrams))}" aria-label="Amount in grams">
        <span class="muted">g</span>
      </span>
    </label>
    <div class="chips">
      ${amountChips.map(([g, label]) => `<button class="chip food-amount-chip" type="button" data-g="${esc(fmtNum(g))}">${esc(label)}</button>`).join('')}
    </div>
    <div class="food-nutri" data-nutri></div>
    <p class="small muted">Per 100 g: ${kcal(per.calories)} kcal · P ${grams(per.protein)} · C ${grams(per.carbs)} · F ${grams(per.fat)}</p>
    <div class="food-sheet-group"><span class="subtitle">Meal</span>${mealChipsHtml(defaultMeal())}</div>
    <button class="btn btn-primary btn-block" type="button" data-save>Log</button>`);
  wireMealChips(sheet);
  const gramsInput = $('[data-grams]', sheet);
  const saveBtn = $('[data-save]', sheet);

  const readGrams = () => {
    const g = Number(gramsInput.value.replace(',', '.'));
    return Number.isFinite(g) && g > 0 && g <= 5000 ? g : null;
  };
  const draw = () => {
    const g = readGrams();
    const it = scaled(g || 0);
    $('[data-nutri]', sheet).innerHTML = `
      <div class="food-nutri-cell"><strong class="num">${kcal(it.calories)}</strong><span>kcal</span></div>
      <div class="food-nutri-cell"><strong class="num">${grams(it.protein)}</strong><span><i class="food-dot food-dot-protein"></i>Protein</span></div>
      <div class="food-nutri-cell"><strong class="num">${grams(it.carbs)}</strong><span><i class="food-dot food-dot-carbs"></i>Carbs</span></div>
      <div class="food-nutri-cell"><strong class="num">${grams(it.fat)}</strong><span><i class="food-dot food-dot-fat"></i>Fat</span></div>`;
    if (!saving) {
      saveBtn.disabled = !g;
      saveBtn.textContent = g ? `Log ${kcal(it.calories)} kcal` : 'Enter an amount';
    }
  };
  draw();
  gramsInput.addEventListener('input', draw);
  sheet.addEventListener('click', (e) => {
    const chip = e.target.closest('[data-g]');
    if (!chip) return;
    gramsInput.value = chip.dataset.g;
    draw();
  });
  saveBtn.onclick = async () => {
    const g = readGrams();
    if (saving || !g) return;
    saving = true;
    const item = scaled(g);
    busyButton(saveBtn, 'Saving...');
    const res = await saveItems([item], readMeal(sheet), 'barcode');
    saving = false;
    if (!res) { draw(); return; }
    afterSave(sheet, `Logged ${item.name} · ${kcal(item.calories)} kcal`);
  };
}

/* ---------- Manual add and edit ---------- */

const NUM_FIELDS = [
  ['calories', 'Calories', 'numeric', ''],
  ['protein', 'Protein g', 'decimal', 'protein'],
  ['carbs', 'Carbs g', 'decimal', 'carbs'],
  ['fat', 'Fat g', 'decimal', 'fat'],
];

function foodFieldsHtml(v = {}) {
  const numValue = (k) => {
    if (v[k] === null || v[k] === undefined || v[k] === '') return '';
    return k === 'calories' ? String(Math.round(Number(v[k]) || 0)) : grams(v[k]);
  };
  return `
    <label class="field"><span>Name</span>
      <input class="input" data-f="name" type="text" maxlength="120" autocapitalize="sentences" placeholder="e.g. Chicken wrap" value="${esc(v.name ?? '')}">
    </label>
    <label class="field"><span>Quantity</span>
      <input class="input" data-f="quantity" type="text" maxlength="60" placeholder="e.g. 1 wrap, 200 g" value="${esc(v.quantity ?? '')}">
    </label>
    <div class="food-fields-grid">
      ${NUM_FIELDS.map(([k, label, mode, dot]) => `
        <label class="field"><span>${dot ? `<i class="food-dot food-dot-${dot}"></i>` : ''}${label}</span>
          <input class="input num" data-f="${k}" type="text" inputmode="${mode}" placeholder="0" value="${esc(numValue(k))}">
        </label>`).join('')}
    </div>`;
}

/** Read and validate the shared fields. Returns null (after a toast) when something is wrong. */
function readFoodFields(sheet) {
  const input = (k) => $(`[data-f="${k}"]`, sheet);
  const name = input('name').value.trim();
  if (!name) {
    toast('Give the food a name.', { error: true });
    input('name').focus();
    return null;
  }
  const out = { name, quantity: input('quantity').value.trim() };
  for (const [k, label] of NUM_FIELDS) {
    const raw = input(k).value.trim().replace(',', '.');
    const n = raw === '' ? 0 : Number(raw);
    if (!Number.isFinite(n) || n < 0 || n > 20000) {
      toast(`${label.replace(' g', '')} needs to be a number.`, { error: true });
      input(k).focus();
      return null;
    }
    out[k] = k === 'calories' ? Math.round(n) : Math.round(n * 10) / 10;
  }
  return out;
}

function openManualSheet() {
  let saving = false;
  const sheet = openSheet(`
    <h2 class="food-sheet-title">Add manually</h2>
    ${foodFieldsHtml()}
    <div class="food-sheet-group"><span class="subtitle">Meal</span>${mealChipsHtml(defaultMeal())}</div>
    <button class="btn btn-primary btn-block" type="button" data-save>Log it</button>`);
  wireMealChips(sheet);
  const saveBtn = $('[data-save]', sheet);
  saveBtn.onclick = async () => {
    if (saving) return;
    const fields = readFoodFields(sheet);
    if (!fields) return;
    saving = true;
    busyButton(saveBtn, 'Saving...');
    const item = toItem({ ...fields, fiber: null, sugar: null, health_score: null, health_note: null });
    const res = await saveItems([item], readMeal(sheet), 'manual');
    saving = false;
    if (!res) { saveBtn.disabled = false; saveBtn.textContent = 'Log it'; return; }
    afterSave(sheet, `Logged ${item.name} · ${kcal(item.calories)} kcal`);
  };
}

const SOURCE_LABEL = { ai: 'Estimated by AI', barcode: 'From barcode', manual: 'Added manually', relog: 'Logged again' };

function openEditSheet(entry) {
  let busy = false;
  const extras = [];
  if (SOURCE_LABEL[entry.source]) extras.push(SOURCE_LABEL[entry.source]);
  if (Number(entry.fiber) > 0) extras.push(`Fibre ${grams(entry.fiber)} g`);
  if (Number(entry.sugar) > 0) extras.push(`Sugar ${grams(entry.sugar)} g`);

  const sheet = openSheet(`
    <div class="food-sheet-head">
      <h2 class="food-sheet-title grow">Edit entry</h2>
      ${healthBadge(entry.health_score)}
    </div>
    ${entry.photo ? `
      <button class="food-edit-photo" type="button" data-photo-open aria-label="Show the photo full size">
        <img src="${esc(photoUrl(entry.photo))}" alt="Meal photo">
      </button>` : ''}
    ${foodFieldsHtml(entry)}
    <div class="food-sheet-group"><span class="subtitle">Meal</span>${mealChipsHtml(mealOf(entry))}</div>
    ${entry.health_note ? `
      <div class="food-note">
        <span class="subtitle">Health note</span>
        <p class="small">${esc(entry.health_note)}</p>
      </div>` : ''}
    ${extras.length ? `<p class="small muted">${esc(extras.join(' · '))}</p>` : ''}
    <div class="row">
      <button class="btn btn-danger" type="button" data-del>Delete</button>
      <button class="btn btn-primary grow" type="button" data-save>Save</button>
    </div>`, { onClose: closePhotoViewer });
  wireMealChips(sheet);
  const saveBtn = $('[data-save]', sheet);
  const delBtn = $('[data-del]', sheet);
  const photoBtn = $('[data-photo-open]', sheet);
  if (photoBtn) photoBtn.onclick = () => openPhotoViewer(entry.photo);

  saveBtn.onclick = async () => {
    if (busy) return;
    const fields = readFoodFields(sheet);
    if (!fields) return;
    fields.meal = readMeal(sheet);
    const patch = {};
    for (const [k, v] of Object.entries(fields)) {
      const before = entry[k] ?? (typeof v === 'number' ? 0 : '');
      if (typeof v === 'number' ? Number(before) !== v : String(before) !== v) patch[k] = v;
    }
    if (!Object.keys(patch).length) { closeSheet(); return; }
    busy = true;
    delBtn.disabled = true;
    busyButton(saveBtn, 'Saving...');
    const res = await attempt(() => api('PATCH', `/api/food/${encodeURIComponent(entry.id)}`, patch));
    busy = false;
    if (!res) { delBtn.disabled = false; saveBtn.disabled = false; saveBtn.textContent = 'Save'; return; }
    afterSave(sheet, 'Saved');
  };

  delBtn.onclick = async () => {
    if (busy) return;
    const ok = await confirmSheet(`Delete ${entry.name}?`);
    if (!ok) { if (alive()) openEditSheet(entry); return; }
    const res = await attempt(() => api('DELETE', `/api/food/${encodeURIComponent(entry.id)}`));
    if (!res) return;
    toast('Deleted');
    refresh();
  };
}

/* ---------- Midnight rollover ---------- */

// If the app is resumed on a new day while Mel was looking at "today", move to the new today.
document.addEventListener('visibilitychange', () => {
  if (document.visibilityState !== 'visible' || !alive()) return;
  if (state.followToday && state.date !== todayStr()) {
    state.date = todayStr();
    refresh();
  }
});

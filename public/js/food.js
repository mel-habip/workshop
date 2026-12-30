// Food tracker screen (entry module): day header, daily summary, quick add (text with optional dictation,
// photo with optional words, barcode, manual), the Quick log row (favourites, then recent foods), the day's
// entries grouped by meal (or a "fasted" mark on an empty day), a 7-day calories chart, and a Trends sheet
// for 7-120 days. Meal photos sent for analysis are saved with the entries.
// Split out: food/common.js (shared helpers and the food form), food/review.js (AI review sheet with fixes and
// clarifying questions), food/favorites.js (favourites and the remembered-foods sheet), food/fasting.js (fast timer).
// Contract: CLAUDE.md -> "API contract" -> Food. Everything from the user, the AI or Open Food Facts
// goes through esc() before it reaches innerHTML.
import {
  api, esc, $, $$, toast, attempt, openSheet, closeSheet, confirmSheet,
  todayStr, addDays, parseDate, fmtDate, fmtNum, getSettings, fun,
} from './core.js';
import {
  MEALS, MEAL_LABEL, ICON, kcal, grams, healthBadge, macroIcon, macroLine, defaultMeal, mealOf, toItem,
  mealChipsHtml, wireMealChips, readMeal, busyButton, foodFieldsHtml, wireFoodForm,
} from './food/common.js';
import { openReviewSheet } from './food/review.js';
import { openManualSheet } from './food/manual.js';
import { getPending, setPending } from './food/pending.js';
import { favChipsHtml, openSaveFavoriteSheet, openManageSheet } from './food/favorites.js';
import { mountFastCard } from './food/fasting.js';

const BARCODE_FORMATS = ['ean_13', 'ean_8', 'upc_a', 'upc_e'];
// Used only if /api/settings fails, so the screen still renders something sensible.
const DEFAULT_GOALS = { goal_calories: 2000, goal_protein: 150, goal_carbs: 200, goal_fat: 70 };
// Photos are shrunk before upload: this is what keeps the AI cost per photo tiny.
const MAX_IMAGE_SIDE = 1024;
const JPEG_QUALITY = 0.8;
const DATE_RE = /^\d{4}-\d{2}-\d{2}$/;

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

/* ---------- Render ---------- */

export async function render(view) {
  const today = todayStr();
  if (state.followToday || state.date > today) state.date = today;
  abortDictation(); // a dictation from a previous render would write into a detached input

  const root = document.createElement('div');
  root.className = 'food-screen';
  root.innerHTML = shellHtml();
  view.append(root);

  ui = {
    root, token: 0, day: null, settings: null, recent: [], favorites: [], history: null,
    relogging: new Set(), favBusy: new Set(), fastBusy: false,
  };

  root.addEventListener('click', onClick);
  $('[data-ask]', root).addEventListener('submit', (e) => { e.preventDefault(); analyse(); });
  const text = $('[data-text]', root);
  text.value = state.draftText;
  text.addEventListener('input', () => { state.draftText = text.value; });
  for (const input of $$('[data-file]', root)) input.addEventListener('change', onPhotoPicked);
  // Tapping the mic must not steal focus from the text box (keeps the keyboard state as it was).
  $('[data-mic]', root).addEventListener('mousedown', (e) => e.preventDefault());

  syncQuick();
  paintPending();
  renderHeader();
  renderSummary();
  fun('foodScreen', root);
  await refresh();
}

function shellHtml() {
  return `
    <header class="food-head" data-head></header>
    <section class="card food-summary" data-summary aria-live="polite"></section>
    <section class="card fast-card" data-fast-card hidden></section>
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
          <strong>Photo ready</strong>
          <div class="muted">Add a few words (type or mic) or just send.</div>
        </div>
        <button class="btn btn-ghost btn-icon" type="button" data-act="photo-remove" aria-label="Remove photo">${ICON.close}</button>
      </div>
      <div class="food-busy" data-busy hidden role="status">
        <span class="spinner"></span><span>Working out the nutrition...</span>
      </div>
      <div class="food-tools">
        <button class="btn" type="button" data-act="camera" aria-label="Take a photo">${ICON.camera}<span>Camera</span></button>
        <button class="btn" type="button" data-act="gallery" aria-label="Choose an existing picture">${ICON.gallery}<span>Gallery</span></button>
        <button class="btn" type="button" data-act="barcode">${ICON.barcode}<span>Barcode</span></button>
        <button class="btn" type="button" data-act="manual">${ICON.plus}<span>Manual</span></button>
      </div>
      <input type="file" accept="image/*" capture="environment" data-file="camera" hidden>
      <input type="file" accept="image/*" data-file="gallery" hidden>
      <div class="food-recent" data-recent-wrap hidden>
        <div class="food-recent-head">
          <span class="subtitle">Quick log</span>
          <button class="btn btn-ghost food-recent-more" type="button" data-act="manage">Favourites &amp; usuals${ICON.next}</button>
        </div>
        <div class="chips food-chips" data-recent></div>
      </div>
    </section>
    <section class="card food-pending" data-pending hidden></section>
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
    case 'camera':
    case 'gallery': if (!state.analysing) $(`[data-file="${el.dataset.act}"]`, ui.root).click(); break;
    case 'photo-remove': state.draftImage = null; syncQuick(); break;
    case 'barcode': openBarcodeSheet(); break;
    case 'manual': addManually(); break;
    case 'pending-open': reviewEstimate(getPending()); break;
    case 'pending-drop': keepEstimate(null); break;
    case 'relog': relog(Number(el.dataset.idx), el); break;
    case 'fav-log': logFavorite(Number(el.dataset.id), el); break;
    case 'fav-meal': starMeal(el.dataset.meal); break;
    case 'manage': manage(); break;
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
  // The timer belongs to now, so it only shows on today.
  const fastCard = $('[data-fast-card]', u.root);
  if (date === todayStr()) mountFastCard(fastCard, () => { if (alive(u)) refresh(); });
  else fastCard.hidden = true;

  // Recent and history are nice-to-have: their failures are logged, not toasted, so a dead server
  // produces one toast rather than three.
  const recentP = api('GET', '/api/food/recent').catch((err) => { console.error(err); return null; });
  const favP = api('GET', '/api/food/favorites').catch((err) => { console.error(err); return null; });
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

  const [recent, favs, history] = await Promise.all([recentP, favP, historyP]);
  if (token !== u.token || !alive(u)) return;
  if (recent) u.recent = Array.isArray(recent.items) ? recent.items : [];
  if (favs) u.favorites = Array.isArray(favs.favorites) ? favs.favorites : [];
  if (recent || favs) renderChips();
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
        ${hasHealth ? `<span class="food-sum-health small muted">Healthiness ${healthBadge(t.health_score, 1, { name: 'This day', note: 'The average of the foods that have a score, weighted by calories.' })}</span>` : ''}
      </div>` : ''}`;
}

function macroHtml(label, value, goal, key) {
  const v = Number(value) || 0;
  const gl = Number(goal) || 0;
  const pct = gl > 0 ? Math.min(100, (v / gl) * 100) : 0;
  return `
    <div class="food-macro">
      <div class="food-macro-label small">${macroIcon(key)}${label}</div>
      <div class="food-macro-val num"><strong>${grams(v)}</strong><span class="muted small">${gl > 0 ? ` / ${fmtNum(gl, 0)}` : ''} g</span></div>
      <div class="bar" style="--pct:${pct.toFixed(1)};--bar-color:var(--${key})"><i></i></div>
    </div>`;
}

/** Quick log row: favourites first (star), then recent foods ("log again"). Both log without the AI. */
function renderChips() {
  const items = ui.recent || [];
  const favs = ui.favorites || [];
  $('[data-recent-wrap]', ui.root).hidden = !items.length && !favs.length;
  $('[data-recent]', ui.root).innerHTML = favChipsHtml(favs, ui.favBusy) + items.map((it, i) => {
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
          <button class="btn btn-ghost food-meal-star" type="button" data-act="fav-meal" data-meal="${meal}"
            aria-label="Save ${MEAL_LABEL[meal].toLowerCase()} as a favourite">${ICON.star}</button>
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
        ${healthBadge(x.health_score, 0, { name: x.name, note: x.health_note })}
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
  let life = null; // lifetime totals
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
    const lifeP = api('GET', '/api/food/lifetime').catch((err) => { console.error(err); return null; });
    const res = await attempt(() => api('GET', `/api/food/history?end=${todayStr()}&days=${TREND_FETCH_DAYS}`));
    life = await lifeP;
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
      ${life?.entries ? `
        <div class="food-life">
          <span class="food-life-art" aria-hidden="true">⛽</span>
          <span class="grow"><strong class="num">${kcal(life.calories)}</strong> kcal eaten in your lifetime<span class="small muted">
            ${esc(`${life.days.toLocaleString()} logged ${life.days === 1 ? 'day' : 'days'} since ${parseDate(life.since).toLocaleDateString(undefined, { month: 'short', day: 'numeric', year: 'numeric' })} · ${fmtNum(life.protein / 1000)} kg of protein`)}</span></span>
        </div>` : ''}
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
          : `${kcal(d.calories)} kcal · ${grams(Math.round(Number(d.protein) || 0))} g protein`;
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
  text.placeholder = listening ? 'Listening...' : state.draftImage ? 'e.g. about 400 g, ate half' : 'What did you eat?';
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
      throw new Error("That picture couldn't be read. Try another one.");
    }
    width = source.naturalWidth;
    height = source.naturalHeight;
  }
  try {
    if (!width || !height) throw new Error("That picture couldn't be read. Try another one.");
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
  const date = state.date; // the day it was asked for, whatever is on screen when the answer comes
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
  if (!res) return;
  const items = Array.isArray(res.items) ? res.items : [];
  if (!items.length) {
    toast(image ? 'No food found in that photo. Try a closer shot or describe it.' : 'No food found in that. Try describing what you ate.', { error: true });
    return;
  }
  keepEstimate({ res, draft: { text, image }, date, at: Date.now() });
  // Mel is looking at something else: keep it for the Food screen instead of popping up over that.
  if (!alive() || $('#sheet-root .sheet-backdrop')) {
    toast('Your estimate is ready on the Food tab.');
    return;
  }
  reviewEstimate(getPending());
}

/** Keep (or with null, drop) the estimate that is waiting to be logged, and show or hide its card. */
function keepEstimate(estimate) {
  setPending(estimate);
  paintPending();
}

function paintPending() {
  if (!alive()) return;
  const el = $('[data-pending]', ui.root);
  const p = getPending();
  el.hidden = !p;
  if (!p) return;
  const total = p.res.items.reduce((s, it) => s + (Number(it.calories) || 0), 0);
  const day = p.date === todayStr() ? '' : ` · for ${fmtDate(p.date)}`;
  el.innerHTML = `
    <div class="grow">
      <strong>Not logged yet</strong>
      <div class="small muted food-pending-what">${esc(p.draft.text || p.res.items.map((it) => it.name).join(', '))}</div>
      <div class="small muted">${kcal(total)} kcal${esc(day)}</div>
    </div>
    <button class="btn btn-ghost" type="button" data-act="pending-drop">Discard</button>
    <button class="btn btn-primary" type="button" data-act="pending-open">Review</button>`;
}

function reviewEstimate(p) {
  if (!p) return;
  openReviewSheet(p.res, p.draft, {
    // One more analysis: a tapped answer to a clarifying question, or a food the first one missed.
    analyse: (body) => attempt(() => api('POST', '/api/food/analyze', body)),
    save: (list, meal, img) => saveItems(list, meal, 'ai', img, p.date),
    keep: (res) => {
      // A newer estimate may be waiting by now: this older sheet must not replace or drop it.
      if (getPending() && getPending().at !== p.at) return;
      keepEstimate(res ? { ...p, res } : null);
    },
    saved: (sheet, draft, saved) => {
      // Clear the quick-add draft only if Mel hasn't started typing something new meanwhile.
      if (state.draftText.trim() === draft.text) {
        state.draftText = '';
        if (alive()) $('[data-text]', ui.root).value = '';
      }
      if (state.draftImage === draft.image) state.draftImage = null;
      syncQuick();
      const total = saved.reduce((s, it) => s + (Number(it.calories) || 0), 0);
      const day = p.date === state.date ? '' : ` for ${fmtDate(p.date)}`;
      afterSave(sheet, `Logged ${kcal(total)} kcal${day}${saved.some((it) => it.corrected) ? ' · fixes remembered' : ''}`);
    },
  });
}

/**
 * Save items for the selected day. `image` (the downscaled data URL that was analysed) is stored once
 * by the server and linked to every entry from this call. Returns the response or undefined (error
 * already toasted).
 */
function saveItems(items, meal, source, image, date = state.date) {
  const body = { date, meal, source, items };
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

/** Undo on the toast after a one-tap log: remove just those entries, and give a fasted day its mark back. */
async function undoLog(entries, wasFasted) {
  const ok = await attempt(async () => {
    for (const e of entries) await api('DELETE', `/api/food/${e.id}`);
    // Refused when something else was logged on that day meanwhile, and then it is no fasted day anyway.
    if (wasFasted) await api('PUT', `/api/food/day/${entries[0].date}`, { fasted: true }).catch(() => {});
    return true;
  });
  if (ok) toast('Undone');
  if (alive()) refresh();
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
  const wasFasted = Boolean(u.day?.fasted);
  const res = await saveItems([toItem(item)], meal, 'relog');
  u.relogging.delete(key);
  btn.disabled = false;
  if (!res) return;
  toast(`Logged ${item.name} to ${MEAL_LABEL[meal].toLowerCase()} · ${kcal(item.calories)} kcal`, { undo: () => undoLog(res.entries, wasFasted) });
  refresh();
  fun('food', { date: state.date, from: btn });
}

/* ---------- Favourites: one tap logs a saved food or meal into the current meal slot ---------- */

async function logFavorite(id, btn) {
  const u = ui;
  const fav = u.favorites.find((f) => f.id === id);
  if (!fav || u.favBusy.has(id)) return;
  u.favBusy.add(id);
  btn.disabled = true;
  const meal = defaultMeal();
  const wasFasted = Boolean(u.day?.fasted);
  const res = await attempt(() => api('POST', `/api/food/favorites/${id}/log`, { date: state.date, meal }));
  u.favBusy.delete(id);
  btn.disabled = false;
  if (!res) return;
  const n = fav.items.length;
  toast(`Logged ${fav.name}${n > 1 ? ` (${n})` : ''} to ${MEAL_LABEL[meal].toLowerCase()} · ${kcal(fav.calories)} kcal`, { undo: () => undoLog(res.entries, wasFasted) });
  refresh();
  fun('food', { date: state.date, from: btn });
}

/** Star a whole meal (all of it ticked) or, from the edit sheet, one entry (the rest of its meal offered). */
function starMeal(meal, entryId) {
  const entries = (ui.day?.entries || []).filter((x) => mealOf(x) === meal);
  if (!entries.length) return;
  openSaveFavoriteSheet(
    { entries, selected: entryId ? [entryId] : entries.map((x) => x.id), meal },
    { favorites: ui.favorites, saved: () => refresh() },
  );
}

function manage(tab) {
  openManageSheet({ tab, changed: () => refresh() });
}

function addManually() {
  openManualSheet({
    save: saveItems,
    done: afterSave,
    usuals: () => manage('mem'),
    // Nothing in the search fitted: the words go into the quick box and are analysed like anything typed there.
    estimate: (words) => {
      if (!alive()) return;
      state.draftText = words;
      $('[data-text]', ui.root).value = words;
      syncQuick();
      analyse();
    },
  });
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
  // No energy on record: Mel reads it off the label. The macros give a figure to start from, when there are any.
  const noEnergy = per.calories === null || per.calories === undefined;
  const fromMacros = Math.round(4 * (Number(per.protein) || 0) + 4 * (Number(per.carbs) || 0) + 9 * (Number(per.fat) || 0));
  let per100Kcal = noEnergy ? fromMacros || null : Number(per.calories) || 0;

  const scaled = (g) => toItem({
    name,
    quantity: `${fmtNum(g)} g`,
    calories: ((per100Kcal || 0) * g) / 100,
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
      ${healthBadge(p.health_score, 0, { name: p.name, note: p.health_note })}
    </div>
    ${p.health_note ? `<p class="small muted">${esc(p.health_note)}</p>` : ''}
    ${noEnergy ? `
      <p class="food-check">This product has no calories on record. ${fromMacros ? 'The number below is worked out from its protein, carbs and fat: check it against the label.' : 'Type them in from the label.'}</p>
      <label class="field">
        <span>Calories per 100 g</span>
        <input class="input num" data-kcal100 type="text" inputmode="decimal" value="${fromMacros || ''}">
      </label>` : ''}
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
    <p class="small muted">Per 100 g: ${noEnergy ? '' : `${kcal(per.calories)} kcal `}${macroLine(per)}</p>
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
      <div class="food-nutri-cell"><strong class="num">${grams(it.protein)}</strong><span>${macroIcon('protein')}Protein</span></div>
      <div class="food-nutri-cell"><strong class="num">${grams(it.carbs)}</strong><span>${macroIcon('carbs')}Carbs</span></div>
      <div class="food-nutri-cell"><strong class="num">${grams(it.fat)}</strong><span>${macroIcon('fat')}Fat</span></div>`;
    if (!saving) {
      saveBtn.disabled = !g || per100Kcal === null;
      saveBtn.textContent = per100Kcal === null ? 'Enter the calories' : g ? `Log ${kcal(it.calories)} kcal` : 'Enter an amount';
    }
  };
  draw();
  gramsInput.addEventListener('input', draw);
  $('[data-kcal100]', sheet)?.addEventListener('input', (e) => {
    const typed = e.target.value.trim().replace(',', '.');
    const v = Number(typed);
    per100Kcal = typed && Number.isFinite(v) && v >= 0 && v <= 900 ? v : null; // nothing edible is over 900 per 100 g
    draw();
  });
  sheet.addEventListener('click', (e) => {
    const chip = e.target.closest('[data-g]');
    if (!chip) return;
    gramsInput.value = chip.dataset.g;
    draw();
  });
  saveBtn.onclick = async () => {
    const g = readGrams();
    if (saving || !g || per100Kcal === null) return;
    saving = true;
    const item = scaled(g);
    busyButton(saveBtn, 'Saving...');
    const res = await saveItems([item], readMeal(sheet), 'barcode');
    saving = false;
    if (!res) { draw(); return; }
    afterSave(sheet, `Logged ${item.name} · ${kcal(item.calories)} kcal`);
  };
}

/* ---------- Edit (adding by hand is in food/manual.js) ---------- */

const SOURCE_LABEL = { ai: 'Estimated by AI', barcode: 'From barcode', manual: 'Added manually', relog: 'Logged again', database: 'From the USDA list' };

function openEditSheet(entry) {
  let busy = false;
  const extras = (n) => [
    SOURCE_LABEL[entry.source] || '',
    Number(n.fiber) > 0 ? `Fibre ${grams(n.fiber)} g` : '',
    Number(n.sugar) > 0 ? `Sugar ${grams(n.sugar)} g` : '',
  ].filter(Boolean).join(' · ');

  const sheet = openSheet(`
    <div class="food-sheet-head">
      <h2 class="food-sheet-title grow">Edit entry</h2>
      ${healthBadge(entry.health_score, 0, { name: entry.name, note: entry.health_note })}
      <button class="btn btn-ghost btn-icon food-edit-star" type="button" data-star aria-label="Save as a favourite">${ICON.star}</button>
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
    <p class="small muted" data-extras>${esc(extras(entry))}</p>
    <div class="row">
      <button class="btn btn-danger" type="button" data-del>Delete</button>
      <button class="btn btn-primary grow" type="button" data-save>Save</button>
    </div>`, { onClose: closePhotoViewer });
  wireMealChips(sheet);
  const form = wireFoodForm(sheet, entry, { onScale: (n) => { $('[data-extras]', sheet).textContent = extras(n); } });
  const saveBtn = $('[data-save]', sheet);
  const delBtn = $('[data-del]', sheet);
  const photoBtn = $('[data-photo-open]', sheet);
  if (photoBtn) photoBtn.onclick = () => openPhotoViewer(entry.photo);
  $('[data-star]', sheet).onclick = () => starMeal(mealOf(entry), entry.id);

  saveBtn.onclick = async () => {
    if (busy) return;
    const fields = form.read();
    if (!fields) return;
    fields.meal = readMeal(sheet);
    const patch = {};
    for (const [k, v] of Object.entries(fields)) {
      if (v === null) continue;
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
    afterSave(sheet, res.remembered ? 'Saved · remembered for next time' : 'Saved');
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

// Phone notifications: badge unlocks, gentle reminders, a fast reaching its target and the gym rest timer. No AI. Sending is in push.js.
// index.js calls registerNotifyRoutes(route, helpers) and startReminders(); fun.js calls notifyBadges().
//
// Reminder rules (`due`, a pure function):
//  - Meals: once a day at meals_time. Nothing logged and not marked as fasted, or food logged but no dinner.
//    A fasted day is never bothered, nor is a running fast timer (a timer older than 3 days looks forgotten). The "I'm fasting" button on the notification marks the day.
//  - Gym: at gym_time, only when the weekly goal is still open and the last workout was 3+ days ago; then at
//    most every 3 days. Rest days are normal.
//  - Away: app not opened for 3, 7, 14, 28, 42... days. It replaces the other two, so an unused app goes quiet.
//  - A reminder is sent up to 2 hours late (laptop was off), never later, and not while the app is in use.
// Not reminders, so also sent while the app is in use:
//  - Fast (`fastDue`): once when a running fast reaches its target (again only if the target is changed), up to 2 hours late. Not
//    when food was logged since the start: then the fast is over and the timer was forgotten.
//  - Rest timer: the phone asks for it when a rest starts and cancels it on Skip. Kept in memory only. sw.js drops it when the app is
//    on screen, where the timer bar already shows it.
// This is the one place where the server works out the local day itself: the phone sends its time zone name.
import { db, getSettings } from './db.js';
import { activeFast, eatenSince } from './fasting.js';
import { newVapidKeys, sendPush } from './push.js';

db.exec(`
  CREATE TABLE IF NOT EXISTS push_subscriptions (
    endpoint   TEXT PRIMARY KEY,
    p256dh     TEXT NOT NULL,
    auth       TEXT NOT NULL,
    created_at TEXT NOT NULL DEFAULT (datetime('now'))
  );
  CREATE TABLE IF NOT EXISTS notify_state (
    key   TEXT PRIMARY KEY,
    value TEXT NOT NULL
  );
`);

const DEFAULT_PREFS = { badges: true, meals: true, gym: true, away: true, fast: true, rest: true, meals_time: '20:30', gym_time: '17:00' };
const AWAY_TIME = '18:00';
const LATE_MIN = 120;
const IN_USE_MS = 10 * 60 * 1000;
const RETRY_MS = 10 * 60 * 1000;
const TIME_RE = /^([01]\d|2[0-3]):[0-5]\d$/;

function getState(key, def) {
  const r = db.prepare('SELECT value FROM notify_state WHERE key = ?').get(key);
  return r ? JSON.parse(r.value) : def;
}
function setState(key, value) {
  db.prepare('INSERT INTO notify_state (key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value')
    .run(key, JSON.stringify(value));
}
const getPrefs = () => ({ ...DEFAULT_PREFS, ...getState('prefs', {}) });
function vapidKeys() {
  let keys = getState('vapid', null);
  if (!keys) setState('vapid', keys = newVapidKeys());
  return keys;
}
const subscriptions = () => db.prepare('SELECT endpoint, p256dh, auth FROM push_subscriptions').all();

// ---------- dates ----------

const addDays = (s, n) => new Date(Date.parse(`${s}T00:00:00Z`) + n * 864e5).toISOString().slice(0, 10);
const dayDiff = (a, b) => Math.round((Date.parse(`${b}T00:00:00Z`) - Date.parse(`${a}T00:00:00Z`)) / 864e5);
const mondayOf = (s) => addDays(s, -((new Date(`${s}T00:00:00Z`).getUTCDay() + 6) % 7));
const minutes = (hhmm) => Number(hhmm.slice(0, 2)) * 60 + Number(hhmm.slice(3));

/** { date, min } of a moment in the phone's time zone. */
export function localAt(ms, tz) {
  const p = Object.fromEntries(new Intl.DateTimeFormat('en-CA', {
    timeZone: tz, year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', hourCycle: 'h23',
  }).formatToParts(ms).map((x) => [x.type, x.value]));
  return { date: `${p.year}-${p.month}-${p.day}`, min: Number(p.hour) * 60 + Number(p.minute) };
}
function validTz(tz) {
  if (typeof tz !== 'string' || tz.length > 64) return false;
  try { new Intl.DateTimeFormat('en-CA', { timeZone: tz }); return true; } catch { return false; }
}

// ---------- what to say ----------

const badgePayload = (list) => ({
  kind: 'badge',
  tag: 'badge',
  title: list.length === 1 ? `${list[0].art} Badge unlocked: ${list[0].name}` : `🏆 ${list.length} badges unlocked`,
  body: list.length === 1 ? [list[0].tier_name, list[0].flavour].filter(Boolean).join('. ') : list.map((b) => b.name).join(', '),
  url: '/#trophies',
});

function mealPayload(date, meals) {
  if (!meals) {
    return {
      kind: 'meals', tag: 'meals', date, url: '/#food', fast: true,
      title: '🍽️ Nothing logged today',
      body: 'A quick sentence is enough. If you are fasting, mark it and the day still counts.',
    };
  }
  return {
    kind: 'meals', tag: 'meals', date, url: '/#food',
    title: '🍽️ Dinner to add?',
    body: `${meals === 1 ? '1 item' : `${meals} items`} logged today, no dinner yet. If you skipped it, all good.`,
  };
}

function gymPayload({ done, goal, streak, since }) {
  const left = goal - done;
  return {
    kind: 'gym', tag: 'gym', url: '/#gym',
    title: `🏋️ ${done} of ${goal} workouts this week`,
    body: [
      `${left} to go${since == null ? '' : `, last one ${since} days ago`}.`,
      streak > 0 ? `You have a ${streak}-week streak going.` : '',
      'Already trained? Log it in a sentence.',
    ].filter(Boolean).join(' '),
  };
}

const awayPayload = (days, streak) => ({
  kind: 'away', tag: 'away', url: '/#food',
  title: '👋 The Workshop misses you',
  body: `${days} days since you last opened it. ${streak > 0 ? `Your ${streak}-week gym streak is still here. ` : ''}Log one thing and you are back in.`,
});

const fastPayload = (hours) => ({
  kind: 'fast', tag: 'fast', url: '/#food',
  title: `🌙 ${hours} ${hours === 1 ? 'hour' : 'hours'}: target reached`,
  body: 'Your fast is where you wanted it. End it when you eat.',
});

// ---------- when to say it ----------

const awayStep = (days) => (days < 3 ? 0 : days < 7 ? 3 : days < 14 ? 7 : days - (days % 14));

/**
 * Which reminders are due. `now` = { date, min } local; `facts` from readFacts; `sent` = what already went out:
 * { meals: date, gym: date, away: { open, step } }. Returns [{ payload, mark }]; `mark` is merged into `sent` once delivered.
 */
export function due(now, prefs, facts, sent) {
  const at = (hhmm) => now.min >= minutes(hhmm) && now.min < minutes(hhmm) + LATE_MIN;
  const days = dayDiff(facts.lastOpen, now.date);
  const step = awayStep(days);
  if (prefs.away && step > 0) {
    const already = sent.away?.open === facts.lastOpen && sent.away.step >= step;
    return at(AWAY_TIME) && !already
      ? [{ payload: awayPayload(days, facts.streak), mark: { away: { open: facts.lastOpen, step } } }]
      : [];
  }
  const out = [];
  if (prefs.meals && at(prefs.meals_time) && sent.meals !== now.date && !facts.fasted && !facts.dinner) {
    out.push({ payload: mealPayload(now.date, facts.meals), mark: { meals: now.date } });
  }
  if (prefs.gym && at(prefs.gym_time) && facts.done < facts.goal &&
      dayDiff(facts.lastWorkout ?? facts.enabled, now.date) >= 3 && (!sent.gym || dayDiff(sent.gym, now.date) >= 3)) {
    const since = facts.lastWorkout ? dayDiff(facts.lastWorkout, now.date) : null;
    out.push({ payload: gymPayload({ ...facts, since }), mark: { gym: now.date } });
  }
  return out;
}

/** The fast alert: { payload, mark } when the running fast reached its target within the last 2 hours, else null. */
export function fastDue(fast, eaten, prefs, sent, now = Date.now()) {
  if (!fast?.goal_hours || !prefs.fast || eaten) return null;
  const late = now - (Date.parse(`${fast.started_at.replace(' ', 'T')}Z`) + fast.goal_hours * 3600 * 1000);
  const key = `${fast.id}:${fast.goal_hours}`;
  if (late < 0 || late >= LATE_MIN * 60 * 1000 || sent.fast === key) return null;
  return { payload: fastPayload(fast.goal_hours), mark: { fast: key } };
}

function fastRunning() {
  const f = activeFast();
  return Boolean(f) && Date.now() - Date.parse(`${f.started_at.replace(' ', 'T')}Z`) < 72 * 3600 * 1000;
}

function readFacts(date, tz) {
  const goal = getSettings().weekly_goal;
  const dates = db.prepare(
    'SELECT w.date FROM workouts w WHERE w.date <= ? AND EXISTS (SELECT 1 FROM workout_sets s WHERE s.workout_id = w.id) ORDER BY w.date',
  ).all(date).map((r) => r.date);
  const perWeek = new Map();
  for (const d of dates) perWeek.set(mondayOf(d), (perWeek.get(mondayOf(d)) || 0) + 1);
  const week = mondayOf(date);
  let streak = (perWeek.get(week) || 0) >= goal ? 1 : 0; // same rule as the gym home screen
  for (let ws = addDays(week, -7); (perWeek.get(ws) || 0) >= goal; ws = addDays(ws, -7)) streak++;
  const food = db.prepare(`SELECT COUNT(*) AS n, COALESCE(SUM(meal = 'dinner'), 0) AS dinner FROM food_entries WHERE date = ?`).get(date);
  return {
    meals: food.n, dinner: food.dinner > 0,
    fasted: Boolean(db.prepare('SELECT 1 FROM fasted_days WHERE date = ?').get(date)) || fastRunning(),
    goal, done: perWeek.get(week) || 0, streak, lastWorkout: dates.at(-1) ?? null,
    lastOpen: localAt(getState('last_open', Date.now()), tz).date,
    enabled: getState('enabled', date),
  };
}

// ---------- sending ----------

/** Send to every subscribed device. Returns how many accepted it; dead subscriptions are dropped. */
async function sendAll(payload, ttl) {
  let ok = 0;
  await Promise.all(subscriptions().map(async (sub) => {
    try {
      if (await sendPush(sub, payload, vapidKeys(), { ttl }) === 'ok') ok++;
      else db.prepare('DELETE FROM push_subscriptions WHERE endpoint = ?').run(sub.endpoint);
    } catch (err) {
      console.error('Notification not sent:', err.message, err.cause?.message ?? '');
    }
  }));
  return ok;
}

/** Called by fun.js with newly earned badges. Never throws and never delays the caller. */
export function notifyBadges(list) {
  if (list.length && getPrefs().badges) sendAll(badgePayload(list), 24 * 3600).catch((err) => console.error('Badge notification failed:', err));
}

let busy = false;
let retryAt = 0;
async function tick() {
  if (busy || Date.now() < retryAt || !subscriptions().length) return;
  busy = true;
  try {
    const fast = activeFast();
    const alert = fast && fastDue(fast, eatenSince(fast).length > 0, getPrefs(), getState('sent', {}));
    if (alert) {
      if (await sendAll(alert.payload, 2 * 3600)) setState('sent', { ...getState('sent', {}), ...alert.mark });
      else retryAt = Date.now() + RETRY_MS;
    }
    if (Date.now() - getState('last_open', 0) < IN_USE_MS) return;
    const tz = getState('tz', 'UTC');
    const now = localAt(Date.now(), tz);
    for (const { payload, mark } of due(now, getPrefs(), readFacts(now.date, tz), getState('sent', {}))) {
      if (await sendAll(payload, 3 * 3600)) setState('sent', { ...getState('sent', {}), ...mark });
      else retryAt = Date.now() + RETRY_MS; // no internet: try again inside the 2-hour window
    }
  } catch (err) {
    console.error('Reminder check failed:', err);
  } finally {
    busy = false;
  }
}

let restTimer = null;
/** Alert when a gym rest ends, `seconds` from now; replaces the one before. null = cancel. */
function planRest(seconds, label, url) {
  clearTimeout(restTimer);
  restTimer = null;
  if (seconds == null || !getPrefs().rest || !subscriptions().length) return false;
  restTimer = setTimeout(() => {
    restTimer = null;
    const payload = { kind: 'rest', tag: 'rest', title: '⏱️ Rest over', body: label, url };
    // Useless a minute later, so the push service must not hold on to it.
    sendAll(payload, 60).catch((err) => console.error('Rest alert failed:', err));
  }, seconds * 1000);
  restTimer.unref();
  return true;
}

export function startReminders() {
  setInterval(tick, 60 * 1000).unref();
}

// ---------- routes ----------

export function registerNotifyRoutes(route, { HttpError, bad, obj }) {
  const seen = (b) => {
    if (validTz(b.tz)) setState('tz', b.tz);
    setState('last_open', Date.now());
  };
  const info = () => ({ public_key: vapidKeys().publicKey, prefs: getPrefs(), devices: subscriptions().length });

  route('GET', '/api/notify', info);

  route('PUT', '/api/notify/prefs', ({ body }) => {
    const b = obj(body);
    const patch = {};
    for (const [k, def] of Object.entries(DEFAULT_PREFS)) {
      if (!(k in b)) continue;
      if (typeof b[k] !== typeof def) throw bad(`${k} has the wrong type.`);
      if (typeof def === 'string' && !TIME_RE.test(b[k])) throw bad('Pick a time like 20:30.');
      // The 2-hour sending window must end before midnight.
      if (typeof def === 'string' && minutes(b[k]) + LATE_MIN > 24 * 60) throw bad('Pick a time no later than 22:00.');
      patch[k] = b[k];
    }
    setState('prefs', { ...getState('prefs', {}), ...patch });
    return info();
  });

  route('POST', '/api/notify/subscribe', ({ body }) => {
    const b = obj(body);
    const { endpoint, keys } = obj(b.subscription);
    const okKey = (v, len) => typeof v === 'string' && Buffer.from(v, 'base64url').length === len;
    if (typeof endpoint !== 'string' || endpoint.length > 1000 || !URL.canParse(endpoint) || new URL(endpoint).protocol !== 'https:' ||
        !okKey(keys?.p256dh, 65) || !okKey(keys?.auth, 16)) throw bad('The phone sent an invalid notification address.');
    db.prepare(`INSERT INTO push_subscriptions (endpoint, p256dh, auth) VALUES (?, ?, ?)
                ON CONFLICT(endpoint) DO UPDATE SET p256dh = excluded.p256dh, auth = excluded.auth`).run(endpoint, keys.p256dh, keys.auth);
    seen(b);
    if (!getState('enabled', null)) setState('enabled', localAt(Date.now(), getState('tz', 'UTC')).date);
    return info();
  });

  route('POST', '/api/notify/unsubscribe', ({ body }) => {
    db.prepare('DELETE FROM push_subscriptions WHERE endpoint = ?').run(String(obj(body).endpoint));
    return info();
  });

  // The app calls this whenever it comes to the front: it drives the "away" reminder and keeps the time zone right.
  route('POST', '/api/notify/seen', ({ body }) => { seen(obj(body)); return { ok: true }; });

  route('PUT', '/api/notify/rest', ({ body }) => {
    const { seconds, label = '', workout_id: id = null } = obj(body);
    if (seconds !== null && !(typeof seconds === 'number' && seconds > 0 && seconds <= 3600)) throw bad('seconds must be from 0 to 3600.');
    if (typeof label !== 'string' || (id !== null && !Number.isInteger(id))) throw bad('The rest timer sent something unreadable.');
    return { planned: planRest(seconds, label.slice(0, 80), id === null ? '/#gym' : `/#workout/${id}`) };
  });

  route('POST', '/api/notify/test', async () => {
    if (!subscriptions().length) throw bad('Turn on notifications first.');
    const sent = await sendAll({ kind: 'test', tag: 'test', title: '🔔 It works', body: 'This is how the Workshop will nudge you.', url: '/#settings' }, 600);
    if (!sent) throw new HttpError(502, 'The notification could not be sent. Check that the laptop has internet, or turn notifications off and on again.');
    return { ok: true, sent };
  });
}

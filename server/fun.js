// Gamification: badges, XP/levels, weekly rhythm, celebration "moments" and a few counters.
// Everything that can be derived is derived from the real food / gym / body-weight data on every check,
// so it can never drift. Stored: which badge tiers were earned and when (fun_badges), and a small
// key-value table (fun_state) for things that cannot be derived: which moments already fired, the
// phone's time-zone offset, the level last shown, and client-reported marks/counters.
// No AI anywhere. index.js calls registerFunRoutes(route, helpers). Client: public/js/fun/.
import { db, getSettings } from './db.js';
import { fromKg } from '../public/js/units.js';
import { computePrs } from './gym.js';
import { notifyBadges } from './notify.js';
import { fastSpans, hitTarget, longestSpan, timedFasts } from './fasting.js';

let bad, reqDate, obj;

db.exec(`
  CREATE TABLE IF NOT EXISTS fun_badges (
    badge     TEXT NOT NULL,
    tier      INTEGER NOT NULL DEFAULT 1,
    earned_at TEXT NOT NULL DEFAULT (datetime('now')),
    seen      INTEGER NOT NULL DEFAULT 0,
    quiet     INTEGER NOT NULL DEFAULT 0, -- 1 = awarded retroactively on the first run (no popup)
    PRIMARY KEY (badge, tier)
  );
  CREATE TABLE IF NOT EXISTS fun_state (
    key   TEXT PRIMARY KEY,
    value TEXT NOT NULL
  );
`);

/* ---------- small helpers ---------- */

function getState(key, def) {
  const r = db.prepare('SELECT value FROM fun_state WHERE key = ?').get(key);
  if (!r) return def;
  try { return JSON.parse(r.value); } catch { return def; }
}
function setState(key, value) {
  db.prepare('INSERT INTO fun_state (key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value')
    .run(key, JSON.stringify(value));
}

const addDays = (s, n) => new Date(Date.parse(`${s}T00:00:00Z`) + n * 864e5).toISOString().slice(0, 10);
const mondayOf = (s) => addDays(s, -((new Date(`${s}T00:00:00Z`).getUTCDay() + 6) % 7));
const dayDiff = (a, b) => Math.round((Date.parse(`${b}T00:00:00Z`) - Date.parse(`${a}T00:00:00Z`)) / 864e5);
const dowOf = (s) => new Date(`${s}T00:00:00Z`).getUTCDay(); // 0 = Sunday
const tsMs = (s) => (s ? Date.parse(/^\d{4}-\d{2}-\d{2} \d{2}:\d{2}:\d{2}$/.test(s) ? `${s.replace(' ', 'T')}Z` : s) : NaN);
/** Local wall-clock parts of a stored UTC timestamp, given the phone's getTimezoneOffset(). */
function localOf(ts, tz) {
  const ms = tsMs(ts);
  if (!Number.isFinite(ms)) return null;
  const d = new Date(ms - tz * 60000);
  return { date: d.toISOString().slice(0, 10), hour: d.getUTCHours() };
}
/** Longest run of consecutive items in a sorted list, where next(a) === b means "consecutive". */
function longestRun(sorted, next) {
  let best = 0;
  let run = 0;
  let prev = null;
  for (const x of sorted) {
    run = prev !== null && next(prev) === x ? run + 1 : 1;
    best = Math.max(best, run);
    prev = x;
  }
  return best;
}
const cleanTz = (v) => (Number.isInteger(v) && Math.abs(v) <= 840 ? v : getState('tz', 0));

const LONG_FAST_H = 16; // a timed fast this long counts for the weekly fasting rhythm, like a fasted day
const MUSCLE_SET = ['Chest', 'Back', 'Shoulders', 'Arms', 'Legs', 'Core'];

/* ---------- context: everything the badges look at, built once per request ---------- */

function buildCtx(today, tz) {
  const s = getSettings();
  const g = { cal: Number(s.goal_calories) || 0, p: Number(s.goal_protein) || 0, c: Number(s.goal_carbs) || 0, f: Number(s.goal_fat) || 0 };
  const weeklyGoal = Math.max(1, Math.round(s.weekly_goal || 4));
  const unit = s.weight_unit; // gym unit; the weights themselves stay in kg
  const bodyUnit = s.body_unit;

  const foods = db.prepare(
    'SELECT date, meal, name, calories, protein, carbs, fat, fiber, health_score, source, created_at, photo FROM food_entries ORDER BY date, id',
  ).all();
  const fasted = new Set(db.prepare('SELECT date FROM fasted_days').all().map((r) => r.date));

  const days = new Map();
  const nameCount = new Map();
  const mealName = new Map(); // "meal|name" -> Set(dates)
  const night = []; // entries logged between 2 and 5 a.m.
  for (const e of foods) {
    let d = days.get(e.date);
    if (!d) days.set(e.date, (d = { date: e.date, items: [], n: 0, cal: 0, p: 0, c: 0, f: 0, fib: 0, hs: 0, hc: 0, hp: 0, hn: 0, meals: new Set(), names: [] }));
    d.n++;
    d.items.push(e);
    d.cal += e.calories; d.p += e.protein; d.c += e.carbs; d.f += e.fat; d.fib += e.fiber || 0;
    if (e.health_score != null) { d.hs += e.calories * e.health_score; d.hc += e.calories; d.hp += e.health_score; d.hn++; }
    d.meals.add(e.meal);
    const low = String(e.name).toLowerCase().trim();
    d.names.push(low);
    nameCount.set(low, (nameCount.get(low) || 0) + 1);
    const key = `${e.meal}|${low}`;
    if (!mealName.has(key)) mealName.set(key, new Set());
    mealName.get(key).add(e.date);
    const loc = localOf(e.created_at, tz);
    if (loc && loc.hour >= 2 && loc.hour < 5) night.push({ e, hour: loc.hour });
  }
  for (const d of days.values()) {
    d.health = d.hc > 0 ? d.hs / d.hc : d.hn ? d.hp / d.hn : null;
  }
  const dayList = [...days.values()];
  const proteinHit = (d) => Boolean(d) && g.p > 0 && d.p >= g.p;
  const near = (v, goal) => goal > 0 && Math.abs(v - goal) <= goal * 0.1;
  const onTarget = (d) => Boolean(d) && d.date < today && near(d.cal, g.cal);
  const macroPerfect = (d) => Boolean(d) && d.date < today && g.p > 0 && g.c > 0 && g.f > 0 && near(d.p, g.p) && near(d.c, g.c) && near(d.f, g.f);

  // Workouts that have at least one set, in workout order.
  const workouts = db.prepare(
    `SELECT w.id, w.name, w.date, w.started_at, w.finished_at,
            SUM(CASE WHEN s.warmup = 0 THEN 1 ELSE 0 END) AS sets,
            COALESCE(SUM(CASE WHEN s.warmup = 0 THEN s.weight * s.reps END), 0) AS volume,
            COALESCE(SUM(CASE WHEN s.warmup = 0 THEN s.reps END), 0) AS reps,
            COALESCE(SUM(CASE WHEN s.warmup = 0 THEN s.distance END), 0) AS distance,
            COALESCE(SUM(CASE WHEN s.warmup = 0 AND e.kind = 'strength' AND COALESCE(s.weight, 0) = 0 THEN s.reps END), 0) AS bw_reps,
            COALESCE(MAX(CASE WHEN s.warmup = 0 THEN s.weight END), 0) AS top_weight,
            MAX(CASE WHEN s.warmup = 0 AND e.muscle = 'Legs' THEN 1 ELSE 0 END) AS legs
     FROM workouts w JOIN workout_sets s ON s.workout_id = w.id JOIN exercises e ON e.id = s.exercise_id
     GROUP BY w.id ORDER BY w.date, w.started_at, w.id`,
  ).all();
  const { bySet, byWorkout } = computePrs();
  for (const w of workouts) {
    w.prs = byWorkout.get(w.id) || 0;
    const dur = w.finished_at ? (tsMs(w.finished_at) - tsMs(w.started_at)) / 1000 : NaN;
    w.dur = Number.isFinite(dur) && dur >= 0 && dur <= 5 * 3600 ? dur : null; // >5 h = forgotten open workout
    w.hour = localOf(w.started_at, tz)?.hour ?? null;
  }
  const perWeek = new Map();
  for (const w of workouts) perWeek.set(mondayOf(w.date), (perWeek.get(mondayOf(w.date)) || 0) + 1);
  const weekStart = mondayOf(today);
  const goalWeeks = [...perWeek].filter(([ws, n]) => n >= weeklyGoal && ws <= weekStart).map(([ws]) => ws).sort();

  // Working sets in workout order, for the badges that care about which exercise it was.
  const sets = db.prepare(
    `SELECT w.id AS workout_id, w.date, s.exercise_id, s.weight, e.name, e.muscle
     FROM workout_sets s JOIN workouts w ON w.id = s.workout_id JOIN exercises e ON e.id = s.exercise_id
     WHERE s.warmup = 0 ORDER BY w.date, w.started_at, w.id, s.id`,
  ).all();
  const muscleWeeks = new Map();
  for (const r of sets) {
    const k = mondayOf(r.date);
    if (!muscleWeeks.has(k)) muscleWeeks.set(k, new Set());
    muscleWeeks.get(k).add(r.muscle);
  }
  const bw = db.prepare('SELECT date, kg FROM body_weight ORDER BY date').all();

  const timed = timedFasts();
  const spans = fastSpans(today, tz);
  const longFasts = timed.filter((f) => f.duration_s >= LONG_FAST_H * 3600);

  const counts = getState('counts', {});
  const firstDate = [dayList[0]?.date, workouts[0]?.date, bw[0]?.date, [...fasted].sort()[0]].filter(Boolean).sort()[0] || null;

  return {
    today, tz, g, unit, bodyUnit, weeklyGoal, weekStart, foods, days, dayList, fasted, nameCount, mealName, night,
    proteinHit, onTarget, macroPerfect, workouts, sets, bySet, perWeek, goalWeeks, muscleWeeks, bw, timed, spans, longFasts,
    counts, marks: getState('marks', {}), firstDate,
  };
}

/* ---------- points: how a badge's number was built up ----------
   A badge does not just return a number: it returns the dated steps behind it, [{ date, v, note }], where v is the
   number as it stood after that step. The badge's value is the highest v, and the first step that reached a tier's
   threshold is the answer to "how did I get this?". One source for both, so they cannot disagree. */

const pt = (date, v, note) => ({ date, v, note });
const countUp = (list, date, note) => list.map((x, i) => pt(date(x), i + 1, note(x, i + 1)));
function sumUp(list, date, amount, note) {
  let t = 0;
  return list.map((x) => { t += amount(x); return pt(date(x), t, note(x, t)); });
}
const each = (list, date, amount, note) => list.map((x) => pt(date(x), amount(x), note(x)));
/** `items` sorted, each { date, key, note }; v is how many consecutive keys (by next) end here. */
function runs(items, next) {
  let n = 0;
  let prev = null;
  return items.map((x) => {
    n = prev !== null && next(prev) === x.key ? n + 1 : 1;
    prev = x.key;
    return pt(x.date, n, x.note);
  });
}
/** A yes/no badge: one point on the step where it first happened. */
const first = (list, date, note) => (list.length ? [pt(date(list[0]), 1, note(list[0]))] : []);
const byDate = (a, b) => (a.date < b.date ? -1 : a.date > b.date ? 1 : 0);
const valueOf = (points) => points.reduce((m, p) => Math.max(m, p.v), 0);

const fmt = (n, digits = 0) => (Number(n) || 0).toLocaleString('en-US', { maximumFractionDigits: digits });
const inGym = (c, kg) => `${fmt(fromKg(kg, c.unit), 1)} ${c.unit}`;
const same = (x) => x;
const dateOf = (x) => x.date;

function dayNote(d) {
  const top = [...d.items].sort((a, b) => b.calories - a.calories).slice(0, 3).map((e) => `${e.name} (${fmt(e.calories)})`);
  return `${fmt(d.cal)} kcal that day. Biggest: ${top.join(', ')}.`;
}
const proteinNote = (c, d) => `${fmt(d.p)} g protein that day (goal ${fmt(c.g.p)} g).`;
const fasts = (c) => [...c.fasted].filter((d) => d <= c.today).sort();
const spanDate = (c, span) => localOf(new Date(span.end).toISOString(), c.tz).date;
const workoutDates = (c) => [...new Set(c.workouts.map((w) => w.date))];

/** Each week that reached `need` distinct days, dated on the day it got there. */
function weekHits(dates, need) {
  const weeks = new Map();
  for (const d of [...new Set(dates)].sort()) {
    const ws = mondayOf(d);
    if (!weeks.has(ws)) weeks.set(ws, []);
    weeks.get(ws).push(d);
  }
  return [...weeks].filter(([, list]) => list.length >= need).map(([ws, list]) => ({ week: ws, date: list[need - 1] }));
}
/** Weeks that met the workout goal, dated on the workout that did it. */
function goalHits(c) {
  return c.goalWeeks.map((week) => {
    const inWeek = c.workouts.filter((w) => mondayOf(w.date) === week);
    const w = inWeek[c.weeklyGoal - 1];
    return { week, date: w.date, note: `${w.name} was workout ${c.weeklyGoal} of ${c.weeklyGoal} that week.` };
  });
}
const weekRuns = (hits) => runs(hits.map((h) => ({ date: h.date, key: h.week, note: h.note })), nextWeek);
/** The first time something happened `need` days running. */
function streak(dates, need) {
  const points = runs([...new Set(dates)].sort().map((d) => ({ date: d, key: d, note: '' })), (d) => addDays(d, 1));
  return points.find((p) => p.v >= need) || null;
}
function markPoints(c, key, need, note) {
  if ((c.counts[key] || 0) < need) return [];
  const dates = c.marks[key] || [];
  return [pt(need === 1 ? dates[0] : dates[dates.length - 1], 1, note)];
}

/* ---------- derived numbers used by several badges ---------- */

const memo = (ctx, key, fn) => (key in ctx ? ctx[key] : (ctx[key] = fn()));

function loggedWeeks(ctx) {
  // Weeks with at least 5 days that were logged or fasted ("a good logging week"). Never daily.
  return memo(ctx, '_loggedWeeks', () => {
    const per = new Map();
    const dates = new Set([...ctx.days.keys(), ...ctx.fasted]);
    for (const d of dates) per.set(mondayOf(d), (per.get(mondayOf(d)) || 0) + 1);
    return per;
  });
}
const nextWeek = (ws) => addDays(ws, 7);
function bestGoalRun(ctx) {
  return memo(ctx, '_goalRun', () => longestRun(ctx.goalWeeks, nextWeek));
}
function fastWeeks(ctx) {
  return memo(ctx, '_fastWeeks', () => [...new Set([...[...ctx.fasted].filter((d) => d <= ctx.today), ...ctx.longFasts.map((f) => f.date)].map(mondayOf))].sort());
}

/* ---------- the badge catalogue ----------
   points(ctx) -> the dated steps behind the badge's number (see "points" above); a tier is earned when the highest v
   reaches its threshold. `how` says what a secret badge took, shown once earned. `hint` is shown while locked
   ({n} = next threshold). Secret badges show "???" and a riddle instead until earned. Copy is written
   for Mel: playful, never shaming. */

// Earned tiers are stored by position, so a ladder may only ever grow at its end (and never past 10). Client: TIER_COLORS.
const TIER_NAMES = ['Bronze', 'Silver', 'Gold', 'Platinum', 'Diamond', 'Mithril', 'Meteorite', 'Stardust', 'Antimatter', 'Unobtainium'];
const TIER_XP = [25, 50, 100, 200, 400, 600, 800, 1000, 1500, 2500];
const SECRET_XP = 75;

const OLD_TIMER_DAYS = [30, 100, 365, 500, 730, 1000, 1825, 2555, 3650, 5000];

export const BADGES = [ // exported for scripts/test-fasting.mjs
  // ----- Food -----
  { id: 'first_bite', cat: 'food', art: '🍽️', name: 'First Bite', tiers: [1], hint: 'Log your first food.',
    flavour: 'Every legend starts with a single, slightly blurry snack.',
    points: (c) => countUp(c.foods, dateOf, (e) => `You logged ${e.name}.`) },
  { id: 'logbook', cat: 'food', art: '📒', name: 'Food Diarist', tiers: [7, 30, 100, 365, 500, 730, 1000, 1500, 2500, 3650], unit: 'days', hint: 'Log food on {n} different days.',
    flavour: 'Dear diary, today I ate things. And I wrote them down. Again.',
    points: (c) => countUp(c.dayList, dateOf, (d, n) => `Day ${fmt(n)} with food logged.`) },
  { id: 'protein', cat: 'food', art: '🥩', name: 'Protein Goblin', tiers: [1, 10, 50, 150, 250, 365, 500, 750, 1000, 2000], unit: 'days', hint: 'Hit your protein goal on {n} days.',
    flavour: 'Lurks near the fridge. Hoards grams. Fears nothing except running out of eggs.',
    points: (c) => countUp(c.dayList.filter(c.proteinHit), dateOf, (d) => proteinNote(c, d)) },
  { id: 'on_target', cat: 'food', art: '🎯', name: 'Calorie Sniper', tiers: [1, 10, 50, 150, 250, 365, 500, 750, 1000, 2000], unit: 'days', hint: 'Finish {n} days within 10% of your calorie goal.',
    flavour: 'One shot, one kilocalorie. Robin Hood wishes.',
    points: (c) => countUp(c.dayList.filter(c.onTarget), dateOf, (d) => `${fmt(d.cal)} kcal that day (goal ${fmt(c.g.cal)}).`) },
  { id: 'green', cat: 'food', art: '🥦', name: 'Leaf Lover', tiers: [1, 10, 50, 100, 200, 365, 500, 750, 1000, 2000], unit: 'days', hint: 'Have {n} days that average 7.5+ healthiness.',
    flavour: 'Broccoli has started sending you birthday cards.',
    points: (c) => countUp(c.dayList.filter((d) => d.health != null && d.health >= 7.5), dateOf, (d) => `That day averaged ${fmt(d.health, 1)} out of 10 for healthiness.`) },
  { id: 'fibre', cat: 'food', art: '🌾', name: 'Fibre Optic', tiers: [1, 10, 30, 75, 150, 300, 500, 750, 1000, 1500], unit: 'days', hint: 'Eat 30 g of fibre in a day, {n} times.',
    flavour: 'High-speed connection to your digestive system. Very reliable uptime.',
    points: (c) => countUp(c.dayList.filter((d) => d.fib >= 30), dateOf, (d) => `${fmt(d.fib)} g of fibre that day.`) },
  { id: 'variety', cat: 'food', art: '🌈', name: "Omnivore's Delight", tiers: [25, 75, 200, 350, 500, 750, 1000, 1500, 2000, 3000], unit: 'foods', hint: 'Log {n} different foods.',
    flavour: 'Your food log reads like a world tour menu.',
    points: (c) => countUp([...new Map([...c.foods].reverse().map((e) => [String(e.name).toLowerCase().trim(), e])).values()].reverse(), dateOf, (e) => `A new food: ${e.name}.`) },
  { id: 'regular', cat: 'food', art: '🔁', name: 'Creature of Habit', tiers: [10, 25, 50, 100, 200, 365, 500, 750, 1000, 1500], unit: 'times', hint: 'Log the same food {n} times.',
    flavour: 'Found something good and stuck with it. Scientists call this "having a favourite".',
    points: (c) => {
      const seen = new Map();
      return c.foods.map((e) => {
        const key = String(e.name).toLowerCase().trim();
        seen.set(key, (seen.get(key) || 0) + 1);
        return pt(e.date, seen.get(key), `${e.name}, logged ${fmt(seen.get(key))} times.`);
      });
    } },
  { id: 'barcode', cat: 'food', art: '🏷️', name: 'Barcode Bandit', tiers: [1, 10, 50, 100, 200, 350, 500, 750, 1000, 2000], unit: 'scans', hint: 'Log {n} foods from a barcode.',
    flavour: 'Beep. Boop. Beep. The supermarket checkout fears your power.',
    points: (c) => countUp(c.foods.filter((e) => e.source === 'barcode'), dateOf, (e) => `Scanned ${e.name}.`) },
  { id: 'photo', cat: 'food', art: '📸', name: 'Food Paparazzi', tiers: [1, 10, 50, 100, 200, 350, 500, 750, 1000, 2000], unit: 'photos', hint: 'Log {n} meals from a photo.',
    flavour: 'No autographs, please. The lasagna is very private.',
    points: (c) => countUp([...new Map(c.foods.filter((e) => e.photo).map((e) => [e.photo, e])).values()], dateOf, (e) => `A photo with ${e.name} in it.`) },
  { id: 'breakfast_club', cat: 'food', art: '🌅', name: 'Breakfast Club', tiers: [7, 30, 100, 200, 365, 500, 750, 1000, 1500, 2500], unit: 'days', hint: 'Log breakfast on {n} days.',
    flavour: 'Most important meal of the day, according to people who sell cereal.',
    points: (c) => countUp(c.dayList.filter((d) => d.meals.has('breakfast')), dateOf, (d) => `Breakfast: ${d.items.filter((e) => e.meal === 'breakfast').map((e) => e.name).join(', ')}.`) },
  { id: 'full_house', cat: 'food', art: '🍱', name: 'Full House', tiers: [1, 10, 25, 50, 100, 200, 365], unit: 'days', hint: 'Log breakfast, lunch, dinner and a snack on the same day ({n}).',
    flavour: 'Four meals, one day, zero regrets. A royal flush of eating.',
    points: (c) => countUp(c.dayList.filter((d) => d.meals.size >= 4), dateOf, () => 'Breakfast, lunch, dinner and a snack, all on one day.') },
  { id: 'big_day', cat: 'food', art: '🐻', name: 'Hibernation Prep', tiers: [1], hint: 'Have a 3,500+ kcal day.',
    flavour: 'Bears do this every autumn and nobody says a word. Neither will we.',
    points: (c) => countUp(c.dayList.filter((d) => d.cal >= 3500), dateOf, dayNote) },
  { id: 'macro_wizard', cat: 'food', art: '⚖️', name: 'Macro Wizard', tiers: [1, 10, 25, 50, 100, 200, 365, 500], unit: 'days', hint: 'Land protein, carbs and fat all within 10% of goal on {n} days.',
    flavour: 'Balanced the macros like a spreadsheet nobody asked for. Magnificent.',
    points: (c) => countUp(c.dayList.filter(c.macroPerfect), dateOf, (d) => `Protein ${fmt(d.p)} g, carbs ${fmt(d.c)} g, fat ${fmt(d.f)} g.`) },
  { id: 'good_week', cat: 'food', art: '📅', name: 'Good Week', tiers: [1, 4, 12, 52, 78, 104, 156, 208, 260, 520], unit: 'weeks', hint: 'Log (or fast) on 5+ days of a week, {n} times.',
    flavour: 'Not every day. Just most of them. That is the whole trick.',
    points: (c) => countUp(weekHits([...c.days.keys(), ...c.fasted], 5), dateOf, () => 'The 5th day logged (or fasted) that week.') },

  { id: 'calories', cat: 'food', art: '⛽', name: 'Human Furnace', tiers: [10000, 50000, 100000, 250000, 500000, 1000000, 2000000, 3500000, 5000000, 10000000], unit: 'kcal',
    hint: 'Log {n} in your lifetime.', flavour: 'Every bite you ever logged, added up. The power station has sent a job offer.',
    points: (c) => sumUp(c.dayList, dateOf, (d) => d.cal, (d, t) => `This day took your total to ${fmt(t)} kcal.`) },
  { id: 'protein_total', cat: 'food', art: '🐄', name: 'Whey of Life', tiers: [1, 5, 10, 25, 50, 100, 200, 300, 500, 1000], unit: 'kg', hint: 'Log {n} of pure protein in your lifetime.',
    flavour: 'Not the food. Just the protein in it. Weighed, stacked, slightly wobbly.',
    points: (c) => sumUp(c.dayList, dateOf, (d) => d.p, (d, t) => `This day took your protein total to ${fmt(t / 1000, 1)} kg.`).map((p) => ({ ...p, v: p.v / 1000 })) },

  // ----- Fasting -----
  { id: 'first_fast', cat: 'fast', art: '🧘', name: 'Running on Vibes', tiers: [1], hint: 'Mark a fasted day, or finish a timed fast of 12 hours.',
    flavour: 'Zero calories. Infinite inner peace. Mild interest in toast.',
    points: (c) => countUp([
      ...fasts(c).map((date) => ({ date, note: 'A day marked as fasted.' })),
      ...c.timed.filter((f) => f.duration_s >= 12 * 3600).map((f) => ({ date: f.date, note: `A timed fast of ${fmt(f.duration_s / 3600, 1)} hours.` })),
    ].sort(byDate), dateOf, (x) => x.note) },
  { id: 'fasts', cat: 'fast', art: '🌙', name: 'Fast & Curious', tiers: [5, 20, 50, 100, 150, 250, 365, 500], unit: 'fasts', hint: 'Complete {n} fasted days.',
    flavour: 'Your fork has applied for a long-term sabbatical.',
    points: (c) => countUp(fasts(c), same, (d, n) => `Fasted day number ${fmt(n)}.`) },
  { id: 'fast_rhythm', cat: 'fast', art: '🕯️', name: 'Monk Mode', tiers: [4, 12, 26, 52, 78, 104, 156, 208], unit: 'weeks', hint: 'Fast at least once a week for {n} weeks in a row.',
    flavour: 'A quiet weekly ritual. The monastery has sent a membership form.',
    points: (c) => weekRuns(fastWeeks(c).map((week) => ({ week, date: [...fasts(c), ...c.longFasts.map((f) => f.date)].filter((d) => mondayOf(d) === week).sort()[0], note: 'Another week in a row with a fast in it.' }))) },
  // The ladder stops at three days on purpose: nothing here should reward ever longer fasts.
  { id: 'longest_fast', cat: 'fast', art: '🏔️', name: 'The Long Quiet', tiers: [12, 14, 16, 18, 20, 24, 30, 36, 48, 72], unit: 'h', hint: 'Go {n} in one single fast.',
    flavour: 'One stretch, no snacks, excellent views. The kitchen looked tiny from up there.',
    points: (c) => each(c.spans, (s) => spanDate(c, s), (s) => s.seconds / 3600, (s) => `One stretch of ${fmt(s.seconds / 3600, 1)} hours without food.`) },
  { id: 'fast_hours', cat: 'fast', art: '⏲️', name: 'Kitchen Closed', tiers: [50, 100, 250, 500, 1000, 2000, 3500, 5000, 7500, 10000], unit: 'h', hint: 'Fast for {n} in total.',
    flavour: 'Sorry, we are closed. Please come back during eating hours.',
    points: (c) => sumUp(c.spans, (s) => spanDate(c, s), (s) => s.seconds / 3600, (s, t) => `A ${fmt(s.seconds / 3600, 1)} hour fast took your total to ${fmt(t)} hours.`) },
  { id: 'fast_targets', cat: 'fast', art: '🛎️', name: 'Right on Schedule', tiers: [1, 5, 10, 25, 50, 100, 200, 365, 500, 1000], unit: 'fasts', hint: 'Reach the target you set on {n} timed fasts.',
    flavour: 'Set a time. Reached the time. Swiss railways would like to know your secret.',
    points: (c) => countUp(c.timed.filter(hitTarget).sort(byDate), dateOf, (f) => `Target ${f.goal_hours} hours, fasted ${fmt(f.duration_s / 3600, 1)}.`) },
  { id: 'refeed', cat: 'fast', art: '🥞', name: 'The Great Refeed', tiers: [1, 10, 25, 50, 100, 200], unit: 'times', hint: 'Hit your protein goal the day after a fast ({n}).',
    flavour: 'Broke the fast like a gentleman: with a truly alarming quantity of protein.',
    points: (c) => countUp(fasts(c).map((d) => c.days.get(addDays(d, 1))).filter(c.proteinHit), dateOf, (d) => `The day after a fast: ${proteinNote(c, d)}`) },

  // ----- Gym -----
  { id: 'first_workout', cat: 'gym', art: '🏋️', name: 'Hello, Iron', tiers: [1], hint: 'Log your first workout.',
    flavour: 'The iron said hello back. It is a man of few words.',
    points: (c) => countUp(c.workouts, dateOf, (w) => `${w.name}, ${fmt(w.sets)} sets.`) },
  { id: 'workouts', cat: 'gym', art: '💪', name: 'Gym Regular', tiers: [10, 50, 100, 250, 500, 750, 1000, 1500, 2000, 3000], unit: 'workouts', hint: 'Finish {n} workouts.',
    flavour: 'The front desk no longer asks for your name. Or anything. They just nod.',
    points: (c) => countUp(c.workouts, dateOf, (w, n) => `${w.name} was workout number ${fmt(n)}.`) },
  { id: 'first_pr', cat: 'gym', art: '⭐', name: 'Personal Best Friend', tiers: [1], hint: 'Set your first personal record.',
    flavour: 'Your past self has been officially outlifted. He is taking it well.',
    points: (c) => sumUp(c.workouts.filter((w) => w.prs), dateOf, (w) => w.prs, (w) => `${w.prs} record${w.prs === 1 ? '' : 's'} in ${w.name}.`) },
  { id: 'prs', cat: 'gym', art: '🏆', name: 'Record Breaker', tiers: [10, 50, 150, 500, 750, 1000, 1500, 2000, 3000, 5000], unit: 'PRs', hint: 'Set {n} personal records.',
    flavour: 'The record books are getting nervous. Several have hired lawyers.',
    points: (c) => sumUp(c.workouts.filter((w) => w.prs), dateOf, (w) => w.prs, (w, t) => `${w.name} took you to ${fmt(t)} records.`) },
  { id: 'hat_trick', cat: 'gym', art: '🎩', name: 'Hat Trick', tiers: [1, 5, 20, 50, 100, 200, 300], unit: 'workouts', hint: 'Set 3+ PRs in a single workout ({n}).',
    flavour: 'Three records, one session. Somebody fetch the tiny top hat.',
    points: (c) => countUp(c.workouts.filter((w) => w.prs >= 3), dateOf, (w) => `${w.prs} records in ${w.name}.`) },
  { id: 'weekly_goal', cat: 'gym', art: '📆', name: 'Goal Getter', tiers: [1, 10, 26, 52, 78, 104, 156, 208, 260, 520], unit: 'weeks', hint: 'Meet your weekly workout goal {n} times.',
    flavour: 'Said you would. Did. Rare behaviour for a mammal.',
    points: (c) => countUp(goalHits(c), dateOf, (h) => h.note) },
  { id: 'goal_chain', cat: 'gym', art: '🔗', name: 'Chain Reaction', tiers: [2, 4, 8, 16, 26, 39, 52, 78, 104, 156], unit: 'weeks', hint: 'Meet your weekly goal {n} weeks in a row.',
    flavour: 'Weeks, not days. Rest days are part of the plan, not a crime scene.',
    points: (c) => weekRuns(goalHits(c)) },
  { id: 'tonnage', cat: 'gym', art: '🐘', name: 'Elephant Juggler', tiers: [10000, 100000, 500000, 1000000, 2000000, 3000000, 5000000, 7500000, 10000000, 20000000], unit: 'kg', hint: 'Lift {n} in total.',
    flavour: 'Cumulatively, you have tossed around a small herd. They seem fine.',
    points: (c) => sumUp(c.workouts, dateOf, (w) => w.volume, (w, t) => `${w.name} took your total to ${inGym(c, t)}.`).map((p) => ({ ...p, v: fromKg(p.v, c.unit) })),
    lb: { tiers: [20000, 200000, 1000000, 2000000, 4000000, 6000000, 10000000, 15000000, 20000000, 40000000] } },
  { id: 'big_session', cat: 'gym', art: '🚚', name: 'Moving Day', tiers: [5000, 10000, 20000, 25000, 30000, 35000, 40000, 50000], unit: 'kg', hint: 'Lift {n} in one workout.',
    flavour: 'Moved more weight in an hour than most removal vans do before lunch.',
    points: (c) => each(c.workouts, dateOf, (w) => fromKg(w.volume, c.unit), (w) => `${inGym(c, w.volume)} lifted in ${w.name}.`),
    lb: { tiers: [10000, 20000, 45000, 55000, 65000, 75000, 90000, 110000] } },
  { id: 'distance', cat: 'gym', art: '🏃', name: 'Road Runner', tiers: [10, 50, 200, 1000, 2000, 3000, 5000, 7500, 10000, 20000], unit: 'km', hint: 'Cover {n} of cardio in total.',
    flavour: 'Meep meep. The coyote has given up and taken up knitting.',
    points: (c) => sumUp(c.workouts.filter((w) => w.distance), dateOf, (w) => w.distance, (w, t) => `${fmt(w.distance, 1)} km in ${w.name}, ${fmt(t, 1)} km in total.`) },
  { id: 'long_haul', cat: 'gym', art: '⏳', name: 'Marathon Session', tiers: [1], hint: 'Train for 90 minutes or more in one go.',
    flavour: 'Brought snacks. Made friends. Possibly paid rent there.',
    points: (c) => countUp(c.workouts.filter((w) => w.dur != null && w.dur >= 5400), dateOf, (w) => `${w.name} lasted ${fmt(w.dur / 60)} minutes.`) },
  { id: 'quickie', cat: 'gym', art: '⚡', name: 'Speed Run', tiers: [1], hint: 'Do 6+ sets in a workout under 25 minutes.',
    flavour: 'In, out, done. Any% world record pending verification.',
    points: (c) => countUp(c.workouts.filter((w) => w.dur != null && w.dur < 1500 && w.sets >= 6), dateOf, (w) => `${w.name}: ${w.sets} sets in ${fmt(w.dur / 60)} minutes.`) },
  { id: 'early_bird', cat: 'gym', art: '🐓', name: 'Rooster', tiers: [1, 10, 25, 50, 100, 200, 365, 500, 750, 1000], unit: 'workouts', hint: 'Start {n} workouts before 7 a.m.',
    flavour: 'Lifting before the sun has even had its coffee.',
    points: (c) => countUp(c.workouts.filter((w) => w.hour != null && w.hour < 7 && w.hour >= 4), dateOf, (w) => `${w.name} started before 7 a.m.`) },
  { id: 'night_owl', cat: 'gym', art: '🦉', name: 'Night Shift', tiers: [1, 10, 25, 50, 100, 200, 365, 500], unit: 'workouts', hint: 'Start {n} workouts after 9 p.m.',
    flavour: 'The gym after dark: just you, the hum of the lights and one guy doing curls in the squat rack.',
    points: (c) => countUp(c.workouts.filter((w) => w.hour != null && w.hour >= 21), dateOf, (w) => `${w.name} started after 9 p.m.`) },
  { id: 'explorer', cat: 'gym', art: '🧭', name: 'Exercise Explorer', tiers: [10, 25, 50, 75, 100, 150, 200], unit: 'exercises', hint: 'Try {n} different exercises.',
    flavour: 'Has touched every machine in the building. Some of them twice.',
    points: (c) => countUp([...new Map([...c.sets].reverse().map((x) => [x.exercise_id, x])).values()].reverse(), dateOf, (x) => `First time doing ${x.name}.`) },
  { id: 'full_body', cat: 'gym', art: '🧩', name: 'Full Body Bingo', tiers: [1, 10, 26, 52, 104, 156, 208, 260], unit: 'weeks', hint: 'Train chest, back, shoulders, arms, legs and core in one week ({n}).',
    flavour: 'BINGO! Every muscle accounted for. Even the weird little ones.',
    points: (c) => {
      const weeks = new Map();
      const hits = [];
      for (const x of c.sets) {
        const ws = mondayOf(x.date);
        if (!weeks.has(ws)) weeks.set(ws, new Set());
        const got = weeks.get(ws);
        const before = MUSCLE_SET.every((m) => got.has(m));
        got.add(x.muscle);
        if (!before && MUSCLE_SET.every((m) => got.has(m))) hits.push({ date: x.date, muscle: x.muscle });
      }
      return countUp(hits, dateOf, (h) => `${h.muscle} completed all six muscle groups that week.`);
    } },
  { id: 'rep_machine', cat: 'gym', art: '💯', name: 'Rep Machine', tiers: [100, 200, 300, 400, 500, 600, 750, 1000, 1250, 1500], unit: 'reps', hint: 'Do {n} working reps in one workout.',
    flavour: 'Counted to a hundred. With dumbbells. Your maths teacher would be thrilled.',
    points: (c) => each(c.workouts, dateOf, (w) => w.reps, (w) => `${fmt(w.reps)} reps in ${w.name}.`) },
  { id: 'reps_total', cat: 'gym', art: '🧮', name: 'Rep Odometer', tiers: [1000, 5000, 10000, 25000, 50000, 100000, 200000, 350000, 500000, 1000000], unit: 'reps', hint: 'Do {n} working reps in your lifetime.',
    flavour: 'Every rep since day one. This number only goes up, unlike your arms after set four.',
    points: (c) => sumUp(c.workouts, dateOf, (w) => w.reps, (w, t) => `${w.name} took you to ${fmt(t)} reps.`) },
  { id: 'comeback', cat: 'gym', art: '🔙', name: 'The Comeback Kid', tiers: [1], hint: 'Come back to the gym after two weeks or more away.',
    flavour: 'Welcome back. The barbell missed you. It said so. Barbells do not lie.',
    points: (c) => countUp(c.workouts.map((w, i) => ({ ...w, away: i ? dayDiff(c.workouts[i - 1].date, w.date) : 0 })).filter((w) => w.away >= 14), dateOf, (w) => `${w.name}, after ${w.away} days away.`) },
  { id: 'weekend_warrior', cat: 'gym', art: '🛡️', name: 'Weekend Warrior', tiers: [1, 10, 25, 50, 75, 100, 150, 200], unit: 'weekends', hint: 'Train on both Saturday and Sunday of a weekend ({n}).',
    flavour: 'Brunch can wait. Glory cannot.',
    points: (c) => countUp(workoutDates(c).filter((x) => dowOf(x) === 6 && workoutDates(c).includes(addDays(x, 1))).map((x) => addDays(x, 1)), same, () => 'Trained on Saturday and on Sunday.') },
  { id: 'gravity', cat: 'gym', art: '🤸', name: 'Gravity Hater', tiers: [100, 500, 2000, 5000, 10000, 20000, 35000, 50000, 75000, 100000], unit: 'reps', hint: 'Do {n} bodyweight reps in total.',
    flavour: 'Isaac Newton has been informed. He is very disappointed in you.',
    points: (c) => sumUp(c.workouts.filter((w) => w.bw_reps), dateOf, (w) => w.bw_reps, (w, t) => `${fmt(w.bw_reps)} bodyweight reps in ${w.name}, ${fmt(t)} in total.`) },
  { id: 'plate_club', cat: 'gym', art: '🔩', name: 'Plate Club', tiers: [60, 100, 140, 180, 220, 260, 300], tierNames: ['1 plate', '2 plates', '3 plates', '4 plates', '5 plates', '6 plates', '7 plates'], unit: 'kg',
    hint: 'Lift {n} on any working set.', flavour: 'Twenty-kilo plates are just heavy frisbees that refuse to fly.',
    points: (c) => each(c.sets.filter((x) => x.weight > 0), dateOf, (x) => fromKg(x.weight, c.unit), (x) => `${x.name} at ${inGym(c, x.weight)}.`),
    lb: { tiers: [135, 225, 315, 405, 495, 585, 675], flavour: 'Forty-five pound plates are just heavy frisbees that refuse to fly.' } },
  { id: 'leg_day', cat: 'gym', art: '🦵', name: 'Never Skips Leg Day', tiers: [10, 50, 100, 200, 300, 400, 500, 750, 1000, 1500], unit: 'workouts', hint: 'Train legs in {n} workouts.',
    flavour: 'Stairs fear you. Chicken-leg memes no longer apply.',
    points: (c) => countUp(c.workouts.filter((w) => w.legs), dateOf, (w, n) => `${w.name} was leg workout number ${fmt(n)}.`) },

  // ----- Body weight -----
  { id: 'first_weigh', cat: 'body', art: '⚖️', name: 'Step On It', tiers: [1], hint: 'Log your body weight once.',
    flavour: 'The scale has been introduced to you. It is a numbers person.',
    points: (c) => countUp(c.bw, dateOf, (b) => `You logged ${fmt(fromKg(b.kg, c.bodyUnit), 1)} ${c.bodyUnit}.`) },
  { id: 'weigh_ins', cat: 'body', art: '📈', name: 'Scale Whisperer', tiers: [10, 50, 200, 365, 500, 750, 1000, 1500, 2500, 3650], unit: 'weigh-ins', hint: 'Log your weight {n} times.',
    flavour: 'You and the scale have an understanding now. Mostly.',
    points: (c) => countUp(c.bw, dateOf, (b, n) => `Weigh-in number ${fmt(n)}.`) },
  { id: 'weigh_rhythm', cat: 'body', art: '🗓️', name: 'Scale Regular', tiers: [4, 12, 26, 52, 78, 104, 156, 208, 260, 520], unit: 'weeks', hint: 'Weigh in at least once a week for {n} weeks in a row.',
    flavour: 'Data points everywhere. A statistician somewhere just smiled.',
    points: (c) => weekRuns(weekHits(c.bw.map((b) => b.date), 1).map((h) => ({ ...h, note: 'Another week in a row with a weigh-in.' }))) },

  // ----- Life (food and gym together) -----
  { id: 'double_agent', cat: 'life', art: '🕵️', name: 'Double Agent', tiers: [1, 25, 100, 200, 300, 500, 750, 1000, 1500, 2000], unit: 'days', hint: 'Log food and a workout on the same day ({n}).',
    flavour: 'Operating in both the kitchen and the gym. Your cover is excellent.',
    points: (c) => countUp(workoutDates(c).filter((d) => c.days.has(d)), same, () => 'Food and a workout, both logged that day.') },
  { id: 'perfect_day', cat: 'life', art: '🌟', name: 'Perfect Day', tiers: [1, 10, 25, 50, 100, 200, 300, 400, 500, 1000], unit: 'days', hint: 'Workout + protein goal + calories on target, same day ({n}).',
    flavour: 'Just a perfect day. Feed the muscles, hit the gym, and then go home.',
    points: (c) => countUp(workoutDates(c).filter((d) => c.proteinHit(c.days.get(d)) && c.onTarget(c.days.get(d))), same, (d) => `Workout done, ${fmt(c.days.get(d).p)} g protein, ${fmt(c.days.get(d).cal)} kcal.`) },
  { id: 'old_timer', cat: 'life', art: '🎂', name: 'Old Timer', tiers: OLD_TIMER_DAYS, unit: 'days', hint: 'Use the app for {n} days.',
    flavour: 'Remember the early days? When the app had fewer badges? Good times.',
    points: (c) => {
      if (!c.firstDate) return [];
      const n = dayDiff(c.firstDate, c.today) + 1;
      const steps = OLD_TIMER_DAYS.filter((t) => t < n).map((t) => pt(addDays(c.firstDate, t - 1), t, `${fmt(t)} days since your first entry.`));
      return [...steps, pt(c.today, n, `${fmt(n)} days since your first entry.`)];
    } },
  { id: 'collector', cat: 'life', art: '🗝️', name: 'Completionist-ish', tiers: [10, 25, 40, 50, 60, 66], unit: 'badges', hint: 'Earn {n} different badges.',
    flavour: 'Gotta catch... most of them. A respectable amount. Lots.',
    points: (c) => countUp(c.badgeDates, same, (d, n) => `Your badge number ${fmt(n)}.`) },

  // ----- Secret -----
  { id: 'night_snack', cat: 'secret', secret: true, art: '🌚', name: '3 A.M. Gremlin', tiers: [1], riddle: 'Some say it happens when the moon is high and the fridge is open.',
    flavour: 'Logged food between 2 and 5 a.m. We are not asking. We are just writing it down.',
    how: 'Log food between 2 and 5 a.m.',
    points: (c) => countUp(c.night, (x) => x.e.date, (x) => `${x.e.name}, logged at around ${x.hour} a.m.`) },
  { id: 'pizza', cat: 'secret', secret: true, art: '🍕', name: 'Pizza Prophecy', tiers: [1], riddle: 'Round. Cheesy. Three times in a row.',
    flavour: 'Pizza three days running. The prophecy is fulfilled. Italy has been notified.',
    how: 'Log pizza three days in a row.',
    points: (c) => {
      const hit = streak(c.dayList.filter((d) => d.names.some((n) => n.includes('pizza'))).map((d) => d.date), 3);
      return hit ? [pt(hit.date, 1, 'The third day in a row with pizza.')] : [];
    } },
  { id: 'round', cat: 'secret', secret: true, art: '🎱', name: 'Suspiciously Round', tiers: [1], riddle: 'Some numbers are just a little too neat.',
    flavour: 'Your daily total landed on an exact hundred. Sure. Totally natural. Nothing to see here.',
    how: 'Finish a day of 1,000+ kcal on an exact hundred.',
    points: (c) => countUp(c.dayList.filter((d) => d.date < c.today && d.cal >= 1000 && Math.round(d.cal) % 100 === 0), dateOf, (d) => `${fmt(d.cal)} kcal that day, on the nose.`) },
  { id: 'lucky', cat: 'secret', secret: true, art: '🎰', name: 'Jackpot', tiers: [1], riddle: 'Pull the lever. Line up the numbers.',
    flavour: 'Exactly 777 kcal. The slot machine of nutrition pays out in... more food.',
    how: 'Log exactly 777 kcal, in one food or one day.',
    points: (c) => first([
      ...c.foods.filter((e) => Math.round(e.calories) === 777).map((e) => ({ date: e.date, note: `${e.name} was exactly 777 kcal.` })),
      ...c.dayList.filter((d) => Math.round(d.cal) === 777).map((d) => ({ date: d.date, note: 'The whole day came to 777 kcal.' })),
    ].sort(byDate), dateOf, (x) => x.note) },
  { id: 'groundhog', cat: 'secret', secret: true, art: '🔂', name: 'Groundhog Day', tiers: [1], riddle: 'Same time. Same place. Same everything. Again.',
    flavour: 'The same food at the same meal five days in a row. Okay campers, rise and shine!',
    how: 'Log the same food at the same meal five days in a row.',
    points: (c) => first([...c.mealName].map(([key, set]) => {
      const hit = streak([...set], 5);
      const [meal, name] = key.split('|');
      return hit && { date: hit.date, note: `${name} for ${meal}, five days running.` };
    }).filter(Boolean).sort(byDate), dateOf, (x) => x.note) },
  { id: 'cookie', cat: 'secret', secret: true, art: '🍪', name: 'Cookie Monster', tiers: [1], riddle: 'Om nom nom nom.',
    flavour: 'Ten cookies logged. C is for cookie, and that is good enough for us.',
    how: 'Log ten foods with "cookie" in the name.',
    points: (c) => first(c.foods.filter((e) => String(e.name).toLowerCase().includes('cookie')).slice(9), dateOf, (e) => `Cookie number ten: ${e.name}.`) },
  { id: 'palindrome', cat: 'secret', secret: true, art: '🔢', name: 'Palindrome', tiers: [1], riddle: 'Read it forwards. Read it backwards.',
    flavour: 'A workout volume that reads the same both ways. Was it a car or a cat I saw? It was a squat.',
    how: 'Lift a workout total that reads the same backwards.',
    points: (c) => countUp(c.workouts.filter((w) => { const v = String(Math.round(fromKg(w.volume, c.unit))); return v.length >= 4 && v === [...v].reverse().join(''); }), dateOf, (w) => `${w.name} came to ${fmt(Math.round(fromKg(w.volume, c.unit)))} ${c.unit}.`) },
  { id: 'vampire', cat: 'secret', secret: true, art: '🧛', name: 'Vampire Hours', tiers: [1], riddle: 'The iron is coldest at the darkest hour.',
    flavour: 'A workout started between 11 p.m. and 4 a.m. Do you even own a coffin?',
    how: 'Start a workout between 11 p.m. and 4 a.m.',
    points: (c) => countUp(c.workouts.filter((w) => w.hour != null && (w.hour >= 23 || w.hour < 4)), dateOf, (w) => `${w.name}, started in the middle of the night.`) },
  { id: 'fasted_pr', cat: 'secret', secret: true, art: '🔥', name: 'Fasted & Furious', tiers: [1], riddle: 'Empty tank. Full send.',
    flavour: 'Set a personal record on a fasted day. Running purely on spite and electrolytes.',
    how: 'Set a record on a fasted day.',
    points: (c) => countUp(c.workouts.filter((w) => w.prs > 0 && c.fasted.has(w.date)), dateOf, (w) => `A record in ${w.name} on a fasted day.`) },
  { id: 'new_year', cat: 'secret', secret: true, art: '🎆', name: 'Fresh Start', tiers: [1], riddle: 'Day one of three hundred and sixty-five.',
    flavour: 'Logged something on New Year\'s Day. Resolution: already overachieved.',
    how: "Log something on New Year's Day.",
    points: (c) => first([...c.dayList, ...c.workouts].filter((x) => x.date.endsWith('-01-01')).sort(byDate), dateOf, () => 'Something logged on 1 January.') },
  { id: 'friday13', cat: 'secret', secret: true, art: '🐈‍⬛', name: 'Unbothered', tiers: [1], riddle: 'Some days are unlucky. Some people do not care.',
    flavour: 'Trained on Friday the 13th. Black cats cross the street to avoid YOU.',
    how: 'Train on a Friday the 13th.',
    points: (c) => countUp(c.workouts.filter((w) => w.date.endsWith('-13') && dowOf(w.date) === 5), dateOf, (w) => `${w.name}, on a Friday the 13th.`) },
  { id: 'festive', cat: 'secret', secret: true, art: '🎄', name: 'Festive Feaster', tiers: [1], riddle: 'Tis the season to be logging.',
    flavour: 'Logged food on Christmas Day. Even Santa does not count his cookies.',
    how: 'Log food on Christmas Day.',
    points: (c) => first(c.dayList.filter((d) => d.date.endsWith('-12-25')), dateOf, () => 'Food logged on 25 December.') },
  { id: 'leap', cat: 'secret', secret: true, art: '🐸', name: 'Leap of Faith', tiers: [1], riddle: 'Comes around once every four years.',
    flavour: 'Logged something on the 29th of February. A very rare frog indeed.',
    how: 'Log something on 29 February.',
    points: (c) => first([...c.dayList, ...c.workouts].filter((x) => x.date.endsWith('-02-29')).sort(byDate), dateOf, () => 'Something logged on 29 February.') },
  { id: 'poke', cat: 'secret', secret: true, art: '👆', name: 'Button Masher', tiers: [1], riddle: 'Do not poke the orb. Seriously.',
    flavour: 'Poked the orb a hundred times. The orb has filed a formal complaint.',
    how: 'Poke the level orb 100 times.',
    points: (c) => markPoints(c, 'poke', 100, 'The hundredth poke.') },
  { id: 'star', cat: 'secret', secret: true, art: '🌠', name: 'Wish Granted', tiers: [1], riddle: 'Look up at night. Be quick.',
    flavour: 'Caught a shooting star. Your wish has been forwarded to the relevant department.',
    how: 'Catch a shooting star.',
    points: (c) => markPoints(c, 'star', 1, 'You tapped it in time.') },
  { id: 'golden', cat: 'secret', secret: true, art: '✨', name: 'Midas Touch', tiers: [1], riddle: 'One bite in a hundred and fifty shines.',
    flavour: 'Found a golden bite. It tasted exactly the same, but shinier.',
    how: 'Find a golden bite.',
    points: (c) => markPoints(c, 'gold', 1, 'It turned up while you were logging.') },
  { id: 'faces', cat: 'secret', secret: true, art: '👀', name: 'Lunch Is Looking', tiers: [1], riddle: 'Three of them. Asleep, right under your numbers.',
    flavour: 'Woke up all three. They saw everything you ate today. They are not judging.',
    how: 'Wake all three food pictures.',
    points: (c) => markPoints(c, 'face', 1, 'All three, woken up.') },
];
const BADGE_BY_ID = new Map(BADGES.map((b) => [b.id, b]));

/** The first step that reached `threshold`, or null when the data no longer shows it. */
const reached = (points, threshold) => points.find((p) => p.v >= threshold) || null;

/** Earned { id -> highest tier } for the given context. Leaves each badge's dated steps in ctx._points. */
function evaluate(ctx) {
  const out = new Map();
  const run = (b) => {
    let points = [];
    try { points = b.points(ctx).sort(byDate); } catch (err) { console.error(`badge ${b.id} failed:`, err); }
    const v = valueOf(points);
    let tier = 0;
    b.tiers.forEach((t, i) => { if (v >= t) tier = i + 1; });
    ctx._points[b.id] = points;
    ctx._values[b.id] = v;
    if (tier) out.set(b.id, tier);
  };
  ctx._values = {};
  ctx._points = {};
  for (const b of BADGES) if (b.id !== 'collector') run(inUnit(b, ctx.unit));
  // Completionist-ish counts other badges: each one dates from when it was first reached (or first stored).
  const got = new Map(db.prepare('SELECT badge, MIN(earned_at) AS at FROM fun_badges GROUP BY badge')
    .all().map((r) => [r.badge, localOf(r.at, ctx.tz).date]));
  for (const [id] of out) {
    const hit = reached(ctx._points[id], inUnit(BADGE_BY_ID.get(id), ctx.unit).tiers[0]);
    if (hit) got.set(id, hit.date);
  }
  ctx.badgeDates = [...got.values()].sort();
  run(BADGE_BY_ID.get('collector'));
  return out;
}

/** Insert newly earned tiers. Returns the fresh badges (highest new tier per badge) for popups. */
function award(ctx, { quiet = false } = {}) {
  const earned = evaluate(ctx);
  const have = new Set(db.prepare('SELECT badge, tier FROM fun_badges').all().map((r) => `${r.badge}:${r.tier}`));
  const ins = db.prepare('INSERT OR IGNORE INTO fun_badges (badge, tier, seen, quiet) VALUES (?, ?, ?, ?)');
  const fresh = [];
  db.exec('BEGIN');
  try {
    for (const [id, top] of earned) {
      let newTop = 0;
      for (let t = 1; t <= top; t++) {
        if (have.has(`${id}:${t}`)) continue;
        ins.run(id, t, quiet ? 1 : 0, quiet ? 1 : 0);
        newTop = t;
      }
      if (newTop) fresh.push({ id, tier: newTop });
    }
    db.exec('COMMIT');
  } catch (err) {
    db.exec('ROLLBACK');
    throw err;
  }
  return fresh;
}

/* ---------- XP and levels ---------- */

const LEVEL_TITLES = [
  [1, 'Fresh Spawn'], [2, 'Snack Apprentice'], [3, 'Couch Escapee'], [4, 'Protein Padawan'], [5, 'Rep Enjoyer'],
  [6, 'Macro Tinkerer'], [7, 'Iron Curious'], [8, 'Broccoli Botherer'], [9, 'Plate Collector'], [10, 'Certified Unit'],
  [12, 'Gains Goblin'], [14, 'Barbell Bard'], [16, 'Kitchen Alchemist'], [18, 'Deadlift Druid'], [20, 'Absolute Unit'],
  [23, 'Protein Paladin'], [26, 'Iron Monk'], [30, 'Legend of the Fridge'], [35, 'Mythical Beast'], [40, 'Final Boss'],
  [50, 'Ascended Being'], [60, 'Fridge Singularity'], [75, 'Cosmic Entity'], [90, 'Protein Nebula'], [110, 'Heat Death Survivor'], [130, 'Author of Gravity'],
];
const titleFor = (level) => LEVEL_TITLES.filter(([l]) => l <= level).pop()[1];
const stepFor = (level) => 100 + 40 * (level - 1); // XP from `level` to `level + 1`

/** The step that earned one stored tier: the data's own date when it still shows it, else when it was awarded. */
function earnedStep(ctx, row) {
  const def = BADGE_BY_ID.get(row.badge);
  const hit = def ? reached(ctx._points[row.badge] || [], inUnit(def, ctx.unit).tiers[row.tier - 1]) : null;
  return hit ? { date: hit.date, note: hit.note } : { date: localOf(row.earned_at, ctx.tz).date, note: null };
}

const tierName = (b, t) => (b.tierNames ? b.tierNames[t - 1] : b.tiers.length > 1 ? TIER_NAMES[t - 1] : null);

/**
 * Every bit of XP as a dated event. The level is the sum of this list and the XP history screen shows it,
 * so the two always agree. Badges must have been evaluated (ctx._points).
 */
function xpEvents(ctx) {
  const events = [];
  const add = (date, source, xp, art, label, detail = '') => events.push({ date, source, xp, art, label, detail });
  for (const d of ctx.dayList) {
    add(d.date, 'Food days', 10, '📒', 'Logged food', `${d.n} food${d.n === 1 ? '' : 's'}, ${fmt(d.cal)} kcal`);
    if (ctx.proteinHit(d)) add(d.date, 'Protein goal', 5, '🥩', 'Protein goal', `${fmt(d.p)} g`);
    if (ctx.onTarget(d)) add(d.date, 'Calories on target', 5, '🎯', 'Calories on target', `${fmt(d.cal)} kcal`);
  }
  for (const d of fasts(ctx)) add(d, 'Fasting', 15, '🌙', 'Fasted day');
  for (const f of ctx.timed) {
    if (f.duration_s >= 12 * 3600) add(f.date, 'Fasting', 10, '⏲️', 'Timed fast', `${fmt(f.duration_s / 3600, 1)} hours`);
  }
  for (const w of ctx.workouts) {
    add(w.date, 'Workouts', 40, '🏋️', 'Workout', `${w.name}, ${w.sets} set${w.sets === 1 ? '' : 's'}`);
    if (w.prs) add(w.date, 'Personal records', 15 * w.prs, '⭐', `${w.prs} personal record${w.prs === 1 ? '' : 's'}`, w.name);
  }
  for (const h of goalHits(ctx)) add(h.date, 'Weekly gym goal', 50, '📆', 'Weekly gym goal met', `${ctx.weeklyGoal} workouts`);
  for (const b of ctx.bw) add(b.date, 'Weigh-ins', 3, '⚖️', 'Weigh-in', `${fmt(fromKg(b.kg, ctx.bodyUnit), 1)} ${ctx.bodyUnit}`);
  for (const r of db.prepare('SELECT badge, tier, earned_at FROM fun_badges ORDER BY badge, tier').all()) {
    const def = BADGE_BY_ID.get(r.badge);
    if (!def) continue;
    const step = earnedStep(ctx, r);
    const name = tierName(inUnit(def, ctx.unit), r.tier);
    add(step.date, 'Badges', def.secret ? SECRET_XP : TIER_XP[r.tier - 1] || 0, def.art, `${def.name}${name ? ` · ${name}` : ''}`, step.note || 'Badge');
  }
  return events;
}

const xpOf = (ctx) => xpEvents(ctx).reduce((a, e) => a + e.xp, 0);

function levelOf(xp) {
  let level = 1;
  let base = 0;
  while (xp >= base + stepFor(level)) { base += stepFor(level); level++; }
  const nextRank = LEVEL_TITLES.find(([l]) => l > level) || null;
  return {
    level, title: titleFor(level), xp, into: xp - base, step: stepFor(level),
    next_rank: nextRank ? { level: nextRank[0], title: nextRank[1] } : null,
  };
}

/* ---------- weekly rhythm (forgiving: weeks only, nothing daily can break) ---------- */

function rhythm(ctx) {
  const weeks = [];
  for (let i = 11; i >= 0; i--) weeks.push(addDays(ctx.weekStart, -7 * i));
  const logged = loggedWeeks(ctx);
  const fw = new Set(fastWeeks(ctx));
  const gw = new Set(ctx.goalWeeks);
  const runEnding = (set) => {
    let n = set.has(ctx.weekStart) ? 1 : 0;
    for (let ws = addDays(ctx.weekStart, -7); set.has(ws); ws = addDays(ws, -7)) n++;
    return n;
  };
  const lw = new Set([...logged].filter(([, n]) => n >= 5).map(([ws]) => ws));
  const track = (set, best, val) => ({
    weeks: weeks.map((ws) => ({ start: ws, met: set.has(ws), value: val(ws) })),
    run: runEnding(set), best,
  });
  return {
    gym: { ...track(gw, bestGoalRun(ctx), (ws) => ctx.perWeek.get(ws) || 0), goal: ctx.weeklyGoal },
    food: { ...track(lw, longestRun([...lw].sort(), nextWeek), (ws) => logged.get(ws) || 0), goal: 5 },
    fast: { ...track(fw, longestRun([...fw], nextWeek), (ws) => new Set([...ctx.fasted, ...ctx.longFasts.map((f) => f.date)].filter((d) => mondayOf(d) === ws)).size), goal: 1 },
  };
}

/* ---------- totals for the silly stats ---------- */

function totals(ctx) {
  const monthStart = `${ctx.today.slice(0, 8)}01`;
  const month = ctx.workouts.filter((w) => w.date >= monthStart);
  return {
    volume: ctx.workouts.reduce((a, w) => a + w.volume, 0),
    volume_month: month.reduce((a, w) => a + w.volume, 0),
    reps: ctx.workouts.reduce((a, w) => a + w.reps, 0),
    distance: ctx.workouts.reduce((a, w) => a + w.distance, 0),
    workouts: ctx.workouts.length,
    gym_hours: ctx.workouts.reduce((a, w) => a + (w.dur || 0), 0) / 3600,
    prs: ctx.bySet.size,
    calories: ctx.dayList.reduce((a, d) => a + d.cal, 0),
    protein: ctx.dayList.reduce((a, d) => a + d.p, 0),
    entries: ctx.foods.length,
    food_days: ctx.days.size,
    fasts: [...ctx.fasted].filter((d) => d <= ctx.today).length,
    fast_hours: ctx.spans.reduce((a, s) => a + s.seconds, 0) / 3600,
    longest_fast_s: longestSpan(ctx.spans)?.seconds || 0,
    weigh_ins: ctx.bw.length,
    distinct_foods: ctx.nameCount.size,
    first_date: ctx.firstDate,
  };
}

/* ---------- moments: one-off celebrations, each fired at most once ---------- */

const NTH = new Set([1, 5, 10, 25, 50, 75, 100, 150, 200, 250, 300, 365, 400, 500, 750, 1000]);
const FOOD_NTH = new Set([100, 250, 500, 1000, 2000, 3000, 5000, 10000]);

function moments(ctx, after, b) {
  const fired = getState('moments', {});
  const out = [];
  const fire = (key, level, kind, data = {}) => {
    if (fired[key]) return;
    fired[key] = ctx.today;
    out.push({ kind, level, data });
  };
  const today = ctx.days.get(ctx.today);
  const weekCount = ctx.perWeek.get(ctx.weekStart) || 0;

  if (after === 'food' && b.date === ctx.today && today) {
    if (FOOD_NTH.has(ctx.foods.length)) fire(`foodn:${ctx.foods.length}`, 2, 'food_nth', { n: ctx.foods.length });
    if (ctx.proteinHit(today)) fire(`protein:${ctx.today}`, 2, 'protein', { p: Math.round(today.p), goal: ctx.g.p });
    if (today.n >= 3 && today.health != null && today.health >= 8) fire(`healthy:${ctx.today}`, 1, 'healthy', { score: Math.round(today.health * 10) / 10 });
    // Only when it really is the start of the day, and nothing bigger is being celebrated.
    if (!out.length && today.n <= 3) fire(`first_meal:${ctx.today}`, 1, 'first_meal', { n: today.n });
  }
  if (after === 'fast' && b.fasted === true && typeof b.date === 'string' && ctx.fasted.has(b.date)) {
    const month = [...ctx.fasted].filter((d) => d.slice(0, 7) === b.date.slice(0, 7)).length;
    fire(`fast:${b.date}`, 2, 'fast', { month, total: [...ctx.fasted].length });
  }
  if (after === 'fast' && Number.isInteger(b.fast_id)) {
    const f = ctx.timed.find((x) => x.id === b.fast_id);
    const best = longestSpan(ctx.spans)?.seconds || 0;
    const prev = longestSpan(fastSpans(ctx.today, ctx.tz, { except: b.fast_id }))?.seconds || 0;
    if (f && f.duration_s >= 12 * 3600) {
      if (prev > 0 && best > prev && f.duration_s >= prev) fire(`fastbest:${f.id}`, 3, 'fast_best', { s: f.duration_s, prev });
      else fire(`timedfast:${f.id}`, 2, 'fast_done', { s: f.duration_s, goal: hitTarget(f) ? f.goal_hours : null });
    }
  }
  if (after === 'open') {
    const yd = addDays(ctx.today, -1);
    const y = ctx.days.get(yd);
    const kind = ctx.fasted.has(yd) && !y ? 'fast'
      : ctx.onTarget(y) && ctx.proteinHit(y) ? 'both' : ctx.onTarget(y) ? 'target' : ctx.proteinHit(y) ? 'protein' : null;
    if (kind) fire(`recap:${ctx.today}`, 1, 'recap', { kind, cal: y ? Math.round(y.cal) : 0, p: y ? Math.round(y.p) : 0 });
    // Monday-ish weekly recap: only good news, only if last week had anything at all.
    const lastWs = addDays(ctx.weekStart, -7);
    const lw = { workouts: ctx.perWeek.get(lastWs) || 0, logged: loggedWeeks(ctx).get(lastWs) || 0, fasts: [...ctx.fasted].filter((d) => mondayOf(d) === lastWs).length };
    if (lw.workouts + lw.logged > 0) fire(`week:${ctx.weekStart}`, 1, 'week', { ...lw, goal: ctx.weeklyGoal });
  }
  if (after === 'finish' && Number.isInteger(b.workout_id)) {
    const idx = ctx.workouts.findIndex((w) => w.id === b.workout_id);
    const w = ctx.workouts[idx];
    if (w && Math.abs(dayDiff(w.date, ctx.today)) <= 1) {
      fire(`finish:${w.id}`, w.prs >= 2 ? 3 : 2, 'finish', {
        prs: w.prs, volume: Math.round(w.volume), sets: w.sets, reps: w.reps, distance: w.distance, duration_s: w.dur, nth: idx + 1,
      });
      if (NTH.has(idx + 1)) fire(`nth:${idx + 1}`, 3, 'nth', { n: idx + 1 });
      if (mondayOf(w.date) === ctx.weekStart) {
        if (weekCount === ctx.weeklyGoal) fire(`goal:${ctx.weekStart}`, 3, 'goal', { count: weekCount, goal: ctx.weeklyGoal });
        else if (weekCount > ctx.weeklyGoal) fire(`over:${ctx.weekStart}:${weekCount}`, 2, 'over', { count: weekCount, goal: ctx.weeklyGoal });
        const vol = new Map();
        for (const x of ctx.workouts) vol.set(mondayOf(x.date), (vol.get(mondayOf(x.date)) || 0) + x.volume);
        const thisVol = vol.get(ctx.weekStart) || 0;
        const prev = [...vol].filter(([ws, v]) => ws < ctx.weekStart && v > 0).map(([, v]) => v);
        if (prev.length >= 4 && thisVol > Math.max(...prev)) fire(`bestweek:${ctx.weekStart}`, 2, 'best_week', { volume: Math.round(thisVol), prev: Math.round(Math.max(...prev)) });
      }
    }
  }
  // Forget fired keys after 120 days (milestones like foodn/nth are permanent).
  const cutoff = addDays(ctx.today, -120);
  for (const [k, d] of Object.entries(fired)) {
    if (d < cutoff && !/^(foodn|nth):/.test(k)) delete fired[k];
  }
  setState('moments', fired);
  return out.sort((a, z) => z.level - a.level);
}

/* ---------- client shapes ---------- */

function badgeOut(def, rows, ctx) {
  const b = inUnit(def, getSettings().weight_unit);
  const tiers = rows.filter((r) => r.badge === b.id).sort((x, y) => x.tier - y.tier);
  const top = tiers[tiers.length - 1];
  const tier = top?.tier || 0;
  const hidden = b.secret && !tier;
  const next = b.tiers[tier] ?? null;
  const ask = (t) => (b.how || fill(b.hint, fmtThreshold(b.tiers[t - 1], b.unit)));
  // "How did I get this?": what the tier asks for, and the day and entry that did it.
  const steps = ctx && tier ? tiers.map((r) => earnedStep(ctx, r)) : [];
  const how = steps.length ? { need: ask(tier), date: steps[steps.length - 1].date, note: steps[steps.length - 1].note } : null;
  return {
    id: b.id, cat: b.cat, secret: Boolean(b.secret),
    art: hidden ? null : b.art,
    name: hidden ? '???' : b.name,
    flavour: hidden ? null : b.flavour,
    hint: hidden ? b.riddle : next != null && b.hint ? fill(b.hint, fmtThreshold(next, b.unit)) : null,
    how,
    tier, tiers: b.tiers.length, tier_name: tier ? tierName(b, tier) : null, next_tier_name: next != null && b.tiers.length > 1 ? tierName(b, tier + 1) : null,
    ladder: b.tiers.length > 1 ? b.tiers.map((t, i) => ({ name: tierName(b, i + 1), at: fmtThreshold(t, b.unit), date: steps[i]?.date || null })) : null,
    earned_at: top?.earned_at || null, quiet: Boolean(top?.quiet), new: Boolean(top && !top.seen),
    progress: hidden || !ctx ? null : { value: Math.round((ctx._values[b.id] || 0) * 10) / 10, next, unit: b.unit || null },
  };
}
/** A badge's hint with its threshold filled in ("1 day", not "1 days"). */
const fill = (hint, n) => hint.replace('{n}', n).replace(/\b1 (day|week|workout|weekend|time|fast|timed fast|food)s\b/, '1 $1');
/** A badge as it reads for someone lifting in `unit` (weight badges have their own pound ladders). */
const inUnit = (b, unit) => (unit === 'lb' && b.lb ? { ...b, ...b.lb, unit: 'lb' } : b);

function fmtThreshold(n, unit) {
  if (unit === 'kg' && n >= 1000) return `${(n / 1000).toLocaleString('en-US')} t`;
  if (unit === 'kg') return `${n} kg`;
  if (unit === 'lb') return `${n.toLocaleString('en-US')} lb`;
  if (unit === 'km') return `${n.toLocaleString('en-US')} km`;
  if (unit === 'h') return `${n.toLocaleString('en-US')} hours`;
  if (unit === 'kcal') return n >= 1e6 ? `${n / 1e6}M kcal` : `${n / 1000}k kcal`;
  return n.toLocaleString('en-US');
}
function freshOut(fresh) {
  const rows = db.prepare('SELECT * FROM fun_badges').all();
  return fresh.map(({ id }) => badgeOut(BADGE_BY_ID.get(id), rows, null));
}

/* ---------- handlers ---------- */

const AFTER = ['open', 'food', 'fast', 'pr', 'finish', 'weight', 'mark', 'trophies'];

function quickState() {
  const marks = getState('marks', {});
  return { marks, counts: getState('counts', {}), since: getState('since', null) };
}

function check({ body }) {
  const b = obj(body);
  const today = reqDate(b.today, 'today');
  const tz = cleanTz(b.tz);
  setState('tz', tz);
  const after = AFTER.includes(b.after) ? b.after : 'open';
  const ctx = buildCtx(today, tz);
  const quick = { food_days: ctx.days.size, workouts: ctx.workouts.length, week_workouts: ctx.perWeek.get(ctx.weekStart) || 0, goal: ctx.weeklyGoal };

  if (!getState('init', null)) {
    // First run: everything already earned is awarded silently, no moments fire.
    const fresh = award(ctx, { quiet: true });
    setState('init', { date: today });
    if (!getState('since', null)) setState('since', today);
    const lvl = levelOf(xpOf(ctx));
    setState('level', lvl.level);
    return { retro: fresh.length, badges: [], moments: [], level: lvl, quick, ...quickState() };
  }

  const badges = freshOut(award(ctx));
  notifyBadges(badges);
  const ms = moments(ctx, after, b);
  const lvl = levelOf(xpOf(ctx));
  const prev = getState('level', lvl.level);
  // The thing that just happened goes first; the level-up follows it.
  if (lvl.level > prev) ms.splice(Math.min(1, ms.length), 0, { kind: 'level', level: 3, data: { level: lvl.level, title: lvl.title } });
  if (lvl.level !== prev) setState('level', lvl.level);
  return { retro: 0, badges, moments: ms, level: lvl, quick, ...quickState() };
}

function trophies({ query }) {
  const today = reqDate(query.get('today'), 'today');
  const ctx = buildCtx(today, getState('tz', 0));
  if (getState('init', null)) award(ctx); // anything earned through edits shows up here as NEW
  else check({ body: { today, after: 'trophies' } });
  evaluate(ctx); // refresh progress values after awarding
  const rows = db.prepare('SELECT * FROM fun_badges').all();
  const badges = BADGES.map((b) => badgeOut(b, rows, ctx));
  return {
    level: levelOf(xpOf(ctx)),
    badges,
    earned: badges.filter((x) => x.tier).length,
    total: badges.length,
    rhythm: rhythm(ctx),
    totals: totals(ctx),
    tier_names: TIER_NAMES,
    ...quickState(),
  };
}

/** XP history: every event, grouped by day, newest first, with the level reached along the way. */
function history({ query }) {
  const today = reqDate(query.get('today'), 'today');
  if (!getState('init', null)) check({ body: { today, after: 'trophies' } });
  const ctx = buildCtx(today, getState('tz', 0));
  award(ctx);
  const events = xpEvents(ctx);
  const sources = new Map();
  const perDay = new Map();
  for (const e of events) {
    sources.set(e.source, (sources.get(e.source) || 0) + e.xp);
    if (!perDay.has(e.date)) perDay.set(e.date, []);
    perDay.get(e.date).push({ art: e.art, label: e.label, detail: e.detail, xp: e.xp });
  }
  let total = 0;
  let level = 1;
  const days = [...perDay.keys()].sort().map((date) => {
    const items = perDay.get(date);
    const xp = items.reduce((a, e) => a + e.xp, 0);
    total += xp;
    const now = levelOf(total).level;
    const ups = [];
    while (level < now) { level++; ups.push({ level, title: titleFor(level) }); }
    return { date, xp, total, level: now, level_ups: ups, items };
  });
  return {
    level: levelOf(total),
    sources: [...sources].map(([label, xp]) => ({ label, xp })).sort((a, b) => b.xp - a.xp),
    days: days.reverse(),
  };
}

function seen() {
  db.prepare('UPDATE fun_badges SET seen = 1 WHERE seen = 0').run();
  return { ok: true };
}

/** Light state for greetings and the small extras: level, unseen badge count, marks and counters. */
function state({ query }) {
  const today = reqDate(query.get('today'), 'today');
  const lvlNum = getState('level', 1);
  const unseen = db.prepare('SELECT COUNT(DISTINCT badge) AS n FROM fun_badges WHERE seen = 0').get().n;
  const ws = mondayOf(today);
  const weekWorkouts = db.prepare(
    'SELECT COUNT(*) AS n FROM workouts w WHERE w.date >= ? AND w.date <= ? AND EXISTS (SELECT 1 FROM workout_sets s WHERE s.workout_id = w.id)',
  ).get(ws, addDays(ws, 6)).n;
  const quick = {
    food_days: db.prepare('SELECT COUNT(DISTINCT date) AS n FROM food_entries').get().n,
    workouts: db.prepare('SELECT COUNT(*) AS n FROM workouts w WHERE EXISTS (SELECT 1 FROM workout_sets s WHERE s.workout_id = w.id)').get().n,
    week_workouts: weekWorkouts,
    goal: Math.max(1, Math.round(getSettings().weekly_goal || 4)),
    fasts_month: db.prepare('SELECT COUNT(*) AS n FROM fasted_days WHERE date LIKE ?').get(`${today.slice(0, 7)}%`).n,
    today_entries: db.prepare('SELECT COUNT(*) AS n FROM food_entries WHERE date = ?').get(today).n,
  };
  return { level: { level: lvlNum, title: titleFor(lvlNum) }, unseen, quick, init: Boolean(getState('init', null)), ...quickState() };
}

/**
 * Client-reported marks: remembers the dates a key happened on (last 100) and counts it.
 * Used for things the data cannot tell (poking the orb, catching a shooting star, ...).
 */
function mark({ body }) {
  const b = obj(body);
  const today = reqDate(b.today, 'today');
  const key = typeof b.key === 'string' && /^[a-z][a-z0-9_]{0,23}$/.test(b.key) ? b.key : null;
  if (!key) throw bad('Unknown mark.');
  const n = Number.isInteger(b.n) && b.n > 0 && b.n <= 100 ? b.n : 1;
  const marks = getState('marks', {});
  const counts = getState('counts', {});
  if (!(key in marks) && Object.keys(marks).length >= 60) throw bad('Too many marks.');
  const dates = new Set(marks[key] || []);
  dates.add(today);
  marks[key] = [...dates].sort().slice(-100);
  counts[key] = (counts[key] || 0) + n;
  setState('marks', marks);
  setState('counts', counts);
  return { key, dates: marks[key], count: counts[key], marks, counts, since: getState('since', null) };
}

/* ---------- registration ---------- */

export function registerFunRoutes(route, helpers) {
  ({ bad, reqDate, obj } = helpers);
  route('POST', '/api/fun/check', check);
  route('GET', '/api/fun/trophies', trophies);
  route('GET', '/api/fun/xp', history);
  route('POST', '/api/fun/seen', seen);
  route('GET', '/api/fun/state', state);
  route('POST', '/api/fun/mark', mark);
}

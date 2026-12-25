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

  const foods = db.prepare(
    'SELECT date, meal, name, calories, protein, carbs, fat, fiber, health_score, source, created_at, photo FROM food_entries ORDER BY date, id',
  ).all();
  const fasted = new Set(db.prepare('SELECT date FROM fasted_days').all().map((r) => r.date));

  const days = new Map();
  const nameCount = new Map();
  const mealName = new Map(); // "meal|name" -> Set(dates)
  let nightLogs = 0;
  let cookies = 0;
  let lucky = false;
  for (const e of foods) {
    let d = days.get(e.date);
    if (!d) days.set(e.date, (d = { date: e.date, n: 0, cal: 0, p: 0, c: 0, f: 0, fib: 0, hs: 0, hc: 0, hp: 0, hn: 0, meals: new Set(), names: [] }));
    d.n++;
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
    if (loc && loc.hour >= 2 && loc.hour < 5) nightLogs++;
    if (low.includes('cookie')) cookies++;
    if (Math.round(e.calories) === 777) lucky = true;
  }
  for (const d of days.values()) {
    d.health = d.hc > 0 ? d.hs / d.hc : d.hn ? d.hp / d.hn : null;
    if (Math.round(d.cal) === 777) lucky = true;
  }
  const dayList = [...days.values()];
  const proteinHit = (d) => Boolean(d) && g.p > 0 && d.p >= g.p;
  const near = (v, goal) => goal > 0 && Math.abs(v - goal) <= goal * 0.1;
  const onTarget = (d) => Boolean(d) && d.date < today && near(d.cal, g.cal);
  const macroPerfect = (d) => Boolean(d) && d.date < today && g.p > 0 && g.c > 0 && g.f > 0 && near(d.p, g.p) && near(d.c, g.c) && near(d.f, g.f);

  // Workouts that have at least one set, in workout order.
  const workouts = db.prepare(
    `SELECT w.id, w.date, w.started_at, w.finished_at,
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

  const muscleWeeks = new Map();
  for (const r of db.prepare(
    `SELECT DISTINCT w.date, e.muscle FROM workout_sets s JOIN workouts w ON w.id = s.workout_id JOIN exercises e ON e.id = s.exercise_id
     WHERE s.warmup = 0`,
  ).all()) {
    const k = mondayOf(r.date);
    if (!muscleWeeks.has(k)) muscleWeeks.set(k, new Set());
    muscleWeeks.get(k).add(r.muscle);
  }
  const distinctExercises = db.prepare('SELECT COUNT(DISTINCT exercise_id) AS n FROM workout_sets WHERE warmup = 0').get().n;
  const bw = db.prepare('SELECT date, kg FROM body_weight ORDER BY date').all();

  const timed = timedFasts();
  const spans = fastSpans(today, tz);
  const longFasts = timed.filter((f) => f.duration_s >= LONG_FAST_H * 3600);

  const counts = getState('counts', {});
  const firstDate = [dayList[0]?.date, workouts[0]?.date, bw[0]?.date, [...fasted].sort()[0]].filter(Boolean).sort()[0] || null;

  return {
    today, tz, g, unit, weeklyGoal, weekStart, foods, days, dayList, fasted, nameCount, mealName, nightLogs, cookies, lucky,
    proteinHit, onTarget, macroPerfect, workouts, bySet, perWeek, goalWeeks, muscleWeeks, distinctExercises, bw, timed, spans, longFasts, counts, firstDate,
  };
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
   value(ctx) -> number; a tier is earned when value >= its threshold. `hint` is shown while locked
   ({n} = next threshold). Secret badges show "???" and a riddle instead until earned. Copy is written
   for Mel: playful, never shaming. */

// Earned tiers are stored by position, so a ladder may only ever grow at its end (and never past 10). Client: TIER_COLORS.
const TIER_NAMES = ['Bronze', 'Silver', 'Gold', 'Platinum', 'Diamond', 'Mithril', 'Meteorite', 'Stardust', 'Antimatter', 'Unobtainium'];
const TIER_XP = [25, 50, 100, 200, 400, 600, 800, 1000, 1500, 2500];
const SECRET_XP = 75;

export const BADGES = [ // exported for scripts/test-fasting.mjs
  // ----- Food -----
  { id: 'first_bite', cat: 'food', art: '🍽️', name: 'First Bite', tiers: [1], hint: 'Log your first food.',
    flavour: 'Every legend starts with a single, slightly blurry snack.', value: (c) => c.foods.length },
  { id: 'logbook', cat: 'food', art: '📒', name: 'Food Diarist', tiers: [7, 30, 100, 365, 500, 730, 1000, 1500, 2500, 3650], unit: 'days', hint: 'Log food on {n} different days.',
    flavour: 'Dear diary, today I ate things. And I wrote them down. Again.', value: (c) => c.days.size },
  { id: 'protein', cat: 'food', art: '🥩', name: 'Protein Goblin', tiers: [1, 10, 50, 150, 250, 365, 500, 750, 1000, 2000], unit: 'days', hint: 'Hit your protein goal on {n} days.',
    flavour: 'Lurks near the fridge. Hoards grams. Fears nothing except running out of eggs.', value: (c) => c.dayList.filter(c.proteinHit).length },
  { id: 'on_target', cat: 'food', art: '🎯', name: 'Calorie Sniper', tiers: [1, 10, 50, 150, 250, 365, 500, 750, 1000, 2000], unit: 'days', hint: 'Finish {n} days within 10% of your calorie goal.',
    flavour: 'One shot, one kilocalorie. Robin Hood wishes.', value: (c) => c.dayList.filter(c.onTarget).length },
  { id: 'green', cat: 'food', art: '🥦', name: 'Leaf Lover', tiers: [1, 10, 50, 100, 200, 365, 500, 750, 1000, 2000], unit: 'days', hint: 'Have {n} days that average 7.5+ healthiness.',
    flavour: 'Broccoli has started sending you birthday cards.', value: (c) => c.dayList.filter((d) => d.health != null && d.health >= 7.5).length },
  { id: 'fibre', cat: 'food', art: '🌾', name: 'Fibre Optic', tiers: [1, 10, 30, 75, 150, 300, 500, 750, 1000, 1500], unit: 'days', hint: 'Eat 30 g of fibre in a day, {n} times.',
    flavour: 'High-speed connection to your digestive system. Very reliable uptime.', value: (c) => c.dayList.filter((d) => d.fib >= 30).length },
  { id: 'variety', cat: 'food', art: '🌈', name: "Omnivore's Delight", tiers: [25, 75, 200, 350, 500, 750, 1000, 1500, 2000, 3000], unit: 'foods', hint: 'Log {n} different foods.',
    flavour: 'Your food log reads like a world tour menu.', value: (c) => c.nameCount.size },
  { id: 'regular', cat: 'food', art: '🔁', name: 'Creature of Habit', tiers: [10, 25, 50, 100, 200, 365, 500, 750, 1000, 1500], unit: 'times', hint: 'Log the same food {n} times.',
    flavour: 'Found something good and stuck with it. Scientists call this "having a favourite".', value: (c) => Math.max(0, ...c.nameCount.values()) },
  { id: 'barcode', cat: 'food', art: '🏷️', name: 'Barcode Bandit', tiers: [1, 10, 50, 100, 200, 350, 500, 750, 1000, 2000], unit: 'scans', hint: 'Log {n} foods from a barcode.',
    flavour: 'Beep. Boop. Beep. The supermarket checkout fears your power.', value: (c) => c.foods.filter((e) => e.source === 'barcode').length },
  { id: 'photo', cat: 'food', art: '📸', name: 'Food Paparazzi', tiers: [1, 10, 50, 100, 200, 350, 500, 750, 1000, 2000], unit: 'photos', hint: 'Log {n} meals from a photo.',
    flavour: 'No autographs, please. The lasagna is very private.', value: (c) => new Set(c.foods.filter((e) => e.photo).map((e) => e.photo)).size },
  { id: 'breakfast_club', cat: 'food', art: '🌅', name: 'Breakfast Club', tiers: [7, 30, 100, 200, 365, 500, 750, 1000, 1500, 2500], unit: 'days', hint: 'Log breakfast on {n} days.',
    flavour: 'Most important meal of the day, according to people who sell cereal.', value: (c) => c.dayList.filter((d) => d.meals.has('breakfast')).length },
  { id: 'full_house', cat: 'food', art: '🍱', name: 'Full House', tiers: [1, 10, 25, 50, 100, 200, 365], unit: 'days', hint: 'Log breakfast, lunch, dinner and a snack on the same day ({n}).',
    flavour: 'Four meals, one day, zero regrets. A royal flush of eating.', value: (c) => c.dayList.filter((d) => d.meals.size >= 4).length },
  { id: 'big_day', cat: 'food', art: '🐻', name: 'Hibernation Prep', tiers: [1], hint: 'Have a 3,500+ kcal day.',
    flavour: 'Bears do this every autumn and nobody says a word. Neither will we.', value: (c) => c.dayList.filter((d) => d.cal >= 3500).length },
  { id: 'macro_wizard', cat: 'food', art: '⚖️', name: 'Macro Wizard', tiers: [1, 10, 25, 50, 100, 200, 365, 500], unit: 'days', hint: 'Land protein, carbs and fat all within 10% of goal on {n} days.',
    flavour: 'Balanced the macros like a spreadsheet nobody asked for. Magnificent.', value: (c) => c.dayList.filter(c.macroPerfect).length },
  { id: 'good_week', cat: 'food', art: '📅', name: 'Good Week', tiers: [1, 4, 12, 52, 78, 104, 156, 208, 260, 520], unit: 'weeks', hint: 'Log (or fast) on 5+ days of a week, {n} times.',
    flavour: 'Not every day. Just most of them. That is the whole trick.', value: (c) => [...loggedWeeks(c).values()].filter((n) => n >= 5).length },

  { id: 'calories', cat: 'food', art: '⛽', name: 'Human Furnace', tiers: [10000, 50000, 100000, 250000, 500000, 1000000, 2000000, 3500000, 5000000, 10000000], unit: 'kcal',
    hint: 'Log {n} in your lifetime.', flavour: 'Every bite you ever logged, added up. The power station has sent a job offer.', value: (c) => c.dayList.reduce((a, d) => a + d.cal, 0) },
  { id: 'protein_total', cat: 'food', art: '🐄', name: 'Whey of Life', tiers: [1, 5, 10, 25, 50, 100, 200, 300, 500, 1000], unit: 'kg', hint: 'Log {n} of pure protein in your lifetime.',
    flavour: 'Not the food. Just the protein in it. Weighed, stacked, slightly wobbly.', value: (c) => c.dayList.reduce((a, d) => a + d.p, 0) / 1000 },

  // ----- Fasting -----
  { id: 'first_fast', cat: 'fast', art: '🧘', name: 'Running on Vibes', tiers: [1], hint: 'Mark a fasted day, or finish a timed fast of 12 hours.',
    flavour: 'Zero calories. Infinite inner peace. Mild interest in toast.',
    value: (c) => [...c.fasted].filter((d) => d <= c.today).length + c.timed.filter((f) => f.duration_s >= 12 * 3600).length },
  { id: 'fasts', cat: 'fast', art: '🌙', name: 'Fast & Curious', tiers: [5, 20, 50, 100, 150, 250, 365, 500], unit: 'fasts', hint: 'Complete {n} fasted days.',
    flavour: 'Your fork has applied for a long-term sabbatical.', value: (c) => [...c.fasted].filter((d) => d <= c.today).length },
  { id: 'fast_rhythm', cat: 'fast', art: '🕯️', name: 'Monk Mode', tiers: [4, 12, 26, 52, 78, 104, 156, 208], unit: 'weeks', hint: 'Fast at least once a week for {n} weeks in a row.',
    flavour: 'A quiet weekly ritual. The monastery has sent a membership form.', value: (c) => longestRun(fastWeeks(c), nextWeek) },
  // The ladder stops at three days on purpose: nothing here should reward ever longer fasts.
  { id: 'longest_fast', cat: 'fast', art: '🏔️', name: 'The Long Quiet', tiers: [12, 14, 16, 18, 20, 24, 30, 36, 48, 72], unit: 'h', hint: 'Go {n} in one single fast.',
    flavour: 'One stretch, no snacks, excellent views. The kitchen looked tiny from up there.', value: (c) => (longestSpan(c.spans)?.seconds || 0) / 3600 },
  { id: 'fast_hours', cat: 'fast', art: '⏲️', name: 'Kitchen Closed', tiers: [50, 100, 250, 500, 1000, 2000, 3500, 5000, 7500, 10000], unit: 'h', hint: 'Fast for {n} in total.',
    flavour: 'Sorry, we are closed. Please come back during eating hours.', value: (c) => c.spans.reduce((a, s) => a + s.seconds, 0) / 3600 },
  { id: 'fast_targets', cat: 'fast', art: '🛎️', name: 'Right on Schedule', tiers: [1, 5, 10, 25, 50, 100, 200, 365, 500, 1000], unit: 'fasts', hint: 'Reach the target you set on {n} timed fasts.',
    flavour: 'Set a time. Reached the time. Swiss railways would like to know your secret.', value: (c) => c.timed.filter(hitTarget).length },
  { id: 'refeed', cat: 'fast', art: '🥞', name: 'The Great Refeed', tiers: [1, 10, 25, 50, 100, 200], unit: 'times', hint: 'Hit your protein goal the day after a fast ({n}).',
    flavour: 'Broke the fast like a gentleman: with a truly alarming quantity of protein.', value: (c) => [...c.fasted].filter((d) => c.proteinHit(c.days.get(addDays(d, 1)))).length },

  // ----- Gym -----
  { id: 'first_workout', cat: 'gym', art: '🏋️', name: 'Hello, Iron', tiers: [1], hint: 'Log your first workout.',
    flavour: 'The iron said hello back. It is a man of few words.', value: (c) => c.workouts.length },
  { id: 'workouts', cat: 'gym', art: '💪', name: 'Gym Regular', tiers: [10, 50, 100, 250, 500, 750, 1000, 1500, 2000, 3000], unit: 'workouts', hint: 'Finish {n} workouts.',
    flavour: 'The front desk no longer asks for your name. Or anything. They just nod.', value: (c) => c.workouts.length },
  { id: 'first_pr', cat: 'gym', art: '⭐', name: 'Personal Best Friend', tiers: [1], hint: 'Set your first personal record.',
    flavour: 'Your past self has been officially outlifted. He is taking it well.', value: (c) => c.bySet.size },
  { id: 'prs', cat: 'gym', art: '🏆', name: 'Record Breaker', tiers: [10, 50, 150, 500, 750, 1000, 1500, 2000, 3000, 5000], unit: 'PRs', hint: 'Set {n} personal records.',
    flavour: 'The record books are getting nervous. Several have hired lawyers.', value: (c) => c.bySet.size },
  { id: 'hat_trick', cat: 'gym', art: '🎩', name: 'Hat Trick', tiers: [1, 5, 20, 50, 100, 200, 300], unit: 'workouts', hint: 'Set 3+ PRs in a single workout ({n}).',
    flavour: 'Three records, one session. Somebody fetch the tiny top hat.', value: (c) => c.workouts.filter((w) => w.prs >= 3).length },
  { id: 'weekly_goal', cat: 'gym', art: '📆', name: 'Goal Getter', tiers: [1, 10, 26, 52, 78, 104, 156, 208, 260, 520], unit: 'weeks', hint: 'Meet your weekly workout goal {n} times.',
    flavour: 'Said you would. Did. Rare behaviour for a mammal.', value: (c) => c.goalWeeks.length },
  { id: 'goal_chain', cat: 'gym', art: '🔗', name: 'Chain Reaction', tiers: [2, 4, 8, 16, 26, 39, 52, 78, 104, 156], unit: 'weeks', hint: 'Meet your weekly goal {n} weeks in a row.',
    flavour: 'Weeks, not days. Rest days are part of the plan, not a crime scene.', value: (c) => bestGoalRun(c) },
  { id: 'tonnage', cat: 'gym', art: '🐘', name: 'Elephant Juggler', tiers: [10000, 100000, 500000, 1000000, 2000000, 3000000, 5000000, 7500000, 10000000, 20000000], unit: 'kg', hint: 'Lift {n} in total.',
    flavour: 'Cumulatively, you have tossed around a small herd. They seem fine.', value: (c) => fromKg(c.workouts.reduce((a, w) => a + w.volume, 0), c.unit),
    lb: { tiers: [20000, 200000, 1000000, 2000000, 4000000, 6000000, 10000000, 15000000, 20000000, 40000000] } },
  { id: 'big_session', cat: 'gym', art: '🚚', name: 'Moving Day', tiers: [5000, 10000, 20000, 25000, 30000, 35000, 40000, 50000], unit: 'kg', hint: 'Lift {n} in one workout.',
    flavour: 'Moved more weight in an hour than most removal vans do before lunch.', value: (c) => fromKg(Math.max(0, ...c.workouts.map((w) => w.volume)), c.unit),
    lb: { tiers: [10000, 20000, 45000, 55000, 65000, 75000, 90000, 110000] } },
  { id: 'distance', cat: 'gym', art: '🏃', name: 'Road Runner', tiers: [10, 50, 200, 1000, 2000, 3000, 5000, 7500, 10000, 20000], unit: 'km', hint: 'Cover {n} of cardio in total.',
    flavour: 'Meep meep. The coyote has given up and taken up knitting.', value: (c) => c.workouts.reduce((a, w) => a + w.distance, 0) },
  { id: 'long_haul', cat: 'gym', art: '⏳', name: 'Marathon Session', tiers: [1], hint: 'Train for 90 minutes or more in one go.',
    flavour: 'Brought snacks. Made friends. Possibly paid rent there.', value: (c) => c.workouts.filter((w) => w.dur != null && w.dur >= 5400).length },
  { id: 'quickie', cat: 'gym', art: '⚡', name: 'Speed Run', tiers: [1], hint: 'Do 6+ sets in a workout under 25 minutes.',
    flavour: 'In, out, done. Any% world record pending verification.', value: (c) => c.workouts.filter((w) => w.dur != null && w.dur < 1500 && w.sets >= 6).length },
  { id: 'early_bird', cat: 'gym', art: '🐓', name: 'Rooster', tiers: [1, 10, 25, 50, 100, 200, 365, 500, 750, 1000], unit: 'workouts', hint: 'Start {n} workouts before 7 a.m.',
    flavour: 'Lifting before the sun has even had its coffee.', value: (c) => c.workouts.filter((w) => w.hour != null && w.hour < 7 && w.hour >= 4).length },
  { id: 'night_owl', cat: 'gym', art: '🦉', name: 'Night Shift', tiers: [1, 10, 25, 50, 100, 200, 365, 500], unit: 'workouts', hint: 'Start {n} workouts after 9 p.m.',
    flavour: 'The gym after dark: just you, the hum of the lights and one guy doing curls in the squat rack.', value: (c) => c.workouts.filter((w) => w.hour != null && w.hour >= 21).length },
  { id: 'explorer', cat: 'gym', art: '🧭', name: 'Exercise Explorer', tiers: [10, 25, 50, 75, 100, 150, 200], unit: 'exercises', hint: 'Try {n} different exercises.',
    flavour: 'Has touched every machine in the building. Some of them twice.', value: (c) => c.distinctExercises },
  { id: 'full_body', cat: 'gym', art: '🧩', name: 'Full Body Bingo', tiers: [1, 10, 26, 52, 104, 156, 208, 260], unit: 'weeks', hint: 'Train chest, back, shoulders, arms, legs and core in one week ({n}).',
    flavour: 'BINGO! Every muscle accounted for. Even the weird little ones.', value: (c) => [...c.muscleWeeks.values()].filter((m) => MUSCLE_SET.every((x) => m.has(x))).length },
  { id: 'rep_machine', cat: 'gym', art: '💯', name: 'Rep Machine', tiers: [100, 200, 300, 400, 500, 600, 750, 1000, 1250, 1500], unit: 'reps', hint: 'Do {n} working reps in one workout.',
    flavour: 'Counted to a hundred. With dumbbells. Your maths teacher would be thrilled.', value: (c) => Math.max(0, ...c.workouts.map((w) => w.reps)) },
  { id: 'reps_total', cat: 'gym', art: '🧮', name: 'Rep Odometer', tiers: [1000, 5000, 10000, 25000, 50000, 100000, 200000, 350000, 500000, 1000000], unit: 'reps', hint: 'Do {n} working reps in your lifetime.',
    flavour: 'Every rep since day one. This number only goes up, unlike your arms after set four.', value: (c) => c.workouts.reduce((a, w) => a + w.reps, 0) },
  { id: 'comeback', cat: 'gym', art: '🔙', name: 'The Comeback Kid', tiers: [1], hint: 'Come back to the gym after two weeks or more away.',
    flavour: 'Welcome back. The barbell missed you. It said so. Barbells do not lie.',
    value: (c) => c.workouts.filter((w, i) => i > 0 && dayDiff(c.workouts[i - 1].date, w.date) >= 14).length },
  { id: 'weekend_warrior', cat: 'gym', art: '🛡️', name: 'Weekend Warrior', tiers: [1, 10, 25, 50, 75, 100, 150, 200], unit: 'weekends', hint: 'Train on both Saturday and Sunday of a weekend ({n}).',
    flavour: 'Brunch can wait. Glory cannot.',
    value: (c) => { const d = new Set(c.workouts.map((w) => w.date)); return [...d].filter((x) => dowOf(x) === 6 && d.has(addDays(x, 1))).length; } },
  { id: 'gravity', cat: 'gym', art: '🤸', name: 'Gravity Hater', tiers: [100, 500, 2000, 5000, 10000, 20000, 35000, 50000, 75000, 100000], unit: 'reps', hint: 'Do {n} bodyweight reps in total.',
    flavour: 'Isaac Newton has been informed. He is very disappointed in you.', value: (c) => c.workouts.reduce((a, w) => a + w.bw_reps, 0) },
  { id: 'plate_club', cat: 'gym', art: '🔩', name: 'Plate Club', tiers: [60, 100, 140, 180, 220, 260, 300], tierNames: ['1 plate', '2 plates', '3 plates', '4 plates', '5 plates', '6 plates', '7 plates'], unit: 'kg',
    hint: 'Lift {n} on any working set.', flavour: 'Twenty-kilo plates are just heavy frisbees that refuse to fly.', value: (c) => fromKg(Math.max(0, ...c.workouts.map((w) => w.top_weight)), c.unit),
    lb: { tiers: [135, 225, 315, 405, 495, 585, 675], flavour: 'Forty-five pound plates are just heavy frisbees that refuse to fly.' } },
  { id: 'leg_day', cat: 'gym', art: '🦵', name: 'Never Skips Leg Day', tiers: [10, 50, 100, 200, 300, 400, 500, 750, 1000, 1500], unit: 'workouts', hint: 'Train legs in {n} workouts.',
    flavour: 'Stairs fear you. Chicken-leg memes no longer apply.', value: (c) => c.workouts.filter((w) => w.legs).length },

  // ----- Body weight -----
  { id: 'first_weigh', cat: 'body', art: '⚖️', name: 'Step On It', tiers: [1], hint: 'Log your body weight once.',
    flavour: 'The scale has been introduced to you. It is a numbers person.', value: (c) => c.bw.length },
  { id: 'weigh_ins', cat: 'body', art: '📈', name: 'Scale Whisperer', tiers: [10, 50, 200, 365, 500, 750, 1000, 1500, 2500, 3650], unit: 'weigh-ins', hint: 'Log your weight {n} times.',
    flavour: 'You and the scale have an understanding now. Mostly.', value: (c) => c.bw.length },
  { id: 'weigh_rhythm', cat: 'body', art: '🗓️', name: 'Scale Regular', tiers: [4, 12, 26, 52, 78, 104, 156, 208, 260, 520], unit: 'weeks', hint: 'Weigh in at least once a week for {n} weeks in a row.',
    flavour: 'Data points everywhere. A statistician somewhere just smiled.', value: (c) => longestRun([...new Set(c.bw.map((b) => mondayOf(b.date)))].sort(), nextWeek) },

  // ----- Life (food and gym together) -----
  { id: 'double_agent', cat: 'life', art: '🕵️', name: 'Double Agent', tiers: [1, 25, 100, 200, 300, 500, 750, 1000, 1500, 2000], unit: 'days', hint: 'Log food and a workout on the same day ({n}).',
    flavour: 'Operating in both the kitchen and the gym. Your cover is excellent.', value: (c) => new Set(c.workouts.map((w) => w.date).filter((d) => c.days.has(d))).size },
  { id: 'perfect_day', cat: 'life', art: '🌟', name: 'Perfect Day', tiers: [1, 10, 25, 50, 100, 200, 300, 400, 500, 1000], unit: 'days', hint: 'Workout + protein goal + calories on target, same day ({n}).',
    flavour: 'Just a perfect day. Feed the muscles, hit the gym, and then go home.',
    value: (c) => new Set(c.workouts.map((w) => w.date).filter((d) => c.proteinHit(c.days.get(d)) && c.onTarget(c.days.get(d)))).size },
  { id: 'old_timer', cat: 'life', art: '🎂', name: 'Old Timer', tiers: [30, 100, 365, 500, 730, 1000, 1825, 2555, 3650, 5000], unit: 'days', hint: 'Use the app for {n} days.',
    flavour: 'Remember the early days? When the app had fewer badges? Good times.', value: (c) => (c.firstDate ? dayDiff(c.firstDate, c.today) + 1 : 0) },
  { id: 'collector', cat: 'life', art: '🗝️', name: 'Completionist-ish', tiers: [10, 25, 40, 50, 60, 66], unit: 'badges', hint: 'Earn {n} different badges.',
    flavour: 'Gotta catch... most of them. A respectable amount. Lots.', value: (c) => c._badgeCount || 0 },

  // ----- Secret -----
  { id: 'night_snack', cat: 'secret', secret: true, art: '🌚', name: '3 A.M. Gremlin', tiers: [1], riddle: 'Some say it happens when the moon is high and the fridge is open.',
    flavour: 'Logged food between 2 and 5 a.m. We are not asking. We are just writing it down.', value: (c) => c.nightLogs },
  { id: 'pizza', cat: 'secret', secret: true, art: '🍕', name: 'Pizza Prophecy', tiers: [1], riddle: 'Round. Cheesy. Three times in a row.',
    flavour: 'Pizza three days running. The prophecy is fulfilled. Italy has been notified.',
    value: (c) => longestRun([...c.days.values()].filter((d) => d.names.some((n) => n.includes('pizza'))).map((d) => d.date), (d) => addDays(d, 1)) >= 3 ? 1 : 0 },
  { id: 'round', cat: 'secret', secret: true, art: '🎱', name: 'Suspiciously Round', tiers: [1], riddle: 'Some numbers are just a little too neat.',
    flavour: 'Your daily total landed on an exact hundred. Sure. Totally natural. Nothing to see here.',
    value: (c) => c.dayList.filter((d) => d.date < c.today && d.cal >= 1000 && Math.round(d.cal) % 100 === 0).length },
  { id: 'lucky', cat: 'secret', secret: true, art: '🎰', name: 'Jackpot', tiers: [1], riddle: 'Pull the lever. Line up the numbers.',
    flavour: 'Exactly 777 kcal. The slot machine of nutrition pays out in... more food.', value: (c) => (c.lucky ? 1 : 0) },
  { id: 'groundhog', cat: 'secret', secret: true, art: '🔂', name: 'Groundhog Day', tiers: [1], riddle: 'Same time. Same place. Same everything. Again.',
    flavour: 'The same food at the same meal five days in a row. Okay campers, rise and shine!',
    value: (c) => ([...c.mealName.values()].some((set) => longestRun([...set].sort(), (d) => addDays(d, 1)) >= 5) ? 1 : 0) },
  { id: 'cookie', cat: 'secret', secret: true, art: '🍪', name: 'Cookie Monster', tiers: [1], riddle: 'Om nom nom nom.',
    flavour: 'Ten cookies logged. C is for cookie, and that is good enough for us.', value: (c) => (c.cookies >= 10 ? 1 : 0) },
  { id: 'palindrome', cat: 'secret', secret: true, art: '🔢', name: 'Palindrome', tiers: [1], riddle: 'Read it forwards. Read it backwards.',
    flavour: 'A workout volume that reads the same both ways. Was it a car or a cat I saw? It was a squat.',
    value: (c) => c.workouts.filter((w) => { const v = String(Math.round(fromKg(w.volume, c.unit))); return v.length >= 4 && v === [...v].reverse().join(''); }).length },
  { id: 'vampire', cat: 'secret', secret: true, art: '🧛', name: 'Vampire Hours', tiers: [1], riddle: 'The iron is coldest at the darkest hour.',
    flavour: 'A workout started between 11 p.m. and 4 a.m. Do you even own a coffin?', value: (c) => c.workouts.filter((w) => w.hour != null && (w.hour >= 23 || w.hour < 4)).length },
  { id: 'fasted_pr', cat: 'secret', secret: true, art: '🔥', name: 'Fasted & Furious', tiers: [1], riddle: 'Empty tank. Full send.',
    flavour: 'Set a personal record on a fasted day. Running purely on spite and electrolytes.', value: (c) => c.workouts.filter((w) => w.prs > 0 && c.fasted.has(w.date)).length },
  { id: 'new_year', cat: 'secret', secret: true, art: '🎆', name: 'Fresh Start', tiers: [1], riddle: 'Day one of three hundred and sixty-five.',
    flavour: 'Logged something on New Year\'s Day. Resolution: already overachieved.',
    value: (c) => (c.dayList.some((d) => d.date.endsWith('-01-01')) || c.workouts.some((w) => w.date.endsWith('-01-01')) ? 1 : 0) },
  { id: 'friday13', cat: 'secret', secret: true, art: '🐈‍⬛', name: 'Unbothered', tiers: [1], riddle: 'Some days are unlucky. Some people do not care.',
    flavour: 'Trained on Friday the 13th. Black cats cross the street to avoid YOU.', value: (c) => c.workouts.filter((w) => w.date.endsWith('-13') && dowOf(w.date) === 5).length },
  { id: 'festive', cat: 'secret', secret: true, art: '🎄', name: 'Festive Feaster', tiers: [1], riddle: 'Tis the season to be logging.',
    flavour: 'Logged food on Christmas Day. Even Santa does not count his cookies.', value: (c) => (c.dayList.some((d) => d.date.endsWith('-12-25')) ? 1 : 0) },
  { id: 'leap', cat: 'secret', secret: true, art: '🐸', name: 'Leap of Faith', tiers: [1], riddle: 'Comes around once every four years.',
    flavour: 'Logged something on the 29th of February. A very rare frog indeed.',
    value: (c) => (c.dayList.some((d) => d.date.endsWith('-02-29')) || c.workouts.some((w) => w.date.endsWith('-02-29')) ? 1 : 0) },
  { id: 'poke', cat: 'secret', secret: true, art: '👆', name: 'Button Masher', tiers: [1], riddle: 'Do not poke the orb. Seriously.',
    flavour: 'Poked the orb a hundred times. The orb has filed a formal complaint.', value: (c) => ((c.counts.poke || 0) >= 100 ? 1 : 0) },
  { id: 'star', cat: 'secret', secret: true, art: '🌠', name: 'Wish Granted', tiers: [1], riddle: 'Look up at night. Be quick.',
    flavour: 'Caught a shooting star. Your wish has been forwarded to the relevant department.', value: (c) => ((c.counts.star || 0) >= 1 ? 1 : 0) },
  { id: 'golden', cat: 'secret', secret: true, art: '✨', name: 'Midas Touch', tiers: [1], riddle: 'One bite in a hundred and fifty shines.',
    flavour: 'Found a golden bite. It tasted exactly the same, but shinier.', value: (c) => ((c.counts.gold || 0) >= 1 ? 1 : 0) },
  { id: 'faces', cat: 'secret', secret: true, art: '👀', name: 'Lunch Is Looking', tiers: [1], riddle: 'Three of them. Asleep, right under your numbers.',
    flavour: 'Woke up all three. They saw everything you ate today. They are not judging.', value: (c) => ((c.counts.face || 0) >= 1 ? 1 : 0) },
];
const BADGE_BY_ID = new Map(BADGES.map((b) => [b.id, b]));

/** Earned { id -> highest tier } for the given context. */
function evaluate(ctx) {
  const out = new Map();
  const run = (b) => {
    let v = 0;
    try { v = Number(b.value(ctx)) || 0; } catch (err) { console.error(`badge ${b.id} failed:`, err); }
    let tier = 0;
    b.tiers.forEach((t, i) => { if (v >= t) tier = i + 1; });
    ctx._values[b.id] = v;
    if (tier) out.set(b.id, tier);
  };
  ctx._values = {};
  for (const b of BADGES) if (b.id !== 'collector') run(inUnit(b, ctx.unit));
  const stored = new Set(db.prepare('SELECT DISTINCT badge FROM fun_badges').all().map((r) => r.badge));
  ctx._badgeCount = new Set([...stored, ...out.keys()]).size;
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

function xpOf(ctx) {
  const badgeXp = db.prepare('SELECT badge, tier FROM fun_badges').all()
    .reduce((a, r) => a + (BADGE_BY_ID.get(r.badge)?.secret ? SECRET_XP : TIER_XP[r.tier - 1] || 0), 0);
  const fasts = [...ctx.fasted].filter((d) => d <= ctx.today).length;
  return Math.round(
    ctx.days.size * 10 + fasts * 15
    + ctx.dayList.filter(ctx.proteinHit).length * 5 + ctx.dayList.filter(ctx.onTarget).length * 5
    + ctx.workouts.length * 40 + ctx.bySet.size * 15 + ctx.goalWeeks.length * 50
    + ctx.timed.filter((f) => f.duration_s >= 12 * 3600).length * 10 + ctx.bw.length * 3 + badgeXp,
  );
}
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
  const tierName = (t) => (b.tierNames ? b.tierNames[t - 1] : b.tiers.length > 1 ? TIER_NAMES[t - 1] : null);
  const hidden = b.secret && !tier;
  const next = b.tiers[tier] ?? null;
  return {
    id: b.id, cat: b.cat, secret: Boolean(b.secret),
    art: hidden ? null : b.art,
    name: hidden ? '???' : b.name,
    flavour: hidden ? null : b.flavour,
    hint: hidden ? b.riddle : next != null ? b.hint?.replace('{n}', fmtThreshold(next, b.unit)) : null,
    tier, tiers: b.tiers.length, tier_name: tier ? tierName(tier) : null, next_tier_name: next != null && b.tiers.length > 1 ? tierName(tier + 1) : null,
    ladder: b.tiers.length > 1 ? b.tiers.map((t, i) => ({ name: tierName(i + 1), at: fmtThreshold(t, b.unit) })) : null,
    earned_at: top?.earned_at || null, quiet: Boolean(top?.quiet), new: Boolean(top && !top.seen),
    progress: hidden || !ctx ? null : { value: Math.round((ctx._values[b.id] || 0) * 10) / 10, next, unit: b.unit || null },
  };
}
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
  route('POST', '/api/fun/seen', seen);
  route('GET', '/api/fun/state', state);
  route('POST', '/api/fun/mark', mark);
}

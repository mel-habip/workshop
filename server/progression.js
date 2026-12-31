// Smart progression hints for the gym (NO AI: plain rules over the exercise's own history).
// Pure functions with no database access, so they can be unit-tested with made-up histories.
// gym.js feeds them; gym-ai.js reuses the result (plateaus) in the coach digest.
/*
  UNITS: sessions, plan and fill are always kg. With unit 'lb' the strength rules run on pounds (steps of 10 lb
  for big lower-body lifts at 90 lb+, otherwise 5 lb, 2.5 lb under 25 lb) and the text is in pounds.

  INPUT
    unit      'kg' (default) | 'lb': the unit Mel lifts in
    kind      'strength' | 'cardio'
    name      exercise name (picks the weight step: big lower-body lifts jump 5 kg)
    sessions  earlier sessions of this exercise, oldest first: [{ date, sets: [{ weight, reps, minutes, distance, warmup }] }]
              ("earlier" = before the workout being looked at; the caller filters)
    today     the reference day 'YYYY-MM-DD' (the workout's own date, chosen by the phone)
    plan      the planned sets for this exercise in this workout (from a routine) or null

  Warm-up sets are dropped first. Sessions with no working sets are ignored.
  Returns null when there is no usable history, else
    { type, text, fill }   type: 'up' | 'repeat' | 'hold' | 'ease' | 'plateau'
                           fill: { weight, reps } (strength) or { minutes, distance } (cardio): what a tap puts in the inputs

  STRENGTH (checked in this order; the first match wins)
    Per session: top = heaviest working weight (0 = bodyweight); reps = the reps of every working set at top.
    Target reps T = the most reps planned for a working set in this workout's plan, else that session's first set at top.
    A session "hit" when every set at top reached T.
    1. ease     Last session 21+ days ago: come back at 90% of the last top weight (80% after 42+ days), same reps.
                Bodyweight: 90%/80% of the reps.
    2. up       The last two sessions used the same top weight and both hit: add one weight step, keep T reps.
                Bodyweight: one more rep per set.
    3. plateau  4+ sessions, and the best estimated 1RM (Epley) of the last 3 is no better than the best of up to
                5 sessions before them: say so and suggest a reset to 90% of the top weight to build back up.
                Bodyweight uses the best single-set reps instead of e1RM and suggests slower reps or added weight.
       A drop of 6%+ in top weight (a reset, a break) starts over: only sessions since then are compared, and no
       reset is suggested until the weight from before the drop is back. Every rep hit on the lighter day: rule 5.
    4. hold     The top weight dropped, or it stayed the same and the total reps at it fell: hold the weight, win the reps back.
    5. repeat   The last session hit (but the one before was lighter, or there is only one): do it once more, then go up.
    6. hold     Otherwise (last session missed some reps): same weight, chase T on every set.
    Weight step: 5 kg for big lower-body barbell/machine lifts (squat, deadlift, leg press, hip thrust...) at 40 kg+;
    otherwise 2.5 kg, 2 kg under 25 kg and 1 kg under 10 kg (dumbbells, raises). If Mel's own last increase was
    smaller (micro plates), that smaller jump is used. Reduced weights round to that step (2.5 at most).

  CARDIO (per session: distance = total km, minutes = total minutes, pace = minutes per km when both exist)
    1. ease     21+ days since the last one: 80% of the last distance (or time).
    2. plateau  4+ sessions and the last 3 beat neither the best distance nor the best pace of the ones before:
                suggest a 10% longer, easy-paced session to break the pattern.
    3. hold     Pace slowed by more than 5% versus the previous session over a similar distance (within 25%): repeat
                the distance at the previous pace.
    4. repeat   Only one session, or the last one jumped more than 10% in distance: repeat it before adding more.
    5. up       Otherwise add 10% distance (rounded to 0.5 km, at least +0.5) at the last pace; time-only
                activities add 10% time (at least +1 min).
*/

import { fromKg, toKg } from '../public/js/units.js';

const GAP_EASE = 21;
const GAP_LONG = 42;
const PLATEAU_MIN = 4; // sessions needed before a plateau can be called
const PLATEAU_RECENT = 3; // sessions that must fail to improve on the ones before
const PLATEAU_LOOKBACK = 5; // how many earlier sessions the recent ones are compared with
const RESET_DROP = 0.94; // a top weight this far under the previous one counts as starting over

const BIG_LOWER = /squat|deadlift|leg press|hip thrust|\brdl\b|good morning|hack/i;
const NOT_BIG = /split|bulgarian|goblet|single|lunge|pistol|jump|sissy/i;

export const e1rm = (w, r) => (w > 0 && r > 0 ? (r === 1 ? w : w * (1 + r / 30)) : 0);

const daysBetween = (a, b) => Math.round((Date.parse(`${b}T00:00:00Z`) - Date.parse(`${a}T00:00:00Z`)) / 864e5);
const roundTo = (v, step) => Math.round(Math.round(v / step) * step * 100) / 100;
const fmt = (n) => String(Math.round(n * 100) / 100);
const sum = (a) => a.reduce((x, y) => x + y, 0);
const max = (a) => (a.length ? Math.max(...a) : 0);

export function weightStep(name, weight, previousTops = [], unit = 'kg') {
  const big = BIG_LOWER.test(name) && !NOT_BIG.test(name);
  let step = unit === 'lb'
    ? (big && weight >= 90 ? 10 : weight < 25 ? 2.5 : 5)
    : big && weight >= 40 ? 5 : weight < 10 ? 1 : weight < 25 ? 2 : 2.5;
  // Mel's own most recent increase, if it was smaller (e.g. 1.25 kg micro plates).
  for (let i = previousTops.length - 1; i > 0; i--) {
    const d = Math.round((previousTops[i] - previousTops[i - 1]) * 100) / 100;
    if (d > 0) {
      if (d >= 0.5 && d < step) step = d;
      break;
    }
  }
  return step;
}

export function suggestProgression({ kind, name = '', sessions = [], today, plan = null, unit = 'kg' }) {
  const shown = (x) => (unit === 'lb' && x.weight != null ? { ...x, weight: fromKg(x.weight, unit) } : x);
  const hist = sessions
    .map((s) => ({ date: s.date, sets: (s.sets || []).filter((x) => !x.warmup).map(shown) }))
    .filter((s) => s.sets.some((x) => (kind === 'cardio' ? (x.minutes > 0 || x.distance > 0) : x.reps > 0)));
  if (!hist.length) return null;
  const gap = today ? daysBetween(hist[hist.length - 1].date, today) : 0;
  if (kind === 'cardio') return cardio(hist, gap);
  const out = strength(hist, gap, name, plan, unit);
  return { ...out, fill: { ...out.fill, weight: toKg(out.fill.weight, unit) } };
}

/* ---------- strength ---------- */

function strengthStats(s) {
  const sets = s.sets.filter((x) => x.reps > 0);
  const top = max(sets.map((x) => x.weight || 0));
  const reps = sets.filter((x) => (x.weight || 0) === top).map((x) => x.reps);
  return {
    date: s.date,
    top,
    reps,
    total: sum(reps),
    e1rm: max(sets.map((x) => e1rm(x.weight || 0, x.reps))),
    bestReps: max(sets.map((x) => x.reps)),
  };
}

function strength(hist, gap, name, plan, unit) {
  const st = hist.map(strengthStats);
  const last = st[st.length - 1];
  const prev = st.length > 1 ? st[st.length - 2] : null;
  const planReps = (plan || []).filter((p) => !p.warmup && p.reps > 0).map((p) => p.reps);
  const planT = planReps.length ? Math.max(...planReps) : null;
  const target = (s) => planT ?? s.reps[0];
  const hit = (s) => s.reps.length > 0 && s.reps.every((r) => r >= target(s));
  const T = target(last);
  const bw = last.top === 0;
  const step = bw ? 0 : weightStep(name, last.top, st.map((s) => s.top), unit);
  const plates = unit === 'lb' ? 5 : 2.5; // reduced weights round to this at most
  const inc = Math.min(step, plates);
  const n = last.reps.length;
  const repsList = (s) => s.reps.join(',');

  // 1. Long break: come back lighter.
  if (gap >= GAP_EASE) {
    const f = gap >= GAP_LONG ? 0.8 : 0.9;
    const wk = Math.round(gap / 7);
    if (bw) {
      const r = Math.max(1, Math.round(T * f));
      return { type: 'ease', text: `Ease back in: ${r} reps a set · ${wk} wk off`, fill: { weight: null, reps: r } };
    }
    const w = Math.max(inc, roundTo(last.top * f, inc));
    return { type: 'ease', text: `Ease back in: ${fmt(w)} × ${T} · ${wk} wk off`, fill: { weight: w, reps: T } };
  }

  // 2. Same weight, target hit twice in a row: go up.
  if (prev && prev.top === last.top && hit(last) && hit(prev) && (planT != null || target(prev) <= T)) {
    if (bw) {
      return { type: 'up', text: `Try ${T + 1} reps a set · hit ${n}×${T} twice`, fill: { weight: null, reps: T + 1 } };
    }
    // A weight first logged in the other unit (e.g. 154.32 lb) is rounded to something loadable.
    const w = roundTo(last.top + step, Number.isInteger(last.top * 4) ? 0.01 : plates / 2);
    return { type: 'up', text: `Try ${fmt(w)} × ${T} · hit ${n}×${T} @ ${fmt(last.top)} twice`, fill: { weight: w, reps: T } };
  }

  // 3. Plateau: the last few sessions never beat the best before them. A clear drop in weight (a reset, a break)
  // starts over: no further reset is suggested until that weight is back, or following the advice would
  // spiral down (100, 90, 80...).
  let reset = 0; // index of the first session since the last clear drop
  for (let i = st.length - 1; i > 0 && !bw; i--) {
    if (st[i].top <= st[i - 1].top * RESET_DROP) { reset = i; break; }
  }
  const since = st.slice(reset);
  const builtBack = !reset || max(since.map((s) => s.top)) >= st[reset - 1].top;
  if (builtBack && since.length >= PLATEAU_MIN) {
    const recent = since.slice(-PLATEAU_RECENT);
    const before = since.slice(-PLATEAU_RECENT - PLATEAU_LOOKBACK, -PLATEAU_RECENT);
    const metric = (s) => (bw ? s.bestReps : s.e1rm);
    const bestBefore = max(before.map(metric));
    if (max(recent.map(metric)) <= bestBefore + 1e-9) {
      if (bw) {
        return {
          type: 'plateau',
          text: `Plateau: stuck at ${bestBefore} reps · try slow 3-second lowering, or add a little weight`,
          fill: { weight: null, reps: T },
        };
      }
      const w = Math.max(inc, roundTo(last.top * 0.9, inc));
      return {
        type: 'plateau',
        text: `Plateau: no e1RM gain in ${PLATEAU_RECENT} sessions · reset to ${fmt(w)} × ${T} and build back up`,
        fill: { weight: w, reps: T },
      };
    }
  }

  const fill = { weight: bw ? null : last.top, reps: T };
  const w = bw ? 'BW' : fmt(last.top);
  // 4. Reps fell at the same weight (or the weight dropped): hold. A clear drop with every rep hit goes to 5.
  const cleanReset = reset > 0 && reset === st.length - 1 && hit(last);
  if (prev && !cleanReset && (last.top < prev.top || (last.top === prev.top && last.total < prev.total))) {
    const why = last.top < prev.top ? `down from ${fmt(prev.top)} last time` : `reps dipped ${repsList(prev)} → ${repsList(last)}`;
    return { type: 'hold', text: `Hold ${w} × ${T} · ${why}`, fill };
  }
  // 5. Hit it once: one more clean session, then up.
  if (hit(last)) {
    const then = bw ? 'then +1 rep' : `then +${fmt(step)}`;
    return { type: 'repeat', text: `Repeat ${w} × ${T} · once more, ${then}`, fill };
  }
  // 6. Missed some reps: same weight, chase the target.
  return { type: 'hold', text: `Hold ${w}, chase ${T}s · last ${repsList(last)}`, fill };
}

/* ---------- cardio ---------- */

function cardioStats(s) {
  const distance = sum(s.sets.map((x) => x.distance || 0));
  const minutes = sum(s.sets.map((x) => x.minutes || 0));
  return { date: s.date, distance, minutes, pace: distance > 0 && minutes > 0 ? minutes / distance : null };
}

const fmtPace = (p) => {
  const total = Math.round(p * 60);
  return `${Math.floor(total / 60)}:${String(total % 60).padStart(2, '0')}`;
};
const round05 = (km) => Math.round(km * 2) / 2;

function cardio(hist, gap) {
  const st = hist.map(cardioStats);
  const last = st[st.length - 1];
  const prev = st.length > 1 ? st[st.length - 2] : null;
  const hasDist = last.distance > 0;
  const atPace = (km, pace) => (pace ? Math.round(km * pace) : null);
  const what = hasDist ? `${fmt(last.distance)} km` : `${fmt(last.minutes)} min`;

  if (gap >= GAP_EASE) {
    const wk = Math.round(gap / 7);
    if (hasDist) {
      const km = Math.max(0.5, round05(last.distance * 0.8));
      return { type: 'ease', text: `Ease back in: ${fmt(km)} km, easy · ${wk} wk off`, fill: { minutes: atPace(km, last.pace), distance: km } };
    }
    const m = Math.max(1, Math.round(last.minutes * 0.8));
    return { type: 'ease', text: `Ease back in: ${m} min, easy · ${wk} wk off`, fill: { minutes: m, distance: null } };
  }

  if (st.length >= PLATEAU_MIN) {
    const recent = st.slice(-PLATEAU_RECENT);
    const before = st.slice(-PLATEAU_RECENT - PLATEAU_LOOKBACK, -PLATEAU_RECENT);
    const key = (s) => (hasDist ? s.distance : s.minutes);
    const longer = max(recent.map(key)) > max(before.map(key)) + 1e-9;
    const paces = (list) => list.map((s) => s.pace).filter((p) => p != null);
    const bestBefore = paces(before).length ? Math.min(...paces(before)) : null;
    const faster = bestBefore != null && paces(recent).some((p) => p < bestBefore - 1e-9);
    if (!longer && !faster) {
      if (hasDist) {
        const km = round05(max(st.map((s) => s.distance)) * 1.1) || 0.5;
        return {
          type: 'plateau',
          text: `Plateau: no longer or faster in ${PLATEAU_RECENT} sessions · try ${fmt(km)} km nice and easy`,
          fill: { minutes: last.pace ? Math.round(km * last.pace * 1.05) : null, distance: km },
        };
      }
      const m = Math.max(last.minutes + 1, Math.round(max(st.map((s) => s.minutes)) * 1.1));
      return { type: 'plateau', text: `Plateau: same time for ${PLATEAU_RECENT} sessions · try ${m} min, easy`, fill: { minutes: m, distance: null } };
    }
  }

  if (prev && last.pace && prev.pace && hasDist && prev.distance > 0
      && Math.abs(last.distance - prev.distance) / prev.distance <= 0.25 && last.pace > prev.pace * 1.05) {
    return {
      type: 'hold',
      text: `Hold ${what} · pace slipped ${fmtPace(prev.pace)} → ${fmtPace(last.pace)}/km`,
      fill: { minutes: atPace(last.distance, prev.pace), distance: last.distance },
    };
  }

  const key = (s) => (hasDist ? s.distance : s.minutes);
  if (!prev || key(last) > key(prev) * 1.1) {
    return {
      type: 'repeat',
      text: `Repeat ${what}${last.pace ? ` (${fmtPace(last.pace)}/km)` : ''} · settle in before adding more`,
      fill: { minutes: last.minutes || null, distance: hasDist ? last.distance : null },
    };
  }

  if (hasDist) {
    const km = Math.max(last.distance + 0.5, round05(last.distance * 1.1));
    return {
      type: 'up',
      text: `Try ${fmt(km)} km${last.pace ? ` at ~${fmtPace(last.pace)}/km` : ''} · +10% on ${what}`,
      fill: { minutes: atPace(km, last.pace), distance: km },
    };
  }
  const m = Math.max(last.minutes + 1, Math.round(last.minutes * 1.1));
  return { type: 'up', text: `Try ${m} min · +10% on ${what}`, fill: { minutes: m, distance: null } };
}

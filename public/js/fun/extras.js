// Extras: seven animal visitors and a yearly hunt, kept secret from Mel on purpose (he asked not to be told where or
// when they appear). Do NOT mention them in CLAUDE.md, README, badge text or any visible list.
// Everything about them lives in this file: art, triggers, animation, CSS (injected below) and the
// trace they leave on the trophy screen.
//
// Visitors (visual only, no sound) and when they show up:
//   b  Beaver  - waddles along the bottom edge carrying a log, drops it, slaps its tail twice, leaves.
//                Tap it: tail slap, wood chips, scurries off.
//                First visit: right after a food log, once food has been logged on 10+ different days.
//                Later: after a food log, 1 in 30, at most once every 5 days.
//   r  Raccoon - peeks up from behind the tab bar (the bin lid), looks left and right, blinks, swipes a
//                snack emoji (from today's food on screen) and ducks back down. Tap it: drops the snack.
//                First visit: on the food screen late at night (22:00-04:00), once the app has been
//                used at night on 3+ different dates. Later: late-night food screen, 1 in 5, at most
//                once every 3 days.
//   h  Horse   - gallops across the screen with a dust trail.
//                First visit: after finishing a workout, once 6+ workouts are logged.
//                Later: after finishing a workout that hit the weekly goal, or 1 in 8 other finishes,
//                at most once every 4 days.
//   c  Cat     - asleep on top of a card on the gym screen, tail swinging. Wakes up, stretches and strolls off by
//                itself, or when tapped. First visit: once 4+ workouts are logged. Later: 1 in 10, every 4 days at most.
//   s  Sloth   - lets itself down from the top of the food screen while a fast timer runs, very slowly, waves, goes
//                back up. Tap it: it smiles, and is no faster. First visit: once food has been
//                logged on 10+ different days. Later: 1 in 8, every 3 days at most.
//   d  Donkey  - plods in along the bottom of the food screen in the morning (5:00-12:00), stops and will not budge.
//                Tapping it twice changes nothing; the third tap brings a carrot, and off it goes. Left alone it turns
//                round and walks home. First visit: once food has been logged on 5+ different days. Later: 1 in 10,
//                every 4 days at most.
//   g  Dragon  - flies in after a gym PR, breathes fire and leaves. Tap it: a somersault.
//                First visit: the first PR the pacing rules allow. Later: 1 in 8 PRs, every 4 days at most.
//   Egg hunt   - Good Friday to Easter Monday: one painted egg a day peeks out from behind the tab bar until tapped.
// Pacing rules: no first visit until 2+ days after the gamification first ran (fun_state "since"), no
// two first visits within 2 days of each other, and at most one visitor per app session.
// State: server marks (POST /api/fun/mark) "v_b", "v_r", "v_h", "v_c", "v_s", "v_d", "v_g" hold the dates each was seen; "nite"
// holds the dates the app was used late at night. Reduced motion: they fade in and out without moving.
// Trace: once seen, a faint "· · ·" at the very bottom of the trophy screen opens a guestbook with the
// ones that have visited (unseen ones are never listed).
// Testing from the browser console:  __fun.preview('beaver' | 'raccoon' | 'horse' | 'cat' | 'sloth' | 'donkey' | 'dragon' | 'egg')
//   (does not mark)
// To test a real first visit on a scratch database, set fun_state "since" a few days back.
import { todayStr, parseDate, esc } from '../core.js';
import { calm, burst, cheer } from './celebrate.js';
import { mark } from './whimsy.js';
import { foodEmoji } from './lines.js';

const KEY = { b: 'v_b', r: 'v_r', h: 'v_h', c: 'v_c', s: 'v_s', d: 'v_d', g: 'v_g' };
let st = null; // { marks, since, quick }
let busy = false; // one visitor per session

const dayDiff = (a, b) => Math.round((Date.parse(`${b}T00:00:00Z`) - Date.parse(`${a}T00:00:00Z`)) / 864e5);
const seenDates = (k) => st?.marks?.[KEY[k]] || [];
const firstSeen = (k) => seenDates(k)[0] || null;
const lastSeen = (k) => seenDates(k).slice(-1)[0] || null;
const merge = (s) => { if (s) st = { ...(st || {}), ...s, marks: { ...(st?.marks || {}), ...(s.marks || {}) } }; };

function canDebut(k) {
  const today = todayStr();
  if (!st?.since || dayDiff(st.since, today) < 2) return false;
  return Object.keys(KEY).every((o) => o === k || !firstSeen(o) || dayDiff(firstSeen(o), today) >= 2);
}
function due(k, gapDays, odds) {
  const l = lastSeen(k);
  return Boolean(l) && dayDiff(l, todayStr()) >= gapDays && Math.random() < 1 / odds;
}
async function record(k) {
  try { merge(await mark(KEY[k])); } catch { /* offline: they can come back another day */ }
}
function visit(k, show, delay) {
  if (busy) return;
  busy = true;
  record(k);
  setTimeout(show, delay);
}

/* ---------- hooks called by fun/index.js ---------- */

export function onBoot(state) { merge(state); }

export function onFood(res) {
  merge(res);
  const days = res?.quick?.food_days || 0;
  if (firstSeen('b') ? due('b', 5, 30) : days >= 10 && canDebut('b')) visit('b', beaver, 1400);
}

export async function onScreen(name, root, state) {
  merge(state);
  hunt();
  const uses = st?.quick || {};
  const h = new Date().getHours();
  if (name === 'gym' && (firstSeen('c') ? due('c', 4, 10) : (uses.workouts || 0) >= 4 && canDebut('c'))) {
    const spot = perch(root);
    if (spot) visit('c', () => cat(root, spot), 700);
  }
  if (name === 'food' && h >= 5 && h < 12 && (firstSeen('d') ? due('d', 4, 10) : (uses.food_days || 0) >= 5 && canDebut('d'))) {
    visit('d', donkey, 1600);
  }
  if (name === 'food' && (firstSeen('s') ? due('s', 3, 8) : (uses.food_days || 0) >= 10 && canDebut('s'))) {
    await sleep(1500); // the fast card loads by itself
    if (root?.isConnected && root.querySelector('.fast-card [data-fast="end"]')) visit('s', sloth, 900);
  }
  if (!(h >= 22 || h < 4)) return;
  try {
    if (localStorage.getItem('fx.n') !== todayStr()) {
      localStorage.setItem('fx.n', todayStr());
      merge(await mark('nite'));
    }
  } catch { /* storage or network: skip tonight */ }
  if (name !== 'food' || !root?.isConnected) return;
  const nights = st?.marks?.nite?.length || 0;
  if (firstSeen('r') ? due('r', 3, 5) : nights >= 3 && canDebut('r')) visit('r', () => raccoon(root), 2600);
}

export function onFinish(res) {
  merge(res);
  const n = res?.quick?.workouts || 0;
  const goal = (res?.moments || []).some((m) => m.kind === 'goal');
  const again = Boolean(lastSeen('h')) && dayDiff(lastSeen('h'), todayStr()) >= 4 && (goal || Math.random() < 1 / 8);
  if (firstSeen('h') ? again : n >= 6 && canDebut('h')) visit('h', horse, 2600);
}

export function onPr(res) {
  merge(res);
  if (firstSeen('g') ? due('g', 4, 8) : canDebut('g')) visit('g', dragon, 1200);
}

/** Console-only preview for testing. Does not record a visit. */
export function preview(name) {
  const fn = { beaver, raccoon: () => raccoon(document.querySelector('.food-screen')), horse, sloth, donkey, dragon,
    cat: () => { const v = document.querySelector('#view'); const p = perch(v); if (p) cat(v, p); }, egg: () => hideEgg(false) }[name];
  if (!fn) return 'Try beaver, raccoon, horse, cat, sloth, donkey, dragon or egg.';
  fn();
  return `Here comes the ${name}.`;
}

/* ---------- art ---------- */

const LOG = '<g class="fx-log"><rect x="4" y="35" width="30" height="7" rx="3.5" fill="#b9824b"/><ellipse cx="5.5" cy="38.5" rx="2.6" ry="3.5" fill="#e6bd86" stroke="#94612f" stroke-width=".7"/><path d="M12 37h14M14 40h10" stroke="#94612f" stroke-width=".6"/></g>';
const ART_B = `<svg viewBox="0 0 96 56" aria-hidden="true">
  <g class="fx-tail"><ellipse cx="82" cy="42" rx="13" ry="5.5" fill="#4a2f1c"/><path d="M73 40h18M74 43h16M78 37.5l-1 9M84 37l-1 10" stroke="#6b4428" stroke-width=".8" opacity=".7"/></g>
  <ellipse cx="62" cy="51" rx="7" ry="3" fill="#3d2616"/>
  <ellipse cx="50" cy="35" rx="22" ry="15" fill="#8b5a33"/>
  <ellipse cx="45" cy="40" rx="13" ry="8.5" fill="#a9764c"/>
  <ellipse cx="36" cy="51" rx="6" ry="3" fill="#3d2616"/>
  <circle cx="27" cy="26" r="12.5" fill="#8b5a33"/>
  <circle cx="33" cy="15.5" r="3.6" fill="#6e4426"/>
  <ellipse cx="17" cy="29" rx="7" ry="5.6" fill="#a9764c"/>
  <ellipse cx="12.4" cy="26" rx="2.8" ry="2.2" fill="#24150b"/>
  <circle cx="24" cy="22" r="2" fill="#120a05"/><circle cx="24.7" cy="21.3" r=".7" fill="#fff"/>
  <path d="M16 31q2 1.4 4 0" stroke="#5a3a22" stroke-width=".9" fill="none"/>
  <rect x="15.2" y="31.4" width="2" height="3.6" rx=".6" fill="#fff8e7"/><rect x="17.4" y="31.4" width="2" height="3.6" rx=".6" fill="#fff8e7"/>
  ${LOG}
  <ellipse cx="24" cy="40" rx="4" ry="3" fill="#6e4426"/>
</svg>`;
const ART_R = `<svg viewBox="0 0 60 52" aria-hidden="true">
  <path d="M9 20L12 3l12 9z" fill="#6b7280"/><path d="M12 15l1.5-8 6.5 5z" fill="#1f2937"/>
  <path d="M51 20L48 3 36 12z" fill="#6b7280"/><path d="M48 15l-1.5-8-6.5 5z" fill="#1f2937"/>
  <ellipse cx="30" cy="27" rx="23" ry="18" fill="#9ca3af"/>
  <path d="M8 30Q30 12 52 30q-6 15-22 16-16-1-22-16z" fill="#eef0f3"/>
  <path d="M6 25q11-8 21 0l3 3 3-3q10-8 21 0-3 10-13 8-6-1-11 2-5-3-11-2-10 2-13-8z" fill="#1f2937"/>
  <g class="fx-eye"><circle cx="19" cy="26.5" r="3.3" fill="#fff"/><circle class="fx-pupil" cx="19" cy="26.5" r="1.8" fill="#0b0b0b"/></g>
  <g class="fx-eye"><circle cx="41" cy="26.5" r="3.3" fill="#fff"/><circle class="fx-pupil" cx="41" cy="26.5" r="1.8" fill="#0b0b0b"/></g>
  <ellipse cx="30" cy="37" rx="3.6" ry="2.6" fill="#111827"/>
  <path d="M27 41q3 2.5 6 0" stroke="#4b5563" stroke-width="1.2" fill="none"/>
  <g fill="#4b5563"><ellipse cx="12" cy="48" rx="7.5" ry="4.5"/><ellipse cx="48" cy="48" rx="7.5" ry="4.5"/></g>
  <path d="M9 46v4M12 45.6v4.6M15 46v4M45 46v4M48 45.6v4.6M51 46v4" stroke="#9ca3af" stroke-width=".8"/>
</svg>`;
const ART_H = `<svg viewBox="0 -2 100 66" aria-hidden="true">
  <g class="fx-body">
    <path class="fx-tl" d="M20 25Q6 20 3 36q5-5 9-3-2 7-6 11 10-4 14-13z" fill="#3b2314"/>
    <g class="fx-leg fx-l2"><rect x="24" y="33" width="6" height="22" rx="3" fill="#6a3f22"/><rect x="23.5" y="52" width="7" height="4" rx="1.5" fill="#1f130a"/></g>
    <g class="fx-leg fx-l1"><rect x="62" y="33" width="6" height="22" rx="3" fill="#6a3f22"/><rect x="61.5" y="52" width="7" height="4" rx="1.5" fill="#1f130a"/></g>
    <ellipse cx="46" cy="31" rx="29" ry="12.5" fill="#8b5530"/>
    <g class="fx-leg fx-l1"><rect x="30" y="34" width="6" height="22" rx="3" fill="#8b5530"/><rect x="29.5" y="53" width="7" height="4" rx="1.5" fill="#24160c"/></g>
    <g class="fx-leg fx-l2"><rect x="68" y="34" width="6" height="22" rx="3" fill="#8b5530"/><rect x="67.5" y="53" width="7" height="4" rx="1.5" fill="#24160c"/></g>
    <path d="M62 30l12-21 11 4-9 21z" fill="#8b5530"/>
    <path d="M74 7q9-5 22 7 2.5 5.5-4 6.5L79 17z" fill="#8b5530"/>
    <path class="fx-mane" d="M73 7q-7 10-13 18l6 2q6-9 12-17z" fill="#3b2314"/>
    <path d="M77 6l2-7 3.5 7z" fill="#6a3f22"/>
    <circle cx="85.5" cy="10.5" r="1.5" fill="#111"/><circle cx="86" cy="10" r=".5" fill="#fff"/>
    <path d="M88 7.5q5 3.5 7.5 8" stroke="#f3e9dc" stroke-width="1.8" fill="none" stroke-linecap="round"/>
    <circle cx="94" cy="17" r=".9" fill="#3b2314"/>
  </g>
</svg>`;

const ART_C = `<svg viewBox="0 0 84 50" aria-hidden="true">
  <path class="fx-ctail" d="M66 34c9 0 11 5 9 13" fill="none" stroke="#d97706" stroke-width="5" stroke-linecap="round"/>
  <g class="fx-cbody">
    <path d="M22 36C22 18 38 13 52 14c14 1 21 11 20 22z" fill="#f59e0b"/>
    <path d="M44 14.5l2 7M52 14l1 8M60 16.5l-1 7" stroke="#c2620a" stroke-width="2.6" stroke-linecap="round"/>
    <ellipse cx="34" cy="35" rx="9" ry="3" fill="#fde9c8"/>
  </g>
  <g class="fx-chead">
    <path d="M9 21l1-11 9 6zM35 21l-1-11-9 6z" fill="#f59e0b"/><path d="M11.5 17l.5-4 4 3zM32.5 17l-.5-4-4 3z" fill="#f9a8d4"/>
    <ellipse cx="22" cy="26" rx="14" ry="11" fill="#f59e0b"/>
    <path d="M22 15.5v4M17.5 16.5l.8 3M26.5 16.5l-.8 3" stroke="#c2620a" stroke-width="1.8" stroke-linecap="round"/>
    <ellipse cx="22" cy="31" rx="6.5" ry="4.5" fill="#fde9c8"/>
    <path d="M20.6 28.5h2.8L22 30z" fill="#ec4899"/><path d="M22 30q-1 2-3 1.5M22 30q1 2 3 1.5" stroke="#7c3f06" stroke-width=".8" fill="none"/>
    <g class="fx-shut"><path d="M13.5 25.5q2.5 2 5 0M25.5 25.5q2.5 2 5 0" stroke="#5b2c04" stroke-width="1.3" fill="none" stroke-linecap="round"/></g>
    <g class="fx-open"><circle cx="16" cy="25" r="2.3" fill="#bef264"/><circle cx="28" cy="25" r="2.3" fill="#bef264"/><ellipse cx="16" cy="25" rx=".8" ry="1.9" fill="#111"/><ellipse cx="28" cy="25" rx=".8" ry="1.9" fill="#111"/></g>
    <path d="M6 28l6 .5M6 32l6-1M38 28l-6 .5M38 32l-6-1" stroke="#fde9c8" stroke-width=".6" opacity=".8"/>
  </g>
</svg>`;
const ART_S = `<svg viewBox="0 0 70 220" aria-hidden="true">
  <path d="M46 0Q43 70 46 170" stroke="#4d7c0f" stroke-width="4" fill="none" stroke-linecap="round"/>
  <path d="M45 40q-12-6-15 3 10 5 15-3zM45 78q12-6 15 3-10 5-15-3zM44.5 112q-12-6-15 3 10 5 15-3z" fill="#84cc16"/>
  <path d="M45 148Q36 150 33 164" stroke="#8a6d52" stroke-width="8" fill="none" stroke-linecap="round"/>
  <path d="M46 212Q52 208 46 200" stroke="#8a6d52" stroke-width="8" fill="none" stroke-linecap="round"/>
  <ellipse cx="33" cy="192" rx="17" ry="21" fill="#a08163"/>
  <ellipse cx="30" cy="196" rx="10" ry="13" fill="#c3a585"/>
  <g class="fx-wave"><path d="M20 182Q8 180 6 168" stroke="#8a6d52" stroke-width="8" fill="none" stroke-linecap="round"/><path d="M3 166l-1-4M6 165v-4M9 166l1-4" stroke="#f3e9dc" stroke-width="1.5" stroke-linecap="round"/></g>
  <path d="M43 146l-1-4M46 145.5v-4M49 146l1-4" stroke="#f3e9dc" stroke-width="1.5" stroke-linecap="round"/>
  <circle cx="30" cy="166" r="14.5" fill="#a08163"/>
  <ellipse cx="30" cy="168" rx="11.5" ry="9.5" fill="#ecdcc4"/>
  <path d="M19 166q4-5 8 1-3 4.5-8 2zM41 166q-4-5-8 1 3 4.5 8 2z" fill="#6b4f38"/>
  <g class="fx-eye"><circle cx="24" cy="167" r="1.7" fill="#111"/><circle cx="24.6" cy="166.4" r=".6" fill="#fff"/></g>
  <g class="fx-eye"><circle cx="36" cy="167" r="1.7" fill="#111"/><circle cx="36.6" cy="166.4" r=".6" fill="#fff"/></g>
  <ellipse cx="30" cy="170.5" rx="2.4" ry="1.7" fill="#3f2d1f"/>
  <path class="fx-smile" d="M25.5 173.5q4.5 3 9 0" stroke="#3f2d1f" stroke-width="1.2" fill="none" stroke-linecap="round"/>
</svg>`;
const ART_D = `<svg viewBox="0 0 102 76" aria-hidden="true">
  <g class="fx-body">
    <g class="fx-dtail"><path d="M18 34Q9 40 11 52" stroke="#7b8494" stroke-width="3" fill="none" stroke-linecap="round"/><ellipse cx="11" cy="55" rx="3.2" ry="5.5" fill="#374151"/></g>
    <g class="fx-leg fx-l2"><rect x="26" y="44" width="7" height="25" rx="3" fill="#6b7280"/><rect x="25.5" y="67" width="8" height="5" rx="1.5" fill="#1f2937"/></g>
    <g class="fx-leg fx-l1"><rect x="60" y="44" width="7" height="25" rx="3" fill="#6b7280"/><rect x="59.5" y="67" width="8" height="5" rx="1.5" fill="#1f2937"/></g>
    <ellipse cx="44" cy="40" rx="28" ry="14.5" fill="#949dac"/><ellipse cx="46" cy="47" rx="19" ry="6.5" fill="#d5d9e0"/>
    <g class="fx-leg fx-l1"><rect x="19" y="44" width="7" height="25" rx="3" fill="#949dac"/><rect x="18.5" y="67" width="8" height="5" rx="1.5" fill="#1f2937"/></g>
    <g class="fx-leg fx-l2"><rect x="53" y="44" width="7" height="25" rx="3" fill="#949dac"/><rect x="52.5" y="67" width="8" height="5" rx="1.5" fill="#1f2937"/></g>
    <path d="M32 26.5Q43 23.5 54 26.5L56 43Q44 46 31 43z" fill="#ef4444"/><path d="M31.5 38Q44 41 55.5 38" stroke="#fde047" stroke-width="2.5" fill="none"/><path d="M32 30Q43 27 54.5 30" stroke="#fde047" stroke-width="1.5" fill="none"/>
    <path d="M57 32L69 15 84 27 72 49z" fill="#949dac"/>
    <g class="fx-dhead">
      <g class="fx-ear"><ellipse cx="78" cy="7" rx="3.6" ry="10.5" fill="#7b8494" transform="rotate(14 78 7)"/></g>
      <ellipse cx="82" cy="25" rx="14" ry="9.5" fill="#949dac" transform="rotate(28 82 25)"/>
      <ellipse cx="91" cy="31" rx="8" ry="6.5" fill="#eceff3"/>
      <g class="fx-ear"><ellipse cx="70" cy="7" rx="4" ry="11.5" fill="#949dac" transform="rotate(-12 70 7)"/><ellipse cx="70" cy="8" rx="1.9" ry="8" fill="#f9a8d4" transform="rotate(-12 70 8)"/></g>
      <path d="M73 13q3 3 2 7M70 15Q62 21 58 31" stroke="#374151" stroke-width="4" fill="none" stroke-linecap="round"/>
      <circle cx="82" cy="21.5" r="2.8" fill="#fff"/><circle cx="83" cy="22" r="1.6" fill="#111"/><path d="M78.8 20.2q3-2.4 6.4 0" stroke="#7b8494" stroke-width="2.2" fill="none"/>
      <ellipse cx="94" cy="29" rx="1.1" ry="1.4" fill="#4b5563"/><path d="M89 35h7" stroke="#4b5563" stroke-width="1.2" stroke-linecap="round"/>
    </g>
  </g>
</svg>`;
const ART_G = `<svg viewBox="0 0 110 84" aria-hidden="true">
  <g class="fx-hover">
    <g class="fx-wing"><path d="M54 40Q50 12 32 4Q37 15 34 23Q42 24 43 33z" fill="#5b21b6"/></g>
    <path d="M36 54Q18 64 11 50Q8 42 14 35" stroke="#8b5cf6" stroke-width="7" fill="none" stroke-linecap="round"/><path d="M14 38L6 33 15 24 21 34z" fill="#f97316"/>
    <ellipse cx="42" cy="66" rx="7" ry="4.5" fill="#7c3aed"/><ellipse cx="60" cy="67" rx="7" ry="4.5" fill="#7c3aed"/>
    <path d="M34 40l1-8 6 5zM43 35l3-8 5 7z" fill="#f97316"/>
    <ellipse class="fx-tapme" cx="51" cy="51" rx="23" ry="16.5" fill="#8b5cf6"/>
    <path d="M60 41L73 19 90 29 73 57z" fill="#8b5cf6"/><path d="M61 34l-2-8 8 2zM67 25l-1-8 7 3z" fill="#f97316"/>
    <ellipse cx="57" cy="56" rx="14" ry="9.5" fill="#fde68a"/><path d="M46 53q11 4 23-1M47 58q10 4 20-1" stroke="#eab308" stroke-width="1" fill="none"/>
    <path d="M77 15L71 5l10 5zM86 13l-1-10 7 9z" fill="#fde68a"/>
    <ellipse class="fx-tapme" cx="84" cy="23" rx="13" ry="10.5" fill="#8b5cf6"/><ellipse cx="96" cy="28" rx="8.5" ry="6.5" fill="#a78bfa"/>
    <circle cx="87" cy="19.5" r="3.7" fill="#fff"/><circle cx="88.2" cy="19.8" r="2" fill="#111"/><circle cx="89" cy="19" r=".7" fill="#fff"/>
    <circle cx="100" cy="25.5" r="1.1" fill="#4c1d95"/><path d="M92 31.5q5 2.5 10-1" stroke="#4c1d95" stroke-width="1.2" fill="none" stroke-linecap="round"/><path d="M95 32.6l1 2.6 1.2-2.6z" fill="#fff"/>
    <circle cx="82" cy="27" r="2.2" fill="#f472b6" opacity=".7"/>
    <g class="fx-wing"><path d="M50 44Q42 10 14 5Q23 16 19 26Q28 24 30 35Q39 32 50 44z" fill="#6d28d9"/><path d="M48 41Q38 20 19 9M44 37Q35 27 23 23" stroke="#a78bfa" stroke-width="1.2" fill="none"/></g>
    <g class="fx-fire" opacity="0"><path d="M104 31Q122 14 158 22Q146 28 162 33Q146 36 154 44Q124 48 104 34z" fill="#f97316"/><path d="M106 32Q122 22 144 27Q136 31 146 35Q126 41 106 33z" fill="#fde047"/></g>
  </g>
</svg>`;
const EGG_COLORS = [['#60a5fa', '#fbbf24'], ['#f472b6', '#a7f3d0'], ['#34d399', '#fde68a'], ['#c084fc', '#fb923c']];
const eggArt = ([a, b]) => `<svg viewBox="0 0 40 50" aria-hidden="true"><clipPath id="fx-egg"><path d="M20 2c10 0 17 16 17 28a17 17 0 0 1-34 0C3 18 10 2 20 2z"/></clipPath>
  <g clip-path="url(#fx-egg)"><path fill="${a}" d="M0 0h40v50H0z"/><path d="M0 19l5-5 5 5 5-5 5 5 5-5 5 5 5-5 5 5" stroke="${b}" stroke-width="3.5" fill="none"/>
  <g fill="${b}"><circle cx="8" cy="28" r="2.5"/><circle cx="20" cy="28" r="2.5"/><circle cx="32" cy="28" r="2.5"/></g><path d="M0 37h40" stroke="#fff" stroke-width="3" opacity=".75"/><ellipse cx="13" cy="12" rx="3" ry="5" fill="#fff" opacity=".35" transform="rotate(20 13 12)"/></g></svg>`;

/* ---------- shared bits ---------- */

const CSS = `
.fx-actor{position:fixed;z-index:9;pointer-events:none;will-change:transform}
.fx-actor svg{display:block;width:100%;height:auto;overflow:visible}
.fx-hit{pointer-events:auto;cursor:pointer;-webkit-tap-highlight-color:transparent}
.fx-waddle>svg{animation:fx-wd .3s ease-in-out infinite alternate;transform-origin:50% 92%}
@keyframes fx-wd{from{transform:rotate(-4deg)}to{transform:rotate(4deg) translateY(-1.5px)}}
.fx-tail,.fx-leg,.fx-tl,.fx-mane,.fx-pupil,.fx-eye{transform-box:fill-box}
.fx-tail{transform-origin:0% 50%}
.fx-slap .fx-tail{animation:fx-slap .22s ease-in-out 4 alternate}
@keyframes fx-slap{to{transform:rotate(-40deg)}}
.fx-ring{position:fixed;z-index:9;width:28px;height:9px;margin:-4px 0 0 -14px;border:2px solid #93c5fd;border-radius:50%;pointer-events:none;animation:fx-ring .7s ease-out forwards}
@keyframes fx-ring{from{transform:scale(.3);opacity:1}to{transform:scale(2);opacity:0}}
.fx-drop{position:fixed;z-index:9;pointer-events:none}
.fx-box{position:fixed;z-index:9;overflow:hidden;pointer-events:none}
.fx-box>svg{display:block;width:100%;height:auto;transform:translateY(105%)}
.fx-pupil{transform-origin:center;transition:transform .22s ease-out}
.fx-eye{transform-origin:center;transition:transform .09s}
.fx-snack{position:fixed;z-index:9;font-size:20px;line-height:1;pointer-events:none;transform:scale(0)}
.fx-gallop .fx-body{animation:fx-bob .19s ease-in-out infinite alternate;transform-origin:50% 60%}
@keyframes fx-bob{from{transform:translateY(0) rotate(-2.5deg)}to{transform:translateY(-5px) rotate(2deg)}}
.fx-leg{transform-origin:50% 0}
.fx-gallop .fx-l1{animation:fx-swing .19s ease-in-out infinite alternate}
.fx-gallop .fx-l2{animation:fx-swing .19s ease-in-out infinite alternate-reverse}
@keyframes fx-swing{from{transform:rotate(30deg)}to{transform:rotate(-30deg)}}
.fx-tl{transform-origin:100% 20%}.fx-mane{transform-origin:80% 10%}
.fx-gallop .fx-tl,.fx-gallop .fx-mane{animation:fx-flow .19s ease-in-out infinite alternate}
@keyframes fx-flow{to{transform:rotate(-8deg)}}
.fx-dust{position:fixed;z-index:44;width:9px;height:9px;border-radius:50%;background:#a8a29e;pointer-events:none;animation:fx-dust .75s ease-out forwards}
@keyframes fx-dust{from{transform:scale(.4);opacity:.55}to{transform:translate(-10px,-6px) scale(2.3);opacity:0}}
.fx-nap{position:absolute;z-index:5}
.fx-cbody,.fx-ctail,.fx-chead,.fx-wave{transform-box:fill-box}
.fx-cbody{transform-origin:50% 100%;animation:fx-breathe 2.6s ease-in-out infinite alternate}
@keyframes fx-breathe{to{transform:scaleY(1.05)}}
.fx-ctail{transform-origin:20% 0;animation:fx-sway 1.8s ease-in-out infinite alternate}
@keyframes fx-sway{from{transform:rotate(-8deg)}to{transform:rotate(16deg)}}
.fx-open,.fx-awake .fx-shut{display:none}.fx-awake .fx-open{display:inline}
.fx-stretch .fx-cbody{animation:none;transform:scale(1.12,.86);transition:transform .5s}
.fx-z{position:absolute;left:4px;top:-4px;color:var(--muted);font-weight:700;font-size:12px;animation:fx-z 2.4s ease-out infinite}
.fx-z+.fx-z{animation-delay:1.2s}
@keyframes fx-z{from{transform:translate(0,4px) scale(.6);opacity:0}30%{opacity:.9}to{transform:translate(-10px,-16px) scale(1.2);opacity:0}}
.fx-wave{transform-origin:100% 100%}
.fx-hello .fx-wave{animation:fx-hello 1.1s ease-in-out 4 alternate}
@keyframes fx-hello{from{transform:rotate(-6deg)}to{transform:rotate(22deg)}}
.fx-smile{transition:d .8s}.fx-happy .fx-smile{d:path("M23.5 173q6.5 6 13 0")}
.fx-egg{position:fixed;z-index:9;padding:0;border:0;background:none;overflow:hidden;cursor:pointer;-webkit-tap-highlight-color:transparent}
.fx-egg svg{display:block;width:34px;margin:6px auto 0;animation:fx-peek 3s ease-in-out infinite;transform-origin:50% 90%}
@keyframes fx-peek{0%,70%,100%{transform:rotate(0)}78%,90%{transform:rotate(-9deg)}84%,95%{transform:rotate(9deg)}}
.fx-plod .fx-body{animation:fx-plod .42s ease-in-out infinite alternate}
@keyframes fx-plod{to{transform:translateY(-1.5px)}}
.fx-plod .fx-l1{animation:fx-step .42s ease-in-out infinite alternate}
.fx-plod .fx-l2{animation:fx-step .42s ease-in-out infinite alternate-reverse}
@keyframes fx-step{from{transform:rotate(14deg)}to{transform:rotate(-14deg)}}
.fx-trot .fx-body,.fx-trot .fx-l1,.fx-trot .fx-l2{animation-duration:.2s}
.fx-ear,.fx-dhead,.fx-dtail,.fx-wing,.fx-fire,.fx-hover{transform-box:fill-box}
.fx-ear{transform-origin:50% 100%;animation:fx-ear 3.2s ease-in-out infinite}
.fx-ear+*~.fx-ear{animation-delay:.9s}
@keyframes fx-ear{0%,80%,100%{transform:none}86%{transform:rotate(-16deg)}92%{transform:rotate(10deg)}}
.fx-dtail{transform-origin:80% 0;animation:fx-sway 1.4s ease-in-out infinite alternate}
.fx-dhead{transform-origin:0% 80%}.fx-no .fx-dhead{animation:fx-no .16s ease-in-out 5 alternate}
@keyframes fx-no{from{transform:rotate(-7deg)}to{transform:rotate(7deg)}}
.fx-carrot{position:absolute;left:100%;top:26%;font-size:20px;line-height:1;font-style:normal}
.fx-wing{transform-origin:100% 100%;animation:fx-flap .24s ease-in-out infinite alternate}
@keyframes fx-flap{from{transform:rotate(12deg)}to{transform:rotate(-24deg) scaleY(.62)}}
.fx-hover{transform-origin:50% 50%;animation:fx-hover .8s ease-in-out infinite alternate}
@keyframes fx-hover{from{transform:translateY(-3px)}to{transform:translateY(4px)}}
.fx-fire{transform-origin:0 50%}
@media (prefers-reduced-motion:reduce){.fx-nap *,.fx-ear,.fx-dtail,.fx-wing,.fx-hover,.fx-egg svg{animation:none!important}}
html.fun-calm :is(.fx-nap *,.fx-ear,.fx-dtail,.fx-wing,.fx-hover,.fx-egg svg),.fx-guest-item svg *{animation:none!important}
.fx-guest{margin-top:var(--s2);text-align:center}
.fx-guest>summary{list-style:none;display:inline-block;padding:6px 18px;color:var(--border);font-size:14px;letter-spacing:6px;cursor:pointer;user-select:none}
.fx-guest>summary::-webkit-details-marker{display:none}
.fx-guest[open]>summary{color:var(--muted)}
.fx-guest-list{display:flex;flex-direction:column;gap:var(--s2);text-align:left;padding:var(--s2) var(--s3);background:var(--surface);border:1px dashed var(--border);border-radius:var(--radius)}
.fx-guest-title{font-size:12px;font-weight:600;color:var(--muted);text-transform:uppercase;letter-spacing:.06em}
.fx-guest-item{display:flex;align-items:center;gap:var(--s3)}
.fx-guest-item svg{width:54px;max-height:64px;flex:none}
.fx-guest-item b{display:block}
.fx-guest-item span{display:block;font-size:12px;color:var(--muted)}
`;
function injectCss() {
  if (document.getElementById('fx-style')) return;
  const s = document.createElement('style');
  s.id = 'fx-style';
  s.textContent = CSS;
  document.head.append(s);
}

function actor(art, width, cls = '') {
  injectCss();
  const el = document.createElement('div');
  el.className = `fx-actor ${cls}`;
  el.style.width = `${width}px`;
  el.innerHTML = art;
  document.body.append(el);
  leaveBy(el);
  return el;
}
/** Safety net: whatever happens to the animation (app backgrounded, tab throttled), nobody overstays. */
function leaveBy(el, ms = 15000) {
  setTimeout(() => el.remove(), ms);
}
/** Top of whatever sits at the bottom of the screen (rest timer bar, else the tab bar). */
function floorY() {
  const rest = document.querySelector('.rest-bar');
  const bar = rest || document.querySelector('.tabbar');
  return bar ? bar.getBoundingClientRect().top : innerHeight;
}
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const done = (a) => a.finished.catch(() => {});
const xOf = (el) => new DOMMatrixReadOnly(getComputedStyle(el).transform).m41;
async function fadeVisit(el, ms = 2600) {
  await done(el.animate([{ opacity: 0 }, { opacity: 1 }], { duration: 300, fill: 'forwards' }));
  await sleep(ms);
  await done(el.animate([{ opacity: 1 }, { opacity: 0 }], { duration: 400, fill: 'forwards' }));
  el.remove();
}

/* ---------- b ---------- */

async function beaver() {
  const w = 88;
  const h = w * (56 / 96);
  const el = actor(ART_B, w);
  el.style.top = `${floorY() - h + 2}px`;
  if (calm()) { el.style.left = `${innerWidth - w - 12}px`; await fadeVisit(el); return; }
  el.style.left = `${innerWidth + 4}px`;
  const svg = el.querySelector('svg');
  svg.classList.add('fx-hit');
  let fled = false;
  let move = null;
  const walk = (to, ms) => {
    el.classList.add('fx-waddle');
    move = el.animate([{ transform: `translateX(${xOf(el)}px)` }, { transform: `translateX(${to}px)` }], { duration: ms, easing: 'linear', fill: 'forwards' });
    return done(move);
  };
  const slap = () => {
    el.classList.remove('fx-waddle');
    el.classList.add('fx-slap');
    const t = el.querySelector('.fx-tail').getBoundingClientRect();
    for (const d of [0, 440]) {
      setTimeout(() => {
        const ring = document.createElement('i');
        ring.className = 'fx-ring';
        ring.style.left = `${t.left + t.width * 0.6}px`;
        ring.style.top = `${t.bottom - 2}px`;
        document.body.append(ring);
        setTimeout(() => ring.remove(), 800);
      }, d + 200);
    }
    return sleep(900).then(() => el.classList.remove('fx-slap'));
  };
  svg.addEventListener('click', async () => {
    if (fled) return;
    fled = true;
    move?.commitStyles?.();
    move?.cancel();
    burst(1, { from: svg, emoji: ['🪵', '🍂'] });
    el.classList.add('fx-slap');
    await walk(-(innerWidth + w + 40), 800);
    el.remove();
  }, { once: true });

  await walk(-Math.round(innerWidth * (0.42 + Math.random() * 0.18)), 2700);
  if (fled) return;
  el.classList.remove('fx-waddle');
  // Put the log down: copy it out of the drawing so it stays behind.
  const logG = el.querySelector('.fx-log');
  const r = logG.getBoundingClientRect();
  const drop = document.createElement('div');
  drop.className = 'fx-drop';
  drop.style.cssText = `left:${r.left}px;top:${r.top}px;width:${r.width}px`;
  drop.innerHTML = `<svg viewBox="2.5 34 32 9.5" style="display:block;width:100%;overflow:visible">${LOG}</svg>`;
  document.body.append(drop);
  leaveBy(drop);
  logG.style.visibility = 'hidden';
  drop.animate([{ transform: 'translate(0,0) rotate(0)' }, { transform: 'translate(-3px,7px) rotate(-7deg)' }], { duration: 260, easing: 'ease-in', fill: 'forwards' });
  await sleep(350);
  if (fled) { drop.remove(); return; }
  await slap();
  if (fled) { drop.remove(); return; }
  setTimeout(async () => { await done(drop.animate([{ opacity: 1 }, { opacity: 0 }], { duration: 700, fill: 'forwards' })); drop.remove(); }, 1600);
  await walk(-(innerWidth + w + 40), 2500);
  if (!fled) el.remove();
}

/* ---------- r ---------- */

async function raccoon(root) {
  injectCss();
  const w = 58;
  const h = w * (52 / 60);
  const floor = floorY();
  const box = document.createElement('div');
  box.className = 'fx-box';
  const left = Math.round(innerWidth * (0.12 + Math.random() * 0.6));
  box.style.cssText = `left:${left}px;top:${floor - h}px;width:${w}px;height:${h}px`;
  box.innerHTML = ART_R;
  document.body.append(box);
  leaveBy(box);
  const svg = box.querySelector('svg');
  if (calm()) { svg.style.transform = 'translateY(8%)'; await fadeVisit(box, 2800); return; }
  const pupils = [...svg.querySelectorAll('.fx-pupil')];
  const eyes = [...svg.querySelectorAll('.fx-eye')];
  const look = (dx, dy = 0) => pupils.forEach((p) => { p.style.transform = `translate(${dx}px,${dy}px)`; });
  let snack = null;
  let fled = false;
  const up = () => svg.animate([{ transform: 'translateY(105%)' }, { transform: 'translateY(8%)' }], { duration: 650, easing: 'cubic-bezier(.2,.9,.3,1.2)', fill: 'forwards' });
  const down = (ms) => svg.animate([{ transform: 'translateY(8%)' }, { transform: 'translateY(105%)' }], { duration: ms, easing: 'ease-in', fill: 'forwards' });

  box.style.pointerEvents = 'auto';
  box.classList.add('fx-hit');
  box.addEventListener('click', async () => {
    if (fled) return;
    fled = true;
    look(0, -1);
    eyes.forEach((e) => { e.style.transform = 'scale(1.25)'; });
    if (snack) {
      const s = snack;
      s.animate([{ transform: s.style.transform || 'scale(1)' }, { transform: 'translateY(26px) rotate(160deg) scale(.9)', opacity: 0 }], { duration: 600, easing: 'ease-in', fill: 'forwards' });
      setTimeout(() => s.remove(), 650);
    }
    await sleep(120);
    await done(down(220));
    box.remove();
  }, { once: true });

  await done(up());
  const beats = [[() => look(-1.6), 520], [() => look(1.6), 520], [() => look(0), 200],
    [() => eyes.forEach((e) => { e.style.transform = 'scaleY(.1)'; }), 110], [() => eyes.forEach((e) => { e.style.transform = ''; }), 260]];
  for (const [fn, ms] of beats) {
    if (fled) return;
    fn();
    await sleep(ms);
  }
  if (fled) return;
  // The snack: something Mel ate today if it is on screen, else a cookie.
  const names = root ? [...root.querySelectorAll('.food-entry-name')].map((x) => x.textContent) : [];
  const pick = names.length ? foodEmoji(names[Math.floor(Math.random() * names.length)]) : '🍪';
  snack = document.createElement('span');
  snack.className = 'fx-snack';
  snack.textContent = pick === '🍽️' ? '🍪' : pick;
  const side = left > innerWidth / 2 ? -30 : w + 8;
  snack.style.left = `${left + side}px`;
  snack.style.top = `${floor - 26}px`;
  document.body.append(snack);
  leaveBy(snack);
  look(side < 0 ? -1.6 : 1.6, 0.6);
  await done(snack.animate([{ transform: 'scale(0)' }, { transform: 'scale(1.15)' }, { transform: 'scale(1)' }], { duration: 300, fill: 'forwards' }));
  await sleep(380);
  if (fled) return;
  const grab = (side < 0 ? w / 2 + 20 : -(side - w / 2 + 10));
  await done(snack.animate([{ transform: 'translate(0,0) scale(1)' }, { transform: `translate(${grab}px,6px) scale(.55)` }], { duration: 260, easing: 'ease-in', fill: 'forwards' }));
  if (fled) return;
  snack.remove();
  snack = null;
  look(0, 0.8);
  await sleep(250);
  if (fled) return;
  fled = true;
  await done(down(420));
  box.remove();
}

/* ---------- h ---------- */

async function horse() {
  const w = 104;
  const el = actor(ART_H, w, 'fx-gallop');
  el.style.zIndex = '45';
  el.style.top = `${Math.round(innerHeight * (0.2 + Math.random() * 0.16))}px`;
  if (calm()) { el.classList.remove('fx-gallop'); el.style.left = '16px'; await fadeVisit(el, 2000); return; }
  el.style.left = `${-w - 12}px`;
  const dust = setInterval(() => {
    const r = el.getBoundingClientRect();
    const d = document.createElement('i');
    d.className = 'fx-dust';
    d.style.left = `${r.left + 18 + Math.random() * 10}px`;
    d.style.top = `${r.bottom - 10 + Math.random() * 4}px`;
    document.body.append(d);
    setTimeout(() => d.remove(), 800);
  }, 90);
  await done(el.animate([{ transform: 'translateX(0)' }, { transform: `translateX(${innerWidth + w + 40}px)` }], { duration: 2400, easing: 'cubic-bezier(.35,.05,.65,.95)', fill: 'forwards' }));
  clearInterval(dust);
  el.remove();
}

/* ---------- c ---------- */

/** A card to sleep on: on screen, with a free strip above it. */
function perch(view) {
  const cards = [...(view?.querySelectorAll('.card') || [])].filter((c) => {
    const r = c.getBoundingClientRect();
    return r.top > 150 && r.top < innerHeight - 140 && r.width > 200;
  });
  return cards[Math.floor(Math.random() * cards.length)] || null;
}

async function cat(view, card) {
  if (!view?.isConnected || !card.isConnected) return;
  const w = 74;
  const el = actor(ART_C, w, 'fx-nap');
  leaveBy(el, 40000);
  const r = card.getBoundingClientRect();
  el.style.top = `${r.top + scrollY - w * (50 / 84) + 9}px`;
  el.style.left = `${r.right - w - 26}px`;
  view.append(el); // scrolls with the card, and goes when the screen changes
  el.insertAdjacentHTML('beforeend', '<i class="fx-z">z</i><i class="fx-z">z</i>');
  const svg = el.querySelector('svg');
  svg.classList.add('fx-hit');
  await done(el.animate([{ opacity: 0 }, { opacity: 1 }], { duration: 500 }));
  let leaving = false;
  const leave = async (poked) => {
    if (leaving || !el.isConnected) return;
    leaving = true;
    el.classList.add('fx-awake');
    for (const z of el.querySelectorAll('.fx-z')) z.remove();
    if (poked) burst(1, { from: svg, emoji: ['🐾', '🧶'] });
    await sleep(700);
    if (!calm()) {
      el.classList.add('fx-stretch');
      await sleep(900);
      el.classList.remove('fx-stretch');
      el.classList.add('fx-waddle');
      const out = innerWidth - el.getBoundingClientRect().left;
      // Turned round, so it walks off head first, without widening the page.
      svg.style.scale = '-1 1';
      await done(el.animate([{ transform: 'none', opacity: 1 }, { transform: `translateX(${Math.max(20, out - w)}px)`, opacity: 0 }], { duration: 1300, easing: 'ease-in', fill: 'forwards' }));
    } else await done(el.animate([{ opacity: 1 }, { opacity: 0 }], { duration: 400, fill: 'forwards' }));
    el.remove();
  };
  svg.addEventListener('click', () => leave(true));
  setTimeout(() => leave(false), 22000);
}

/* ---------- s ---------- */

async function sloth() {
  const w = 70;
  const el = actor(ART_S, w);
  leaveBy(el, 40000);
  addEventListener('hashchange', () => el.remove(), { once: true });
  el.style.top = '-46px';
  el.style.left = `${Math.round(innerWidth * 0.62)}px`;
  if (calm()) { await fadeVisit(el, 3200); return; }
  const svg = el.querySelector('svg');
  const up = 'translateY(-230px)';
  svg.addEventListener('click', () => {
    el.classList.add('fx-happy');
    burst(1, { from: svg, emoji: ['🍃', '🌿'] });
  }, { once: true });
  // Only the body takes taps: the rest of the drawing hangs over buttons.
  for (const part of svg.querySelectorAll('ellipse, circle')) part.classList.add('fx-hit');
  await done(el.animate([{ transform: up }, { transform: 'none' }], { duration: 5200, easing: 'ease-out' }));
  const eyes = [...svg.querySelectorAll('.fx-eye')];
  const blink = async () => {
    for (const e of eyes) { e.style.transitionDuration = '.5s'; e.style.transform = 'scaleY(.1)'; }
    await sleep(900);
    for (const e of eyes) e.style.transform = '';
    await sleep(600);
  };
  await blink();
  if (!el.isConnected) return;
  el.classList.add('fx-hello');
  await sleep(4600);
  el.classList.remove('fx-hello');
  await blink();
  await done(el.animate([{ transform: 'none' }, { transform: up }], { duration: 6500, easing: 'ease-in', fill: 'forwards' }));
  el.remove();
}

/* ---------- d ---------- */

async function donkey() {
  const w = 92;
  const el = actor(ART_D, w);
  leaveBy(el, 40000);
  addEventListener('hashchange', () => el.remove(), { once: true });
  el.style.top = `${floorY() - w * (72 / 102)}px`;
  if (calm()) { el.style.left = '16px'; await fadeVisit(el); return; }
  el.style.left = `${-w - 4}px`;
  const svg = el.querySelector('svg');
  const walk = (to, ms, cls = 'fx-plod') => {
    el.classList.add(...cls.split(' '));
    return done(el.animate([{ transform: `translateX(${xOf(el)}px)` }, { transform: `translateX(${to}px)` }], { duration: ms, easing: 'linear', fill: 'forwards' }));
  };
  await walk(Math.round(innerWidth * (0.45 + Math.random() * 0.15)), 4200);
  el.classList.remove('fx-plod');
  // Here it stands. It has decided.
  let asked = 0;
  const convinced = await new Promise((resolve) => {
    const bored = setTimeout(() => resolve(false), 9000);
    svg.classList.add('fx-hit');
    svg.addEventListener('click', () => {
      asked++;
      if (asked === 3) { clearTimeout(bored); resolve(true); return; }
      el.classList.remove('fx-no');
      void el.offsetWidth; // restart the animation
      el.classList.add('fx-no');
    });
  });
  svg.classList.remove('fx-hit');
  el.classList.remove('fx-no');
  if (convinced) {
    el.insertAdjacentHTML('beforeend', '<i class="fx-carrot">🥕</i>');
    await sleep(700);
    await walk(innerWidth + w + 40, 1500, 'fx-plod fx-trot');
  } else {
    svg.style.scale = '-1 1';
    await walk(-10, 4200);
  }
  el.remove();
}

/* ---------- g ---------- */

async function dragon() {
  const w = 112;
  const el = actor(ART_G, w);
  el.style.zIndex = '45';
  el.style.top = `${Math.round(innerHeight * 0.3)}px`;
  if (calm()) { el.style.left = '40px'; await fadeVisit(el); return; }
  el.style.left = `${-w - 70}px`;
  const svg = el.querySelector('svg');
  const fly = (frames, ms, easing) => done(el.animate(frames.map(([x, y, r = 0]) => ({ transform: `translate(${x}px,${y}px) rotate(${r}deg)` })), { duration: ms, easing, fill: 'forwards' }));
  const stop = w + 70 + Math.round(innerWidth * 0.1);
  // Only the head and body take taps, and a tap never stops it: the set list is right underneath.
  for (const part of svg.querySelectorAll('.fx-tapme')) part.classList.add('fx-hit');
  svg.addEventListener('click', () => {
    svg.animate([{ transform: 'rotate(0)' }, { transform: 'rotate(-360deg)' }], { duration: 700, easing: 'ease-in-out' });
    burst(1, { from: svg, emoji: ['✨', '💜'] });
  }, { once: true });
  await fly([[0, -90, 12], [stop * 0.6, 10, 6], [stop, 0]], 1500, 'ease-out');
  const fire = svg.querySelector('.fx-fire');
  for (const len of [0.7, 1]) {
    await done(fire.animate([
      { opacity: 1, transform: 'scale(.05,.3)' }, { opacity: 1, transform: `scale(${len},1)`, offset: 0.3 }, { opacity: 1, transform: `scale(${len * 0.88},.82)`, offset: 0.5 },
      { opacity: 1, transform: `scale(${len},1.08)`, offset: 0.7 }, { opacity: 0, transform: `scale(${len * 1.1},.5)` },
    ], { duration: 850, easing: 'ease-out' }));
    await sleep(200);
  }
  await fly([[stop, 0], [stop + innerWidth * 0.3, 20, 4], [stop + innerWidth + 60, -200, -24]], 1500, 'ease-in');
  el.remove();
}

/* ---------- egg hunt ---------- */

/** Easter Sunday of a year as [month, day] (Gregorian computus). */
export function easter(y) {
  const a = y % 19;
  const b = Math.floor(y / 100);
  const c = y % 100;
  const d = (19 * a + b - Math.floor(b / 4) - Math.floor((b - Math.floor((b + 8) / 25) + 1) / 3) + 15) % 30;
  const e = (32 + 2 * (b % 4) + 2 * Math.floor(c / 4) - d - (c % 4)) % 7;
  const m = Math.floor((a + 11 * d + 22 * e) / 451);
  const n = d + e - 7 * m + 114;
  return [Math.floor(n / 31), (n % 31) + 1];
}

function hunt() {
  const today = todayStr();
  const y = Number(today.slice(0, 4));
  const day = dayDiff(`${y}-${easter(y).map((n) => String(n).padStart(2, '0')).join('-')}`, today); // -2 = Good Friday
  if (day < -2 || day > 1) return;
  try { if (localStorage.getItem('fx.e') === today) return; } catch { return; }
  setTimeout(() => hideEgg(true, day + 3), 1200);
}

function hideEgg(real, n = 1) {
  if (document.querySelector('.fx-egg')) return;
  injectCss();
  const el = document.createElement('button');
  el.type = 'button';
  el.className = 'fx-egg';
  el.setAttribute('aria-label', 'Something is hiding here');
  el.style.cssText = `left:${Math.round(innerWidth * (0.05 + Math.random() * 0.75))}px;top:${floorY() - 30}px;width:48px;height:30px`;
  el.innerHTML = eggArt(EGG_COLORS[(n - 1) % EGG_COLORS.length]);
  document.body.append(el);
  addEventListener('hashchange', () => el.remove(), { once: true });
  el.onclick = () => {
    burst(2, { from: el, emoji: ['🥚', '🐣', '🌷'] });
    el.remove();
    cheer({ level: 2, art: '🐣', title: 'You found an egg!', text: n < 4 ? 'Zero calories, no logging needed. There may be another one tomorrow.' : 'That was the last one. The rabbit is impressed.' });
    if (real) try { localStorage.setItem('fx.e', todayStr()); } catch { /* it hides again */ }
  };
}

/* ---------- trace on the trophy screen ---------- */

const GUESTS = {
  b: { name: 'Beaver', art: ART_B, note: 'Busy builder. Dropped off some timber and left in a hurry.' },
  r: { name: 'Raccoon', art: ART_R, note: 'Night-shift snack inspector. Very professional mask.' },
  h: { name: 'Horse', art: ART_H, note: 'Fast. Extremely fast. Did not stop to say hello.' },
  c: { name: 'Cat', art: ART_C, note: 'Came for the workout. Slept through the workout.' },
  s: { name: 'Sloth', art: ART_S, note: 'Longest visit, fewest metres. Fully supports not rushing.' },
  d: { name: 'Donkey', art: ART_D, note: 'Has its own schedule. Open to negotiation, if there is a carrot in it.' },
  g: { name: 'Dragon', art: ART_G, note: 'Heard something heavy got lifted. Came to add some fire.' },
};

/** A faint row at the bottom of the trophy screen, only once somebody has visited. */
export function corner(el, marks) {
  if (!el) return;
  const seen = Object.keys(KEY).filter((k) => marks?.[KEY[k]]?.length);
  if (!seen.length) { el.innerHTML = ''; return; }
  injectCss();
  const when = (d) => parseDate(d).toLocaleDateString(undefined, { month: 'short', day: 'numeric', year: 'numeric' });
  el.innerHTML = `<details class="fx-guest">
    <summary aria-label="Guestbook">${'·'.repeat(seen.length + 2)}</summary>
    <div class="fx-guest-list">
      <div class="fx-guest-title">Guestbook</div>
      ${seen.map((k) => {
        const d = marks[KEY[k]];
        return `<div class="fx-guest-item">${GUESTS[k].art}<div><b>${esc(GUESTS[k].name)}</b>
          <span>First seen ${esc(when(d[0]))}${d.length > 1 ? ` · ${d.length} visits` : ''}</span><span>${esc(GUESTS[k].note)}</span></div></div>`;
      }).join('')}
    </div>
  </details>`;
}

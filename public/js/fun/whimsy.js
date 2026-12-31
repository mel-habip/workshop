// Small random and seasonal touches. Rare things are kept genuinely rare with per-day guards in
// localStorage, so they stay a surprise after months:
//   shooting star  - at night (21:00-05:00), 1 in 30 screen visits, at most once a day. Tap it in time
//                    for a secret badge.
//   golden bite    - 1 in 150 food logs: a gold shimmer and a secret badge.
//   fortune cookie - 1 in 30 food logs that had nothing else to celebrate.
//   snow           - Dec-Feb, first open of a day, 35% (always on Dec 24-26).
//   holidays       - New Year's Day, Halloween, Valentine's: a one-off burst on the first open that day.
//   faces          - tap Protein / Carbs / Fat in the day summary: the little picture wakes up. All three within
//                    ten seconds: a small party and a secret badge.
//   toys           - hold the big calorie number on the food screen; tap a met weekly goal on the gym screen.
import { $, $$, api, todayStr } from '../core.js';
import { burst, cheer, calm, wiggle } from './celebrate.js';
import { line, foodEmoji } from './lines.js';

const once = (key) => {
  // True the first time per day for this key.
  try {
    const k = `fun.once.${key}`;
    if (localStorage.getItem(k) === todayStr()) return false;
    localStorage.setItem(k, todayStr());
    return true;
  } catch { return false; }
};
const chance = (n) => Math.random() < 1 / n;

export async function mark(key, n = 1) {
  return api('POST', '/api/fun/mark', { key, today: todayStr(), n });
}

/* ---------- on app open ---------- */

export function onOpen() {
  const now = new Date();
  const m = now.getMonth() + 1;
  const d = now.getDate();
  const md = `${m}-${d}`;
  if (md === '1-1' && once('newyear')) {
    setTimeout(() => {
      burst(3, { emoji: ['🎆', '🎇', '🥂', '✨'] });
      cheer({ level: 3, art: '🎆', title: 'Happy New Year, Mel!', text: 'New year, same legend. The food diary is shiny and new.' });
    }, 900);
  } else if (md === '10-31' && once('halloween')) {
    setTimeout(() => burst(2, { from: { x: innerWidth / 2, y: innerHeight * 0.6 }, emoji: ['🦇', '🎃', '👻'] }), 900);
  } else if (md === '2-14' && once('valentine')) {
    setTimeout(() => burst(2, { from: { x: innerWidth / 2, y: innerHeight * 0.6 }, emoji: ['💖', '💘', '💝'] }), 900);
  }
  const winter = m === 12 || m <= 2;
  const xmas = m === 12 && d >= 24 && d <= 26;
  if (winter && once('snow') && (xmas || Math.random() < 0.35)) setTimeout(snow, 600);
}

function snow() {
  if (calm()) return;
  const box = document.createElement('div');
  box.className = 'fun-snow';
  box.setAttribute('aria-hidden', 'true');
  for (let i = 0; i < 22; i++) {
    const f = document.createElement('i');
    f.textContent = Math.random() < 0.35 ? '❄' : '•';
    f.style.left = `${Math.random() * 100}%`;
    f.style.setProperty('--dur', `${4 + Math.random() * 4}s`);
    f.style.setProperty('--delay', `${Math.random() * 2.5}s`);
    f.style.setProperty('--drift', `${(Math.random() - 0.5) * 80}px`);
    f.style.fontSize = `${8 + Math.random() * 10}px`;
    f.style.opacity = String(0.35 + Math.random() * 0.5);
    box.append(f);
  }
  document.body.append(box);
  setTimeout(() => box.remove(), 11000);
}

/* ---------- on a screen render ---------- */

export function onScreen(refresh) {
  const h = new Date().getHours();
  if ((h >= 21 || h < 5) && !calm() && chance(30) && once('star')) setTimeout(() => shootingStar(refresh), 1500 + Math.random() * 4000);
}

/** A shooting star crossing the top of the screen. Tap it before it is gone. */
export function shootingStar(refresh) {
  if (document.querySelector('.fun-star')) return;
  const el = document.createElement('button');
  el.className = 'fun-star';
  el.type = 'button';
  el.setAttribute('aria-label', 'Shooting star! Tap it');
  el.innerHTML = '<i></i>';
  el.style.top = `${40 + Math.random() * 90}px`;
  let caught = false;
  el.addEventListener('click', async () => {
    if (caught) return;
    caught = true;
    burst(2, { from: el, emoji: ['✨', '🌟', '⭐'] });
    el.remove();
    cheer({ level: 2, art: '🌠', title: 'You caught a shooting star!', text: 'Make a wish. It has been forwarded to the relevant department.' });
    try { await mark('star'); refresh?.('mark'); } catch { /* offline: the star still happened */ }
  });
  document.body.append(el);
  setTimeout(() => el.remove(), calm() ? 4000 : 3200);
}

/* ---------- after a food log ---------- */

/** Returns true when it showed something (so the caller can skip the fortune cookie). */
export async function onFoodLogged(refresh) {
  if (chance(150)) {
    goldenFlash();
    cheer({ level: 2, art: '✨', title: 'Golden bite!', text: line('golden') });
    try { await mark('gold'); refresh?.('mark'); } catch { /* fine */ }
    return true;
  }
  return false;
}
export function maybeFortune() {
  if (!chance(30)) return;
  cheer({ level: 1, art: '🥠', text: line('fortune') });
}

function goldenFlash() {
  burst(2, { from: { x: innerWidth / 2, y: innerHeight * 0.4 }, emoji: ['✨', '🪙', '⭐'] });
  if (calm()) return;
  const el = document.createElement('div');
  el.className = 'fun-golden';
  el.setAttribute('aria-hidden', 'true');
  document.body.append(el);
  setTimeout(() => el.remove(), 1600);
}

/* ---------- toys ---------- */

/** Food screen: press and hold the big calorie number for a fountain of today's food. */
export function foodToys(root, refresh) {
  if (root._funToys) return;
  root._funToys = true;
  let timer = null;
  root.addEventListener('pointerdown', (e) => {
    const big = e.target.closest('.food-sum-eaten');
    if (!big) return;
    timer = setTimeout(() => {
      const names = $$('.food-entry-name', root).map((x) => x.textContent);
      const emoji = names.length ? [...new Set(names.map(foodEmoji))] : ['🍽️', '🥄', '🍴'];
      wiggle(big, 'jelly');
      burst(2, { from: big, emoji: emoji.length >= 2 ? emoji : [...emoji, '✨'] });
      try { navigator.vibrate?.(12); } catch { /* ignore */ }
    }, 550);
  });
  const cancel = () => clearTimeout(timer);
  root.addEventListener('pointerup', cancel);
  root.addEventListener('pointercancel', cancel);
  root.addEventListener('pointerleave', cancel);
  root.addEventListener('contextmenu', (e) => { if (e.target.closest('.food-sum-eaten')) e.preventDefault(); });
  const woken = new Map(); // which picture -> when it was tapped
  root.addEventListener('click', (e) => {
    const svg = $('.food-mi', e.target.closest('.food-macro-label') || document.createElement('i'));
    if (!svg) return;
    const kind = wake(svg);
    woken.set(kind, Date.now());
    if (woken.size < 3 || [...woken.values()].some((t) => Date.now() - t > 10000)) return;
    woken.clear();
    setTimeout(async () => {
      burst(2, { from: svg.closest('.food-macros'), emoji: ['🍗', '🍞', '🥑'] });
      try { await mark('face'); refresh?.('mark'); } catch { /* offline: they were still happy to see him */ }
    }, 500);
  });
  // The "fasted" tick gets a little moon when tapped.
  root.addEventListener('click', (e) => {
    const tick = e.target.closest('.food-fasted-icon');
    if (tick) { wiggle(tick, 'jelly'); burst(1, { from: tick, emoji: ['🌙', '✨'] }); }
  });
}

const FACES = {
  protein: ['jelly', '<circle cx="12.5" cy="8" r="1.3"/><circle cx="17" cy="8" r="1.3"/><path d="M13 11q1.8 1.8 3.6 0"/>'],
  carbs: ['boop', '<circle cx="9" cy="11" r="1.4"/><circle cx="15" cy="11" r="1.4"/><path d="M9.8 14.5q2.2 2.2 4.4 0"/>'],
  fat: ['jelly', '<circle cx="10" cy="7.3" r="1.1"/><circle cx="14" cy="7.3" r="1.1"/>'], // the stone is the mouth
};
/** One of the little food pictures opens its eyes for a moment. */
function wake(svg) {
  const kind = Object.keys(FACES).find((k) => svg.classList.contains(`food-mi-${k}`));
  if (!$('.food-mi-face', svg)) {
    const [move, face] = FACES[kind];
    svg.insertAdjacentHTML('beforeend', `<g class="food-mi-face">${face}</g>`);
    svg.classList.add('is-awake');
    wiggle(svg.parentElement, move);
    setTimeout(() => { $('.food-mi-face', svg)?.remove(); svg.classList.remove('is-awake'); }, 1800);
  }
  return kind;
}

/** Gym home: tapping the "this week" number when the weekly goal is met sets off a sparkle. */
export function gymToys(view) {
  const kpi = $('.g-kpis > div:first-child', view);
  if (!kpi || kpi._fun) return;
  kpi._fun = true;
  kpi.style.cursor = 'pointer';
  kpi.addEventListener('click', () => {
    const met = $('.g-big', kpi)?.classList.contains('g-up');
    wiggle(kpi, 'jelly');
    burst(1, { from: kpi, emoji: met ? ['💪', '⭐', '🏆'] : ['💪'] });
  });
}

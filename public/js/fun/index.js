// Gamification entry point. Screens call it through `fun(event, ...args)` in core.js (a lazy import that
// never throws), so removing this folder only needs those one-line hooks deleted.
// Events:  boot · food {date} · fast {date, fasted} · pr {name, text, el} · finish {workoutId} · weight
//          fastEnd {id} · foodScreen root · gymScreen view
// The server decides what was earned (POST /api/fun/check); this module only presents it.
// Console helpers for testing: window.__fun (see the bottom of this file).
import { api, esc, $, todayStr, navigate, getSettings } from '../core.js';
import { burst, cheer, calm, setCalm, clearCheers } from './celebrate.js';
import { line, tagline, fmtKg, fmtDur, pianos } from './lines.js';
import * as whimsy from './whimsy.js';
import * as extras from './extras.js';

let last = null; // latest check result or state: { level, quick, marks, counts, since }
let chain = Promise.resolve();
let booted = false;

const tz = () => new Date().getTimezoneOffset();

/** Ask the server what is new after an action and present it. Calls run one at a time. */
function check(after, extra = {}, opts = {}) {
  const run = async () => {
    await getSettings(); // cards show weights in the gym unit
    const res = await api('POST', '/api/fun/check', { today: todayStr(), tz: tz(), after, ...extra });
    last = res;
    present(res, opts);
    paintLevel();
    return res;
  };
  chain = chain.then(run, run).catch((err) => { console.warn('fun check failed:', err); return null; });
  return chain;
}
const refresh = (after = 'mark') => check(after);

/* ---------- presenting moments and badges ---------- */

const MOMENT_ART = {
  first_meal: '🍳', protein: '🥩', healthy: '🥦', fast: '🌙', fast_done: '🌙', fast_best: '🏔️', recap: '☀️', week: '📊', finish: '🏁', nth: '🎖️',
  goal: '🎯', over: '🚀', best_week: '🐘', level: '⬆️', food_nth: '📒',
};
const MOMENT_EMOJI = {
  protein: ['🥩', '🍗', '🥚'], healthy: ['🥦', '🥕', '🍎'], fast: ['🌙', '✨'], fast_done: ['🌙', '✨'], fast_best: ['🏔️', '🌙', '⭐'], finish: ['💪', '🏋️'], nth: ['🎖️', '🎉'],
  goal: ['🎯', '💪', '⭐'], over: ['🚀'], best_week: ['🐘', '💪'], level: ['⬆️', '⭐', '✨'], food_nth: ['📒', '🍽️'],
};

function momentCard(m) {
  const d = m.data || {};
  switch (m.kind) {
    case 'first_meal': return { title: null, text: line('first_meal', d) };
    case 'protein': return { title: 'Protein goal hit', text: line('protein', d) };
    case 'healthy': return { title: 'Healthy day', text: line('healthy', d) };
    case 'fast': return { title: 'Fasted day', text: line('fast', d) };
    case 'fast_done': return { title: d.goal ? 'Fasting target reached' : 'Fast complete', text: line(d.goal ? 'fast_goal' : 'fast_done', { ...d, time: fmtDur(d.s) }) };
    case 'fast_best': return { title: 'Longest fast yet', text: line('fast_best', { time: fmtDur(d.s), prev: fmtDur(d.prev) }) };
    case 'recap': return { title: 'Yesterday', text: line(`recap_${d.kind}`, d), art: d.kind === 'fast' ? '🌙' : d.kind === 'protein' ? '🥩' : '🎯' };
    case 'week': return { title: 'Last week', text: line('week', { ...d, fastBit: d.fasts ? `, plus ${d.fasts} fast${d.fasts === 1 ? '' : 's'}` : '' }) };
    case 'finish': {
      const data = { ...d, dur: fmtDur(d.duration_s), pianos: pianos(d.volume || 0), vol: fmtKg(d.volume || 0) };
      return d.prs >= 2
        ? { title: 'Workout complete', text: line('finish_prs', data), art: '🏆' }
        : { title: 'Workout complete', text: line('finish', data) };
    }
    case 'nth': return { title: `Workout #${d.n}`, text: line('nth', d) };
    case 'goal': return { title: 'Weekly goal hit', text: line('goal', d) };
    case 'over': return { title: 'Bonus workout', text: line('over', d) };
    case 'best_week': return { title: 'Best week ever', text: line('best_week', { vol: fmtKg(d.volume), prev: fmtKg(d.prev) }) };
    case 'level': return { title: `Level ${d.level}`, text: line('level', d), onTap: () => navigate('#trophies') };
    case 'food_nth': return { title: `${d.n} foods logged`, text: line('food_nth', d) };
    default: return null;
  }
}

function present(res, { from = null } = {}) {
  if (!res) return;
  if (res.retro > 0) {
    cheer({
      level: 1, art: '🏆', title: `Found ${res.retro} trophies in your history`,
      text: 'Dusted, polished and already on the shelf. Tap to have a look.', onTap: () => navigate('#trophies'),
    });
    return;
  }
  const moments = (res.moments || []).slice(0, 2);
  moments.forEach((m, i) => {
    const c = momentCard(m);
    if (!c) return;
    cheer({ level: m.level, art: c.art || MOMENT_ART[m.kind] || '🎉', title: c.title, text: c.text, onTap: c.onTap });
    if (i === 0 && m.level >= 1) {
      // First meal of the day gets a tiny pop only; bigger moments get bigger confetti.
      const lvl = m.kind === 'first_meal' ? 1 : m.level;
      setTimeout(() => burst(lvl, { from: lvl === 3 ? null : from, emoji: MOMENT_EMOJI[m.kind] }), 120);
    }
  });
  const badges = res.badges || [];
  badges.slice(0, 3).forEach((b, i) => {
    const big = b.secret || b.tier >= 3;
    cheer({
      level: big ? 3 : 2, tier: b.tier || 1, art: b.art,
      eyebrow: b.secret ? 'Secret badge found' : `Badge unlocked${b.tier_name ? ` · ${b.tier_name}` : ''}`,
      title: b.name, text: b.flavour, onTap: () => navigate('#trophies'),
    });
    if (i === 0 && !moments.length) setTimeout(() => burst(big ? 3 : 2, { from, emoji: [b.art, '✨'] }), 150);
  });
  if (badges.length > 3) {
    cheer({ level: 1, art: '🗝️', title: `+${badges.length - 3} more badges`, text: 'Busy day. They are all in Trophies.', onTap: () => navigate('#trophies') });
  }
}

/* ---------- level chip / footer ---------- */

function levelOf() { return last?.level || null; }

async function ensureState() {
  if (last) return last;
  try { last = await api('GET', `/api/fun/state?today=${todayStr()}`); } catch { /* the footer just stays generic */ }
  return last;
}

function orbHtml(level) {
  const pct = level?.step ? Math.max(0, Math.min(1, level.into / level.step)) : 0;
  const c = 2 * Math.PI * 15;
  return `<svg class="fun-mini-orb" viewBox="0 0 36 36" aria-hidden="true">
    <circle cx="18" cy="18" r="15" class="fun-mini-track"/>
    <circle cx="18" cy="18" r="15" class="fun-mini-fill" stroke-dasharray="${(c * pct).toFixed(1)} ${c.toFixed(1)}" transform="rotate(-90 18 18)"/>
    <text x="18" y="22.5" text-anchor="middle">${esc(level?.level ?? '·')}</text></svg>`;
}

function paintLevel() {
  const lvl = levelOf();
  for (const el of document.querySelectorAll('[data-fun-level]')) el.innerHTML = orbHtml(lvl);
  for (const el of document.querySelectorAll('[data-fun-chip]')) el.innerHTML = `<span aria-hidden="true">🏆</span>${esc(lvl?.level ?? '')}`;
}

/* ---------- event handlers ---------- */

const handlers = {
  async boot() {
    if (booted) return;
    booted = true;
    await check('open');
    whimsy.onOpen();
    extras.onBoot(last, refresh);
  },

  async food({ date, from } = {}) {
    const golden = await whimsy.onFoodLogged(refresh);
    const res = await check('food', { date }, { from });
    if (!golden && res && !res.moments?.length && !res.badges?.length) whimsy.maybeFortune();
    extras.onFood(res || last, refresh);
  },

  async fast({ date, fasted } = {}) {
    await check('fast', { date, fasted });
  },

  /** A timed fast was ended (or a past one logged). */
  async fastEnd({ id } = {}) {
    await check('fast', { fast_id: id });
  },

  async pr({ name, text, el } = {}) {
    const what = text ? `${text[0].toUpperCase()}${text.slice(1)}. ` : '';
    cheer({ level: 2, art: '🏆', eyebrow: 'New PR', title: name, text: `${what}${line('pr')}` });
    burst(2, { from: el, emoji: ['💪', '⭐', '🔥'] });
    const res = await check('pr');
    extras.onPr(res || last);
  },

  async finish({ workoutId } = {}) {
    // Let the summary sheet open first, then throw the party over it.
    await new Promise((r) => setTimeout(r, 500));
    const res = await check('finish', { workout_id: workoutId });
    extras.onFinish(res || last, refresh);
  },

  async weight() {
    await check('weight');
  },

  async foodScreen(root) {
    if (!root?.isConnected) return;
    let foot = $('.fun-foot', root);
    if (!foot) {
      foot = document.createElement('a');
      foot.className = 'fun-foot';
      foot.href = '#trophies';
      foot.setAttribute('aria-label', 'Trophies and level');
      foot.innerHTML = '<span data-fun-level></span><span class="fun-foot-text"></span><span class="fun-foot-go" aria-hidden="true">›</span>';
      root.append(foot);
    }
    whimsy.foodToys(root, refresh);
    const st = await ensureState();
    $('.fun-foot-text', foot).textContent = tagline(st);
    paintLevel();
    whimsy.onScreen(refresh);
    extras.onScreen('food', root, st, refresh);
  },

  async gymScreen(view) {
    const head = $('.g-head', view);
    if (head && !$('[data-fun-chip]', head)) {
      const chip = document.createElement('a');
      chip.className = 'chip g-head-link fun-chip';
      chip.href = '#trophies';
      chip.setAttribute('aria-label', 'Trophies');
      chip.dataset.funChip = '';
      head.querySelector('.title')?.after(chip);
    }
    whimsy.gymToys(view);
    const st = await ensureState();
    paintLevel();
    whimsy.onScreen(refresh);
    extras.onScreen('gym', view, st, refresh);
  },
};

/** Called by core.js `fun(event, ...args)`. */
export async function on(event, ...args) {
  const h = handlers[event];
  if (!h) return undefined;
  if (event !== 'boot' && !booted) handlers.boot(); // whatever runs first wakes the system up
  return h(...args);
}

/** For the trophy screen: the latest state, and a way to share a fresh level. */
export function setLast(st) { last = { ...(last || {}), ...st }; paintLevel(); }
export { check, refresh };

/* ---------- console helpers (testing only; nothing in the UI uses these) ---------- */

window.__fun = {
  celebrate(level = 2) { burst(level, { emoji: ['🎉', '✨'] }); cheer({ level, art: '🎉', title: `Test celebration ${level}`, text: line('pr') }); },
  moment(kind, data = {}) { present({ moments: [{ kind, level: kind === 'goal' || kind === 'nth' || kind === 'level' ? 3 : 2, data }] }); },
  badge(name = 'Test Badge', tier = 2) { present({ badges: [{ name, tier, tier_name: 'Silver', art: '🏅', flavour: 'A badge for testing badges.' }] }); },
  calm(v) { setCalm(v); return calm(); },
  check: (after = 'open', extra = {}) => check(after, extra),
  star: () => whimsy.shootingStar(refresh),
  clear: clearCheers,
  preview: (name) => extras.preview(name),
};

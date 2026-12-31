// Trophy screen (#trophies): level orb (a toy: tap it, or hold it), weekly rhythm, useless-but-true
// stats, and the badge cabinet with a detail sheet. Reached from the food screen footer and the gym
// header chip. Opening it marks new badges as seen.
import { api, esc, $, todayStr, navigate, openSheet, fmtDate, parseDate, fmtNum, gymUnit, gymW } from '../core.js';
import { burst, cheer, wiggle, calm, TIER_COLORS } from './celebrate.js';
import { facts, line, fmtDur } from './lines.js';
import { setLast, refresh } from './index.js';
import { mark } from './whimsy.js';
import * as extras from './extras.js';

const CATS = [
  ['all', 'All'], ['food', 'Food'], ['fast', 'Fasting'], ['gym', 'Gym'], ['body', 'Body'], ['life', 'Life'], ['secret', 'Secret'],
];
let cat = 'all'; // kept while the app is open

export async function render(view) {
  view.innerHTML = '<div class="row"><div class="spinner muted"></div></div>';
  const data = await api('GET', `/api/fun/trophies?today=${todayStr()}`);
  setLast({ level: data.level, marks: data.marks, counts: data.counts, since: data.since });
  const factList = shuffle(facts(data.totals));
  let factAt = 0;

  view.innerHTML = `
    <div class="fun-top">
      <button class="btn btn-ghost btn-icon fun-back" data-back aria-label="Back"><svg viewBox="0 0 24 24" aria-hidden="true"><path d="M15 5l-7 7 7 7"/></svg></button>
      <h1 class="title grow">Trophies</h1>
      <span class="muted small num">${data.earned}/${data.total} badges</span>
    </div>
    ${levelCard(data.level, data)}
    ${lifetimeCard(data.totals)}
    ${rhythmCard(data.rhythm)}
    <button class="card fun-facts" data-facts aria-label="Another useless fact">
      <span class="subtitle">Useless but true</span>
      <span class="fun-fact" data-fact></span>
      <span class="fun-facts-more muted small">tap for another</span>
    </button>
    <div class="chips fun-cats" data-cats></div>
    <div class="fun-grid" data-grid></div>
    <div data-corner></div>`;

  $('[data-back]', view).onclick = () => (history.length > 1 ? history.back() : navigate('#food'));

  const factEl = $('[data-fact]', view);
  const showFact = () => { factEl.textContent = factList[factAt % factList.length]; factAt++; };
  showFact();
  $('[data-facts]', view).onclick = (e) => { showFact(); wiggle(e.currentTarget, 'nudge'); };

  wireOrb($('[data-orb]', view), data);
  $('[data-xp]', view).onclick = () => navigate('#xp');

  const paintCats = () => {
    $('[data-cats]', view).innerHTML = CATS.map(([k, label]) => {
      const list = k === 'all' ? data.badges : data.badges.filter((b) => b.cat === k);
      const got = list.filter((b) => b.tier).length;
      return `<button class="chip${k === cat ? ' active' : ''}" data-cat="${k}" aria-pressed="${k === cat}">${label} <span class="fun-cat-n">${got}/${list.length}</span></button>`;
    }).join('');
  };
  const paintGrid = () => {
    const list = (cat === 'all' ? data.badges : data.badges.filter((b) => b.cat === cat))
      .slice().sort((a, b) => (b.tier > 0) - (a.tier > 0) || (b.new - a.new));
    $('[data-grid]', view).innerHTML = list.map(coinHtml).join('');
  };
  paintCats();
  paintGrid();
  $('[data-cats]', view).addEventListener('click', (e) => {
    const c = e.target.closest('[data-cat]');
    if (!c) return;
    cat = c.dataset.cat;
    paintCats();
    paintGrid();
  });
  $('[data-grid]', view).addEventListener('click', (e) => {
    const c = e.target.closest('[data-b]');
    const b = c && data.badges.find((x) => x.id === c.dataset.b);
    if (b) openBadge(b, data);
  });

  extras.corner($('[data-corner]', view), data.marks || {});

  // New badges keep their sparkle for this visit; the server forgets "new" right away.
  if (data.badges.some((b) => b.new)) api('POST', '/api/fun/seen').catch(() => {});
}

function shuffle(list) {
  const a = [...list];
  for (let i = a.length - 1; i > 0; i--) {
    const j = Math.floor(Math.random() * (i + 1));
    [a[i], a[j]] = [a[j], a[i]];
  }
  return a;
}

/* ---------- level ---------- */

function orbSvg(level) {
  const pct = Math.max(0, Math.min(1, level.into / level.step));
  const c = 2 * Math.PI * 42;
  return `<svg viewBox="0 0 100 100" class="fun-orb-svg" aria-hidden="true">
    <defs>
      <radialGradient id="fun-orb-g" cx="38%" cy="32%" r="70%">
        <stop offset="0%" stop-color="#6ee7b7"/><stop offset="55%" stop-color="#10b981"/><stop offset="100%" stop-color="#065f46"/>
      </radialGradient>
    </defs>
    <circle cx="50" cy="50" r="42" class="fun-orb-track"/>
    <circle cx="50" cy="50" r="42" class="fun-orb-ring" stroke-dasharray="${(c * pct).toFixed(1)} ${c.toFixed(1)}" transform="rotate(-90 50 50)"/>
    <circle cx="50" cy="50" r="33" fill="url(#fun-orb-g)"/>
    <ellipse cx="40" cy="36" rx="11" ry="6" fill="#fff" opacity=".28"/>
    <text x="50" y="60" text-anchor="middle" class="fun-orb-num">${esc(level.level)}</text>
  </svg>`;
}

function levelCard(level, data) {
  const pct = Math.max(0, Math.min(100, (level.into / level.step) * 100));
  return `<section class="card fun-level">
    <button class="fun-orb" data-orb aria-label="Level ${esc(level.level)} orb. Tap or hold it.">${orbSvg(level)}<i class="fun-orb-charge" data-charge></i></button>
    <div class="grow fun-level-body">
      <div class="subtitle">Level ${esc(level.level)}</div>
      <div class="fun-rank">${esc(level.title)}</div>
      <div class="bar fun-xp"><i style="--pct:${pct.toFixed(1)}"></i></div>
      <div class="muted small num">${esc(level.into.toLocaleString())} / ${esc(level.step.toLocaleString())} XP to level ${esc(level.level + 1)}</div>
      ${level.next_rank ? `<div class="muted small">Next title: <b>${esc(level.next_rank.title)}</b> at level ${esc(level.next_rank.level)}</div>` : ''}
      <button class="fun-xp-link" data-xp>XP history ›</button>
    </div>
  </section>`;
}

/** The orb is a toy: tap to boop it (counts towards a secret), hold to charge and release a burst. */
function wireOrb(orb, data) {
  if (!orb) return;
  const charge = $('[data-charge]', orb);
  let pokes = 0;
  let flushTimer = null;
  let holdStart = 0;
  let holdTimer = null;
  let charged = false;
  const flush = () => {
    if (!pokes) return;
    const n = pokes;
    pokes = 0;
    mark('poke', n).then(() => refresh('mark')).catch(() => {});
  };
  orb.addEventListener('pointerdown', () => {
    holdStart = Date.now();
    charged = false;
    orb.classList.add('is-holding');
    holdTimer = setTimeout(() => { charged = true; orb.classList.add('is-charged'); try { navigator.vibrate?.(10); } catch { /* */ } }, 900);
  });
  const release = (fire) => {
    clearTimeout(holdTimer);
    orb.classList.remove('is-holding', 'is-charged');
    if (!fire) return;
    if (charged) {
      burst(3, { from: orb, emoji: ['✨', '⭐', '💫'] });
      cheer({ level: 2, art: '🔮', title: 'Orb discharged', text: line('orb', { xp: data.level.xp.toLocaleString() }) });
    } else {
      wiggle(orb, 'boop');
      burst(1, { from: orb });
      pokes++;
      clearTimeout(flushTimer);
      flushTimer = setTimeout(flush, 1500);
      if (Math.random() < 0.08) cheer({ level: 1, art: '🔮', text: line('orb', { xp: data.level.xp.toLocaleString() }), ms: 2200 });
    }
  };
  orb.addEventListener('pointerup', () => release(Date.now() - holdStart < 3000 || charged));
  orb.addEventListener('pointerleave', () => release(false));
  orb.addEventListener('pointercancel', () => release(false));
  orb.addEventListener('contextmenu', (e) => e.preventDefault());
  window.addEventListener('hashchange', flush, { once: true });
  void charge;
}

/* ---------- lifetime counters ---------- */

function lifetimeCard(t) {
  const big = (n) => (n >= 1e6 ? `${fmtNum(n / 1e6, 2)}M` : Math.round(n).toLocaleString());
  const cell = (value, unit, label) => `<div class="fun-life-cell"><strong class="num">${esc(value)}${unit ? `<small> ${esc(unit)}</small>` : ''}</strong><span>${esc(label)}</span></div>`;
  return `<section class="card fun-life">
    <div class="row between"><span class="subtitle">Lifetime</span>${t.first_date ? `<span class="muted small">since ${esc(parseDate(t.first_date).toLocaleDateString(undefined, { month: 'short', day: 'numeric', year: 'numeric' }))}</span>` : ''}</div>
    <div class="fun-life-main"><strong class="num">${esc(Math.round(t.calories).toLocaleString())}</strong><span>kcal eaten, over ${esc(t.food_days.toLocaleString())} logged day${t.food_days === 1 ? '' : 's'}</span></div>
    <div class="fun-life-grid">
      ${cell(fmtNum(t.protein / 1000), 'kg', 'protein eaten')}
      ${cell(big(gymW(t.volume)), gymUnit(), 'lifted')}
      ${cell(big(t.reps), '', 'reps')}
      ${cell(t.workouts.toLocaleString(), '', 'workouts')}
      ${cell(big(t.fast_hours), 'h', 'fasted')}
      ${cell(t.longest_fast_s ? fmtDur(t.longest_fast_s) : '–', '', 'longest fast')}
    </div>
  </section>`;
}

/* ---------- weekly rhythm ---------- */

function rhythmCard(r) {
  const row = (label, art, t, unit) => {
    const dots = t.weeks.map((w, i) => {
      const current = i === t.weeks.length - 1;
      const cls = w.met ? 'met' : current ? 'now' : w.value > 0 ? 'some' : '';
      const when = parseDate(w.start).toLocaleDateString(undefined, { month: 'short', day: 'numeric' });
      return `<i class="fun-dot ${cls}" title="Week of ${esc(when)}: ${esc(w.value)} ${esc(unit)}"></i>`;
    }).join('');
    return `<div class="fun-rhythm-row">
      <span class="fun-rhythm-label"><span aria-hidden="true">${art}</span> ${label}</span>
      <span class="fun-dots" role="img" aria-label="${esc(`${label}: ${t.weeks.filter((w) => w.met).length} of the last 12 weeks`)}">${dots}</span>
      <span class="fun-rhythm-run num">${t.run ? `${t.run} wk` : '·'}<small>best ${t.best}</small></span>
    </div>`;
  };
  return `<section class="card fun-rhythm">
    <div class="row between"><span class="subtitle">Rhythm · last 12 weeks</span><span class="muted small">run · best</span></div>
    ${row('Gym', '💪', r.gym, 'workouts')}
    ${row('Food', '🍽️', r.food, 'days logged')}
    ${row('Fasting', '🌙', r.fast, 'fasts')}
    <p class="muted fun-rhythm-note">Weeks, not days: gym = ${esc(r.gym.goal)}+ workouts, food = 5+ days logged or fasted, fasting = any fasted day or a timed fast of 16+ hours. Rest days and fasts never break anything. A quiet week is just a week.</p>
  </section>`;
}

/* ---------- badges ---------- */

function pips(b) {
  if (b.tiers <= 1) return '';
  return `<span class="fun-pips${b.tiers > 5 ? ' many' : ''}">${Array.from({ length: b.tiers }, (_, i) => `<i class="${i < b.tier ? 'on' : ''}" style="--c:${TIER_COLORS[i]}"></i>`).join('')}</span>`;
}

function coinHtml(b) {
  const locked = !b.tier;
  const color = b.tier ? (b.tiers > 1 ? TIER_COLORS[b.tier - 1] : 'var(--accent)') : 'var(--border)';
  const prog = locked && b.progress?.next ? Math.min(100, (b.progress.value / b.progress.next) * 100) : null;
  return `<button class="fun-coin${locked ? ' is-locked' : ''}${b.new ? ' is-new' : ''}${b.secret ? ' is-secret' : ''}" data-b="${esc(b.id)}" style="--ring:${color}"
      aria-label="${esc(locked ? `${b.name}, locked` : `${b.name}${b.tier_name ? `, ${b.tier_name}` : ''}`)}">
    <span class="fun-coin-face"><span class="fun-coin-art">${esc(locked ? (b.secret ? '❔' : b.art) : b.art)}</span></span>
    <span class="fun-coin-name">${esc(b.name)}</span>
    ${prog !== null ? `<span class="fun-coin-prog"><i style="width:${prog.toFixed(0)}%"></i></span>` : pips(b)}
  </button>`;
}

function unitText(p) {
  const v = p.unit === 'kg' && p.next >= 1000 ? `${(p.value / 1000).toLocaleString(undefined, { maximumFractionDigits: 1 })} / ${(p.next / 1000).toLocaleString()} t`
    : `${p.value.toLocaleString()} / ${p.next.toLocaleString()}${p.unit ? ` ${p.unit}` : ''}`;
  return v;
}

const shortDate = (d) => parseDate(d).toLocaleDateString(undefined, {
  day: 'numeric', month: 'short', ...(d.slice(0, 4) === todayStr().slice(0, 4) ? {} : { year: '2-digit' }),
});

function openBadge(b, data) {
  const locked = !b.tier;
  const color = b.tier ? (b.tiers > 1 ? TIER_COLORS[b.tier - 1] : 'var(--accent)') : 'var(--border)';
  const earned = b.how ? `Earned ${fmtDate(b.how.date)}` : '';
  const p = b.progress;
  const sheet = openSheet(`
    <div class="fun-badge-head">
      <button class="fun-big-coin${locked ? ' is-locked' : ''}" data-spin style="--ring:${color}" aria-label="Spin the coin">
        <span>${esc(locked ? (b.secret ? '❔' : b.art) : b.art)}</span>
      </button>
      <div class="grow">
        <div class="subtitle">${esc(b.secret ? 'Secret badge' : CATS.find(([k]) => k === b.cat)?.[1] || '')}${b.tier_name ? ` · ${esc(b.tier_name)}` : ''}</div>
        <h2 class="fun-badge-name">${esc(b.name)}</h2>
        ${earned ? `<div class="muted small">${esc(earned)}</div>` : ''}
      </div>
    </div>
    ${b.how ? `<div class="fun-how">
        <div class="subtitle">How you got it</div>
        <div><b>${esc(b.how.need)}</b></div>
        <div class="small">${b.how.note ? `${esc(fmtDate(b.how.date))}: ${esc(b.how.note)}` : 'What earned this has since been edited or removed, or a goal has changed. The badge stays yours.'}</div>
      </div>` : ''}
    ${b.flavour ? `<p class="fun-flavour">${esc(b.flavour)}</p>` : ''}
    ${b.ladder ? `<div class="fun-tiers${b.ladder.length > 5 ? ' many' : ''}">${b.ladder.map((t, i) => `<span class="fun-tier${i < b.tier ? ' on' : ''}" style="--c:${TIER_COLORS[i]}"><b>${esc(t.name)}</b><small>${esc(t.at)}</small>${t.date ? `<small class="fun-tier-date">${esc(shortDate(t.date))}</small>` : ''}</span>`).join('')}</div>` : ''}
    ${p?.next ? `<div class="fun-next">
        <div class="row between small"><span>${esc(b.hint || '')}</span></div>
        <div class="bar"><i style="--pct:${Math.min(100, (p.value / p.next) * 100).toFixed(1)};--bar-color:${b.tier ? color : 'var(--accent)'}"></i></div>
        <div class="muted small num">${esc(unitText(p))}${b.next_tier_name ? ` · ${esc(b.next_tier_name)} next` : ''}</div>
      </div>` : b.hint ? `<p class="muted small fun-riddle">${esc(b.hint)}</p>` : ''}
    ${locked && b.secret ? '<p class="muted small">Secret badges reveal themselves when you earn them. Keep using the app and one might find you.</p>' : ''}
  `);
  const coin = $('[data-spin]', sheet);
  coin.onclick = () => {
    wiggle(coin, 'spin');
    if (!locked && !calm()) burst(1, { from: coin, emoji: [b.art] });
  };
}

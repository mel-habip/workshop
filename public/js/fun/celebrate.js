// Celebration layer: canvas confetti and "cheer" cards. Both live in <body>, above everything, and never
// block input: the confetti canvas ignores pointer events, and a cheer card is a small strip at the top
// that disappears on its own and on any tap. Reduced motion (the OS setting, or localStorage
// "fun.calm" = "1") turns confetti off and makes cards fade instead of bounce.
import { esc } from '../core.js';

const COLORS = ['#34d399', '#60a5fa', '#fbbf24', '#f472b6', '#a78bfa', '#eceef2', '#fb923c'];
// Bronze, Silver, Gold, Platinum, Diamond, Mithril, Meteorite, Stardust, Antimatter, Unobtainium (names: server/fun.js).
export const TIER_COLORS = ['#d08a4c', '#c9d1dc', '#fbbf24', '#9be7f5', '#5fa8ff', '#6ee7b7', '#ff8f5c', '#f9a8d4', '#ff5d73', '#c084fc'];

/* ---------- reduced motion ---------- */

let forced = null;
const mq = window.matchMedia?.('(prefers-reduced-motion: reduce)');
export function calm() {
  if (forced !== null) return forced;
  try { if (localStorage.getItem('fun.calm') === '1') return true; } catch { /* ignore */ }
  return Boolean(mq?.matches);
}
export function setCalm(value) {
  forced = value === null || value === undefined ? null : Boolean(value);
  syncCalm();
}
function syncCalm() { document.documentElement.classList.toggle('fun-calm', calm()); }
mq?.addEventListener?.('change', syncCalm);
syncCalm();

/* ---------- confetti ---------- */

let canvas = null;
let g = null;
let parts = [];
let raf = 0;

function ensureCanvas() {
  if (canvas?.isConnected) return;
  canvas = document.createElement('canvas');
  canvas.className = 'fun-confetti';
  canvas.setAttribute('aria-hidden', 'true');
  document.body.append(canvas);
  sizeCanvas();
}
function sizeCanvas() {
  if (!canvas) return;
  const dpr = Math.min(2, window.devicePixelRatio || 1);
  canvas.width = Math.round(innerWidth * dpr);
  canvas.height = Math.round(innerHeight * dpr);
  g = canvas.getContext('2d');
  g.setTransform(dpr, 0, 0, dpr, 0, 0);
}
window.addEventListener('resize', sizeCanvas);

const rnd = (a, b) => a + Math.random() * (b - a);

function originOf(from) {
  if (from && typeof from.getBoundingClientRect === 'function' && from.isConnected) {
    const r = from.getBoundingClientRect();
    if (r.width || r.height) return { x: r.left + r.width / 2, y: r.top + r.height / 2 };
  }
  if (from && Number.isFinite(from.x)) return from;
  return { x: innerWidth / 2, y: innerHeight * 0.35 };
}

function spawn({ x, y, n, angle = -90, spread = 360, speed = [4, 8], life = [50, 80], size = [5, 9], emoji = null, emojiShare = 0, gravity = 0.22 }) {
  for (let i = 0; i < n; i++) {
    const a = ((angle + rnd(-spread / 2, spread / 2)) * Math.PI) / 180;
    const v = rnd(speed[0], speed[1]);
    const useEmoji = emoji?.length && Math.random() < emojiShare;
    parts.push({
      x, y, vx: Math.cos(a) * v, vy: Math.sin(a) * v,
      rot: rnd(0, Math.PI * 2), vr: rnd(-0.25, 0.25), flip: rnd(0, Math.PI * 2), vf: rnd(0.08, 0.2),
      size: useEmoji ? rnd(16, 24) : rnd(size[0], size[1]),
      color: COLORS[Math.floor(Math.random() * COLORS.length)],
      shape: useEmoji ? 'emoji' : Math.random() < 0.3 ? 'dot' : 'rect',
      char: useEmoji ? emoji[Math.floor(Math.random() * emoji.length)] : '',
      life: rnd(life[0], life[1]), max: 0, gravity,
    });
    parts[parts.length - 1].max = parts[parts.length - 1].life;
  }
  if (!raf) raf = requestAnimationFrame(tick);
}

let lastT = 0;
function tick(now) {
  // Time-based: a frame gap (app backgrounded, throttled tab) ends the show instead of freezing it mid-air.
  const gap = lastT ? now - lastT : 16.7;
  lastT = now;
  if (gap > 1000) parts = [];
  const step = Math.min(3, gap / 16.7);
  g.clearRect(0, 0, innerWidth, innerHeight);
  parts = parts.filter((p) => p.life > 0 && p.y < innerHeight + 40);
  for (const p of parts) {
    p.vy += p.gravity * step;
    p.vx *= 0.985 ** step;
    p.vy *= 0.985 ** step;
    p.x += p.vx * step;
    p.y += p.vy * step;
    p.rot += p.vr * step;
    p.flip += p.vf * step;
    p.life -= step;
    g.globalAlpha = Math.min(1, p.life / 18);
    g.save();
    g.translate(p.x, p.y);
    g.rotate(p.rot);
    if (p.shape === 'emoji') {
      g.font = `${p.size}px system-ui, "Segoe UI Emoji", "Noto Color Emoji", sans-serif`;
      g.textAlign = 'center';
      g.textBaseline = 'middle';
      g.fillText(p.char, 0, 0);
    } else if (p.shape === 'dot') {
      g.fillStyle = p.color;
      g.beginPath();
      g.arc(0, 0, p.size / 2.4, 0, Math.PI * 2);
      g.fill();
    } else {
      g.scale(1, Math.cos(p.flip)); // paper flutter
      g.fillStyle = p.color;
      g.fillRect(-p.size / 2, -p.size / 4, p.size, p.size / 2);
    }
    g.restore();
  }
  g.globalAlpha = 1;
  if (parts.length) {
    raf = requestAnimationFrame(tick);
  } else {
    raf = 0;
    lastT = 0;
    canvas?.remove();
    canvas = null;
  }
}
// Leaving the app mid-celebration: drop the confetti so nothing is left hanging on return.
document.addEventListener('visibilitychange', () => { if (document.visibilityState === 'hidden') parts = []; });

/**
 * Confetti scaled to the achievement. level 1: a small pop at `from`; 2: a fountain; 3: two cannons
 * from the bottom corners plus an emoji rain. `emoji` mixes themed emoji into the paper.
 */
export function burst(level = 1, { from = null, emoji = null } = {}) {
  if (calm() || document.visibilityState === 'hidden') return;
  ensureCanvas();
  const o = originOf(from);
  if (level <= 1) {
    spawn({ ...o, n: 18, speed: [2.5, 6], life: [35, 55], size: [4, 7], emoji, emojiShare: 0.25, gravity: 0.16 });
  } else if (level === 2) {
    spawn({ ...o, n: 54, angle: -90, spread: 110, speed: [6, 12], life: [70, 105], emoji, emojiShare: 0.15 });
  } else {
    const h = innerHeight;
    spawn({ x: -10, y: h * 0.85, n: 70, angle: -62, spread: 34, speed: [13, 20], life: [90, 130], emoji, emojiShare: 0.08 });
    spawn({ x: innerWidth + 10, y: h * 0.85, n: 70, angle: -118, spread: 34, speed: [13, 20], life: [90, 130], emoji, emojiShare: 0.08 });
    if (emoji?.length) {
      setTimeout(() => {
        for (let i = 0; i < 10; i++) spawn({ x: rnd(20, innerWidth - 20), y: -20, n: 1, angle: 90, spread: 30, speed: [1, 3], life: [140, 180], emoji, emojiShare: 1, gravity: 0.06 });
      }, 250);
    }
    try { navigator.vibrate?.([16, 50, 16]); } catch { /* not supported */ }
  }
}

/* ---------- cheer cards ---------- */

const queue = [];
let current = null;

function root() {
  let el = document.getElementById('fun-root');
  if (!el) {
    el = document.createElement('div');
    el.id = 'fun-root';
    el.setAttribute('aria-live', 'polite');
    document.body.append(el);
  }
  return el;
}

/**
 * Show a small card at the top. { title, text, art, level, eyebrow, tier, onTap, ms }.
 * Cards queue; at most a few are kept so a burst of news never turns into a slideshow.
 */
export function cheer(card) {
  if (queue.length >= 4) queue.splice(3);
  const level = card.level || 1;
  if (level >= 2) {
    // Something just happened: it goes ahead of passive news (recaps, fortunes), which waits or is dropped.
    const at = queue.findIndex((c) => (c.level || 1) < level);
    queue.splice(at < 0 ? queue.length : at, 0, card);
    if (current && current._level < level && current._passive) current._close();
  } else {
    queue.push(card);
  }
  pump();
}

function pump() {
  if (current || !queue.length) return;
  const c = queue.shift();
  const el = document.createElement('div');
  const level = c.level || 1;
  el.className = `fun-cheer l${level}${c.tier ? ' is-badge' : ''}`;
  if (c.tier) el.style.setProperty('--tier', TIER_COLORS[Math.min(TIER_COLORS.length, c.tier) - 1]);
  el.setAttribute('role', 'status');
  el.innerHTML = `
    <span class="fun-cheer-art">${esc(c.art || '🎉')}</span>
    <span class="fun-cheer-body">
      ${c.eyebrow ? `<span class="fun-cheer-eyebrow">${esc(c.eyebrow)}</span>` : ''}
      ${c.title ? `<strong class="fun-cheer-title">${esc(c.title)}</strong>` : ''}
      ${c.text ? `<span class="fun-cheer-text">${esc(c.text)}</span>` : ''}
    </span>`;
  const ms = c.ms || (level >= 3 ? 5200 : level === 2 ? 4200 : 3200) + Math.min(2500, (c.text || '').length * 18);
  let timer = setTimeout(() => close(), ms);
  const close = () => {
    clearTimeout(timer);
    if (!el.isConnected) return;
    el.classList.add('is-out');
    setTimeout(() => { el.remove(); if (current === el) current = null; pump(); }, calm() ? 120 : 220);
  };
  el.addEventListener('click', () => { c.onTap?.(); close(); });
  // Holding a finger on the card keeps it up for reading; letting go restarts a short timer.
  el.addEventListener('pointerdown', () => clearTimeout(timer));
  el.addEventListener('pointerup', () => { clearTimeout(timer); timer = setTimeout(close, 1800); });
  el._level = level;
  el._passive = level === 1;
  el._close = close;
  current = el;
  root().append(el);
}

/** Remove every card now (used when a screen wants a clean slate). */
export function clearCheers() {
  queue.length = 0;
  for (const el of document.querySelectorAll('.fun-cheer')) el.remove();
  current = null;
}

/** A tiny one-off animation on an element (CSS class `fun-anim-<name>`), removed when it ends. */
export function wiggle(el, name = 'jelly') {
  if (!el || calm()) return;
  el.classList.remove(`fun-anim-${name}`);
  void el.offsetWidth; // restart the animation
  el.classList.add(`fun-anim-${name}`);
  el.addEventListener('animationend', () => el.classList.remove(`fun-anim-${name}`), { once: true });
}

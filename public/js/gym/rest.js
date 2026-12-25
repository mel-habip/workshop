// Rest timer: a compact bar above the tab bar. State is an absolute end time kept in localStorage, so the
// countdown survives re-renders, screen changes, reloads and the phone sleeping (no tick counting).
import { api, esc, navigate } from '../core.js';
import { fmtClock } from './common.js';

const KEY = 'gym.rest';
let state = null; // { endsAt, duration, label, href }
let bar = null;
let interval = null;
let doneTimer = null;

function save() {
  try {
    if (state) localStorage.setItem(KEY, JSON.stringify(state));
    else localStorage.removeItem(KEY);
  } catch { /* private mode: timer still works for this page */ }
}

// The page may be asleep when the rest ends, so the server is asked to send a notification then (server/notify.js; it does nothing
// when notifications are off). Only the latest state counts: a call in progress is followed by at most one more.
let telling = false;
let again = false;
async function tellServer() {
  if (telling) { again = true; return; }
  telling = true;
  do {
    again = false;
    const left = state ? (state.endsAt - Date.now()) / 1000 : 0;
    const id = Number(/^#workout\/(\d+)$/.exec(state?.href || '')?.[1]) || null;
    try {
      await api('PUT', '/api/notify/rest', left > 0 ? { seconds: left, label: state.label || '', workout_id: id } : { seconds: null });
    } catch (err) {
      console.warn('Rest alert not set:', err); // the timer on screen works without it
    }
  } while (again);
  telling = false;
}
/** Back in the app: the "Rest over" notification has done its job. */
async function clearAlert() {
  try {
    const reg = await navigator.serviceWorker?.getRegistration();
    for (const n of (await reg?.getNotifications({ tag: 'rest' })) || []) n.close();
  } catch { /* not supported */ }
}

function ensureBar() {
  if (bar?.isConnected) return bar;
  bar = document.createElement('div');
  bar.className = 'rest-bar';
  bar.setAttribute('role', 'timer');
  bar.innerHTML = `
    <i class="rest-fill" data-fill></i>
    <button class="rest-btn" data-r="-15" aria-label="15 seconds less">−15</button>
    <button class="rest-mid" data-go aria-label="Open workout"><span class="rest-time num" data-time></span><span class="rest-label" data-label></span></button>
    <button class="rest-btn" data-r="15" aria-label="15 seconds more">+15</button>
    <button class="rest-btn rest-skip" data-r="skip">Skip</button>`;
  bar.addEventListener('click', (e) => {
    const b = e.target.closest('button');
    if (!b) return;
    if (b.dataset.go !== undefined) { if (state?.href && location.hash !== state.href) navigate(state.href); return; }
    if (b.dataset.r === 'skip') { stopRest(); return; }
    adjustRest(Number(b.dataset.r));
  });
  document.body.append(bar);
  return bar;
}

function hide() {
  clearInterval(interval);
  interval = null;
  clearTimeout(doneTimer);
  bar?.remove();
  bar = null;
  document.body.classList.remove('has-rest');
}

function paint() {
  if (!state) return;
  const left = state.endsAt - Date.now();
  if (left <= 0) { finish(left); return; }
  const b = ensureBar();
  b.classList.remove('done');
  b.querySelector('[data-time]').textContent = fmtClock(left + 999); // round up: 0:01 until it truly ends
  b.querySelector('[data-label]').textContent = state.label || 'Rest';
  b.querySelector('[data-fill]').style.width = `${Math.min(100, (left / (state.duration * 1000)) * 100)}%`;
}

function finish(left) {
  const late = -left;
  const label = state?.label;
  state = null;
  save();
  clearInterval(interval);
  interval = null;
  // Coming back from sleep long after the end: just clear it, no buzz.
  if (late > 15000) { hide(); return; }
  try { navigator.vibrate?.([250, 120, 250]); } catch { /* not supported */ }
  const b = ensureBar();
  b.classList.add('done');
  b.querySelector('[data-time]').textContent = 'Rest over';
  b.querySelector('[data-label]').innerHTML = esc(label || '');
  b.querySelector('[data-fill]').style.width = '0%';
  clearTimeout(doneTimer);
  doneTimer = setTimeout(hide, 4000);
}

function run() {
  document.body.classList.add('has-rest');
  clearTimeout(doneTimer);
  paint();
  if (!interval) interval = setInterval(paint, 250);
}

export function startRest(seconds, label = '', href = '') {
  state = { endsAt: Date.now() + seconds * 1000, duration: seconds, label, href };
  save();
  run();
  tellServer();
  clearAlert();
}

export function adjustRest(deltaSeconds) {
  if (!state) return;
  state.endsAt += deltaSeconds * 1000;
  const left = (state.endsAt - Date.now()) / 1000;
  if (left > state.duration) state.duration = Math.ceil(left);
  save();
  paint();
  tellServer();
}

export function stopRest() {
  const running = Boolean(state);
  state = null;
  save();
  hide();
  if (running) tellServer();
}

export const restActive = () => Boolean(state);

/** Pick up a timer started before a reload. Called once at startup. */
export function resumeRest() {
  let saved = null;
  try { saved = JSON.parse(localStorage.getItem(KEY) || 'null'); } catch { /* ignore */ }
  if (!saved || typeof saved.endsAt !== 'number') return;
  state = saved;
  if (state.endsAt - Date.now() < -15000) { stopRest(); return; }
  run();
}

document.addEventListener('visibilitychange', () => {
  if (document.hidden) return;
  if (state) paint();
  clearAlert();
});
resumeRest();

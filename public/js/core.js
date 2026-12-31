// Shared helpers for every screen. Screens import from here instead of re-implementing these.
import { fromKg, toKg } from './units.js';

/** Call the JSON API. Throws an Error whose message is safe to show to the user. */
export async function api(method, path, body) {
  let res;
  try {
    res = await fetch(path, {
      method,
      headers: body === undefined ? undefined : { 'Content-Type': 'application/json' },
      body: body === undefined ? undefined : JSON.stringify(body),
    });
  } catch {
    throw new Error("Can't reach the server. Check that Tailscale is connected.");
  }
  let data = null;
  try { data = await res.json(); } catch { /* empty or non-JSON body */ }
  if (!res.ok) throw new Error(data?.error || `Something went wrong (${res.status}).`);
  return data;
}

/** Escape text for use inside innerHTML or an attribute. */
export function esc(value) {
  return String(value ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
}

export const $ = (selector, root = document) => root.querySelector(selector);
export const $$ = (selector, root = document) => [...root.querySelectorAll(selector)];

/* ---------- Dates (local calendar days as YYYY-MM-DD) ---------- */

export function toDateStr(d) {
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
}
export const todayStr = () => toDateStr(new Date());
export function parseDate(str) {
  const [y, m, d] = str.split('-').map(Number);
  return new Date(y, m - 1, d);
}
export function addDays(str, n) {
  const d = parseDate(str);
  d.setDate(d.getDate() + n);
  return toDateStr(d);
}
/** "Today", "Yesterday", or "Mon, Dec 14". */
export function fmtDate(str) {
  const today = todayStr();
  if (str === today) return 'Today';
  if (str === addDays(today, -1)) return 'Yesterday';
  const d = parseDate(str);
  const opts = { weekday: 'short', month: 'short', day: 'numeric' };
  if (d.getFullYear() !== new Date().getFullYear()) opts.year = 'numeric';
  return d.toLocaleDateString(undefined, opts);
}

/** Trim trailing zeros: 135 -> "135", 42.5 -> "42.5". */
export function fmtNum(n, digits = 1) {
  if (n === null || n === undefined || n === '') return '';
  return String(Math.round(Number(n) * 10 ** digits) / 10 ** digits);
}

/* ---------- Toasts ---------- */

/** `undo`: adds an Undo button and keeps the toast up longer. */
export function toast(message, { error = false, undo = null } = {}) {
  const el = document.createElement('div');
  el.className = `toast${error ? ' error' : ''}`;
  el.textContent = message;
  if (undo) {
    const b = document.createElement('button');
    b.className = 'toast-undo';
    b.textContent = 'Undo';
    b.onclick = () => { el.remove(); undo(); };
    el.append(b);
  }
  $('#toast-root').append(el);
  setTimeout(() => el.remove(), undo ? 7000 : error ? 5000 : 2200);
}
/** Run an async action and show its error as a toast. Returns undefined on failure. */
export async function attempt(fn) {
  try {
    return await fn();
  } catch (err) {
    console.error(err);
    toast(err.message || 'Something went wrong.', { error: true });
    return undefined;
  }
}

/* ---------- Bottom sheets ---------- */

/**
 * Open a bottom sheet with the given inner HTML. Returns the .sheet element so the caller can wire
 * up events. Closes on backdrop tap unless `sticky` (for a sheet with work in it that a stray tap must not end);
 * `onClose` runs however it closes.
 */
export function openSheet(html, { onClose, sticky = false } = {}) {
  closeSheet();
  const backdrop = document.createElement('div');
  backdrop.className = 'sheet-backdrop';
  backdrop.innerHTML = `<div class="sheet" role="dialog" aria-modal="true"><div class="sheet-handle"></div>${html}</div>`;
  backdrop.addEventListener('click', (e) => { if (e.target === backdrop && !sticky) closeSheet(); });
  backdrop._onClose = onClose;
  $('#sheet-root').append(backdrop);
  return backdrop.firstElementChild;
}
export function closeSheet() {
  for (const el of $$('#sheet-root .sheet-backdrop')) {
    el.remove();
    el._onClose?.();
  }
}
/** Ask a yes/no question in a sheet. Resolves true when confirmed. */
export function confirmSheet(message, { confirmLabel = 'Delete', danger = true } = {}) {
  return new Promise((resolve) => {
    let answer = false;
    const sheet = openSheet(
      `<p>${esc(message)}</p>
       <div class="row">
         <button class="btn grow" data-no>Cancel</button>
         <button class="btn grow ${danger ? 'btn-danger' : 'btn-primary'}" data-yes>${esc(confirmLabel)}</button>
       </div>`,
      { onClose: () => resolve(answer) },
    );
    $('[data-no]', sheet).onclick = closeSheet;
    $('[data-yes]', sheet).onclick = () => { answer = true; closeSheet(); };
  });
}

/* ---------- Settings cache ---------- */

let settingsCache = null;
export async function getSettings() {
  settingsCache ??= await api('GET', '/api/settings');
  return settingsCache;
}
export async function updateSettings(patch) {
  settingsCache = await api('PUT', '/api/settings', patch);
  return settingsCache;
}

/* ---------- Weight units (stored and sent in kg; see units.js) ---------- */

// main.js loads the settings before drawing a screen, so these are safe to call while rendering.
export const gymUnit = () => settingsCache?.weight_unit || 'lb';
export const bodyUnit = () => settingsCache?.body_unit || 'kg';
export const gymW = (kg) => fromKg(kg, gymUnit()); // stored kg -> gym number
export const gymKg = (v) => toKg(v, gymUnit());    // typed gym number -> kg
export const bodyW = (kg) => fromKg(kg, bodyUnit());
export const bodyKg = (v) => toKg(v, bodyUnit());

/** Health score 1-10 -> badge class. */
export function healthClass(score) {
  if (score === null || score === undefined) return '';
  return score >= 7 ? 'good' : score >= 4 ? 'ok' : 'bad';
}

export function navigate(hash) {
  location.hash = hash;
}

/**
 * Gamification hook (public/js/fun/): celebrations, badges, little extras. Fire-and-forget: it loads
 * lazily, never throws and never delays the caller. Delete this and its one-line calls to remove the feature.
 */
export function fun(event, ...args) {
  return import('./fun/index.js').then((m) => m.on(event, ...args)).catch((err) => console.warn('fun:', err));
}

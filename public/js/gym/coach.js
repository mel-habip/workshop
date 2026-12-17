// Coach's review (AI, on tap only). Opening the sheet shows the last review from the database (no AI);
// "Get my review" / "Refresh" asks the server to digest the last 8 weeks and call the model once.
import { api, esc, $, attempt, openSheet, todayStr, fmtDate } from '../core.js';
import { plural } from './common.js';

const SECTIONS = [
  ['going_well', 'Going well', 'up'],
  ['stalling', 'Stalling', 'warn'],
  ['neglected', 'Neglected', 'muted'],
  ['next_session', 'Next session', 'next'],
];

/** onChange() runs when the sheet closes after a fresh review was made (so the home row can update). */
export async function openCoach({ onChange } = {}) {
  const state = { changed: false };
  const sheet = openSheet('<div class="row"><div class="spinner muted"></div><span class="muted">Finding the coach</span></div>', {
    onClose: () => { if (state.changed) onChange?.(); },
  });
  const data = await attempt(() => api('GET', '/api/gym/coach'));
  if (!sheet.isConnected) return;
  paint(sheet, data || { review: null }, state);
}

function paint(sheet, c, state) {
  const r = c.review;
  sheet.innerHTML = `
    <div class="sheet-handle"></div>
    ${r ? `
      <div class="g-coach-top">
        <div class="grow">
          <div class="subtitle">Coach · ${esc(fmtDate(c.ref_date))}</div>
          <h2 class="g-coach-head">${esc(r.headline)}</h2>
        </div>
        <button class="btn g-coach-refresh" data-ask>Refresh</button>
      </div>
      ${c.workouts_since ? `<div class="muted small">${plural(c.workouts_since, 'workout')} logged since this review.</div>` : ''}
      <div class="g-coach">${SECTIONS.filter(([k]) => r[k]?.length).map(([k, label, tone]) => `
        <section class="g-coach-sec ${tone}">
          <div class="subtitle">${label}</div>
          <${k === 'next_session' ? 'ol' : 'ul'}>${r[k].map((t) => `<li>${esc(t)}</li>`).join('')}</${k === 'next_session' ? 'ol' : 'ul'}>
        </section>`).join('')}
      </div>`
    : `
      <h2 class="g-sheet-title">Coach</h2>
      <p class="muted small">Reads your last 8 weeks (top sets, plateaus, sets per muscle, records, body weight, gaps) and writes a short review with what to do next session. One AI call per tap, a fraction of a cent.</p>
      <button class="btn btn-primary btn-block" data-ask>Get my review</button>`}`;
  const ask = $('[data-ask]', sheet);
  ask.onclick = async () => {
    ask.disabled = true;
    const label = ask.textContent;
    ask.innerHTML = '<span class="spinner"></span>';
    const fresh = await attempt(() => api('POST', '/api/gym/coach', { today: todayStr() }));
    if (!sheet.isConnected) return;
    if (fresh) { state.changed = true; paint(sheet, fresh, state); }
    else { ask.disabled = false; ask.textContent = label; }
  };
}

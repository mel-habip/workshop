// Hash router. Each screen module exports render(view, params).
import { $, $$, closeSheet, toast, fun, getSettings } from './core.js';

const routes = {
  food: { tab: 'food', load: () => import('./food.js').then((m) => m.render) },
  gym: { tab: 'gym', load: () => import('./gym.js').then((m) => m.render) },
  workout: { tab: 'gym', load: () => import('./gym.js').then((m) => m.renderWorkout) },
  exercise: { tab: 'gym', load: () => import('./gym.js').then((m) => m.renderExercise) },
  exercises: { tab: 'gym', load: () => import('./gym.js').then((m) => m.renderLibrary) },
  routines: { tab: 'gym', load: () => import('./gym.js').then((m) => m.renderRoutines) },
  chat: { tab: 'chat', load: () => import('./assistant.js').then((m) => m.render) },
  trade: { tab: 'trade', load: () => import('./trading.js').then((m) => m.render) },
  settings: { tab: 'settings', load: () => import('./settings.js').then((m) => m.render) },
  trophies: { tab: null, load: () => import('./fun/trophies.js').then((m) => m.render) },
  xp: { tab: null, load: () => import('./fun/xp.js').then((m) => m.render) },
};

let renderToken = 0;

async function route() {
  const [name, ...params] = location.hash.replace(/^#/, '').split('/');
  const target = routes[name];
  if (!target) {
    location.replace('#food');
    return;
  }
  closeSheet();
  for (const a of $$('.tabbar a')) a.classList.toggle('active', a.dataset.tab === target.tab);

  const token = ++renderToken;
  const view = $('#view');
  try {
    // Settings first: screens need the weight units while drawing. A failure shows up in the screen's own calls.
    const [render] = await Promise.all([target.load(), getSettings().catch(() => null)]);
    if (token !== renderToken) return; // a newer navigation won
    view.replaceChildren();
    window.scrollTo(0, 0);
    await render(view, params);
  } catch (err) {
    console.error(err);
    if (token !== renderToken) return;
    view.innerHTML = '<div class="empty">This screen could not be loaded.</div>';
    toast(err.message || 'Something went wrong.', { error: true });
  }
}

window.addEventListener('hashchange', route);
route();
setTimeout(() => fun('boot'), 800); // gamification: retro badges, yesterday's recap, seasonal touches

// A rest timer that was running before a reload shows up again on any screen.
try {
  if (localStorage.getItem('gym.rest')) import('./gym/rest.js');
} catch { /* storage unavailable */ }

// Tells the server the app is in use (reminders) and keeps the push subscription fresh.
const checkIn = () => import('./notify.js').then((m) => m.checkIn()).catch(() => {});
setTimeout(checkIn, 1500);
document.addEventListener('visibilitychange', () => { if (document.visibilityState === 'visible') checkIn(); });

if ('serviceWorker' in navigator) {
  navigator.serviceWorker.register('/sw.js').catch(() => {});
}

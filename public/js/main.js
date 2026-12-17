// Hash router. Each screen module exports render(view, params).
import { $, $$, closeSheet, toast } from './core.js';

const routes = {
  food: { tab: 'food', load: () => import('./food.js').then((m) => m.render) },
  gym: { tab: 'gym', load: () => import('./gym.js').then((m) => m.render) },
  workout: { tab: 'gym', load: () => import('./gym.js').then((m) => m.renderWorkout) },
  exercise: { tab: 'gym', load: () => import('./gym.js').then((m) => m.renderExercise) },
  exercises: { tab: 'gym', load: () => import('./gym.js').then((m) => m.renderLibrary) },
  routines: { tab: 'gym', load: () => import('./gym.js').then((m) => m.renderRoutines) },
  settings: { tab: 'settings', load: () => import('./settings.js').then((m) => m.render) },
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
    const render = await target.load();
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

// A rest timer that was running before a reload shows up again on any screen.
try {
  if (localStorage.getItem('gym.rest')) import('./gym/rest.js');
} catch { /* storage unavailable */ }

if ('serviceWorker' in navigator) {
  navigator.serviceWorker.register('/sw.js').catch(() => {});
}

// Paper trading screens (#trade/...). Thin router: each section lives in ./trading/.
import { esc } from './core.js';

const SECTIONS = [
  ['', 'Overview'], ['holdings', 'My holdings'], ['feed', 'Feed'], ['memory', 'Memory'], ['trades', 'Trades'],
  ['playbook', 'Playbook'], ['spend', 'Spending'], ['sources', 'Sources'],
];
// Detail screens light up the chip of the list they came from.
const PARENT = { check: 'feed', note: 'memory' };

const SCREENS = {
  '': () => import('./trading/overview.js').then((m) => m.render),
  holdings: () => import('./trading/holdings.js').then((m) => m.render),
  feed: () => import('./trading/feed.js').then((m) => m.renderFeed),
  check: () => import('./trading/check.js').then((m) => m.renderCheck),
  memory: () => import('./trading/memory.js').then((m) => m.renderMemory),
  note: () => import('./trading/memory.js').then((m) => m.renderNote),
  trades: () => import('./trading/trades.js').then((m) => m.render),
  playbook: () => import('./trading/playbook.js').then((m) => m.render),
  spend: () => import('./trading/spend.js').then((m) => m.render),
  sources: () => import('./trading/sources.js').then((m) => m.render),
};

export async function render(view, params = []) {
  const [name = '', ...rest] = params;
  const screen = SCREENS[name] ? name : '';
  const active = PARENT[screen] ?? screen;
  view.innerHTML = `
    <nav class="t-nav chips" aria-label="Trading sections">${SECTIONS.map(([k, label]) =>
      `<a class="chip t-chip${k === active ? ' active' : ''}" href="#trade${k ? `/${k}` : ''}">${esc(label)}</a>`).join('')}</nav>
    <div class="t-body stack"><p class="empty">Loading...</p></div>`;
  const nav = view.querySelector('.t-nav');
  const on = nav.querySelector('.active');
  if (on) nav.scrollLeft = on.offsetLeft - (nav.clientWidth - on.offsetWidth) / 2;
  const body = view.querySelector('.t-body');
  const fn = await SCREENS[screen]();
  if (body.isConnected) await fn(body, rest);
}

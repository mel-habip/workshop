// Feed of every check, newest first.
import { api, esc, $, $$, attempt } from '../core.js';
import { when, cost, count, cash, BOOKS, dot, headlineOf, isReview, checkHref, PROFESSOR_TAG, empty } from './common.js';

// Filtering happens on the server (status=trades | problems), so paging stays correct.
const FILTERS = {
  all: ['All', 'No checks yet. Turn the bot on or tap Check now.'],
  trades: ['Trades', 'No check has filled an order yet.'],
  problems: ['Errors & skipped', 'No errors or skipped checks.'],
};
let filter = 'all';

export async function renderFeed(body) {
  body.innerHTML = `
    <div class="chips">${Object.entries(FILTERS).map(([k, [label]]) => `<button class="chip t-chip" data-f="${k}">${esc(label)}</button>`).join('')}</div>
    <div class="card t-listcard" id="t-list"></div>
    <button class="btn btn-block" id="t-more" hidden>Load more</button>`;
  const list = $('#t-list', body);
  const moreBtn = $('#t-more', body);
  let checks = [];
  let seq = 0;

  async function fetchPage(append) {
    const mine = ++seq;
    const p = new URLSearchParams({ limit: 30 });
    if (filter !== 'all') p.set('status', filter);
    if (append) p.set('before', checks[checks.length - 1].id);
    const res = await api('GET', `/api/trading/checks?${p}`);
    if (mine !== seq || !body.isConnected) return; // a newer filter won
    checks = append ? checks.concat(res.checks) : res.checks;
    list.innerHTML = checks.length ? checks.map(row).join('') : empty(FILTERS[filter][1]);
    moreBtn.hidden = !(res.has_more && res.checks.length);
  }

  async function show() {
    for (const b of $$('[data-f]', body)) b.classList.toggle('active', b.dataset.f === filter);
    checks = [];
    list.innerHTML = empty('Loading...');
    moreBtn.hidden = true;
    try {
      await fetchPage(false);
    } catch (err) {
      list.innerHTML = `<p class="empty t-down">${esc(err.message)}</p>`;
    }
  }

  for (const b of $$('[data-f]', body)) b.onclick = () => { filter = b.dataset.f; show(); };
  moreBtn.onclick = () => attempt(async () => {
    moreBtn.disabled = true;
    try { await fetchPage(true); } finally { moreBtn.disabled = false; }
  });
  await show();
}

function row(c) {
  const review = isReview(c);
  const pots = BOOKS.filter((b) => c[`equity_${b}`] != null).map((b) => cash(c[`equity_${b}`], b, 0)).join(' / ');
  const meta = [
    when(c.started_at),
    c.kind === 'manual' ? 'by you' : '',
    c.mode === 'research' && !review ? 'research only' : '',
    c.searches ? count(c.searches, 'search', 'searches') : '',
    c.fetches ? count(c.fetches, 'page') : '',
    c.orders ? count(c.orders, 'order') : '',
    review ? '' : cost(c.cost_usd),
    pots,
  ].filter(Boolean).join(' · ');
  const problem = c.status === 'error' || c.status === 'skipped';
  return `
    <a class="list-item t-item t-top ${problem ? `t-${esc(c.status)}` : ''}" href="${checkHref(c)}">
      ${dot(c.status)}
      <span class="grow">
        <span class="t-clamp">${problem ? `<b class="t-tag ${esc(c.status)}">${c.status === 'error' ? 'Error' : 'Skipped'}</b> ` : ''}${review ? `${PROFESSOR_TAG} ` : ''}${esc(headlineOf(c))}</span>
        ${review && c.summary ? `<span class="small t-clamp">${esc(c.summary)}</span>` : ''}
        ${problem && c.error ? `<span class="small t-clamp ${c.status === 'error' ? 't-down' : 't-warn'}">${esc(c.error)}</span>` : ''}
        <span class="muted t-meta">${esc(meta)}</span>
      </span>
    </a>`;
}

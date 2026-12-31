// Every paper order, filled and rejected.
import { api, esc, $, $$, attempt } from '../core.js';
import { load, when, shares, tone, empty, BOOKS, CUR, POT, bookOf, cash } from './common.js';

const FILTERS = [['', 'All'], ...BOOKS.map((b) => [b, `${POT[b]} ${CUR[b]}`])];
let filter = '';
const bookFor = (o) => o.book ?? bookOf(o.symbol);

export async function render(body) {
  const first = await load(body, '/api/trading/orders?limit=100', () => render(body));
  if (!first || !body.isConnected) return;
  let orders = first.orders;
  let more = orders.length === 100;
  body.innerHTML = `
    <p class="muted small">Paper orders only: simulated, placed and recorded by plain code, not by the AI.</p>
    <div class="chips">${FILTERS.map(([k, label]) => `<button class="chip t-chip" data-f="${k}">${esc(label)}</button>`).join('')}</div>
    <div id="t-list" class="stack"></div>
    <button class="btn btn-block" id="t-more" hidden>Load more</button>`;
  const paint = () => {
    for (const b of $$('[data-f]', body)) b.classList.toggle('active', b.dataset.f === filter);
    const shown = orders.filter((o) => !filter || bookFor(o) === filter);
    $('#t-list', body).innerHTML = shown.length ? shown.map(card).join('')
      : empty(!orders.length ? 'No orders yet. It only trades when it has a written reason to.'
        : `No ${CUR[filter]} orders${more ? ' among the newest. Load more to look further back' : ' yet'}.`);
    $('#t-more', body).hidden = !more;
  };
  $('#t-more', body).onclick = () => attempt(async () => {
    const res = await api('GET', `/api/trading/orders?limit=100&before=${encodeURIComponent(orders[orders.length - 1].id)}`);
    orders = orders.concat(res.orders);
    more = res.orders.length === 100;
    paint();
  });
  for (const b of $$('[data-f]', body)) b.onclick = () => { filter = b.dataset.f; paint(); };
  paint();
}

function card(o) {
  const no = o.status === 'rejected';
  const side = o.side === 'sell' ? 'sell' : 'buy';
  const book = bookFor(o);
  return `
    <section class="card stack t-tight${no ? ' t-muted' : ''}">
      <div class="row between">
        <span><span class="t-tag ${no ? '' : side}">${esc(side)}</span> <b>${esc(o.symbol)}</b> <span class="t-tag">${esc(o.currency ?? book.toUpperCase())}</span> <span class="num">${esc(shares(o.shares))}${o.price != null ? ` × ${esc(cash(o.price, book))}` : ' shares'}</span></span>
        <span class="muted small">${esc(when(o.at))}</span>
      </div>
      ${no ? `<p class="small t-wrap t-warn">Rejected: ${esc(o.reject_reason)}</p>`
        : o.fee || o.realized_pnl != null ? `<p class="small num">${[
          o.fee ? `<span class="muted">Fee ${esc(cash(o.fee, book))}</span>` : '',
          o.realized_pnl != null ? `<span class="${tone(o.realized_pnl)}">${o.realized_pnl >= 0 ? 'Made' : 'Lost'} ${esc(cash(Math.abs(o.realized_pnl), book))} on this sale</span>` : '',
        ].filter(Boolean).join(' · ')}</p>` : ''}
      <div class="row t-orderfoot">
        ${o.thesis || o.exit_plan ? `<details class="t-why grow"><summary>Why, and when to sell</summary>
          ${o.thesis ? `<p class="small t-wrap"><span class="muted">Reason (thesis):</span> ${esc(o.thesis)}</p>` : ''}
          ${o.exit_plan ? `<p class="small t-wrap"><span class="muted">Exit plan:</span> ${esc(o.exit_plan)}</p>` : ''}
          ${o.confidence != null ? `<p class="small muted">${Math.round(o.confidence * 100)}% sure when it decided</p>` : ''}
        </details>` : '<span class="grow"></span>'}
        ${o.check_id ? `<a class="t-link small t-tap" href="#trade/check/${esc(o.check_id)}">Check &#8250;</a>` : ''}
      </div>
    </section>`;
}

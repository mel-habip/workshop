// Every paper order: filled, rejected, waiting for an opening price, or cancelled.
import { api, esc, $, $$, attempt } from '../core.js';
import { load, when, shares, tone, empty, BOOKS, CUR, POT, bookOf, cash } from './common.js';

// Waiting orders are asked for on their own, so an old one is never missed; the pots are picked out of the loaded list.
const FILTERS = [['', 'All'], ['pending', 'Pending'], ...BOOKS.map((b) => [b, `${POT[b]} ${CUR[b]}`])];
const NONE = { '': 'No orders yet. It only trades when it has a written reason to.', pending: 'No orders are waiting.' };
const PAGE = 100;
let filter = '';
const bookFor = (o) => o.book ?? bookOf(o.symbol);
const listPath = () => `/api/trading/orders?limit=${PAGE}${filter === 'pending' ? '&status=pending' : ''}`;

export async function render(body, [asked] = []) {
  if (asked === 'pending') filter = 'pending';
  const first = await load(body, listPath(), () => render(body));
  if (!first || !body.isConnected) return;
  let orders = first.orders;
  let more = orders.length === PAGE;
  body.innerHTML = `
    <p class="muted small">Paper orders only: simulated, placed and recorded by plain code, not by the AI.</p>
    <div class="chips">${FILTERS.map(([k, label]) => `<button class="chip t-chip" data-f="${k}">${esc(label)}</button>`).join('')}</div>
    <div id="t-list" class="stack"></div>
    <button class="btn btn-block" id="t-more" hidden>Load more</button>`;
  const paint = () => {
    for (const b of $$('[data-f]', body)) b.classList.toggle('active', b.dataset.f === filter);
    const shown = orders.filter((o) => !BOOKS.includes(filter) || bookFor(o) === filter);
    $('#t-list', body).innerHTML = shown.length ? shown.map(card).join('')
      : empty(NONE[filter] ?? (orders.length ? `No ${CUR[filter]} orders${more ? ' among the newest. Load more to look further back' : ' yet'}.` : NONE['']));
    $('#t-more', body).hidden = !more;
  };
  $('#t-more', body).onclick = () => attempt(async () => {
    const mine = filter;
    const res = await api('GET', `${listPath()}&before=${encodeURIComponent(orders[orders.length - 1].id)}`);
    if (mine !== filter) return;
    orders = orders.concat(res.orders);
    more = res.orders.length === PAGE;
    paint();
  });
  for (const b of $$('[data-f]', body)) {
    b.onclick = () => attempt(async () => {
      const before = filter;
      filter = b.dataset.f;
      if (before !== filter && [before, filter].includes('pending')) {
        const mine = filter;
        const res = await api('GET', listPath());
        if (mine !== filter) return; // another chip was tapped meanwhile
        orders = res.orders;
        more = orders.length === PAGE;
      }
      paint();
    });
  }
  paint();
}

/** What happened to the order, as HTML lines. */
function outcome(o, book) {
  const line = (text, cls = 'muted') => `<p class="small t-wrap ${cls}">${esc(text)}</p>`;
  if (o.status === 'pending') return line(`Waiting for ${o.pricing === 'delayed' ? 'the price from when it was placed, which arrives about 15 minutes later' : 'the next opening price'}.${o.reserved_cash ? ` ${cash(o.reserved_cash, book)} is reserved.` : ''}`);
  const placed = o.settled_check ? `Placed ${when(o.placed_at)}` : '';
  if (o.status === 'rejected') return `${placed ? line(`${placed}.`) : ''}${line(`Rejected: ${o.reject_reason}`, 't-warn')}`;
  if (o.status === 'cancelled') return `${line(`${placed}.`)}${line(`Cancelled: ${o.cancel_reason}`, 't-warn')}`;
  const money = [
    o.fee ? `<span class="muted">Fee ${esc(cash(o.fee, book))}</span>` : '',
    o.realized_pnl != null ? `<span class="${tone(o.realized_pnl)}">${o.realized_pnl >= 0 ? 'Made' : 'Lost'} ${esc(cash(Math.abs(o.realized_pnl), book))} on this sale</span>` : '',
  ].filter(Boolean).join(' · ');
  return `${placed ? line(`${placed}. Filled at the ${o.pricing === 'delayed' ? 'price of' : 'opening price,'} ${when(o.at)}.`) : ''}${money ? `<p class="small num">${money}</p>` : ''}`;
}

function card(o) {
  const no = o.status === 'rejected' || o.status === 'cancelled';
  const side = o.side === 'sell' ? 'sell' : 'buy';
  const book = bookFor(o);
  return `
    <section class="card stack t-tight${no ? ' t-muted' : ''}">
      <div class="row between">
        <span><span class="t-tag ${no ? '' : side}">${esc(side)}</span>${o.status === 'pending' ? ' <span class="t-tag skipped">Pending</span>' : o.status === 'cancelled' ? ' <span class="t-tag">Cancelled</span>' : ''} <b>${esc(o.symbol)}</b> <span class="t-tag">${esc(o.currency ?? book.toUpperCase())}</span> <span class="num">${esc(shares(o.shares))}${o.price != null ? ` × ${esc(cash(o.price, book))}` : ' shares'}</span></span>
        <span class="muted small">${esc(when(o.at))}</span>
      </div>
      ${outcome(o, book)}
      <div class="row t-orderfoot">
        ${o.thesis || o.exit_plan ? `<details class="t-why grow"><summary>Why, and when to sell</summary>
          ${o.thesis ? `<p class="small t-wrap"><span class="muted">Reason (thesis):</span> ${esc(o.thesis)}</p>` : ''}
          ${o.exit_plan ? `<p class="small t-wrap"><span class="muted">Exit plan:</span> ${esc(o.exit_plan)}</p>` : ''}
          ${o.confidence != null ? `<p class="small muted">${Math.round(o.confidence * 100)}% sure when it decided</p>` : ''}
        </details>` : '<span class="grow"></span>'}
        ${o.check_id ? `<a class="t-link small t-tap" href="#trade/check/${esc(o.check_id)}">Check &#8250;</a>` : ''}
        ${o.settled_check && o.settled_check !== o.check_id ? `<a class="t-link small t-tap" href="#trade/check/${esc(o.settled_check)}">Outcome &#8250;</a>` : ''}
      </div>
    </section>`;
}

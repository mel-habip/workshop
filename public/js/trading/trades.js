// Every paper order, filled and rejected.
import { api, esc, $, attempt } from '../core.js';
import { load, when, money, shares, tone, empty } from './common.js';

export async function render(body) {
  const first = await load(body, '/api/trading/orders?limit=100', () => render(body));
  if (!first || !body.isConnected) return;
  let orders = first.orders;
  let more = orders.length === 100;
  body.innerHTML = `
    <p class="muted small">Paper orders only: simulated, placed and recorded by plain code, not by the AI.</p>
    <div id="t-list" class="stack"></div>
    <button class="btn btn-block" id="t-more" hidden>Load more</button>`;
  const paint = () => {
    $('#t-list', body).innerHTML = orders.length ? orders.map(card).join('') : empty('No orders yet. It only trades when it has a written reason to.');
    $('#t-more', body).hidden = !more;
  };
  $('#t-more', body).onclick = () => attempt(async () => {
    const res = await api('GET', `/api/trading/orders?limit=100&before=${encodeURIComponent(orders[orders.length - 1].id)}`);
    orders = orders.concat(res.orders);
    more = res.orders.length === 100;
    paint();
  });
  paint();
}

function card(o) {
  const no = o.status === 'rejected';
  const side = o.side === 'sell' ? 'sell' : 'buy';
  return `
    <section class="card stack t-tight${no ? ' t-muted' : ''}">
      <div class="row between">
        <span><span class="t-tag ${no ? '' : side}">${esc(side)}</span> <b>${esc(o.symbol)}</b> <span class="num">${esc(shares(o.shares))}${o.price != null ? ` × ${esc(money(o.price))}` : ' shares'}</span></span>
        <span class="muted small">${esc(when(o.at))}</span>
      </div>
      ${no ? `<p class="small t-wrap t-warn">Rejected: ${esc(o.reject_reason)}</p>`
        : `<p class="small num"><span class="muted">Fee ${esc(money(o.fee))}</span>${o.realized_pnl != null
          ? ` · <span class="${tone(o.realized_pnl)}">${o.realized_pnl >= 0 ? 'Made' : 'Lost'} ${esc(money(Math.abs(o.realized_pnl)))} on this sale</span>` : ''}</p>`}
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

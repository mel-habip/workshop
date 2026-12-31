// Orders in a pot whose prices arrive about 15 minutes late (the Canadian one, with Interactive Brokers). Plain code, no AI.
//   Placing   only while Toronto is open. The order waits as pending; its cash is reserved.
//   Filling   at the first price seen whose own time is at or after the moment the order was placed. That is the market's price from when
//             it was placed (or a few minutes later), so nothing can be bought at an old price with newer news.
//   When      at the start of every check, and every 3 minutes in between (recorded as a bookkeeping check of kind 'daily').
//   No price  by half an hour after the close: the order moves to the end-of-day rule (daily.js fills it at the next opening price),
//             or is cancelled when there is no end-of-day source.
import { tdb, tx, logEvent } from './db.js';
import { clockNow, toEt, sessionClose, dailySource, getQuotes, cachedQuotes } from './market.js';
import { ibkrData } from './ibkr-source.js';
import { getAccount, pendingOrders, settleDelayed, rollToDaily, cancelPending, valuation, snapshot } from './broker.js';
import { orderHold } from './daily.js';

const BOOK = 'cad';
const EVERY_MS = 3 * 60_000;
const DELAY_MS = 15 * 60_000;
const GRACE_MS = 30 * 60_000; // the last prices of the day arrive 15 to 20 minutes after the close
const MAX_JUMP = 0.4; // further than this from the price at the time of ordering: a split or bad data, not a price to trade at

const fromStamp = (s) => Date.parse(`${s.replace(' ', 'T')}Z`);
const some = (n, one) => `${n} ${one}${n === 1 ? '' : 's'}`;
export const delayedOrders = () => pendingOrders(BOOK).filter((o) => o.pricing === 'delayed');
const overdue = (order, now) => now.getTime() > sessionClose(toEt(new Date(fromStamp(order.placed_at))).date, 'tsx').getTime() + GRACE_MS;

/**
 * Fills what these quotes allow, after moving on the orders whose day is over. `check`: () => id of the check to record it in (called only
 * when something happens). Returns { filled, rejected, cancelled, moved }.
 */
export function settleWaiting(quotes, check, now = clockNow()) {
  const count = { filled: 0, rejected: 0, cancelled: 0, moved: 0 };
  return tx(() => {
    for (const order of delayedOrders()) {
      const what = `${order.side} ${order.shares} ${order.symbol}`;
      if (overdue(order, now)) {
        if (dailySource(BOOK)) {
          count.moved++;
          logEvent(check(), 'order', `No delayed price came in time, so this order waits for the next opening price: ${what}`, { order: rollToDaily(order.id) });
        } else {
          count.cancelled++;
          logEvent(check(), 'order', `Order cancelled: ${what}`, { order: cancelPending(order.id, `No price from after the order arrived for ${order.symbol} by the end of the Toronto day.`, { check_id: check(), now }) });
        }
        continue;
      }
      const q = quotes?.[order.symbol];
      if (q?.source !== 'ibkr' || !(q.price > 0) || !(q.at >= order.placed_at)) continue;
      if (Math.abs(q.price / order.quote_price - 1) > MAX_JUMP || orderHold(order.symbol)) continue;
      const o = settleDelayed(order.id, q, check());
      count[o.status]++;
      logEvent(check(), 'order', o.status === 'filled' ? `${o.side === 'buy' ? 'Bought' : 'Sold'} ${o.shares} ${o.symbol} at $${o.price.toFixed(2)} CAD, the price from after the order was placed`
        : `Order rejected at the price from after it was placed: ${what}`, { order: o });
    }
    return count;
  });
}

let running = false;
let lastTry = 0;
/** Called often by the scheduler. `checking`: a worker check is running, which settles by itself. Returns the id of the check it wrote, or null. */
export async function delayedTick({ now = clockNow(), checking = false } = {}) {
  if (running || checking) return null;
  const orders = delayedOrders();
  if (!orders.length) return null;
  running = true;
  try {
    let quotes = {};
    if (!orders.some((o) => overdue(o, now))) {
      const ready = orders.filter((o) => now.getTime() - fromStamp(o.placed_at) >= (ibkrData() === 'live' ? 0 : DELAY_MS));
      if (!ready.length || !ibkrData() || Math.abs(now.getTime() - lastTry) < EVERY_MS) return null;
      lastTry = now.getTime();
      ({ quotes } = await getQuotes([...new Set(ready.map((o) => o.symbol))]));
    }
    let id = null;
    const check = () => (id ??= Number(tdb.prepare(`INSERT INTO checks (kind, mode, status) VALUES ('daily', 'trade', 'ok')`).run().lastInsertRowid));
    const count = settleWaiting(quotes, check, now);
    if (id === null) return null;
    const done = [
      ...['filled', 'rejected', 'cancelled'].filter((k) => count[k]).map((k) => `${some(count[k], 'order')} ${k}`),
      count.moved ? `${some(count.moved, 'order')} left for the next opening price` : '',
    ].filter(Boolean).join(', ');
    let equity = null;
    if (getAccount()) {
      const prices = { ...cachedQuotes(), ...quotes };
      const v = valuation(prices)[BOOK];
      equity = v.equity;
      if (count.filled && v.priced) snapshot(id, BOOK, prices);
    }
    tdb.prepare(`UPDATE checks SET finished_at = datetime('now'), headline = ?, summary = ?, orders = ?, equity_cad = ? WHERE id = ?`)
      .run(`Toronto orders: ${done}`, 'Bookkeeping for Canadian orders that were waiting for a delayed price. Plain code, no AI.', count.filled, equity, id);
    return id;
  } finally {
    running = false;
  }
}

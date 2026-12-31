// The paper account. Plain code, no AI and no network: this is the only module that writes orders, positions, equity
// and the cash balance, so the model can ask for a trade but never edit its own results.
// The fill price always comes from the caller's quote (made slightly worse by slippage), never from the model.
// A pot is priced in one of three ways. 'live': an order fills or is rejected at once. 'daily' (end-of-day prices): it waits as pending
// and fills at the opening price of the next session that starts after it was placed. 'delayed' (prices that arrive about 15 minutes
// late): it waits and fills at the first price that is stamped at or after the moment it was placed. Either way it is a price nobody
// could know when placing the order, so old prices can never be traded on with fresher news.
import { tdb, getState, setState, tradingSettings, tx } from './db.js';

const MAX_ORDERS_PER_CHECK = 10;
const MAX_QUOTE_AGE_MIN = 20;
const MAX_CLOCK_SKEW_MIN = 2; // a quote "from the future" by more than this is not trusted
const SHARE_EPS = 0.0001; // the smallest fraction of a share we keep
const RESERVE = 1.02; // a pending buy holds back 2% more than the last close, because the opening price will differ
export const SYMBOL_RE = /^[A-Z][A-Z.\-]{0,11}$/; // up to 12 characters, Toronto's .TO ending included

// Two separate pots of paper money that never mix: no currency is ever converted.
// Toronto symbols are written with a .TO ending (SHOP.TO, RCI-B.TO); everything else is a US listing.
export const BOOKS = {
  usd: { currency: 'USD', label: 'US stocks (NYSE, NASDAQ)', market: 'us' },
  cad: { currency: 'CAD', label: 'Canadian stocks (TSX)', market: 'tsx' },
};
export const bookOf = (symbol) => (/\.TO$/.test(String(symbol).toUpperCase()) ? 'cad' : 'usd');

const round = (v, dp) => Math.round((v + Number.EPSILON) * 10 ** dp) / 10 ** dp;
const floorShares = (v) => Math.floor(v * 10000 + 1e-6) / 10000;
const isNum = (v) => typeof v === 'number' && Number.isFinite(v);
const usd = (v) => `$${v.toFixed(2)}`;
const text = (v) => (typeof v === 'string' ? v.trim().slice(0, 4000) : '');
const stamp = (d) => d.toISOString().slice(0, 19).replace('T', ' ');
const fromStamp = (s) => (typeof s === 'string' ? Date.parse(`${s.replace(' ', 'T')}Z`) : NaN);

// ---------- account ----------

export function getAccount() {
  return getState('account');
}

/** Creates the account if there is none. An existing one is returned untouched: results can never be wiped. */
export function startAccount({ usd, cad, at } = {}) {
  const existing = getAccount();
  if (existing) return existing;
  const books = {};
  for (const [book, cash] of [['usd', usd], ['cad', cad]]) {
    if (!isNum(cash) || cash <= 0) throw new Error('The starting cash must be more than zero.');
    books[book] = { starting_cash: cash, cash, benchmark: null };
  }
  return setState('account', { started_at: at || stamp(new Date()), books });
}

/** "What if all of this pot's starting cash had gone into its index fund?" Set once per pot, at the fund's first quote. */
export function setBenchmark(book, symbol, price) {
  const account = getAccount();
  if (!account?.books?.[book]) throw new Error('The paper account has not been started yet.');
  if (account.books[book].benchmark) return account;
  if (!SYMBOL_RE.test(symbol) || bookOf(symbol) !== book || !isNum(price) || price <= 0) throw new Error('The index fund needs a ticker symbol from the same market as the pot, and a price.');
  account.books[book].benchmark = { symbol, shares: account.books[book].starting_cash / price, price };
  return setState('account', account);
}

// ---------- orders ----------

/** An order row as the app and the event log show it: with the currency its amounts are in. */
export const orderOut = (row) => ({ ...row, currency: BOOKS[row.book].currency });

export const getOrder = (id) => {
  const row = tdb.prepare('SELECT * FROM orders WHERE id = ?').get(id);
  return row ? orderOut(row) : null;
};
/** Orders waiting for a price, oldest first; of one pot, or of all. */
export const pendingOrders = (book = null) => tdb.prepare(`SELECT * FROM orders WHERE status = 'pending' AND (? IS NULL OR book = ?) ORDER BY id`).all(book, book).map(orderOut);
const reservedCash = (book) => tdb.prepare(`SELECT COALESCE(SUM(reserved_cash), 0) AS n FROM orders WHERE status = 'pending' AND book = ?`).get(book).n;
const pendingSells = (symbol) => tdb.prepare(`SELECT COALESCE(SUM(shares), 0) AS n FROM orders WHERE status = 'pending' AND side = 'sell' AND symbol = ?`).get(symbol).n;
/** Shares that can still be sold: held, less what waiting sell orders already cover. */
export const sellableShares = (symbol) => round((tdb.prepare('SELECT shares FROM positions WHERE symbol = ?').get(symbol)?.shares ?? 0) - pendingSells(symbol), 4);

/**
 * Takes one order and saves it whatever happens. Returns the saved row, with its currency.
 * With live prices `quote` is the current price and the order is filled or rejected. With pricing 'daily' (the last close) or 'delayed'
 * (the newest delayed price) it is used only to reserve cash, and the order is pending or rejected. `hold`: why this symbol takes no orders now.
 */
export function placeOrder({ check_id = null, symbol, side, shares, dollars, thesis, exit_plan, confidence, quote, market_open, pricing = 'live', hold = '', now = new Date() }) {
  const at = stamp(now);
  const order = {
    check_id,
    book: bookOf(String(symbol ?? '').trim().toUpperCase()),
    placed_at: at,
    at,
    symbol: String(symbol ?? '').trim().toUpperCase().slice(0, 20),
    side: String(side ?? '').trim().toLowerCase().slice(0, 10),
    shares: isNum(shares) && shares > 0 ? floorShares(shares) : 0,
    quote_price: isNum(quote?.price) ? quote.price : null,
    quote_at: typeof quote?.at === 'string' ? quote.at : null,
    price: null, fee: 0, amount: 0, realized_pnl: null, reject_reason: '', reserved_cash: 0, pricing,
    thesis: text(thesis),
    exit_plan: text(exit_plan),
    confidence: isNum(confidence) ? Math.min(1, Math.max(0, confidence)) : null,
  };
  return tx(() => {
    const waits = pricing !== 'live';
    const reject_reason = checkOrder(order) || (waits ? queue(order, { shares, dollars, hold, market_open }) : fill(order, { shares, dollars, market_open, now, quote }));
    // A rejected order moved nothing, whatever had been worked out before the rule that stopped it.
    if (reject_reason) Object.assign(order, { reject_reason, price: null, fee: 0, amount: 0, realized_pnl: null, reserved_cash: 0 });
    order.status = reject_reason ? 'rejected' : waits ? 'pending' : 'filled';
    const keys = Object.keys(order);
    const { lastInsertRowid } = tdb.prepare(`INSERT INTO orders (${keys.join(', ')}) VALUES (${keys.map(() => '?').join(', ')})`).run(...Object.values(order));
    return getOrder(lastInsertRowid);
  });
}

// The rules that hold for every order. Each step returns the reason when a rule stops the order, else ''.
function checkOrder(order) {
  if (!getAccount()?.books?.[order.book]) return 'The paper account has not been started yet.';
  if (order.side !== 'buy' && order.side !== 'sell') return 'An order must be a buy or a sell.';
  if (!SYMBOL_RE.test(order.symbol)) return 'That is not a valid ticker symbol.';
  if (order.check_id != null) {
    const { n } = tdb.prepare('SELECT COUNT(*) AS n FROM orders WHERE check_id = ?').get(order.check_id);
    if (n >= MAX_ORDERS_PER_CHECK) return `This check already placed ${MAX_ORDERS_PER_CHECK} orders, which is the limit.`;
  }
  return '';
}
function checkReasons({ side, thesis, exit_plan }) {
  if (side === 'buy' && thesis.length < 20) return 'A buy needs a real reason (at least 20 characters).';
  if (side === 'buy' && !exit_plan) return 'A buy needs an exit plan: when would it be sold?';
  if (side === 'sell' && !thesis) return 'A sell needs a reason.';
  return '';
}
function setShares(order, { shares, dollars }, price) {
  if ((shares == null) === (dollars == null)) return 'Give either a number of shares or a dollar amount, not both.';
  if (dollars != null) order.shares = isNum(dollars) && dollars > 0 ? floorShares(dollars / price) : 0;
  return order.shares > 0 ? '' : 'The order is for zero shares.';
}
function slipped(order) {
  const slip = tradingSettings().slippage_bps / 10000;
  return round(order.quote_price * (order.side === 'buy' ? 1 + slip : 1 - slip), 4);
}

// Live prices: fills now, or says why not.
function fill(order, { shares, dollars, market_open, now, quote }) {
  const { symbol } = order;
  if (!market_open) return `The market for ${BOOKS[order.book].label} is closed.`;
  if (order.quote_price === null) return `There is no price for ${symbol}.`;
  if (order.quote_price <= 0) return `The price for ${symbol} is not usable.`;
  if (quote.delayed || quote.end_of_day) return `The newest price for ${symbol} is not a live one, so nothing can be filled with it.`;
  const age = (now.getTime() - fromStamp(order.quote_at)) / 60000;
  if (!Number.isFinite(age) || age < -MAX_CLOCK_SKEW_MIN) return `The time of the ${symbol} price is not usable.`;
  if (age > MAX_QUOTE_AGE_MIN) return `The price for ${symbol} is more than ${MAX_QUOTE_AGE_MIN} minutes old.`;

  const reason = checkReasons(order);
  if (reason) return reason;
  const price = slipped(order);
  if (price <= 0) return `The price for ${symbol} is too small to trade.`;
  return setShares(order, { shares, dollars }, price) || coverSell(order) || execute(order, price, reservedCash(order.book));
}

// End-of-day and delayed prices: checks that the pot can carry the order and reserves the cash. Nothing moves until it is settled.
function queue(order, { shares, dollars, hold, market_open }) {
  const { symbol, side } = order;
  const delayed = order.pricing === 'delayed';
  if (delayed && !market_open) return `The market for ${BOOKS[order.book].label} is closed.`;
  if (hold) return hold;
  if (!(order.quote_price > 0)) return delayed ? `There is no price for ${symbol}.` : `There is no closing price for ${symbol} yet. Add it to the watchlist; prices arrive this evening.`;
  const buy = side === 'buy';
  const estimate = order.quote_price * (buy ? RESERVE : 1);
  const reason = checkReasons(order) || setShares(order, { shares, dollars }, estimate) || coverSell(order);
  if (reason || !buy) return reason;
  const cost = order.shares * estimate + tradingSettings().fee_per_order;
  const cash = getAccount().books[order.book].cash;
  const reserved = reservedCash(order.book);
  if (cost > cash - reserved + 1e-9) return shortOfCash(order, cost, cash, reserved, 'would need about');
  order.reserved_cash = round(cost, 4);
  return '';
}

function shortOfCash({ book }, cost, cash, reserved, verb) {
  const cur = BOOKS[book].currency;
  return `This ${verb} ${usd(cost)} ${cur}, but there is only ${usd(cash - reserved)} ${cur} in cash in that pot${reserved > 0 ? ' that is not reserved for waiting orders' : ''}. The two pots cannot lend to each other.`;
}

// A sell needs the shares, counting the ones that waiting sell orders already cover.
function coverSell(order) {
  if (order.side !== 'sell') return '';
  const { symbol } = order;
  const held = tdb.prepare('SELECT shares FROM positions WHERE symbol = ?').get(symbol)?.shares;
  if (!held) return `There are no ${symbol} shares to sell.`;
  const free = sellableShares(symbol);
  if (free <= 0) return `All ${held} ${symbol} shares are already covered by waiting sell orders.`;
  // Within a rounding error of everything that is left means "all", so no unsellable crumbs are left behind.
  if (Math.abs(order.shares - free) <= SHARE_EPS + 1e-9) order.shares = free;
  if (order.shares > free) return `Only ${held} ${symbol} shares are held${free < held ? ` and ${round(held - free, 4)} of them are in waiting sell orders` : ''}, so ${order.shares} cannot be sold.`;
  return '';
}

// Moves the cash and the position at this price and completes `order`. `reserved` is cash that belongs to waiting orders.
function execute(order, price, reserved = 0) {
  const account = getAccount();
  const pot = account.books[order.book];
  const { symbol } = order;
  const fee = tradingSettings().fee_per_order;
  const held = tdb.prepare('SELECT * FROM positions WHERE symbol = ?').get(symbol);
  if (order.side === 'buy') {
    const cost = order.shares * price + fee;
    if (cost > pot.cash - reserved) return shortOfCash(order, cost, pot.cash, reserved, 'would cost');
    const total = round((held?.shares ?? 0) + order.shares, 4);
    const avg_cost = ((held ? held.shares * held.avg_cost : 0) + cost) / total;
    tdb.prepare(`INSERT INTO positions (symbol, book, shares, avg_cost, opened_at) VALUES (?, ?, ?, ?, ?)
      ON CONFLICT(symbol) DO UPDATE SET shares = excluded.shares, avg_cost = excluded.avg_cost`).run(symbol, order.book, total, avg_cost, order.at);
    order.amount = -cost;
  } else {
    if (!held || order.shares > held.shares) return `Only ${held?.shares ?? 0} ${symbol} shares are held, so ${order.shares} cannot be sold.`;
    order.amount = order.shares * price - fee;
    if (pot.cash + order.amount < 0) return 'The fee is more than this sale and the cash left can cover.';
    order.realized_pnl = (price - held.avg_cost) * order.shares - fee;
    const left = round(held.shares - order.shares, 4);
    if (left > 0) tdb.prepare('UPDATE positions SET shares = ? WHERE symbol = ?').run(left, symbol);
    else tdb.prepare('DELETE FROM positions WHERE symbol = ?').run(symbol);
  }
  order.price = price;
  order.fee = fee;
  pot.cash += order.amount;
  setState('account', account);
  return '';
}

// ---------- pending orders ----------

function savePending(order) {
  const { id, currency, ...fields } = order;
  const keys = Object.keys(fields);
  tdb.prepare(`UPDATE orders SET ${keys.map((k) => `${k} = ?`).join(', ')} WHERE id = ?`).run(...Object.values(fields), id);
  return getOrder(id);
}
function getPending(id) {
  const order = getOrder(id);
  if (!order) throw new Error(`There is no order #${id}.`);
  if (order.status !== 'pending') throw new Error(`Order #${id} is already ${order.status}, so it cannot be changed.`);
  return order;
}

/** Fills a waiting order at a session's opening price, or rejects it when the real cost is more than the cash. `opens_at`: a Date. */
export function settlePending(id, { open, opens_at }, check_id = null) {
  return tx(() => {
    const order = getPending(id);
    // The one rule that keeps the bot honest: never a price from a session that had already started.
    if (!(opens_at.getTime() > fromStamp(order.placed_at))) throw new Error('A waiting order can only fill in a session that starts after it was placed.');
    return settleAt(order, open, stamp(opens_at), check_id);
  });
}
/** The same for an order that waits for a delayed price. `quote`: { price, at }, where `at` is when that price was the market's price. */
export function settleDelayed(id, quote, check_id = null) {
  return tx(() => {
    const order = getPending(id);
    if (order.pricing !== 'delayed') throw new Error(`Order #${id} does not wait for a delayed price.`);
    // The same rule: never a price from before the order.
    if (!(fromStamp(quote.at) >= fromStamp(order.placed_at))) throw new Error('A waiting order can only fill at a price from after it was placed.');
    // Other orders keep what is reserved for them; this one may use its own reserve and whatever is free.
    return settleAt(order, quote.price, quote.at, check_id, reservedCash(order.book) - order.reserved_cash);
  });
}
function settleAt(order, quote_price, at, check_id, reserved = 0) {
  Object.assign(order, { at, quote_price, quote_at: at, reserved_cash: 0, settled_check: check_id });
  const reason = quote_price > 0 ? execute(order, slipped(order), reserved) : `The price for ${order.symbol} is not usable.`;
  if (reason) Object.assign(order, { status: 'rejected', reject_reason: reason, price: null, fee: 0, amount: 0, realized_pnl: null });
  else order.status = 'filled';
  return savePending(order);
}
/** An order that got no delayed price by the close goes on under the end-of-day rule: it fills at the next session's opening price. */
export const rollToDaily = (id) => tx(() => savePending({ ...getPending(id), pricing: 'daily' }));

/** Withdraws a waiting order and frees what it reserved. Throws when it is not waiting any more. */
export function cancelPending(id, reason, { check_id = null, now = new Date() } = {}) {
  const why = text(reason);
  if (!why) throw new Error('Say why the order is cancelled.');
  return tx(() => savePending({ ...getPending(id), status: 'cancelled', cancel_reason: why, reserved_cash: 0, at: stamp(now), settled_check: check_id }));
}

// ---------- valuation ----------

/**
 * Value of each pot at these quotes: { usd: {...}, cad: {...} }, or null before the account exists.
 * A position without a quote counts at cost and makes that pot `priced: false`.
 */
export function valuation(quotes = {}) {
  const account = getAccount();
  if (!account) return null;
  const priceOf = (symbol) => (quotes?.[symbol]?.price > 0 ? quotes[symbol].price : null);
  const out = {};
  for (const [book, pot] of Object.entries(account.books)) {
    let priced = true;
    const positions = tdb.prepare('SELECT * FROM positions WHERE book = ? ORDER BY symbol').all(book).map((p) => {
      const quoted = priceOf(p.symbol);
      if (quoted === null) priced = false;
      const price = quoted ?? p.avg_cost;
      const cost = p.shares * p.avg_cost;
      const value = p.shares * price;
      return { symbol: p.symbol, shares: p.shares, avg_cost: p.avg_cost, price, value, pnl: value - cost, pnl_pct: (value / cost - 1) * 100, opened_at: p.opened_at };
    });
    const benchmarkPrice = pot.benchmark && priceOf(pot.benchmark.symbol);
    const closeDates = [pot.benchmark?.symbol, ...positions.map((p) => p.symbol)].map((symbol) => quotes?.[symbol]?.date).filter(Boolean).sort();
    out[book] = {
      book,
      currency: BOOKS[book].currency,
      starting_cash: pot.starting_cash,
      cash: pot.cash,
      reserved_cash: reservedCash(book), // part of the cash, held back for waiting orders
      equity: pot.cash + positions.reduce((sum, p) => sum + p.value, 0),
      positions,
      benchmark_symbol: pot.benchmark?.symbol ?? null,
      benchmark_value: benchmarkPrice ? pot.benchmark.shares * benchmarkPrice : null,
      priced,
      close_date: closeDates.pop() ?? null, // end-of-day prices only: the day of the newest close used
    };
  }
  return out;
}

/** Records one pot's value for the results chart. Call only when that pot is fully priced. A daily close passes its own time (`at`): one point per close. */
export function snapshot(check_id, book, quotes, at = null) {
  const v = valuation(quotes)?.[book];
  if (!v) return v;
  if (at) tdb.prepare('DELETE FROM equity WHERE book = ? AND at = ?').run(book, at);
  tdb.prepare('INSERT INTO equity (at, check_id, book, equity, cash, benchmark_value) VALUES (?, ?, ?, ?, ?, ?)').run(at ?? stamp(new Date()), check_id ?? null, book, v.equity, v.cash, v.benchmark_value);
  return v;
}

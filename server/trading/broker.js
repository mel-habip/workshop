// The paper account. Plain code, no AI and no network: this is the only module that writes orders, positions, equity
// and the cash balance, so the model can ask for a trade but never edit its own results.
// The fill price always comes from the caller's quote (made slightly worse by slippage), never from the model.
import { tdb, getState, setState, tradingSettings, tx, plain } from './db.js';

const MAX_ORDERS_PER_CHECK = 10;
const MAX_QUOTE_AGE_MIN = 20;
const MAX_CLOCK_SKEW_MIN = 2; // a quote "from the future" by more than this is not trusted
const SHARE_EPS = 0.0001; // the smallest fraction of a share we keep
const SYMBOL_RE = /^[A-Z][A-Z.\-]{0,9}$/;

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
export function startAccount({ starting_cash, at } = {}) {
  const existing = getAccount();
  if (existing) return existing;
  if (!isNum(starting_cash) || starting_cash <= 0) throw new Error('The starting cash must be more than zero.');
  return setState('account', { started_at: at || stamp(new Date()), starting_cash, cash: starting_cash, benchmark: null });
}

/** "What if all the starting cash had gone into the index fund?" Set once, at its first quote. */
export function setBenchmark(symbol, price) {
  const account = getAccount();
  if (!account) throw new Error('The paper account has not been started yet.');
  if (account.benchmark) return account;
  if (!SYMBOL_RE.test(symbol) || !isNum(price) || price <= 0) throw new Error('The index fund needs a ticker symbol and a price.');
  return setState('account', { ...account, benchmark: { symbol, shares: account.starting_cash / price, price } });
}

// ---------- orders ----------

/** Fills or rejects one order and saves it either way. Returns the saved row. */
export function placeOrder({ check_id = null, symbol, side, shares, dollars, thesis, exit_plan, confidence, quote, market_open, now = new Date() }) {
  const order = {
    check_id,
    at: stamp(now),
    symbol: String(symbol ?? '').trim().toUpperCase().slice(0, 20),
    side: String(side ?? '').trim().toLowerCase().slice(0, 10),
    shares: isNum(shares) && shares > 0 ? floorShares(shares) : 0,
    quote_price: isNum(quote?.price) ? quote.price : null,
    quote_at: typeof quote?.at === 'string' ? quote.at : null,
    price: null, fee: 0, amount: 0, realized_pnl: null, reject_reason: '',
    thesis: text(thesis),
    exit_plan: text(exit_plan),
    confidence: isNum(confidence) ? Math.min(1, Math.max(0, confidence)) : null,
  };
  return tx(() => {
    const reject_reason = fill(order, { shares, dollars, market_open, now });
    // A rejected order moved nothing, whatever had been worked out before the rule that stopped it.
    if (reject_reason) Object.assign(order, { reject_reason, price: null, fee: 0, amount: 0, realized_pnl: null });
    order.status = reject_reason ? 'rejected' : 'filled';
    const keys = Object.keys(order);
    const { lastInsertRowid } = tdb.prepare(`INSERT INTO orders (${keys.join(', ')}) VALUES (${keys.map(() => '?').join(', ')})`).run(...Object.values(order));
    return plain(tdb.prepare('SELECT * FROM orders WHERE id = ?').get(lastInsertRowid));
  });
}

// Checks every rule, then moves the cash and the position. Returns the reason when a rule stops it, else ''.
function fill(order, { shares, dollars, market_open, now }) {
  const account = getAccount();
  if (!account) return 'The paper account has not been started yet.';
  const { symbol, side } = order;
  if (side !== 'buy' && side !== 'sell') return 'An order must be a buy or a sell.';
  if (!SYMBOL_RE.test(symbol)) return 'That is not a valid ticker symbol.';
  if (order.check_id != null) {
    const { n } = tdb.prepare('SELECT COUNT(*) AS n FROM orders WHERE check_id = ?').get(order.check_id);
    if (n >= MAX_ORDERS_PER_CHECK) return `This check already placed ${MAX_ORDERS_PER_CHECK} orders, which is the limit.`;
  }
  if (!market_open) return 'The market is closed.';

  if (order.quote_price === null) return `There is no price for ${symbol}.`;
  if (order.quote_price <= 0) return `The price for ${symbol} is not usable.`;
  const age = (now.getTime() - fromStamp(order.quote_at)) / 60000;
  if (!Number.isFinite(age) || age < -MAX_CLOCK_SKEW_MIN) return `The time of the ${symbol} price is not usable.`;
  if (age > MAX_QUOTE_AGE_MIN) return `The price for ${symbol} is more than ${MAX_QUOTE_AGE_MIN} minutes old.`;

  if (side === 'buy' && order.thesis.length < 20) return 'A buy needs a real reason (at least 20 characters).';
  if (side === 'buy' && !order.exit_plan) return 'A buy needs an exit plan: when would it be sold?';
  if (side === 'sell' && !order.thesis) return 'A sell needs a reason.';

  const settings = tradingSettings();
  const slip = settings.slippage_bps / 10000;
  const price = round(order.quote_price * (side === 'buy' ? 1 + slip : 1 - slip), 4);
  if (price <= 0) return `The price for ${symbol} is too small to trade.`;
  const fee = settings.fee_per_order;

  if ((shares == null) === (dollars == null)) return 'Give either a number of shares or a dollar amount, not both.';
  if (dollars != null) order.shares = isNum(dollars) && dollars > 0 ? floorShares(dollars / price) : 0;
  if (order.shares <= 0) return 'The order is for zero shares.';

  const held = tdb.prepare('SELECT * FROM positions WHERE symbol = ?').get(symbol);
  if (side === 'buy') {
    const cost = order.shares * price + fee;
    if (cost > account.cash) return `This would cost ${usd(cost)} with the fee, but there is only ${usd(account.cash)} in cash.`;
    const total = round((held?.shares ?? 0) + order.shares, 4);
    const avg_cost = ((held ? held.shares * held.avg_cost : 0) + cost) / total;
    tdb.prepare(`INSERT INTO positions (symbol, shares, avg_cost, opened_at) VALUES (?, ?, ?, ?)
      ON CONFLICT(symbol) DO UPDATE SET shares = excluded.shares, avg_cost = excluded.avg_cost`).run(symbol, total, avg_cost, order.at);
    order.amount = -cost;
  } else {
    if (!held) return `There are no ${symbol} shares to sell.`;
    // Within a rounding error of the whole holding means "all", so no unsellable crumbs are left behind.
    if (Math.abs(order.shares - held.shares) <= SHARE_EPS + 1e-9) order.shares = held.shares;
    if (order.shares > held.shares) return `Only ${held.shares} ${symbol} shares are held, so ${order.shares} cannot be sold.`;
    order.amount = order.shares * price - fee;
    if (account.cash + order.amount < 0) return 'The fee is more than this sale and the cash left can cover.';
    order.realized_pnl = (price - held.avg_cost) * order.shares - fee;
    const left = round(held.shares - order.shares, 4);
    if (left > 0) tdb.prepare('UPDATE positions SET shares = ? WHERE symbol = ?').run(left, symbol);
    else tdb.prepare('DELETE FROM positions WHERE symbol = ?').run(symbol);
  }
  order.price = price;
  order.fee = fee;
  setState('account', { ...account, cash: account.cash + order.amount });
  return '';
}

// ---------- valuation ----------

/** Account value at these quotes, or null before the account exists. A position without a quote counts at cost (priced: false). */
export function valuation(quotes = {}) {
  const account = getAccount();
  if (!account) return null;
  const priceOf = (symbol) => (quotes?.[symbol]?.price > 0 ? quotes[symbol].price : null);
  let priced = true;
  const positions = tdb.prepare('SELECT * FROM positions ORDER BY symbol').all().map((p) => {
    const quoted = priceOf(p.symbol);
    if (quoted === null) priced = false;
    const price = quoted ?? p.avg_cost;
    const cost = p.shares * p.avg_cost;
    const value = p.shares * price;
    return { symbol: p.symbol, shares: p.shares, avg_cost: p.avg_cost, price, value, pnl: value - cost, pnl_pct: (value / cost - 1) * 100, opened_at: p.opened_at };
  });
  const benchmarkPrice = account.benchmark && priceOf(account.benchmark.symbol);
  return {
    cash: account.cash,
    equity: account.cash + positions.reduce((sum, p) => sum + p.value, 0),
    positions,
    benchmark_value: benchmarkPrice ? account.benchmark.shares * benchmarkPrice : null,
    priced,
  };
}

/** Records the account value for the results chart and returns the valuation. */
export function snapshot(check_id, quotes) {
  const v = valuation(quotes);
  if (v) tdb.prepare('INSERT INTO equity (check_id, equity, cash, benchmark_value) VALUES (?, ?, ?, ?)').run(check_id ?? null, v.equity, v.cash, v.benchmark_value);
  return v;
}

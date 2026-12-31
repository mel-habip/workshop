// The evening run of a pot with end-of-day prices (today: the Canadian one). Plain code, no AI. After the Toronto close it fetches
// the day's prices, fills or drops the waiting orders, values the pot, and records all of it as a check of kind 'daily'.
//   When      hourly from 18:00 to 23:00 New York time on a trading day, then once from 08:30 the next morning for whatever is missing
//   Limits    the free source allows 25 lookups a day: at most 22 are used, 13 seconds apart, counted per New York day
//   Fills     at the opening price of the first session that starts after the order was placed, so never at a price already seen
//   Delayed   while Interactive Brokers prices the pot during the day (delayed.js) this run goes on: it keeps the end-of-day prices fresh for
//             when that connection is gone, and fills the orders that follow the end-of-day rule. Without a key for the source it stops.
//   Jumps     a price more than 40% away from the last one is not trusted (a split, or bad data): nothing is filled or revalued with it
import { tdb, getState, setState, tradingSettings, tx, logEvent } from './db.js';
import { clockNow, toEt, isTradingDay, stepTradingDay, lastCompletedDay, sessionOpen, sessionClose, dailySource, potPricing, fetchDailyBars, barSource, lastCloses, keySetAt, setDailyProblem } from './market.js';
import { SYMBOL_RE, bookOf, getAccount, setBenchmark, pendingOrders, settlePending, cancelPending, valuation, snapshot } from './broker.js';
import { holdingSymbols } from './holdings.js';

const BOOK = 'cad';
const MARKET = 'tsx';
export const DAILY_BUDGET = 22;
export const SPACING_MS = 13_000;
const MAX_JUMP = 0.4;
const EXPIRE_SESSIONS = 5; // a waiting order without a usable price for this long is cancelled

const stamp = (d) => d.toISOString().slice(0, 19).replace('T', ' ');
const fromStamp = (s) => Date.parse(`${s.replace(' ', 'T')}Z`);
const dollars = (n) => `$${n.toFixed(2)}`;
const some = (n, one) => `${n} ${one}${n === 1 ? '' : 's'}`;
const dailyState = () => ({ last_run_at: null, last_slot: null, suspects: {}, ...getState('daily', {}) });

// ---------- when ----------

/** The try that belongs to this moment, or null: { session: the trading day whose prices are wanted, key, last }. */
export function dailySlot(now = clockNow()) {
  const { date, minutes } = toEt(now);
  if (isTradingDay(date, MARKET) && minutes >= 18 * 60) return { session: date, key: `${date} ${Math.floor(minutes / 60)}:00`, last: false };
  if (minutes < 8 * 60 + 30) return null;
  const session = stepTradingDay(date, -1, MARKET);
  return { session, key: `${session} next morning`, last: true };
}

let running = false;
/** Called often by the scheduler: starts the run that is due, at most once per try. Returns its promise, or null. */
export function dailyTick({ now = clockNow(), wait } = {}) {
  if (running || !tradingSettings().enabled || !dailySource(BOOK)) return null;
  const slot = dailySlot(now);
  if (!slot || dailyState().last_slot === slot.key) return null;
  setState('daily', { ...dailyState(), last_slot: slot.key });
  running = true;
  return runDaily({ ...slot, wait }).finally(() => { running = false; });
}

// ---------- the day's lookups ----------

function budgetToday() {
  const { date } = toEt(clockNow());
  const key_set_at = keySetAt('alphavantage');
  const saved = getState('daily_budget');
  const today = saved?.date === date ? saved : { date, used: 0, over: false, no_data: [], key_set_at };
  return today.key_set_at === key_set_at ? today : { ...today, over: false, no_data: [], key_set_at }; // a new key may do better
}
const sleep = (ms) => new Promise((resolve) => { setTimeout(resolve, ms); });

// First what the books need, then what the bot follows, then Mel's own list. Inside the last two the longest-unseen go first, so a
// list that is too long for one day's lookups still gets round to everything.
function wantedSymbols(have) {
  const stalest = (list) => [...list].sort((a, b) => (have[a] ?? '').localeCompare(have[b] ?? ''));
  const all = [
    getAccount()?.books[BOOK].benchmark?.symbol ?? tradingSettings().benchmark_cad,
    ...tdb.prepare('SELECT symbol FROM positions WHERE book = ? ORDER BY symbol').all(BOOK).map((r) => r.symbol),
    ...pendingOrders(BOOK).map((o) => o.symbol),
    ...stalest(getState('watchlist', [])),
    ...stalest(holdingSymbols()),
  ];
  return [...new Set(all)].filter((s) => SYMBOL_RE.test(s) && bookOf(s) === BOOK);
}

let lastRequestMs = 0;

/** One run. `wait` is replaced by the tests so they do not sleep. Returns the id of the check it wrote, or null when nothing happened. */
export async function runDaily({ session = lastCompletedDay(MARKET, clockNow()), last = false, wait = sleep } = {}) {
  const name = dailySource(BOOK);
  if (!name) return null;
  const have = Object.fromEntries(Object.entries(lastCloses(BOOK)).map(([symbol, q]) => [symbol, q.date]));
  const { suspects } = dailyState();
  const wanted = wantedSymbols(have);
  const missing = wanted.filter((s) => !(have[s] >= session) && !(suspects[s]?.date >= session));
  const got = new Map(); // symbol -> bars
  const unknown = new Set(); // the source answered that it has nothing for these
  let problem = null;
  let failures = 0;
  let asked = 0;
  for (const symbol of missing) {
    let budget = budgetToday();
    if (budget.no_data.includes(symbol)) { unknown.add(symbol); continue; }
    if (budget.over || budget.used >= DAILY_BUDGET) break;
    const gap = Math.min(SPACING_MS, lastRequestMs + SPACING_MS - Date.now());
    if (name !== 'fake' && gap > 0) await wait(gap);
    lastRequestMs = Date.now();
    budget = budgetToday(); // the wait may have crossed midnight
    setState('daily_budget', { ...budget, used: budget.used + 1 });
    asked++;
    try {
      const bars = await fetchDailyBars(name, symbol, session);
      got.set(symbol, bars);
      problem = null;
      failures = 0;
      // The index fund trades every day. Without today's price the day is not published yet: keep the lookups for the next try.
      if (symbol === wanted[0] && !last && bars.at(-1).date < session) break;
    } catch (err) {
      budget = budgetToday();
      if (err.no_data) {
        unknown.add(symbol);
        setState('daily_budget', { ...budget, no_data: [...budget.no_data, symbol] });
        continue;
      }
      problem = err;
      if (err.day_over) setState('daily_budget', { ...budget, over: true });
      if (err.stop || ++failures >= 2) break;
    }
  }
  if (asked) setDailyProblem(name, problem);
  const left = missing.filter((s) => !got.has(s) && !unknown.has(s)).length;
  return tx(() => settle({ name, session, wanted, got, unknown, problem, left }));
}

// ---------- the books ----------

const jumped = (price, from) => Math.abs(price / from - 1) > MAX_JUMP;

/**
 * Sorts new bars (oldest first) into the ones to trust and the newest one that is not. `before` is the last trusted bar; without one there
 * is nothing to compare with, so only the part after the last jump is kept. `streak`: how many bars in a row were not trusted.
 */
export function screenBars(bars, before = null) {
  let good = [];
  let suspect = null;
  let streak = 0;
  let from = before;
  for (const bar of bars) {
    if (before && bar.date <= before.date) continue;
    const off = from && (jumped(bar.close, from.close) ? bar.close : jumped(bar.open, from.close) ? bar.open : null);
    if (off && before) {
      suspect = { date: bar.date, price: off, prev_close: from.close, prev_date: from.date };
      streak++;
      continue;
    }
    if (off) good = [];
    good.push(bar);
    from = bar;
    suspect = null;
    streak = 0;
  }
  return { good, suspect, streak };
}

const suspectText = (symbol, s) => `The price of ${symbol} went from ${dollars(s.prev_close)} (${s.prev_date}) to ${dollars(s.price)} (${s.date}). A stock split or bad data is suspected, so the last trusted price is kept and waiting orders for it do not fill.`;

/** What is wrong with a daily pot's prices, for people and for the bot. */
export const potWarnings = (book) => (book === BOOK && potPricing(book) !== 'live' && dailySource(book) ? Object.entries(dailyState().suspects).map(([symbol, s]) => suspectText(symbol, s)) : []);
/** Why a symbol takes no orders right now, or ''. */
export const orderHold = (symbol) => (dailyState().suspects[symbol] ? `The latest price of ${symbol} looks wrong (a stock split or bad data is suspected), so it takes no orders for now.` : '');

function settle({ name, session, wanted, got, unknown, problem, left }) {
  let id = null;
  // The check exists only once there is something to write down.
  const check = () => (id ??= Number(tdb.prepare(`INSERT INTO checks (kind, mode, status) VALUES ('daily', 'trade', 'ok')`).run().lastInsertRowid));
  const event = (type, title, data) => logEvent(check(), type, title, data);
  const source = barSource(name);
  const known = Object.fromEntries(Object.entries(lastCloses(BOOK)).map(([symbol, q]) => [symbol, { date: q.date, close: q.price }]));
  const state = dailyState();
  const suspects = Object.fromEntries(Object.entries(state.suspects).filter(([symbol]) => wanted.includes(symbol)));
  const fund = getAccount()?.books[BOOK].benchmark?.symbol;
  const inUse = new Set([fund, ...tdb.prepare('SELECT symbol FROM positions WHERE book = ?').all(BOOK).map((r) => r.symbol), ...pendingOrders(BOOK).map((o) => o.symbol)]);

  // Prices
  const save = tdb.prepare('INSERT OR REPLACE INTO bars (symbol, date, open, high, low, close, source) VALUES (?, ?, ?, ?, ?, ?, ?)');
  const fresh = [];
  const notes = [];
  for (const [symbol, bars] of got) {
    let { good, suspect, streak } = screenBars(bars, known[symbol]);
    // Nothing depends on this symbol and the new level lasted a second day: believe it and start its history again.
    if (streak >= 2 && !inUse.has(symbol)) {
      tdb.prepare('DELETE FROM bars WHERE symbol = ?').run(symbol);
      ({ good, suspect } = screenBars(bars));
      notes.push(['system', `Price history of ${symbol} starts again after a jump`, { text: `The price of ${symbol} stayed at its new level, so the history from before the jump was dropped.` }]);
    }
    for (const b of good) save.run(symbol, b.date, b.open, b.high, b.low, b.close, source);
    if (good.length) fresh.push(symbol);
    if (!suspect) delete suspects[symbol];
    else {
      if (suspects[symbol]?.date !== suspect.date) notes.push(['error', `Suspicious price for ${symbol}`, { message: suspectText(symbol, suspect), symbol, ...suspect }]);
      suspects[symbol] = suspect;
    }
  }
  const closes = lastCloses(BOOK);
  if (fresh.length) {
    event('quotes', `Toronto closing prices for ${some(fresh.length, 'symbol')}`, {
      quotes: Object.fromEntries(fresh.map((s) => [s, closes[s]])),
      errors: Object.fromEntries([...unknown].map((s) => [s, 'The source has no prices for this symbol.'])),
    });
  }
  for (const n of notes) event(...n);
  const start = tradingSettings().benchmark_cad;
  if (getAccount() && !fund && fresh.includes(start)) {
    setBenchmark(BOOK, start, closes[start].price);
    event('system', `The index fund comparison starts: ${start} at ${dollars(closes[start].price)} CAD`, { text: `From the close of ${closes[start].date} on, the pot is compared with the same money in ${start}.` });
  }

  // Waiting orders, in the order their sessions opened
  const count = { filled: 0, rejected: 0, cancelled: 0 };
  const record = (order, title) => { count[order.status]++; event('order', title, { order }); };
  const barsSince = tdb.prepare('SELECT date, open FROM bars WHERE symbol = ? AND source = ? AND date >= ? ORDER BY date');
  const due = [];
  const waiting = [];
  for (const order of pendingOrders(BOOK)) {
    if (order.pricing === 'delayed') continue; // delayed.js hands it over when its day is done
    const placed = fromStamp(order.placed_at);
    const day = toEt(new Date(placed)).date;
    const bar = !suspects[order.symbol] && barsSince.all(order.symbol, source, day).find((b) => sessionOpen(b.date).getTime() > placed);
    if (bar) due.push({ order, bar });
    else waiting.push({ order, placed, day });
  }
  due.sort((a, b) => a.bar.date.localeCompare(b.bar.date) || a.order.id - b.order.id);
  for (const { order, bar } of due) {
    const o = settlePending(order.id, { open: bar.open, opens_at: sessionOpen(bar.date) }, check());
    record(o, o.status === 'filled' ? `${o.side === 'buy' ? 'Bought' : 'Sold'} ${o.shares} ${o.symbol} at the ${bar.date} opening price: ${dollars(o.price)} CAD`
      : `Order rejected at the ${bar.date} opening price: ${o.side} ${o.shares} ${o.symbol}`);
  }
  for (const { order, placed, day } of waiting) {
    let sessions = 0;
    for (let d = isTradingDay(day, MARKET) ? day : stepTradingDay(day, 1, MARKET); d <= session; d = stepTradingDay(d, 1, MARKET)) if (sessionOpen(d).getTime() > placed) sessions++;
    const doubtful = suspects[order.symbol];
    // When the lookup itself failed (no internet, say) the price may still turn up, so such an order gets twice as long.
    const answered = doubtful || got.has(order.symbol) || unknown.has(order.symbol);
    if (sessions < (answered ? EXPIRE_SESSIONS : EXPIRE_SESSIONS * 2)) continue;
    const o = cancelPending(order.id, doubtful ? `The price of ${order.symbol} could not be trusted for ${sessions} trading days (a stock split or bad data is suspected).`
      : `No price arrived for ${order.symbol} in ${sessions} Toronto trading days. The symbol may not exist at the price source.`, { check_id: check(), now: clockNow() });
    record(o, `Order cancelled: ${o.side} ${o.shares} ${o.symbol}`);
  }

  setState('daily', { ...state, suspects, last_run_at: stamp(clockNow()) });
  if (id === null) return null;

  // The pot's value, one chart point per close
  let equity = null;
  if (getAccount()) {
    const v = valuation(closes)[BOOK];
    equity = v.equity;
    if (v.priced) snapshot(id, BOOK, closes, stamp(sessionClose(v.close_date ?? session, MARKET)));
  }
  if (problem) event('error', 'Not every price could be fetched', { message: problem.message });
  const headline = ['filled', 'rejected', 'cancelled'].filter((k) => count[k]).map((k) => `${some(count[k], 'order')} ${k}`);
  const summary = [
    `Bookkeeping with Toronto closing prices up to ${session}. Plain code, no AI.`,
    unknown.size ? `The source has nothing for ${[...unknown].join(', ')}.` : '',
    left ? `${some(left, 'symbol')} still to fetch.` : '',
    ...Object.entries(suspects).map(([symbol, s]) => suspectText(symbol, s)),
  ].filter(Boolean).join(' ');
  tdb.prepare(`UPDATE checks SET finished_at = datetime('now'), headline = ?, summary = ?, orders = ?, equity_cad = ? WHERE id = ?`)
    .run([`Toronto close: ${some(fresh.length, 'price')}`, ...headline].join(', '), summary, count.filled, equity, id);
  return id;
}

/** For the summary: what the evening run did and has left today. Null when there is no end-of-day source. */
export function dailyStatus() {
  if (!dailySource(BOOK)) return null;
  const last_bar_date = Object.values(lastCloses(BOOK)).map((q) => q.date).sort().pop() ?? null;
  return { last_run_at: dailyState().last_run_at, last_bar_date, used_today: budgetToday().used, budget_per_day: DAILY_BUDGET };
}

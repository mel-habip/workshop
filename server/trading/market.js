// Market hours, live quotes and daily price history. No AI.
// Prices need a free key saved under Sources: no source without a key clearly allows this use.
//   Finnhub      live quotes        https://finnhub.io/docs/api/quote (60 calls a minute on the free plan)
//   Twelve Data  daily history, and quotes when it is the only key saved
//                https://twelvedata.com/docs/market-data (free plan: 8 credits a minute, 800 a day, 1 per symbol)
//   fake         made-up prices for tests, only when the TRADING_FAKE_QUOTES=1 environment variable is set
import { tdb, getState, setState, tx } from './db.js';
import { getSecret } from './secrets.js';

const SYMBOL_RE = /^[A-Z][A-Z.\-]{0,9}$/;
const pad = (n) => String(n).padStart(2, '0');
const stamp = (ms) => new Date(ms).toISOString().slice(0, 19).replace('T', ' ');

// ---------- NYSE calendar ----------

// Official dates, checked 2026-12-30: https://www.nyse.com/markets/hours-calendars (2027-2029) and
// https://ir.theice.com/press/news-details/2025/NYSE-Group-Announces-2026-2027-and-2028-Holiday-and-Early-Closings-Calendar/default.aspx
// Other years use the rules below, which reproduce this table exactly (scripts/test-trading.mjs checks that).
// One-off closures (a national day of mourning, a storm) are not known here; stale quotes stop trading on those days.
const NAMES = ["New Year's Day", 'Martin Luther King Jr. Day', "Washington's Birthday", 'Good Friday', 'Memorial Day',
  'Juneteenth', 'Independence Day', 'Labor Day', 'Thanksgiving', 'Christmas Day'];
export const OFFICIAL = {
  2026: { days: ['01-01', '01-19', '02-16', '04-03', '05-25', '06-19', '07-03', '09-07', '11-26', '12-25'], early: ['11-27', '12-24'] },
  2027: { days: ['01-01', '01-18', '02-15', '03-26', '05-31', '06-18', '07-05', '09-06', '11-25', '12-24'], early: ['11-26'] },
  2028: { days: [null, '01-17', '02-21', '04-14', '05-29', '06-19', '07-04', '09-04', '11-23', '12-25'], early: ['07-03', '11-24'] },
  2029: { days: ['01-01', '01-15', '02-19', '03-30', '05-28', '06-19', '07-04', '09-03', '11-22', '12-25'], early: ['07-03', '11-23', '12-24'] },
};

const utc = (date) => new Date(`${date}T00:00:00Z`);
const weekday = (date) => utc(date).getUTCDay(); // 0 = Sunday
const addDays = (date, n) => new Date(utc(date).getTime() + n * 864e5).toISOString().slice(0, 10);

function nthWeekday(year, month, day, n) { // n = -1: the last one
  if (n < 0) {
    const last = new Date(Date.UTC(year, month, 0)).toISOString().slice(0, 10);
    return addDays(last, -((weekday(last) - day + 7) % 7));
  }
  const first = `${year}-${pad(month)}-01`;
  return addDays(first, ((day - weekday(first) + 7) % 7) + (n - 1) * 7);
}

function easter(year) { // Gregorian calendar (Meeus/Jones/Butcher)
  const a = year % 19, b = Math.floor(year / 100), c = year % 100;
  const h = (19 * a + b - Math.floor(b / 4) - Math.floor((b - Math.floor((b + 8) / 25) + 1) / 3) + 15) % 30;
  const l = (32 + 2 * (b % 4) + 2 * Math.floor(c / 4) - h - (c % 4)) % 7;
  const m = Math.floor((a + 11 * h + 22 * l) / 451);
  const n = h + l - 7 * m + 114;
  return `${year}-${pad(Math.floor(n / 31))}-${pad((n % 31) + 1)}`;
}

// Saturday holidays move to Friday, Sunday ones to Monday.
const observed = (date) => (weekday(date) === 6 ? addDays(date, -1) : weekday(date) === 0 ? addDays(date, 1) : date);

/** The calendar worked out from the NYSE's rules: { holidays: Map(date -> name), early: Set(date) }. */
export function ruleCalendar(year) {
  const newYear = `${year}-01-01`;
  const days = [
    weekday(newYear) === 6 ? null : observed(newYear), // on a Saturday it is not observed at all
    nthWeekday(year, 1, 1, 3), nthWeekday(year, 2, 1, 3), addDays(easter(year), -2), nthWeekday(year, 5, 1, -1),
    observed(`${year}-06-19`), observed(`${year}-07-04`), nthWeekday(year, 9, 1, 1), nthWeekday(year, 11, 4, 4), observed(`${year}-12-25`),
  ];
  const holidays = new Map(days.map((d, i) => [d, NAMES[i]]).filter(([d]) => d));
  const early = [`${year}-07-03`, addDays(days[8], 1), `${year}-12-24`].filter((d) => weekday(d) % 6 !== 0 && !holidays.has(d));
  return { holidays, early: new Set(early) };
}

const calendars = new Map();
function calendar(year) {
  if (!calendars.has(year)) {
    const o = OFFICIAL[year];
    calendars.set(year, o
      ? { holidays: new Map(o.days.map((d, i) => [`${year}-${d}`, NAMES[i]]).filter((_, i) => o.days[i])), early: new Set(o.early.map((d) => `${year}-${d}`)) }
      : ruleCalendar(year));
  }
  return calendars.get(year);
}
const holidayName = (date) => calendar(Number(date.slice(0, 4))).holidays.get(date) ?? null;
const isTradingDay = (date) => weekday(date) % 6 !== 0 && !holidayName(date);
const OPEN_MIN = 9 * 60 + 30;
const closeMin = (date) => (calendar(Number(date.slice(0, 4))).early.has(date) ? 13 * 60 : 16 * 60);
function stepTradingDay(date, step) {
  do date = addDays(date, step); while (!isTradingDay(date));
  return date;
}

const etFormat = new Intl.DateTimeFormat('en-US', {
  timeZone: 'America/New_York', hourCycle: 'h23', year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit',
});
function toEt(d) {
  const p = Object.fromEntries(etFormat.formatToParts(d).map((x) => [x.type, x.value]));
  return { date: `${p.year}-${p.month}-${p.day}`, minutes: Number(p.hour) * 60 + Number(p.minute), text: `${p.year}-${p.month}-${p.day} ${p.hour}:${p.minute}` };
}
// The instant at which New York clocks show this date and minute. Opening hours never fall in a DST change (02:00 on a Sunday).
function fromEt(date, minutes) {
  const guess = utc(date).getTime() + minutes * 60000; // as if New York were on UTC
  const shown = toEt(new Date(guess));
  const offset = guess - (utc(shown.date).getTime() + shown.minutes * 60000);
  const result = guess + offset;
  const again = toEt(new Date(result)); // the guess can sit on the other side of a clock change
  return new Date(result + (guess - (utc(again.date).getTime() + again.minutes * 60000)));
}

// Tests only: with the fake price source on, TRADING_FAKE_NOW (an ISO time) pretends it is that moment.
const clockNow = () => (process.env.TRADING_FAKE_QUOTES === '1' && process.env.TRADING_FAKE_NOW ? new Date(process.env.TRADING_FAKE_NOW) : new Date());

export function marketClock(now = clockNow()) {
  const { date, minutes, text } = toEt(now);
  const trading = isTradingDay(date);
  const close = closeMin(date);
  const open = trading && minutes >= OPEN_MIN && minutes < close;
  const ahead = trading && minutes < OPEN_MIN;
  let reason = 'after the close';
  if (holidayName(date)) reason = `holiday: ${holidayName(date)}`;
  else if (!trading) reason = 'weekend';
  else if (open) reason = 'open';
  else if (ahead) reason = 'before the open';
  return {
    open,
    now_et: text,
    reason,
    opens_at: ahead ? fromEt(date, OPEN_MIN).toISOString() : null,
    closes_at: open ? fromEt(date, close).toISOString() : null,
    next_open: fromEt(ahead ? date : stepTradingDay(date, 1), OPEN_MIN).toISOString(),
    minutes_since_open: open ? minutes - OPEN_MIN : null,
    minutes_to_close: open ? close - minutes : null,
  };
}

function lastCompletedDay(now = new Date()) {
  const { date, minutes } = toEt(now);
  return isTradingDay(date) && minutes >= closeMin(date) ? date : stepTradingDay(date, -1);
}

// ---------- which source ----------

const fakeOn = () => process.env.TRADING_FAKE_QUOTES === '1';

export function priceSource() {
  if (fakeOn()) return { name: 'fake', ready: true, note: 'These are made-up test prices, not real ones.' };
  if (getSecret('finnhub')) return { name: 'finnhub', ready: true, note: 'Prices come from Finnhub.' };
  if (getSecret('twelvedata')) return { name: 'twelvedata', ready: true, note: 'Prices come from Twelve Data, which only allows 8 lookups a minute. A Finnhub key allows more.' };
  return { name: null, ready: false, note: 'Add a Finnhub key under Sources to get prices.' };
}
export function historySource() {
  if (fakeOn()) return { name: 'fake', ready: true, note: 'This is made-up test history, not real prices.' };
  if (getSecret('twelvedata')) return { name: 'twelvedata', ready: true, note: 'Daily price history comes from Twelve Data.' };
  return { name: null, ready: false, note: 'Add a Twelve Data key under Sources to get price history.' };
}

// ---------- fetching ----------

const LABELS = { finnhub: 'Finnhub', twelvedata: 'Twelve Data' };
const PER_MINUTE = { finnhub: 60, twelvedata: 8 };
const callTimes = { finnhub: [], twelvedata: [] };

// stop: true means every further call would fail the same way, so the caller should not go on.
const problem = (message, stop = false) => Object.assign(new Error(message), { stop });

// Provider messages are never passed on: they could repeat the key.
function statusProblem(source, code, symbol) {
  const label = LABELS[source];
  if (code === 429) return problem(`${label} says its free limit is used up for now. Try again in a few minutes.`, true);
  if (code === 401) return problem(`${label} did not accept the saved key. Check it under Sources.`, true);
  if (code === 403) return problem(`${label} does not include ${symbol} in the free plan.`);
  if (code === 400 || code === 404) return problem(`${label} does not know the symbol ${symbol}.`);
  return problem(`${label} had a problem (code ${code}).`);
}

async function getJson(source, url, headers, symbol) {
  const times = callTimes[source];
  const now = Date.now();
  while (times.length && now - times[0] >= 60000) times.shift();
  if (times.length >= PER_MINUTE[source]) throw problem(`${LABELS[source]} allows ${PER_MINUTE[source]} lookups a minute and they are used up. Try again in a minute.`, true);
  times.push(now);

  let res;
  let body;
  try {
    // No redirects: a custom key header would be sent along to wherever they lead.
    res = await fetch(url, { headers: { ...headers, 'User-Agent': 'mels-workshop-paper-bot' }, redirect: 'error', signal: AbortSignal.timeout(10000) });
    if (res.ok) body = await res.json();
  } catch (err) {
    throw problem(err?.name === 'TimeoutError' ? `${LABELS[source]} took too long to answer.` : `${LABELS[source]} could not be reached or sent an unreadable answer.`);
  }
  if (!res.ok) throw statusProblem(source, res.status, symbol);
  // Twelve Data can also report an error inside a normal response: { code, message, status: 'error' }.
  if (body?.status === 'error') throw statusProblem(source, Number(body.code) || 500, symbol);
  return body;
}

const twelve = (endpoint, params, symbol) => getJson('twelvedata', `https://api.twelvedata.com/${endpoint}?${new URLSearchParams(params)}`,
  { Authorization: `apikey ${getSecret('twelvedata')}` }, symbol);

function toQuote(source, symbol, price, prev, unix) {
  if (!(price > 0) || !(unix > 0)) throw problem(`${LABELS[source]} has no price for ${symbol}.`);
  return { price, prev_close: prev > 0 ? prev : null, at: stamp(unix * 1000), source };
}

const QUOTE_FETCHERS = {
  async finnhub(symbol) {
    const q = await getJson('finnhub', `https://finnhub.io/api/v1/quote?symbol=${encodeURIComponent(symbol)}`, { 'X-Finnhub-Token': getSecret('finnhub') }, symbol);
    return toQuote('finnhub', symbol, Number(q?.c), Number(q?.pc), Number(q?.t)); // c is 0 for an unknown symbol
  },
  async twelvedata(symbol) {
    const q = await twelve('quote', { symbol }, symbol);
    // timestamp is when the day's bar opened; last_quote_at is the latest minute, which is what freshness needs.
    return toQuote('twelvedata', symbol, Number(q?.close), Number(q?.previous_close), Number(q?.last_quote_at ?? q?.timestamp));
  },
  async fake(symbol) {
    return fakeQuote(symbol, new Date());
  },
};

// ---------- quotes ----------

const MAX_SYMBOLS = 40;
const CONCURRENCY = 4;

/** Latest prices. A symbol that fails lands in `errors`; it only throws when there is no source at all. */
export async function getQuotes(symbols) {
  const source = priceSource();
  if (!source.ready) throw new Error(source.note);
  const quotes = {};
  const errors = {};
  const queue = [];
  for (const symbol of new Set((symbols || []).map((s) => String(s).trim().toUpperCase()))) {
    if (!SYMBOL_RE.test(symbol)) errors[symbol] = 'That is not a valid ticker symbol.';
    else if (queue.length >= MAX_SYMBOLS) errors[symbol] = `Only ${MAX_SYMBOLS} symbols can be looked up at once.`;
    else queue.push(symbol);
  }
  let stopped = null;
  const worker = async () => {
    while (queue.length) {
      const symbol = queue.shift();
      if (stopped) { errors[symbol] = stopped; continue; }
      try {
        quotes[symbol] = await QUOTE_FETCHERS[source.name](symbol);
      } catch (err) {
        errors[symbol] = err.message;
        if (err.stop) stopped = err.message;
      }
    }
  };
  await Promise.all(Array.from({ length: CONCURRENCY }, worker));
  if (Object.keys(quotes).length) setState('quotes', { ...getState('quotes', {}), ...quotes });
  return { quotes, errors };
}

/** The last price seen for each symbol, from the database. Test prices never show up outside test mode. */
export function cachedQuotes() {
  return Object.fromEntries(Object.entries(getState('quotes', {})).filter(([, q]) => (q.source === 'fake') === fakeOn()));
}

// ---------- daily history ----------

const YEAR = 252; // trading days
const MIN_FETCH = 260;
const RETRY_MS = 60 * 60 * 1000;

/** Daily closes plus ready-made numbers. `warning` is set when a refresh failed and older cached prices are returned. */
export async function getHistory(symbol, days = MIN_FETCH) {
  const sym = String(symbol ?? '').trim().toUpperCase();
  if (!SYMBOL_RE.test(sym)) throw new Error('That is not a valid ticker symbol.');
  const want = Math.min(5000, Math.max(1, Math.trunc(Number(days)) || MIN_FETCH));
  const source = historySource();
  if (!source.ready) throw new Error(source.note);

  const wanted = Math.max(want, MIN_FETCH);
  const metaKey = `bars:${sym}`;
  const meta = getState(metaKey);
  let bars = readBars(sym, source.name);
  let warning = null;
  const upToDate = bars.length > 0 && bars.at(-1).date >= lastCompletedDay();
  const deepEnough = meta?.source === source.name && meta.days >= wanted;
  // The provider may not have yesterday's close yet (or the stock no longer trades), so do not ask again on every call.
  const askedRecently = deepEnough && bars.length > 0 && Date.now() - meta.fetched_ms < RETRY_MS;
  if (!(deepEnough && upToDate) && !askedRecently) {
    try {
      bars = await fetchBars(sym, wanted, source.name);
      // Replace everything: after a stock split the older closes change too.
      tx(() => {
        tdb.prepare('DELETE FROM bars WHERE symbol = ?').run(sym);
        const insert = tdb.prepare('INSERT INTO bars (symbol, date, close, source) VALUES (?, ?, ?, ?)');
        for (const b of bars) insert.run(sym, b.date, b.close, source.name);
        setState(metaKey, { source: source.name, days: wanted, fetched_ms: Date.now() });
      });
    } catch (err) {
      if (!bars.length) throw err;
      warning = `${err.message} These are saved prices up to ${bars.at(-1).date}.`;
    }
  }
  return { symbol: sym, source: source.name, bars: bars.slice(-want), stats: computeStats(bars), warning };
}

const readBars = (symbol, source) => tdb.prepare('SELECT date, close FROM bars WHERE symbol = ? AND source = ? ORDER BY date').all(symbol, source).map((r) => ({ ...r }));

async function fetchBars(symbol, days, source) {
  const last = lastCompletedDay();
  if (source === 'fake') return fakeBars(symbol, days, last);
  const data = await twelve('time_series', { symbol, interval: '1day', outputsize: Math.min(5000, days + 1), order: 'asc' }, symbol);
  const bars = (Array.isArray(data?.values) ? data.values : [])
    .map((v) => ({ date: String(v.datetime).slice(0, 10), close: Number(v.close) }))
    .filter((b) => b.close > 0 && b.date <= last) // today's bar is still moving while the market is open
    .sort((a, b) => (a.date < b.date ? -1 : 1));
  if (!bars.length) throw problem(`Twelve Data has no price history for ${symbol}.`);
  return bars;
}

/** Pure: numbers from daily closes (oldest first). Anything without enough data is null. Uses closes only, no dividends. */
export function computeStats(bars) {
  const c = bars.map((b) => b.close);
  const n = c.length;
  const last = n ? c[n - 1] : null;
  const r = (v, dp = 2) => (v === null ? null : Math.round(v * 10 ** dp) / 10 ** dp);
  const change = (back) => (n > back ? (last / c[n - 1 - back] - 1) * 100 : null);
  const sma = (len) => (n >= len ? c.slice(-len).reduce((a, b) => a + b, 0) / len : null);
  const year = n >= YEAR ? c.slice(-YEAR) : null;
  const high = year && Math.max(...year);

  let vol = null;
  if (n >= 21) {
    const moves = c.slice(-21).map((v, i, a) => (i ? Math.log(v / a[i - 1]) : 0)).slice(1);
    const mean = moves.reduce((a, b) => a + b, 0) / moves.length;
    vol = Math.sqrt(moves.reduce((a, b) => a + (b - mean) ** 2, 0) / (moves.length - 1)) * Math.sqrt(YEAR) * 100;
  }
  let drawdown = null; // the worst fall from a high, as a negative percentage
  if (year) {
    let peak = year[0];
    drawdown = 0;
    for (const v of year) {
      peak = Math.max(peak, v);
      drawdown = Math.min(drawdown, (v / peak - 1) * 100);
    }
  }
  return {
    last,
    change_1d_pct: r(change(1)), change_5d_pct: r(change(5)), change_1m_pct: r(change(21)), change_3m_pct: r(change(63)), change_1y_pct: r(change(YEAR)),
    sma20: r(sma(20), 4), sma50: r(sma(50), 4), sma200: r(sma(200), 4),
    high_52w: high, low_52w: year && Math.min(...year), pct_from_52w_high: r(high && (last / high - 1) * 100),
    vol_20d_annual_pct: r(vol), max_drawdown_1y_pct: r(drawdown),
    days: n,
  };
}

// ---------- fake prices (tests only) ----------

// A number from 0 to 1 that is always the same for the same text (FNV-1a with a final mix).
function hash01(s) {
  let h = 2166136261;
  for (let i = 0; i < s.length; i++) h = Math.imul(h ^ s.charCodeAt(i), 16777619);
  h = Math.imul(h ^ (h >>> 15), 2246822507);
  h = Math.imul(h ^ (h >>> 13), 3266489909);
  return ((h ^ (h >>> 16)) >>> 0) / 2 ** 32;
}
// The walk starts at a fixed day, so a given day's close never changes.
function fakeCloses(symbol, until) {
  let price = 20 + hash01(symbol) * 300;
  const bars = [];
  for (let date = '2020-01-02'; date <= until; date = stepTradingDay(date, 1)) {
    price *= 1 + (hash01(`${symbol} ${date}`) - 0.49) * 0.03;
    bars.push({ date, close: Math.round(price * 100) / 100 });
  }
  return bars;
}
const fakeBars = (symbol, days, last) => fakeCloses(symbol, last).slice(-days);
function fakeQuote(symbol, now) {
  const prev = fakeCloses(symbol, lastCompletedDay(now)).at(-1).close;
  const wobble = (hash01(`${symbol} ${Math.floor(now.getTime() / 60000)}`) - 0.5) * 0.01;
  return { price: Math.round(prev * (1 + wobble) * 10000) / 10000, prev_close: prev, at: stamp(now.getTime()), source: 'fake' };
}

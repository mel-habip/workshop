// Market hours, live quotes and daily price history. No AI.
// Prices need a free key saved under Sources: no source without a key clearly allows this use.
// Each pot (see BOOKS in broker.js) has its own market, calendar and list of sources. To add a source, for example one for
// Toronto: write one function in QUOTE_FETCHERS (or HISTORY_FETCHERS), then name it in PROVIDERS, SOURCES and secrets.js.
//   Finnhub      live quotes        https://finnhub.io/docs/api/quote (60 calls a minute on the free plan)
//   Twelve Data  daily history, and quotes when it is the only key saved
//                https://twelvedata.com/docs/market-data (free plan: 8 credits a minute, 800 a day, 1 per symbol)
//   Interactive Brokers  Toronto, live or 15 minutes delayed, through a gateway program on this computer (ibkr-source.js, ibkr.js). No key.
//   Alpha Vantage  end-of-day prices for Toronto https://www.alphavantage.co/documentation/#daily (free: 25 lookups a day, 1 per symbol)
//   fake         made-up prices for tests, only when the TRADING_FAKE_QUOTES=1 environment variable is set. With TRADING_FAKE_DAILY=1 as
//                well, the Canadian pot runs on made-up end-of-day prices; move TRADING_FAKE_NOW forward to get the next day's.
// A pot is priced 'live', 'delayed' or 'daily' (potPricing). The Canadian pot is live or delayed while Interactive Brokers delivers that,
// and otherwise daily. A check decides once and hands its answer (`pots`) to every later question, so it cannot change half-way. Daily prices are fetched only by the evening run in daily.js; everything here
// reads them from the bars table.
import { tdb, getState, setState, tradingSettings, tx } from './db.js';
import { getSecret, listSecrets } from './secrets.js';
import { BOOKS, SYMBOL_RE, bookOf } from './broker.js';
import { ibkrData, ibkrQuote, ibkrHistory } from './ibkr-source.js';

const pad = (n) => String(n).padStart(2, '0');
const stamp = (ms) => new Date(ms).toISOString().slice(0, 19).replace('T', ' ');

// ---------- NYSE and TSX calendars ----------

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

// Toronto Stock Exchange, same layout (dates supplied 2026-12-30). When Christmas falls on a weekend, the two closed weekdays are
// listed in the order Christmas, Boxing Day.
const TSX_NAMES = ["New Year's Day", 'Family Day', 'Good Friday', 'Victoria Day', 'Canada Day', 'Civic Holiday', 'Labour Day',
  'Thanksgiving', 'Christmas Day', 'Boxing Day'];
export const OFFICIAL_TSX = {
  2026: { days: ['01-01', '02-16', '04-03', '05-18', '07-01', '08-03', '09-07', '10-12', '12-25', '12-28'], early: ['12-24'] },
  2027: { days: ['01-01', '02-15', '03-26', '05-24', '07-01', '08-02', '09-06', '10-11', '12-27', '12-28'], early: ['12-24'] },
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

/** The same from Toronto's rules: a weekend holiday is observed on the next weekday that is not already a holiday. */
export function ruleCalendarTsx(year) {
  const nextWeekday = (date) => { while (weekday(date) % 6 === 0) date = addDays(date, 1); return date; };
  const christmas = nextWeekday(`${year}-12-25`);
  const boxing = nextWeekday(addDays(christmas, 1));
  const days = [
    nextWeekday(`${year}-01-01`), nthWeekday(year, 2, 1, 3), addDays(easter(year), -2),
    addDays(`${year}-05-24`, -((weekday(`${year}-05-24`) + 6) % 7)), // the Monday before May 25
    nextWeekday(`${year}-07-01`), nthWeekday(year, 8, 1, 1), nthWeekday(year, 9, 1, 1), nthWeekday(year, 10, 1, 2), christmas, boxing,
  ];
  return { holidays: new Map(days.map((d, i) => [d, TSX_NAMES[i]])), early: new Set([`${year}-12-24`].filter((d) => weekday(d) % 6 !== 0)) };
}

const MARKETS = {
  us: { names: NAMES, official: OFFICIAL, rule: ruleCalendar },
  tsx: { names: TSX_NAMES, official: OFFICIAL_TSX, rule: ruleCalendarTsx },
};
const calendars = new Map();
function calendar(year, market) {
  const key = `${market} ${year}`;
  if (!calendars.has(key)) {
    const { names, official, rule } = MARKETS[market];
    const o = official[year];
    calendars.set(key, o
      ? { holidays: new Map(o.days.map((d, i) => [`${year}-${d}`, names[i]]).filter((_, i) => o.days[i])), early: new Set(o.early.map((d) => `${year}-${d}`)) }
      : rule(year));
  }
  return calendars.get(key);
}
const holidayName = (date, market) => calendar(Number(date.slice(0, 4)), market).holidays.get(date) ?? null;
export const isTradingDay = (date, market) => weekday(date) % 6 !== 0 && !holidayName(date, market);
const OPEN_MIN = 9 * 60 + 30;
const closeMin = (date, market) => (calendar(Number(date.slice(0, 4)), market).early.has(date) ? 13 * 60 : 16 * 60);
export function stepTradingDay(date, step, market) {
  do date = addDays(date, step); while (!isTradingDay(date, market));
  return date;
}

// Toronto keeps the same clock as New York, so one time zone serves both markets.
const etFormat = new Intl.DateTimeFormat('en-US', {
  timeZone: 'America/New_York', hourCycle: 'h23', year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit',
});
export function toEt(d) {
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

/** When a trading day's session starts and ends, as Dates. */
export const sessionOpen = (date) => fromEt(date, OPEN_MIN);
export const sessionClose = (date, market) => fromEt(date, closeMin(date, market));

// Tests only: with the fake price source on, TRADING_FAKE_NOW (an ISO time) pretends it is that moment.
export const clockNow = () => (process.env.TRADING_FAKE_QUOTES === '1' && process.env.TRADING_FAKE_NOW ? new Date(process.env.TRADING_FAKE_NOW) : new Date());

/** Opening hours of one market: 'us' (NYSE, NASDAQ) or 'tsx' (Toronto). */
export function marketClock(now = clockNow(), market = 'us') {
  const { date, minutes, text } = toEt(now);
  const trading = isTradingDay(date, market);
  const close = closeMin(date, market);
  const open = trading && minutes >= OPEN_MIN && minutes < close;
  const ahead = trading && minutes < OPEN_MIN;
  let reason = 'after the close';
  if (holidayName(date, market)) reason = `holiday: ${holidayName(date, market)}`;
  else if (!trading) reason = 'weekend';
  else if (open) reason = 'open';
  else if (ahead) reason = 'before the open';
  return {
    open,
    now_et: text,
    reason,
    opens_at: ahead ? fromEt(date, OPEN_MIN).toISOString() : null,
    closes_at: open ? fromEt(date, close).toISOString() : null,
    next_open: fromEt(ahead ? date : stepTradingDay(date, 1, market), OPEN_MIN).toISOString(),
    minutes_since_open: open ? minutes - OPEN_MIN : null,
    minutes_to_close: open ? close - minutes : null,
  };
}

export function marketClocks(now = clockNow()) {
  const us = marketClock(now, 'us');
  const tsx = marketClock(now, 'tsx');
  return { us, tsx, any_open: us.open || tsx.open };
}

/** What each pot can do right now: { usd: { clock, source, can_trade }, cad: {...} }. With daily prices orders wait for the next open, so the hour does not matter. */
export function potMarkets(clocks = marketClocks()) {
  return Object.fromEntries(Object.entries(BOOKS).map(([book, { market }]) => {
    const source = priceSource(book);
    return [book, { clock: clocks[market], source, can_trade: source.ready && (source.pricing === 'daily' || clocks[market].open) }];
  }));
}

const marketOf = (symbol) => BOOKS[bookOf(symbol)].market;
export function lastCompletedDay(market, now = new Date()) {
  const { date, minutes } = toEt(now);
  return isTradingDay(date, market) && minutes >= closeMin(date, market) ? date : stepTradingDay(date, -1, market);
}

// ---------- which source ----------

const PROVIDERS = {
  finnhub: { label: 'Finnhub', per_minute: 60 },
  twelvedata: { label: 'Twelve Data', per_minute: 8 },
  ibkr: { label: 'Interactive Brokers', per_minute: Infinity }, // paced in ibkr.js
  alphavantage: { label: 'Alpha Vantage', per_minute: Infinity }, // its limits, a few a minute and 25 a day, are kept by daily.js
};
const LABELS = Object.fromEntries(Object.entries(PROVIDERS).map(([name, p]) => [name, p.label]));
const callTimes = Object.fromEntries(Object.keys(PROVIDERS).map((name) => [name, []]));
const fakeOn = () => process.env.TRADING_FAKE_QUOTES === '1';

// First choice first. A source counts only when its key (same name in secrets.js) is saved.
const SOURCES = {
  quotes: { usd: ['finnhub', 'twelvedata'], cad: ['finnhub'] },
  history: { usd: ['twelvedata'], cad: ['twelvedata'] },
};
// End-of-day sources, used when no live source is known to cover the pot's market.
const DAILY_SOURCES = { cad: ['alphavantage'] };
const RETRY_REFUSED_MS = 24 * 60 * 60 * 1000;

// Free plans may leave Toronto out, and only trying tells. The last answer is remembered so the app can show it without a
// lookup, and a refusing source is asked again once a day, or at once when its key is saved again.
const outcomeKey = (kind, book, name) => `source:${kind}:${book}:${name}`;
export const keySetAt = (name) => listSecrets().find((s) => s.name === name)?.set_at ?? null;
function lastOutcome(kind, book, name) {
  const last = getState(outcomeKey(kind, book, name));
  return last?.key_set_at === keySetAt(name) ? last : null;
}
/** After a lookup. Nothing found says little about one odd symbol, but a lot when nothing ever worked or the index fund is missing. */
function noteOutcome(kind, book, name, symbols, found) {
  if (name === 'fake' || book === 'usd') return;
  if (!found && lastOutcome(kind, book, name)?.ok && !symbols.includes(tradingSettings().benchmark_cad)) return;
  setState(outcomeKey(kind, book, name), { ok: found, at_ms: Date.now(), key_set_at: keySetAt(name) });
}

/** The source to use for a pot: { name, last, ready, attempt }. attempt is also true when a refusing source is due another try. */
function choose(kind, book) {
  if (fakeOn()) return { name: 'fake', last: null, ready: true, attempt: true };
  const options = SOURCES[kind][book].filter((name) => getSecret(name)).map((name) => {
    const last = book === 'usd' ? null : lastOutcome(kind, book, name);
    const ready = last?.ok !== false;
    return { name, last, ready, attempt: ready || Date.now() - last.at_ms >= RETRY_REFUSED_MS };
  });
  return options.find((o) => o.ready) ?? options.find((o) => o.attempt) ?? options[0] ?? { name: null, last: null, ready: false, attempt: false };
}

/** The end-of-day source for a pot, or null. */
export function dailySource(book) {
  if (fakeOn()) return book === 'cad' && process.env.TRADING_FAKE_DAILY === '1' ? 'fake' : null;
  return (DAILY_SOURCES[book] ?? []).find((name) => getSecret(name)) ?? null;
}
// Interactive Brokers comes first for Toronto while it delivers: 'live', 'delayed' or null.
const brokerData = (book) => (book === 'cad' && !fakeOn() ? ibkrData() : null);
/** How a pot is priced: as Interactive Brokers delivers, else 'daily' when it has an end-of-day source and no live source has ever worked for its market, else 'live'. */
export function potPricing(book) {
  if (brokerData(book)) return brokerData(book);
  if (!dailySource(book)) return 'live';
  return !fakeOn() && SOURCES.quotes[book].some((name) => getSecret(name) && lastOutcome('quotes', book, name)?.ok) ? 'live' : 'daily';
}
/** The trouble the last evening run had with its source, or null: { message, bad_key }. A new key starts clean. */
function dailyProblem(name) {
  const p = getState('daily_problem');
  return p && p.key_set_at === keySetAt(name) ? p : null;
}
export function setDailyProblem(name, err) {
  setState('daily_problem', err && { message: err.message, bad_key: Boolean(err.bad_key), key_set_at: keySetAt(name) });
}
function dailySourceOut(name) {
  const p = dailyProblem(name);
  const note = name === 'fake' ? 'These are made-up end-of-day test prices, not real ones.'
    : `Toronto closing prices come from ${LABELS[name]} every evening, so Canadian orders wait and fill at the next opening price.`;
  return { name, ready: !p?.bad_key, note: p ? `${note} Last try: ${p.message}` : note };
}

export function priceSource(book = 'usd') {
  const data = brokerData(book);
  if (data) return { name: 'ibkr', ready: true, pricing: data, note: data === 'live' ? 'Live Toronto prices come from Interactive Brokers.'
    : 'Toronto prices come from Interactive Brokers about 15 minutes late, so a Canadian order fills at the price from when it was placed, once that price arrives.' };
  const pricing = potPricing(book);
  if (pricing === 'daily') return { ...dailySourceOut(dailySource(book)), pricing };
  const { name, last, ready } = choose('quotes', book);
  let note;
  if (name === 'fake') note = 'These are made-up test prices, not real ones.';
  else if (book === 'cad') {
    if (!name) note = 'There is no source for Toronto prices yet. A free Alpha Vantage key under Sources brings end-of-day prices.';
    else if (!ready) note = `${LABELS[name]} does not give Toronto prices with the saved key, so the Canadian pot can only research for now. A free Alpha Vantage key brings end-of-day prices.`;
    else note = last ? `Toronto prices come from ${LABELS[name]}.` : `Toronto prices have not been tried yet. ${LABELS[name]} will be asked at the next check.`;
  } else if (name === 'finnhub') note = 'Prices come from Finnhub.';
  else if (name === 'twelvedata') note = 'Prices come from Twelve Data, which only allows 8 lookups a minute. A Finnhub key allows more.';
  else note = 'Add a Finnhub key under Sources to get prices.';
  return { name, ready, note, pricing };
}
export function historySource(book = 'usd') {
  if (brokerData(book)) return { name: 'ibkr', ready: true, note: 'Toronto price history comes from Interactive Brokers.' };
  if (potPricing(book) === 'daily') return dailySourceOut(dailySource(book));
  const { name, last, ready } = choose('history', book);
  let note;
  if (name === 'fake') note = 'This is made-up test history, not real prices.';
  else if (!name) note = 'Add a Twelve Data key under Sources to get price history.';
  else if (book === 'cad') {
    if (!ready) note = `${LABELS[name]} does not give Toronto price history with the saved key. Its free plan leaves Toronto out.`;
    else note = last ? `Toronto price history comes from ${LABELS[name]}.` : `Toronto price history has not been tried yet. ${LABELS[name]}'s free plan may leave it out.`;
  } else note = 'Daily price history comes from Twelve Data.';
  return { name, ready, note };
}

// ---------- fetching ----------

// stop: every further call would fail the same way, so the caller should not go on.
// no_data: the source answered, but has nothing for this symbol.
const problem = (message, flags = {}) => Object.assign(new Error(message), flags);

// Provider messages are never passed on: they could repeat the key.
function statusProblem(source, code, symbol) {
  const label = LABELS[source];
  if (code === 429) return problem(`${label} says its free limit is used up for now. Try again in a few minutes.`, { stop: true });
  if (code === 401) return problem(`${label} did not accept the saved key. Check it under Sources.`, { stop: true, bad_key: true });
  if (code === 403) return problem(`${label} does not include ${symbol} in the free plan.`, { no_data: true });
  if (code === 400 || code === 404) return problem(`${label} does not know the symbol ${symbol}.`, { no_data: true });
  return problem(`${label} had a problem (code ${code}).`);
}

async function getJson(source, url, headers, symbol) {
  const times = callTimes[source];
  const now = Date.now();
  while (times.length && now - times[0] >= 60000) times.shift();
  const { per_minute } = PROVIDERS[source];
  if (times.length >= per_minute) throw problem(`${LABELS[source]} allows ${per_minute} lookups a minute and they are used up. Try again in a minute.`, { stop: true });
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
  if (!(price > 0) || !(unix > 0)) throw problem(`${LABELS[source]} has no price for ${symbol}.`, { no_data: true });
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
  ibkr: ibkrQuote,
  async fake(symbol) {
    return fakeQuote(symbol, new Date());
  },
};

// ---------- end-of-day prices ----------

// Each returns [{ date, open, high, low, close }], oldest first, up to and including `last` (the newest finished session).
const DAILY_FETCHERS = {
  async alphavantage(symbol, last) {
    // Our SHOP.TO is their SHOP.TRT. The key can only travel in the address, so the address must never reach an error or a log.
    const params = new URLSearchParams({ function: 'TIME_SERIES_DAILY', symbol: symbol.replace(/\.TO$/, '.TRT'), apikey: getSecret('alphavantage') ?? '' });
    const data = await getJson('alphavantage', `https://www.alphavantage.co/query?${params}`, {}, symbol);
    // Trouble arrives as a normal answer whose text can repeat the key: look at which kind it is, never pass it on.
    if (data?.['Error Message']) {
      if (/api\s?key/i.test(data['Error Message'])) throw statusProblem('alphavantage', 401, symbol);
      throw problem(`Alpha Vantage does not know the symbol ${symbol}.`, { no_data: true });
    }
    if (data?.Note || data?.Information) throw problem('Alpha Vantage says its free limit is used up for today.', { stop: true, day_over: true });
    const bars = Object.entries(data?.['Time Series (Daily)'] ?? {})
      .map(([date, v]) => ({ date, open: Number(v?.['1. open']), high: Number(v?.['2. high']), low: Number(v?.['3. low']), close: Number(v?.['4. close']) }))
      .filter((b) => /^\d{4}-\d\d-\d\d$/.test(b.date) && b.date <= last && b.open > 0 && b.high > 0 && b.low > 0 && b.close > 0)
      .sort((a, b) => (a.date < b.date ? -1 : 1));
    if (!bars.length) throw problem(`Alpha Vantage has no daily prices for ${symbol}.`, { no_data: true });
    return bars;
  },
  async fake(symbol, last) {
    return fakeCloses(symbol, last).map((b, i, all) => {
      const open = Math.round((all[i - 1]?.close ?? b.close) * (1 + (hash01(`${symbol} ${b.date} open`) - 0.5) * 0.01) * 100) / 100;
      return { date: b.date, open, high: Math.max(open, b.close), low: Math.min(open, b.close), close: b.close };
    }).slice(-100);
  },
};
export const fetchDailyBars = (name, symbol, last) => DAILY_FETCHERS[name](symbol, last);

// Made-up daily bars get their own label, so they never mix with the made-up live history.
export const barSource = (name) => (name === 'fake' ? 'fake daily' : name);
const noDailyYet = (symbol) => `There are no prices for ${symbol} yet. Add it to the watchlist; prices arrive this evening (after the next Toronto trading day).`;

/** The latest stored close of every symbol of a daily pot, in the shape of a quote but marked `end_of_day`, with the day it is from. */
export function lastCloses(book = 'cad') {
  const source = barSource(dailySource(book));
  const rows = tdb.prepare(`SELECT b.symbol, b.date, b.close,
      (SELECT p.close FROM bars p WHERE p.symbol = b.symbol AND p.source = b.source AND p.date < b.date ORDER BY p.date DESC LIMIT 1) AS prev
    FROM bars b WHERE b.source = ? AND b.date = (SELECT MAX(m.date) FROM bars m WHERE m.symbol = b.symbol AND m.source = b.source)`).all(source);
  return Object.fromEntries(rows.filter((r) => bookOf(r.symbol) === book).map((r) => [r.symbol, {
    price: r.close, prev_close: r.prev, at: stamp(sessionClose(r.date, BOOKS[book].market).getTime()), source: dailySource(book), end_of_day: true, date: r.date,
    note: `Closing price of ${r.date}, not a live price.`,
  }]));
}

// ---------- quotes ----------

const MAX_SYMBOLS = 40;
const CONCURRENCY = 4;
/**
 * Latest prices, each pot from its own source. A symbol that fails lands in `errors`; it only throws when there is no source at all.
 * `pots` (from potMarkets) fixes which source each pot uses. `budget`: { left }, how many more lookups at Interactive Brokers are allowed.
 */
export async function getQuotes(symbols, { pots = null, budget = null } = {}) {
  const via = Object.fromEntries(Object.keys(BOOKS).map((book) => [book, pots?.[book]?.source ?? priceSource(book)]));
  if (Object.values(via).every((s) => s.pricing === 'live' && !s.name)) throw new Error(via.usd.note);
  const quotes = {};
  const errors = {};
  const wanted = Object.fromEntries(Object.keys(BOOKS).map((book) => [book, []]));
  let count = 0;
  for (const symbol of new Set((symbols || []).map((s) => String(s).trim().toUpperCase()))) {
    if (!SYMBOL_RE.test(symbol)) errors[symbol] = 'That is not a valid ticker symbol.';
    else if (count >= MAX_SYMBOLS) errors[symbol] = `Only ${MAX_SYMBOLS} symbols can be looked up at once.`;
    else { wanted[bookOf(symbol)].push(symbol); count++; }
  }
  const stopped = {}; // source -> why it cannot be asked any more in this call
  const worked = new Set();
  // One pot after the other, US first: trouble with Toronto symbols must not cost the US ones their prices.
  for (const [book, list] of Object.entries(wanted)) {
    if (!list.length) continue;
    if (via[book].pricing === 'daily') { // no lookup: the evening run fetches these
      const closes = lastCloses(book);
      for (const symbol of list) {
        if (closes[symbol]) quotes[symbol] = closes[symbol];
        else errors[symbol] = noDailyYet(symbol);
      }
      continue;
    }
    const broker = via[book].name === 'ibkr';
    const { name, attempt } = broker ? { name: 'ibkr', attempt: true } : choose('quotes', book);
    if (!attempt) {
      for (const symbol of list) errors[symbol] = priceSource(book).note;
      continue;
    }
    const queue = [...list];
    let found = false;
    let refused = false;
    const worker = async () => {
      while (queue.length) {
        const symbol = queue.shift();
        if (stopped[name]) { errors[symbol] = stopped[name]; continue; }
        if (broker && budget && budget.left-- <= 0) { errors[symbol] = 'Too many prices were asked for in this check.'; continue; }
        try {
          quotes[symbol] = await QUOTE_FETCHERS[name](symbol);
          found = true;
        } catch (err) {
          errors[symbol] = err.message;
          if (err.stop) stopped[name] = err.message;
          // A key that just worked for the other pot is not a bad key: this market is simply not included.
          if (err.no_data || (err.bad_key && worked.has(name))) refused = true;
        }
      }
    };
    await Promise.all(Array.from({ length: broker ? 2 * CONCURRENCY : CONCURRENCY }, worker));
    if (broker) {
      // The last evening's close, marked as such, is better than nothing for the books.
      const closes = dailySource(book) ? lastCloses(book) : {};
      for (const symbol of list) if (!quotes[symbol] && closes[symbol]) { quotes[symbol] = closes[symbol]; delete errors[symbol]; }
      continue;
    }
    if (found) worked.add(name);
    if (found || refused) noteOutcome('quotes', book, name, list, found);
    if (!found && refused && !choose('quotes', book).ready) for (const symbol of list) errors[symbol] = priceSource(book).note;
  }
  const live = Object.fromEntries(Object.entries(quotes).filter(([, q]) => !q.end_of_day));
  if (Object.keys(live).length) setState('quotes', { ...getState('quotes', {}), ...live });
  return { quotes, errors };
}

/** The last price seen for each symbol, from the database: in a daily pot its last close, in a delayed one whichever is newer. Test prices never show up outside test mode. */
export function cachedQuotes() {
  const daily = Object.keys(BOOKS).filter((book) => potPricing(book) === 'daily');
  const live = Object.entries(getState('quotes', {})).filter(([symbol, q]) => (q.source === 'fake') === fakeOn() && !daily.includes(bookOf(symbol)));
  const out = Object.assign(Object.fromEntries(live), ...daily.map(lastCloses));
  if (brokerData('cad') && dailySource('cad')) {
    for (const [symbol, close] of Object.entries(lastCloses('cad'))) if (!(out[symbol]?.at >= close.at)) out[symbol] = close;
  }
  return out;
}

// ---------- daily history ----------

const YEAR = 252; // trading days
const MIN_FETCH = 260;
const RETRY_MS = 60 * 60 * 1000;

/** Daily closes plus ready-made numbers. `warning` is set when a refresh failed and older cached prices are returned. `pots`: see getQuotes. */
export async function getHistory(symbol, days = MIN_FETCH, { pots = null } = {}) {
  const sym = String(symbol ?? '').trim().toUpperCase();
  if (!SYMBOL_RE.test(sym)) throw new Error('That is not a valid ticker symbol.');
  const want = Math.min(5000, Math.max(1, Math.trunc(Number(days)) || MIN_FETCH));
  const book = bookOf(sym);
  const via = pots?.[book]?.source ?? priceSource(book);
  const evening = (warning = null) => {
    const name = dailySource(book);
    const stored = name ? readBars(sym, barSource(name)) : [];
    return stored.length ? { symbol: sym, source: name, bars: stored.slice(-want), stats: computeStats(stored), warning } : null;
  };
  if (via.pricing === 'daily') {
    const out = evening();
    if (!out) throw new Error(noDailyYet(sym));
    return out;
  }
  const broker = via.name === 'ibkr';
  const source = broker ? { name: 'ibkr', attempt: true } : choose('history', book);
  if (!source.attempt) throw new Error(historySource(book).note);

  const wanted = Math.max(want, MIN_FETCH);
  const table = broker ? 'ibkr_bars' : 'bars'; // apart, so that neither wipes the other's
  const metaKey = `${table}:${sym}`;
  const meta = getState(metaKey);
  let bars = readBars(sym, source.name);
  let warning = null;
  const upToDate = bars.length > 0 && bars.at(-1).date >= lastCompletedDay(marketOf(sym));
  const deepEnough = meta?.source === source.name && meta.days >= wanted;
  // The provider may not have yesterday's close yet (or the stock no longer trades), so do not ask again on every call.
  const askedRecently = deepEnough && bars.length > 0 && Date.now() - meta.fetched_ms < RETRY_MS;
  if (!(deepEnough && upToDate) && !askedRecently) {
    try {
      bars = await HISTORY_FETCHERS[source.name](sym, wanted, lastCompletedDay(marketOf(sym)));
      if (!broker) noteOutcome('history', book, source.name, [sym], true);
      // Replace everything: after a stock split the older closes change too.
      tx(() => {
        tdb.prepare(`DELETE FROM ${table} WHERE symbol = ?`).run(sym);
        const insert = tdb.prepare(`INSERT INTO ${table} (symbol, date, close, source) VALUES (?, ?, ?, ?)`);
        for (const b of bars) insert.run(sym, b.date, b.close, source.name);
        setState(metaKey, { source: source.name, days: wanted, fetched_ms: Date.now() });
      });
    } catch (err) {
      if (err.no_data && !broker) noteOutcome('history', book, source.name, [sym], false);
      const other = !bars.length && broker && evening(`${err.message} These are end-of-day prices from ${LABELS[dailySource(book)]}.`);
      if (other) return other;
      if (!bars.length) throw err.no_data && !broker && !choose('history', book).ready ? new Error(historySource(book).note) : err;
      warning = `${err.message} These are saved prices up to ${bars.at(-1).date}.`;
    }
  }
  return { symbol: sym, source: source.name, bars: bars.slice(-want), stats: computeStats(bars), warning };
}

const readBars = (symbol, source) => tdb.prepare(`SELECT date, close FROM ${source === 'ibkr' ? 'ibkr_bars' : 'bars'} WHERE symbol = ? AND source = ? ORDER BY date`).all(symbol, source).map((r) => ({ ...r }));

// Each returns [{ date, close }], oldest first, up to and including `last` (the newest finished trading day).
const HISTORY_FETCHERS = {
  async twelvedata(symbol, days, last) {
    // Twelve Data writes Toronto's RCI-B.TO as RCI.B with the exchange apart. Without the exchange it could return another company.
    const listing = bookOf(symbol) === 'cad' ? { symbol: symbol.slice(0, -3).replaceAll('-', '.'), exchange: 'TSX' } : { symbol };
    const data = await twelve('time_series', { ...listing, interval: '1day', outputsize: Math.min(5000, days + 1), order: 'asc' }, symbol);
    const bars = (Array.isArray(data?.values) ? data.values : [])
      .map((v) => ({ date: String(v.datetime).slice(0, 10), close: Number(v.close) }))
      .filter((b) => b.close > 0 && b.date <= last) // today's bar is still moving while the market is open
      .sort((a, b) => (a.date < b.date ? -1 : 1));
    if (!bars.length) throw problem(`Twelve Data has no price history for ${symbol}.`, { no_data: true });
    return bars;
  },
  ibkr: ibkrHistory,
  async fake(symbol, days, last) {
    return fakeCloses(symbol, last).slice(-days);
  },
};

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
  for (let date = '2020-01-02'; date <= until; date = stepTradingDay(date, 1, marketOf(symbol))) {
    price *= 1 + (hash01(`${symbol} ${date}`) - 0.49) * 0.03;
    bars.push({ date, close: Math.round(price * 100) / 100 });
  }
  return bars;
}
function fakeQuote(symbol, now) {
  const prev = fakeCloses(symbol, lastCompletedDay(marketOf(symbol), now)).at(-1).close;
  const wobble = (hash01(`${symbol} ${Math.floor(now.getTime() / 60000)}`) - 0.5) * 0.01;
  return { price: Math.round(prev * (1 + wobble) * 10000) / 10000, prev_close: prev, at: stamp(now.getTime()), source: 'fake' };
}

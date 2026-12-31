// Toronto prices from Interactive Brokers for the bot: keeps the connection in ibkr.js alive, finds out whether the prices are live or
// delayed, limits how much is asked, and leaves its findings in the `ibkr` state so that no screen has to touch the network. No AI.
//   The gateway is optional (scripts/ibkr-setup.sh). Without it every try is a refused connection on this computer, and the pot goes on
//   with end-of-day prices. IBKR_PORT sets another port; IBKR_PORT=0 switches this off. Test prices (TRADING_FAKE_QUOTES=1) do too.
//   What costs money at IBKR is never asked for: no "snapshot" and no "regulatory snapshot", only a subscription that is cancelled at once.
import { getState, setState } from './db.js';
import { IbkrClient, DEFAULT_PORT } from './ibkr.js';

const PROBE = 'XIU.TO'; // the most traded Toronto index fund: if this has no price, nothing has
const PROBE_OPEN_MS = 5 * 60_000;
const PROBE_CLOSED_MS = 60 * 60_000;
const FRESH_MS = 3 * 60_000; // older findings than this are not trusted (the keep-alive runs every 30 seconds)
const KNOWN_MS = 4 * 24 * 60 * 60_000; // over a night or a weekend, "live or delayed" stays what it last was
export const DAILY_CAP = 2500; // price requests a day; a normal day needs about 1,000
const DELAY_MIN = 15; // IBKR's delayed prices are 15 to 20 minutes old
const NO_TIME_MIN = 20;

const stamp = (ms) => new Date(ms).toISOString().slice(0, 19).replace('T', ' ');
const problem = (message, flags) => Object.assign(new Error(message), flags);

/** The port, or 0 when this is switched off. */
export function ibkrPort() {
  if (process.env.TRADING_FAKE_QUOTES === '1') return 0;
  const raw = process.env.IBKR_PORT?.trim();
  if (!raw) return DEFAULT_PORT;
  const n = Number(raw);
  return Number.isInteger(n) && n > 0 && n < 65536 ? n : 0;
}

let client = null;
let misses = 0;
let probedAt = 0;
let busy = false;
let timings;

function connection() {
  const port = ibkrPort();
  if (!port) return null;
  if (client?.port !== port) {
    client?.close();
    client = new IbkrClient({ port, timings });
  }
  return client;
}
/** For the tests: forget everything, and use other waiting times. */
export function resetIbkr(newTimings) {
  client?.close();
  client = null;
  misses = 0;
  probedAt = 0;
  timings = newTimings;
}

const saved = () => ({ connected: false, data: 'none', known_ms: 0, note: '', last_ok_at: null, checked_ms: 0, ...getState('ibkr', {}) });
const save = (patch) => setState('ibkr', { ...saved(), ...patch, checked_ms: Date.now() });

/** 'live', 'delayed', or null when Interactive Brokers cannot be used for Toronto right now. */
export function ibkrData() {
  if (!client?.connected || client.port !== ibkrPort()) return null;
  const s = saved();
  return s.connected && s.data !== 'none' && Math.abs(Date.now() - s.checked_ms) < FRESH_MS ? s.data : null;
}

/** Keeps the connection up and checks what it delivers. Called often by the scheduler; `open`: is the Toronto market open? Never throws. */
export async function ibkrTick({ open = true } = {}) {
  const c = connection();
  if (!c || busy) return;
  busy = true;
  try {
    const was = c.connected;
    try {
      await c.time();
    } catch (err) {
      save({ connected: false, note: c.trouble || err.message });
      return;
    }
    if (!was) probedAt = 0;
    const s = saved();
    if (Math.abs(Date.now() - probedAt) < (open ? PROBE_OPEN_MS : PROBE_CLOSED_MS)) {
      save({ connected: true });
      return;
    }
    probedAt = Date.now();
    try {
      const { type } = await ask(() => c.quote(PROBE));
      misses = 0;
      save({ connected: true, data: type, known_ms: Date.now(), note: '', last_ok_at: stamp(Date.now()) });
    } catch (err) {
      if (!c.connected) return void save({ connected: false, note: c.trouble || err.message });
      misses++;
      // One late answer is no news, and with the market closed there may simply be no price. A clear "no" counts at once.
      const keep = s.data !== 'none' && !err.code && (open ? misses < 2 : Date.now() - s.known_ms < KNOWN_MS);
      if (misses < 2) probedAt = Math.min(probedAt, Date.now() - PROBE_OPEN_MS + 60_000); // look again in a minute
      save({ connected: true, ...(keep ? {} : { data: 'none' }), note: err.message });
    }
  } catch (err) {
    console.error('The Interactive Brokers check failed:', err);
  } finally {
    busy = false;
  }
}

async function ask(fn) {
  const date = new Date().toISOString().slice(0, 10);
  const today = getState('ibkr_used');
  const used = today?.date === date ? today.used : 0;
  if (used >= DAILY_CAP) throw problem(`The app asks Interactive Brokers at most ${DAILY_CAP} times a day, and that is used up.`, { stop: true });
  setState('ibkr_used', { date, used: used + 1 });
  try {
    return await fn();
  } catch (err) {
    // Logged in elsewhere, or the connection went: the whole pot should know now, not at the next look.
    if (err.code === 10197) save({ data: 'none', note: err.message });
    else if (client && !client.connected) save({ connected: false, note: client?.trouble || err.message });
    throw err;
  }
}

/** One price in the shape of a quote. A delayed one says so (`delayed: true`) and `at` is when that was the market's price, never later. */
export async function ibkrQuote(symbol) {
  const c = connection();
  if (!c?.connected) throw problem(c?.trouble || 'Interactive Brokers is not connected.', { stop: true });
  const q = await ask(() => c.quote(symbol));
  const now = Date.now();
  const traded = q.last_at ? q.last_at * 1000 : null;
  const quote = { price: q.last, prev_close: q.close, at: '', source: 'ibkr' };
  if (q.type === 'delayed') {
    // Whatever time IBKR sends, a delayed price is never younger than the delay: an order must not fill at a price from before it.
    quote.at = stamp(Math.min(traded ?? now - NO_TIME_MIN * 60_000, now - DELAY_MIN * 60_000));
    return { ...quote, delayed: true, note: `About ${DELAY_MIN} minutes delayed, not a live price.` };
  }
  // With live buyers and sellers the price is current even when the last trade was a while ago; it is kept between the two.
  if (!q.frozen && q.bid > 0 && q.ask >= q.bid) return { ...quote, price: Math.min(q.ask, Math.max(q.bid, q.last)), at: stamp(now) };
  return { ...quote, at: stamp(traded ?? now - (NO_TIME_MIN + 1) * 60_000) };
}

/** Daily closes up to and including `last`, oldest first. */
export async function ibkrHistory(symbol, days, last) {
  const c = connection();
  if (!c?.connected) throw problem(c?.trouble || 'Interactive Brokers is not connected.', { stop: true });
  const bars = (await ask(() => c.history(symbol, `${Math.min(10, Math.ceil(days / 250))} Y`))).filter((b) => b.date <= last).map(({ date, close }) => ({ date, close }));
  if (!bars.length) throw problem(`Interactive Brokers has no price history for ${symbol}.`, { no_data: true });
  return bars;
}

/** For the summary, from the database only: { connected, port, data: 'live' | 'delayed' | 'none', note, last_ok_at }. */
export function ibkrStatus() {
  const port = ibkrPort();
  const { note, last_ok_at } = saved();
  const connected = Boolean(client?.connected) && saved().connected;
  const data = ibkrData() ?? 'none';
  let text;
  if (!port) text = 'Interactive Brokers is switched off on this computer.';
  else if (!connected) text = `${client?.trouble || note || 'Interactive Brokers is not connected.'} Until it is, the Canadian pot does without it.`;
  else if (data === 'live') text = 'Connected, with live Toronto prices.';
  else if (data === 'delayed') text = 'Connected. Toronto prices arrive about 15 minutes late.';
  else text = `Connected, but there are no Toronto prices. ${note || 'The first look has not finished yet.'}`;
  return { connected, port, data, note: text, last_ok_at };
}

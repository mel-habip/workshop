// A small client for Interactive Brokers' IB Gateway: it reads prices and can do nothing else. No AI, no database, no settings.
//   - It only ever talks to 127.0.0.1. The gateway (scripts/ibkr-setup.sh) holds the login; no credential ever comes near this file.
//   - SENDS below is every message this client is able to send. There is no order and no account message in it, on purpose.
//   - It refuses a gateway that is logged in to anything but a paper (practice) account.
//
// Written from IBKR's own TWS API package 10.50.01 (interactivebrokers.github.io: ibapi/client.py, comm.py, message.py and the .proto
// files, which give the field numbers used here), cross-checked with the open-source ib_async 3.x. No code was copied from either.
// Since December 2026 IBKR only supports gateways from 10.50.1 on, and those speak "protobuf" messages, so that is what is spoken here
// (server version 226, the newest one that package describes), not the older text messages.
//   Frame    4-byte length, 4-byte message number, body. A number above 200 means a protobuf body for message (number - 200).
//   Greeting "API\0", then "v100..226"; the gateway answers with the version it picked and its clock.
// Not checked against a real gateway yet: scripts/ibkr-probe.mjs is there to do that and to say what is wrong.
import net from 'node:net';

const HOST = '127.0.0.1';
export const DEFAULT_PORT = 4002; // IB Gateway, paper. Trader Workstation (paper) uses 7497.
const VERSION = 226;
const PROTOBUF = 200;
const MAX_FRAME = 16 * 1024 * 1024;

export const SENDS = Object.freeze({
  REQ_MARKET_DATA: 1, CANCEL_MARKET_DATA: 2, REQ_CONTRACT: 9, REQ_HISTORY: 20, CANCEL_HISTORY: 25, REQ_TIME: 49, REQ_DATA_TYPE: 59, START_API: 71,
});
const GETS = {
  TICK_PRICE: 1, ERROR: 4, NEXT_VALID_ID: 9, CONTRACT: 10, ACCOUNTS: 15, HISTORY: 17, TICK_STRING: 46, TIME: 49,
  CONTRACT_END: 52, DATA_TYPE: 58, HISTORY_END: 108,
};
// Price ticks, live and delayed. The delayed set is IBKR's 66-76; 45 and 88 are the time of the last trade.
const TICKS = { 1: 'bid', 2: 'ask', 4: 'last', 9: 'close', 14: 'open', 66: 'bid', 67: 'ask', 68: 'last', 75: 'close', 76: 'open' };
const LAST_TIME_TICKS = [45, 88];

// ---------- protobuf, the part of it that is needed ----------

function varint(value) {
  let v = BigInt.asUintN(64, BigInt(value));
  const out = [];
  do {
    const more = v > 127n;
    out.push(Number(v & 127n) | (more ? 128 : 0));
    v >>= 7n;
  } while (v);
  return Buffer.from(out);
}
/** fields: [[number, value], ...]. Whole numbers and booleans, texts, and Buffers (a nested message). Empty values are left out, as IBKR does. */
export function encode(fields) {
  const out = [];
  for (const [no, value] of fields) {
    if (value === undefined || value === null || value === '' || value === false || value === 0) continue;
    if (typeof value === 'number' || value === true) out.push(varint(no << 3), varint(Number(value)));
    else {
      const body = Buffer.isBuffer(value) ? value : Buffer.from(value, 'utf8');
      out.push(varint((no << 3) | 2), varint(body.length), body);
    }
  }
  return Buffer.concat(out);
}
/** Buffer -> { all(no), int(no), text(no), double(no), nested(no) }. Unknown fields are kept and ignored; a broken message throws. */
export function decode(buf) {
  const fields = new Map();
  let at = 0;
  const need = (n) => { if (at + n > buf.length) throw new Error('a message was cut short'); };
  const read = () => {
    let v = 0n;
    for (let shift = 0n; ; shift += 7n) {
      need(1);
      if (shift > 63n) throw new Error('a number was too long');
      const b = buf[at++];
      v |= BigInt(b & 127) << shift;
      if (b < 128) return BigInt.asIntN(64, v);
    }
  };
  while (at < buf.length) {
    const tag = Number(read());
    const wire = tag & 7;
    let value;
    if (wire === 0) value = read();
    else if (wire === 1) { need(8); value = buf.readDoubleLE(at); at += 8; }
    else if (wire === 2) { const n = Number(read()); if (n < 0) throw new Error('a message was cut short'); need(n); value = buf.subarray(at, at + n); at += n; }
    else if (wire === 5) { need(4); value = buf.readFloatLE(at); at += 4; }
    else throw new Error('an unknown kind of field');
    const no = tag >>> 3;
    if (!fields.has(no)) fields.set(no, []);
    fields.get(no).push(value);
  }
  const last = (no) => fields.get(no)?.at(-1);
  const all = (no) => fields.get(no) ?? [];
  return {
    all,
    int: (no) => (typeof last(no) === 'bigint' ? Number(last(no)) : 0),
    text: (no) => (Buffer.isBuffer(last(no)) ? last(no).toString('utf8') : ''),
    double: (no) => (typeof last(no) === 'number' ? last(no) : 0),
    nested: (no) => all(no).filter(Buffer.isBuffer).map(decode),
  };
}

// ---------- what goes wrong, in plain words ----------

// Codes from https://www.interactivebrokers.com/docs/tws-api/doc/error/codes.md (read 2026-12-30).
// These only say how a data connection is doing; they never belong to a request.
const HEALTH_CODES = new Set([2100, 2103, 2104, 2105, 2106, 2107, 2108, 2119, 2120, 2157, 2158, 2159, 2160, 2172]);
// The request goes on: "you get delayed prices instead", or "part of what you asked for is missing".
const GOES_ON = new Set([2109, 2168, 2169, 2174, 2176, 2186, 2188, 10090, 10091, 10167]);
const NO_PERMISSION = new Set([354, 10089, 10186]);

/** What a code from IBKR means, for a person. IBKR's own words are not passed on; scripts/ibkr-probe.mjs prints them. */
export function explain(code, symbol = '', message = '') {
  const it = symbol || 'this symbol';
  if (NO_PERMISSION.has(code)) return `Interactive Brokers gives no price for ${it}: there is no market data permission for Toronto, not even delayed.`;
  if (code === 10197) return 'Interactive Brokers sends no prices while the same user is logged in somewhere else (the phone app or a computer). They come back after logging out there.';
  if (code === 200) return `Interactive Brokers does not know the symbol ${it}, or finds more than one.`;
  if (code === 162 && /permission|subscri/i.test(message)) return `Interactive Brokers gives no price history for ${it}: there is no market data permission for Toronto.`;
  if (code === 162 || code === 165) return `Interactive Brokers has no price history for ${it} right now.`;
  if (code === 326) return 'Another program is already connected to the Interactive Brokers gateway under the same number.';
  if (code === 100 || code === 101 || code === 420) return 'Interactive Brokers says it was asked too much at once. Try again in a few minutes.';
  if (code === 10167) return `Interactive Brokers sends delayed prices for ${it}, because there is no live subscription.`;
  if (code === 502 || code === 504) return 'Interactive Brokers is not connected.';
  if (code === 1100 || code === 2110) return 'The gateway on this computer runs, but it has lost its connection to Interactive Brokers.';
  if (code === 1101 || code === 1102) return 'The gateway has its connection to Interactive Brokers back.';
  if (HEALTH_CODES.has(code)) return 'A message about IBKR\'s data connections, not an error.';
  return `Interactive Brokers refused the request for ${it} (code ${code}).`;
}
// stop: every other request would fail the same way. no_data: it answered, but has nothing for this symbol.
const trouble = (message, flags = {}) => Object.assign(new Error(message), flags);
const NOT_CONNECTED = 'Interactive Brokers is not connected.';

// ---------- symbols ----------

/** RCI-B.TO -> the way IBKR writes a Toronto listing. TSE is IBKR's name for the Toronto Stock Exchange. */
export function torontoContract(symbol) {
  const m = /^([A-Z][A-Z-]*)\.TO$/.exec(symbol);
  if (!m) throw trouble(`${symbol} is not a Toronto symbol.`, { no_data: true });
  return { symbol: m[1].replaceAll('-', '.'), secType: 'STK', exchange: 'SMART', primaryExch: 'TSE', currency: 'CAD' };
}
const contractBody = (c) => encode([[1, c.conId], [2, c.symbol], [3, c.secType], [8, c.exchange], [9, c.primaryExch], [10, c.currency], [11, c.localSymbol]]);

// ---------- the connection ----------

const sleep = (ms) => new Promise((resolve) => { setTimeout(resolve, ms).unref(); });

/**
 * One connection, used for everything. connect() may be called at any time: it joins an attempt that is under way, and waits out the
 * pause after a failed one (5 s, doubling up to 5 minutes) by failing at once. The other methods connect by themselves.
 * onNotice({ code, message, symbol }) hears everything IBKR reports, for the probe script.
 */
export class IbkrClient {
  constructor({ port = DEFAULT_PORT, clientId = 17, onNotice = () => {}, timings = {} } = {}) {
    this.port = port;
    this.clientId = clientId;
    this.onNotice = onNotice;
    this.t = {
      connect: 10_000, contract: 10_000, quote: 9_000, settle: 1_500, history: 45_000,
      gap: 40, // between any two messages: 25 a second, half of what IBKR allows
      history_gap: 11_000, // between price histories: IBKR allows 60 in ten minutes
      backoff: 5_000, backoff_max: 300_000, ...timings,
    };
    this.serverVersion = 0;
    this.upstream = true; // does the gateway itself have its connection to IBKR?
    this.trouble = ''; // why there is no connection
    this.ready = false;
    this.contracts = new Map();
    this.requests = new Map(); // request id -> { symbol, on, fail }
    this.nextId = 1;
    this.failures = 0;
    this.retryAt = 0;
    this.lastSend = 0;
    this.lastHistory = 0;
    this.historyQueue = Promise.resolve();
  }

  get connected() { return this.ready && this.upstream; }

  connect() {
    if (this.ready) return Promise.resolve();
    if (this.connecting) return this.connecting;
    if (Date.now() < this.retryAt) return Promise.reject(trouble(this.trouble || NOT_CONNECTED, { stop: true }));
    this.connecting = this.#open().then(() => { this.failures = 0; this.retryAt = 0; this.trouble = ''; }, (err) => {
      this.failures++;
      this.trouble = err.message;
      this.retryAt = Date.now() + Math.min(this.t.backoff_max, this.t.backoff * 2 ** (this.failures - 1));
      throw err;
    }).finally(() => { this.connecting = null; });
    return this.connecting;
  }

  #open() {
    return new Promise((resolve, reject) => {
      const socket = net.createConnection({ host: HOST, port: this.port });
      this.socket = socket;
      this.serverVersion = 0;
      this.upstream = true;
      let buffer = Buffer.alloc(0);
      const seen = new Set();
      const timer = setTimeout(() => close('The Interactive Brokers gateway did not answer in time. It may still be starting or logging in.'), this.t.connect);
      const close = (why) => {
        if (this.socket !== socket) return;
        clearTimeout(timer);
        const was = this.ready;
        this.ready = false;
        this.socket = null;
        socket.destroy();
        const err = trouble(this.refusal || why, { stop: true });
        this.refusal = '';
        if (was) this.trouble = err.message;
        for (const r of [...this.requests.values()]) r.fail(err);
        reject(err);
      };
      this.close = () => close('The connection was closed.');
      socket.setNoDelay(true);
      socket.setKeepAlive(true, 30_000);
      socket.on('error', (err) => close(err.code === 'ECONNREFUSED' ? NOT_CONNECTED : `${NOT_CONNECTED} (${err.code ?? 'connection error'})`));
      socket.on('close', () => close(this.ready ? 'The Interactive Brokers gateway closed the connection.' : 'The Interactive Brokers gateway hung up. It may still be logging in, or another program uses the same number.'));
      socket.on('connect', () => {
        const range = Buffer.from(`v100..${VERSION}`, 'ascii');
        const size = Buffer.alloc(4);
        size.writeUInt32BE(range.length);
        socket.write(Buffer.concat([Buffer.from('API\0', 'ascii'), size, range]));
      });
      const frame = (body) => {
        if (!this.serverVersion) {
          const version = Number(body.toString('latin1').split('\0')[0]);
          if (!Number.isInteger(version)) return close('Something answers on that port, but it is not the Interactive Brokers gateway.');
          this.serverVersion = version;
          if (version < VERSION) return close(`The Interactive Brokers gateway is too old (version ${version}). It must be 10.50.1 or newer.`);
          return this.#send(SENDS.START_API, [[1, this.clientId]]);
        }
        if (body.length < 4 || body.readUInt32BE(0) <= PROTOBUF) return; // an old-style text message: nothing we asked for comes that way
        const id = body.readUInt32BE(0) - PROTOBUF;
        const msg = decode(body.subarray(4));
        if (id === GETS.NEXT_VALID_ID || id === GETS.ACCOUNTS) {
          // Practice accounts start with a D (DU1234567). Community knowledge, not found in IBKR's documents. Never stored or logged.
          if (id === GETS.ACCOUNTS && msg.text(1).split(',').some((a) => a.trim() && !/^D/i.test(a.trim()))) return close('The gateway is logged in to a real account. Only the paper (practice) login may be used, so the app hung up.');
          seen.add(id);
          if (seen.size === 2 && !this.ready) {
            clearTimeout(timer);
            this.ready = true;
            resolve();
          }
        } else this.#handle(id, msg);
      };
      socket.on('data', (chunk) => {
        buffer = buffer.length ? Buffer.concat([buffer, chunk]) : chunk;
        try {
          while (this.socket === socket && buffer.length >= 4) {
            const size = buffer.readUInt32BE(0);
            if (size > MAX_FRAME) return close('Something answers on that port, but it is not the Interactive Brokers gateway.');
            if (buffer.length < 4 + size) return;
            const body = buffer.subarray(4, 4 + size);
            buffer = buffer.subarray(4 + size);
            frame(body);
          }
        } catch {
          close('The Interactive Brokers gateway sent something unreadable.');
        }
      });
    });
  }

  #send(id, fields) {
    if (!Object.values(SENDS).includes(id)) throw new Error('This client does not send that message.');
    if (!this.socket) throw trouble(NOT_CONNECTED, { stop: true });
    const body = encode(fields);
    const head = Buffer.alloc(8);
    head.writeUInt32BE(body.length + 4, 0);
    head.writeUInt32BE(id + PROTOBUF, 4);
    this.socket.write(Buffer.concat([head, body]));
  }
  // Requests leave one after the other with a small pause.
  async #sendPaced(id, fields) {
    const now = Date.now();
    this.lastSend = Math.max(now, Math.min(this.lastSend, now + 10_000) + this.t.gap);
    if (this.lastSend > now) await sleep(this.lastSend - now);
    this.#send(id, fields);
  }

  #handle(id, msg) {
    if (id === GETS.ERROR) {
      const code = msg.int(3);
      const message = msg.text(4);
      const request = this.requests.get(msg.int(1));
      this.onNotice({ code, message, symbol: request?.symbol ?? '' });
      if (code === 1100 || code === 2110) { this.upstream = false; this.trouble = explain(1100); }
      if (code === 1101 || code === 1102) { this.upstream = true; this.trouble = ''; }
      if (code === 326) this.refusal = explain(326);
      if (!request || HEALTH_CODES.has(code) || GOES_ON.has(code)) return;
      request.fail(trouble(explain(code, request.symbol, message), {
        code, stop: code === 10197 || code === 100 || code === 101, no_data: code === 200 || code === 162 || NO_PERMISSION.has(code),
      }));
      return;
    }
    if (id === GETS.TIME) { for (const r of [...this.requests.values()]) if (r.clock) r.on(id, msg); return; }
    this.requests.get(msg.int(1))?.on(id, msg);
  }

  // Runs one request: `start(id)` sends it, `on(id, msg, done)` hears the answers, `end(id)` always runs afterwards.
  #request({ symbol = '', timeout, start, on, end, late, clock = false }) {
    const id = this.nextId++;
    return new Promise((resolve, reject) => {
      let timer;
      const finish = (settle) => (value) => {
        if (!this.requests.delete(id)) return;
        clearTimeout(timer);
        // An error with a code has already ended the request on IBKR's side.
        if (end && this.ready && !value?.code) try { end(id); } catch { /* the connection just went away */ }
        settle(value);
      };
      const done = finish(resolve);
      const fail = finish(reject);
      this.requests.set(id, { symbol, clock, fail, on: (type, msg) => on(type, msg, done) });
      timer = setTimeout(() => {
        const value = late?.();
        if (value) done(value);
        else fail(trouble(`Interactive Brokers took too long to answer${symbol ? ` for ${symbol}` : ''}.`, { late: true }));
      }, timeout);
      start(id).catch(fail);
    });
  }

  async #ensure() {
    await this.connect();
    if (!this.upstream) throw trouble(explain(1100), { stop: true });
  }

  /** The gateway's clock (unix seconds): a cheap "are you still there". */
  async time() {
    await this.#ensure();
    return this.#request({ timeout: this.t.connect, clock: true, start: () => this.#sendPaced(SENDS.REQ_TIME, []), on: (type, msg, done) => { if (type === GETS.TIME) done(msg.int(1)); } });
  }

  /** Finds a Toronto listing once and remembers it. { conId, symbol, localSymbol, name, ... } */
  async contract(symbol) {
    if (this.contracts.has(symbol)) return this.contracts.get(symbol);
    await this.#ensure();
    const wanted = torontoContract(symbol);
    const lookup = (c) => {
      const found = [];
      return this.#request({
        symbol,
        timeout: this.t.contract,
        start: (id) => this.#sendPaced(SENDS.REQ_CONTRACT, [[1, id], [2, contractBody(c)]]),
        on: (type, msg, done) => {
          if (type === GETS.CONTRACT) {
            const [k] = msg.nested(2);
            const [d] = msg.nested(3);
            if (k) found.push({ conId: k.int(1), symbol: k.text(2), secType: 'STK', exchange: 'SMART', primaryExch: k.text(9) || 'TSE', currency: k.text(10), localSymbol: k.text(11), name: d?.text(7) ?? '' });
          } else if (type === GETS.CONTRACT_END) done(found);
        },
      });
    };
    let found;
    try { found = await lookup(wanted); } catch (err) {
      // A share class may be filed under its short symbol, with the full one only as the "local" symbol.
      if (err.code !== 200 || !wanted.symbol.includes('.')) throw err;
      found = await lookup({ ...wanted, symbol: '', localSymbol: wanted.symbol });
    }
    const c = found.find((x) => x.conId > 0 && x.currency === 'CAD' && x.primaryExch === 'TSE');
    if (!c) throw trouble(explain(200, symbol), { no_data: true });
    this.contracts.set(symbol, c);
    return c;
  }

  /**
   * One price: { type: 'live' | 'delayed', frozen, last, bid, ask, close, open, last_at }. last_at: unix seconds of the last trade, or null;
   * frozen: the last prices of a market that is closed.
   * It subscribes, takes the first full set of prices and cancels. That is deliberate: IBKR bills "snapshot" requests one by one,
   * and a subscription never is. Data type 3 means: live where there is a subscription, otherwise the free delayed prices.
   */
  async quote(symbol) {
    await this.#ensure();
    const contract = await this.contract(symbol);
    const q = { type: 'live', frozen: false, last: null, bid: null, ask: null, close: null, open: null, last_at: null };
    let soon = null;
    const complete = () => q.last && q.close && q.last_at && (q.type === 'delayed' || (q.bid && q.ask));
    try {
      return await this.#request({
        symbol,
        timeout: this.t.quote,
        start: async (id) => {
          await this.#sendPaced(SENDS.REQ_DATA_TYPE, [[1, 3]]);
          await this.#sendPaced(SENDS.REQ_MARKET_DATA, [[1, id], [2, contractBody(contract)]]);
        },
        on: (type, msg, done) => {
          if (type === GETS.DATA_TYPE) { // 1 live, 2 frozen, 3 delayed, 4 delayed frozen
            q.type = msg.int(2) >= 3 ? 'delayed' : 'live';
            q.frozen = msg.int(2) % 2 === 0;
          }
          else if (type === GETS.TICK_PRICE) {
            const tick = msg.int(2);
            if (tick >= 66 && tick <= 76) q.type = 'delayed';
            if (TICKS[tick] && msg.double(3) > 0) q[TICKS[tick]] = msg.double(3);
          } else if (type === GETS.TICK_STRING && LAST_TIME_TICKS.includes(msg.int(2))) {
            if (msg.int(2) === 88) q.type = 'delayed';
            if (Number(msg.text(3)) > 0) q.last_at = Number(msg.text(3));
          } else return;
          if (complete()) done(q);
          else if (q.last && !soon) soon = setTimeout(() => done(q), this.t.settle); // what is still missing usually follows at once
        },
        end: (id) => this.#send(SENDS.CANCEL_MARKET_DATA, [[1, id]]),
        late: () => (q.last ? q : null),
      });
    } catch (err) {
      if (err.late) throw trouble(`Interactive Brokers has no price for ${symbol} right now.`, { no_data: true, late: true });
      throw err;
    } finally {
      clearTimeout(soon);
    }
  }

  /** Daily bars of regular trading hours, oldest first: [{ date: 'YYYY-MM-DD', open, high, low, close }]. Splits are already worked in, dividends not. */
  history(symbol, duration = '2 Y') {
    const run = async () => {
      await this.#ensure();
      const contract = await this.contract(symbol);
      const wait = this.lastHistory + this.t.history_gap - Date.now();
      if (wait > 0) await sleep(Math.min(wait, this.t.history_gap));
      this.lastHistory = Date.now();
      const bars = [];
      return this.#request({
        symbol,
        timeout: this.t.history,
        start: (id) => this.#sendPaced(SENDS.REQ_HISTORY, [[1, id], [2, contractBody(contract)], [4, '1 day'], [5, duration], [6, true], [7, 'TRADES'], [8, 1]]),
        on: (type, msg, done) => {
          if (type === GETS.HISTORY) {
            for (const b of msg.nested(2)) {
              const m = /^(\d{4})(\d\d)(\d\d)/.exec(b.text(1));
              const bar = { date: m && `${m[1]}-${m[2]}-${m[3]}`, open: b.double(2), high: b.double(3), low: b.double(4), close: b.double(5) };
              if (m && bar.close > 0) bars.push(bar);
            }
          } else if (type === GETS.HISTORY_END) done(bars.sort((a, b) => (a.date < b.date ? -1 : 1)));
        },
        end: (id) => { if (!bars.length) this.#send(SENDS.CANCEL_HISTORY, [[1, id]]); },
      });
    };
    const result = this.historyQueue.then(run);
    this.historyQueue = result.catch(() => {});
    return result;
  }

  close() { /* replaced while a connection exists */ }
}

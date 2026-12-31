// Checks for the Interactive Brokers price source: the socket client, how it is used, and what it does to the Canadian pot.
// Run: node scripts/test-ibkr.mjs   Uses a throwaway data folder and a stand-in gateway on this computer; nothing leaves it.
// The stand-in speaks the protocol as this project understands it, so it cannot prove that a real gateway agrees: ibkr-probe.mjs does that.
import assert from 'node:assert/strict';
import { mock } from 'node:test';
import net from 'node:net';
import { mkdtempSync, rmSync, readFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const dir = mkdtempSync(path.join(os.tmpdir(), 'ibkr-test-'));
process.env.DATA_DIR = dir;
process.env.ANTHROPIC_API_KEY = 'test-key-not-real';
process.env.ANTHROPIC_BASE_URL = 'http://127.0.0.1:9';
delete process.env.ANTHROPIC_AUTH_TOKEN;
delete process.env.TRADING_FAKE_QUOTES;
const realFetch = globalThis.fetch;
globalThis.fetch = () => { throw new Error('a test tried to use the network'); };

const { db } = await import('../server/db.js');
const { tdb, rawdb, saveTradingSettings, setState, getState } = await import('../server/trading/db.js');
const market = await import('../server/trading/market.js');
const broker = await import('../server/trading/broker.js');
const daily = await import('../server/trading/daily.js');
const delayed = await import('../server/trading/delayed.js');
const source = await import('../server/trading/ibkr-source.js');
const secrets = await import('../server/trading/secrets.js');
const agent = await import('../server/trading/agent.js');
const { registerTradingRoutes } = await import('../server/trading/routes.js');
const { IbkrClient, SENDS, encode, decode, explain, torontoContract } = await import('../server/trading/ibkr.js');

let passed = 0;
let failed = 0;
async function t(name, fn) {
  try {
    await fn();
    passed++;
    console.log(`ok    ${name}`);
  } catch (err) {
    failed++;
    console.log(`FAIL  ${name}\n      ${String(err.stack || err).split('\n').slice(0, 14).join('\n      ')}`);
  }
}
const near = (a, b) => assert.ok(Math.abs(a - b) < 1e-6, `${a} is not close to ${b}`);
const sleep = (ms) => new Promise((r) => { setTimeout(r, ms); });

// ---------- the stand-in gateway ----------

const dbl = (no, v) => { const b = Buffer.alloc(9); b[0] = (no << 3) | 1; b.writeDoubleLE(v, 1); return b; };
const msg = (...parts) => Buffer.concat(parts.map((p) => (Buffer.isBuffer(p) ? p : encode([p]))));
const sub = (no, body) => encode([[no, body]]);

class Gateway {
  constructor() {
    this.sockets = new Set();
    this.received = []; // [number, message]
    this.kind = 3; // market data type it answers with
    this.version = 226;
    this.accounts = 'DU1234567';
    this.prices = {}; // IBKR symbol -> { last, bid, ask, close, at }
    this.errors = {}; // symbol -> [code, text]
    this.bars = {};
    this.mute = new Set(); // message numbers it does not answer
    this.chop = false;
  }
  async listen(port = 0) {
    this.server = net.createServer((s) => this.#serve(s));
    await new Promise((r) => { this.server.listen(port, '127.0.0.1', r); });
    this.port = this.server.address().port;
    return this;
  }
  async stop() {
    this.drop();
    await new Promise((r) => { this.server.close(r); });
  }
  drop() { for (const s of this.sockets) s.destroy(); this.sockets.clear(); }
  say(socket, id, body) {
    const head = Buffer.alloc(8);
    head.writeUInt32BE(body.length + 4, 0);
    head.writeUInt32BE(id + 200, 4);
    const all = Buffer.concat([head, body]);
    if (!this.chop) return socket.write(all);
    for (const b of all) socket.write(Buffer.from([b])); // the network may cut anywhere
  }
  error(socket, id, code, text = '') { this.say(socket, 4, msg([1, id], [2, 1_798_000_000_000], [3, code], [4, text])); }
  shout(code) { for (const s of this.sockets) this.error(s, -1, code); }
  sent(id) { return this.received.filter(([n]) => n === id).map(([, m]) => m); }
  #serve(socket) {
    this.sockets.add(socket);
    socket.on('error', () => {});
    socket.on('close', () => this.sockets.delete(socket));
    let buf = Buffer.alloc(0);
    let greeted = false;
    socket.on('data', (d) => {
      buf = Buffer.concat([buf, d]);
      if (!greeted) {
        if (buf.length < 8) return;
        assert.equal(buf.subarray(0, 4).toString('latin1'), 'API\0');
        const n = buf.readUInt32BE(4);
        if (buf.length < 8 + n) return;
        this.greeting = buf.subarray(8, 8 + n).toString();
        buf = buf.subarray(8 + n);
        greeted = true;
        const text = Buffer.from(`${this.version}\x0020261230 11:00:00 EST\0`, 'latin1');
        const size = Buffer.alloc(4);
        size.writeUInt32BE(text.length);
        socket.write(Buffer.concat([size, text]));
      }
      while (buf.length >= 4 && buf.length >= 4 + buf.readUInt32BE(0)) {
        const n = buf.readUInt32BE(0);
        const id = buf.readUInt32BE(4) - 200;
        const m = decode(buf.subarray(8, 4 + n));
        buf = buf.subarray(4 + n);
        this.received.push([id, m]);
        if (!this.mute.has(id)) this.#answer(socket, id, m);
      }
    });
  }
  #answer(socket, id, m) {
    const req = m.int(1);
    const [contract] = [9, 1, 20].includes(id) ? m.nested(2) : [];
    const name = contract?.text(2) || contract?.text(11);
    if (id === SENDS.START_API) {
      this.error(socket, -1, 2104, 'Market data farm connection is OK:usfarm');
      this.say(socket, 9, msg([1, 1]));
      this.say(socket, 15, msg([1, this.accounts]));
    } else if (id === SENDS.REQ_TIME) this.say(socket, 49, msg([1, 1_798_646_400]));
    else if (id === SENDS.REQ_CONTRACT) {
      const known = this.prices[name] && !(this.localOnly?.has(name) && contract.text(2));
      if (!known) return this.error(socket, req, 200, 'No security definition has been found for the request');
      const c = msg([1, 1000 + Object.keys(this.prices).indexOf(name)], [2, name], [3, 'STK'], [8, 'SMART'], [9, 'TSE'], [10, 'CAD'], [11, name]);
      this.say(socket, 10, msg([1, req], sub(2, c), sub(3, msg([1, name], dbl(2, 0.01), [7, `${name} COMPANY`]))));
      this.say(socket, 52, msg([1, req]));
    } else if (id === SENDS.REQ_MARKET_DATA) {
      if (this.errors[name]) return this.error(socket, req, ...this.errors[name]);
      const late = this.kind >= 3;
      const p = this.prices[name];
      if (late) this.error(socket, req, 10167, 'Requested market data is not subscribed. Displaying delayed market data.');
      this.say(socket, 58, msg([1, req], [2, this.kind]));
      this.say(socket, 81, msg([1, req], [2, '0.01'], [3, 'bc0001'], [4, 3])); // something the client does not use
      for (const [tick, v] of late ? [[66, p.bid], [67, p.ask], [68, p.last], [75, p.close]] : [[1, p.bid], [2, p.ask], [4, p.last], [9, p.close]]) {
        if (v !== undefined) this.say(socket, 1, msg([1, req], [2, tick], dbl(3, v), [4, '100']));
      }
      if (p.at) this.say(socket, 46, msg([1, req], [2, late ? 88 : 45], [3, String(Math.floor(p.at / 1000))]));
    } else if (id === SENDS.REQ_HISTORY) {
      if (this.errors[`${name} history`]) return this.error(socket, req, ...this.errors[`${name} history`]);
      const list = (this.bars[name] ?? []).map(([date, c]) => sub(2, msg([1, date], dbl(2, c), dbl(3, c + 1), dbl(4, c - 1), dbl(5, c), [6, '1000'], [7, String(c)], [8, 5])));
      this.say(socket, 17, msg([1, req], ...list));
      this.say(socket, 108, msg([1, req], [2, 'a'], [3, 'b']));
    }
  }
}
const FAST = { gap: 0, history_gap: 0, settle: 60, quote: 250, contract: 250, history: 400, connect: 400, backoff: 40, backoff_max: 80 };
async function withGateway(fn) {
  const g = await new Gateway().listen();
  g.prices = { 'SHOP': { last: 100, bid: 99.9, ask: 100.1, close: 98 }, XIU: { last: 50, bid: 49.9, ask: 50.1, close: 49 }, 'RCI.B': { last: 60, close: 59 } };
  const notices = [];
  const c = new IbkrClient({ port: g.port, timings: FAST, onNotice: (n) => notices.push(n) });
  try { await fn({ g, c, notices }); } finally { c.close(); await g.stop(); }
}

// ---------- the client ----------

await t('messages: numbers, texts and nested messages survive, broken ones throw', () => {
  const m = decode(msg([1, 300], [2, -1], [3, 'Zoë'], [4, true], dbl(5, 1.25), sub(6, msg([1, 7])), sub(6, msg([1, 8]))));
  assert.deepEqual([m.int(1), m.int(2), m.text(3), m.int(4), m.double(5), m.nested(6).map((x) => x.int(1)), m.int(9), m.text(9)], [300, -1, 'Zoë', 1, 1.25, [7, 8], 0, '']);
  assert.equal(encode([[1, 0], [2, ''], [3, false], [4, null]]).length, 0);
  assert.equal(encode([[1, 300]]).toString('hex'), '08ac02'); // the example from protobuf's own documentation would be field 1 = 150 -> 089601
  assert.equal(encode([[1, 150]]).toString('hex'), '089601');
  assert.throws(() => decode(Buffer.from([0x0a, 0x05, 0x61])));
});
await t('symbols: Toronto endings and share classes', () => {
  assert.deepEqual(torontoContract('RCI-B.TO'), { symbol: 'RCI.B', secType: 'STK', exchange: 'SMART', primaryExch: 'TSE', currency: 'CAD' });
  assert.throws(() => torontoContract('MSFT'), /not a Toronto symbol/);
});
await t('it cannot send an order or ask about an account: the list of messages is closed', async () => {
  assert.deepEqual(Object.values(SENDS).sort((a, b) => a - b), [1, 2, 9, 20, 25, 49, 59, 71]);
  assert.ok(Object.isFrozen(SENDS));
  // Place, cancel, exercise, cancel all; account, positions, executions and account summaries.
  for (const id of [3, 4, 21, 58, 5, 6, 7, 15, 16, 17, 61, 62, 63, 64, 74, 75, 76, 77, 99]) assert.ok(!Object.values(SENDS).includes(id), String(id));
  const code = readFileSync(new URL('../server/trading/ibkr.js', import.meta.url), 'utf8');
  assert.equal(code.match(/\.write\(/g).length, 2, 'the greeting and #send are the only places that write');
  assert.ok(!/regulatorySnapshot|\[4, true\]|\[5, true\]/.test(code), 'nothing that is billed per request');
});
await t('handshake, contract lookup and a delayed price, once, even when the network cuts messages up', () => withGateway(async ({ g, c }) => {
  g.chop = true;
  g.prices.SHOP.at = Date.UTC(2026, 11, 30, 15, 45);
  const q = await c.quote('SHOP.TO');
  assert.equal(g.greeting, 'v100..226');
  assert.deepEqual(q, { type: 'delayed', frozen: false, last: 100, bid: 99.9, ask: 100.1, close: 98, open: null, last_at: Date.UTC(2026, 11, 30, 15, 45) / 1000 });
  assert.equal(g.sent(SENDS.START_API)[0].int(1), 17);
  assert.equal(g.sent(SENDS.REQ_DATA_TYPE)[0].int(1), 3);
  const [request] = g.sent(SENDS.REQ_MARKET_DATA);
  assert.deepEqual([request.int(4), request.int(5), request.nested(2)[0].int(1), request.nested(2)[0].text(8)], [0, 0, 1000, 'SMART']);
  await c.quote('SHOP.TO');
  await sleep(30);
  assert.equal(g.sent(SENDS.REQ_CONTRACT).length, 1);
  assert.deepEqual(g.sent(SENDS.CANCEL_MARKET_DATA).map((m) => m.int(1)), g.sent(SENDS.REQ_MARKET_DATA).map((m) => m.int(1)));
  assert.equal(c.requests.size, 0);
}));
await t('a live price, a share class filed under its local symbol, and many at once over one connection', () => withGateway(async ({ g, c }) => {
  g.kind = 1;
  g.localOnly = new Set(['RCI.B']);
  const [a, b, d] = await Promise.all([c.quote('SHOP.TO'), c.quote('RCI-B.TO'), c.quote('XIU.TO')]);
  assert.deepEqual([a.type, a.last, b.last, d.last], ['live', 100, 60, 50]);
  assert.equal(g.sockets.size, 1);
}));
await t('errors in plain words: no permission, unknown symbol, logged in elsewhere, too slow', () => withGateway(async ({ g, c, notices }) => {
  g.errors = { SHOP: [10089, 'Requested market data requires additional subscription for API.'], XIU: [10197, 'No market data during competing live session'] };
  await assert.rejects(c.quote('SHOP.TO'), (e) => /no market data permission for Toronto/.test(e.message) && e.no_data && !e.stop);
  await assert.rejects(c.quote('XIU.TO'), (e) => /logged in somewhere else/.test(e.message) && e.stop);
  await assert.rejects(c.quote('NOPE.TO'), (e) => /does not know the symbol NOPE\.TO/.test(e.message));
  g.mute.add(SENDS.REQ_MARKET_DATA);
  await assert.rejects(c.quote('RCI-B.TO'), /no price for RCI-B\.TO right now/);
  assert.ok(notices.some((n) => n.code === 2104) && notices.some((n) => n.code === 10089 && n.symbol === 'SHOP.TO'));
  assert.equal(c.connected, true, 'none of this ends the connection');
  for (const code of [354, 10186]) assert.match(explain(code, 'RY.TO'), /permission/);
  assert.match(explain(162, 'RY.TO', 'No market data permissions for TSE STK'), /permission/);
  assert.match(explain(502), /not connected/);
}));
await t('daily bars: only regular hours, asked for by trades, oldest first', () => withGateway(async ({ g, c }) => {
  g.bars.SHOP = [['20261230', 101], ['20261229', 100]];
  assert.deepEqual(await c.history('SHOP.TO'), [{ date: '2026-12-29', open: 100, high: 101, low: 99, close: 100 }, { date: '2026-12-30', open: 101, high: 102, low: 100, close: 101 }]);
  const [r] = g.sent(SENDS.REQ_HISTORY);
  assert.deepEqual([r.text(3), r.text(4), r.text(5), r.int(6), r.text(7), r.int(8), r.int(9)], ['', '1 day', '2 Y', 1, 'TRADES', 1, 0]);
}));
await t('a lost connection fails what is waiting, and it comes back by itself after a pause', () => withGateway(async ({ g, c }) => {
  await c.connect();
  g.mute.add(SENDS.REQ_MARKET_DATA);
  const waiting = c.quote('SHOP.TO');
  await sleep(40);
  g.drop();
  await assert.rejects(waiting, /closed the connection/);
  assert.equal(c.connected, false);
  g.mute.clear();
  assert.equal((await c.quote('SHOP.TO')).last, 100);
  const { port } = g;
  await g.stop();
  await sleep(10);
  await assert.rejects(c.quote('SHOP.TO'), /not connected/);
  const failures = c.failures;
  await assert.rejects(c.connect(), /not connected/); // still in the pause: no new attempt
  assert.equal(c.failures, failures);
  await g.listen(port);
  await sleep(90);
  assert.equal((await c.quote('SHOP.TO')).last, 100);
}));
await t('it hangs up on a real account, an old gateway, a silent port and something else entirely', () => withGateway(async ({ g, c }) => {
  g.accounts = 'DU1234567,U7654321';
  await assert.rejects(c.connect(), (e) => /real account/.test(e.message) && !/U7654321|DU1234567/.test(e.message));
  g.accounts = 'DU1234567';
  g.version = 178;
  await sleep(90);
  await assert.rejects(c.connect(), /too old/);
  g.version = 226;
  g.mute.add(SENDS.START_API);
  await sleep(90);
  await assert.rejects(c.connect(), /did not answer in time/);
  const web = await new Promise((r) => { const s = net.createServer((x) => { x.on('error', () => {}); x.end('HTTP/1.1 400 Bad Request\r\n\r\n'); }); s.listen(0, '127.0.0.1', () => r(s)); });
  await assert.rejects(new IbkrClient({ port: web.address().port, timings: FAST }).connect(), /not the Interactive Brokers gateway/);
  web.close();
}));
await t('the gateway losing IBKR counts as not connected until it is back', () => withGateway(async ({ g, c }) => {
  await c.connect();
  g.shout(1100);
  await sleep(20);
  assert.equal(c.connected, false);
  await assert.rejects(c.quote('SHOP.TO'), /lost its connection to Interactive Brokers/);
  g.shout(1102);
  await sleep(20);
  assert.equal((await c.quote('SHOP.TO')).last, 100);
}));

// ---------- the Canadian pot ----------

const eastern = (date, time) => Date.parse(`${date}T${time}:00-05:00`); // winter time
const DAY = '2026-12-30'; // a Wednesday
const THESIS = 'Earnings beat and two sources agree on the outlook.';
const AV_KEY = 'av9-secret-key-000111';
const BARS = { XIU: [['2026-12-29', 49, 49], ['2026-12-30', 50, 50], ['2026-12-31', 51, 51]], SHOP: [['2026-12-29', 97, 98], ['2026-12-30', 99, 101], ['2026-12-31', 105, 106]] };

/** A fresh account with the stand-in gateway, at 11:00 on DAY. `key`: is there an Alpha Vantage key, with these bars in the database? */
async function withPot(fn, { key = true, kind = 3 } = {}) {
  await withGateway(async ({ g }) => {
    for (const table of ['bars', 'ibkr_bars', 'positions', 'orders', 'equity', 'holdings', 'events', 'checks', 'state']) tdb.exec(`DELETE FROM ${table}`);
    saveTradingSettings({ slippage_bps: 5, enabled: true });
    broker.startAccount({ usd: 5000, cad: 5000 });
    setState('watchlist', ['SHOP.TO']);
    if (key) secrets.setSecret('alphavantage', AV_KEY); else secrets.deleteSecret('alphavantage');
    const save = tdb.prepare(`INSERT INTO bars (symbol, date, open, high, low, close, source) VALUES (?, ?, ?, ?, ?, ?, 'alphavantage')`);
    if (key) for (const s of ['XIU', 'SHOP']) { const [d, o, c] = BARS[s][0]; save.run(`${s}.TO`, d, o, Math.max(o, c), Math.min(o, c), c); }
    g.kind = kind;
    process.env.IBKR_PORT = String(g.port);
    source.resetIbkr(FAST);
    mock.timers.enable({ apis: ['Date'], now: eastern(DAY, '11:00') });
    globalThis.fetch = async (url) => {
      const u = new URL(url);
      assert.equal(u.host, 'www.alphavantage.co');
      const rows = BARS[u.searchParams.get('symbol').replace('.TRT', '')] ?? [];
      return new Response(JSON.stringify({ 'Time Series (Daily)': Object.fromEntries(rows.map(([d, o, c]) => [d, { '1. open': o, '2. high': Math.max(o, c), '3. low': Math.min(o, c), '4. close': c }])) }));
    };
    const env = {
      g,
      at: (time, date = DAY) => mock.timers.setTime(eastern(date, time)),
      trade: (symbol, time, price) => { g.prices[symbol] = { ...g.prices[symbol], last: price, bid: price - 0.1, ask: price + 0.1, at: eastern(DAY, time) }; },
      // A place_order tool call without the rest of a check.
      place: async (o = {}) => {
        const { pricing } = market.priceSource('cad');
        const { quotes } = await market.getQuotes(['SHOP.TO']);
        return broker.placeOrder({ symbol: 'SHOP.TO', side: 'buy', shares: 3, thesis: THESIS, exit_plan: 'Sell below 90.', pricing, quote: quotes['SHOP.TO'], market_open: market.marketClock(undefined, 'tsx').open, now: new Date(), ...o });
      },
    };
    try { await fn(env); } finally {
      mock.timers.reset();
      source.resetIbkr();
      delete process.env.IBKR_PORT;
      globalThis.fetch = () => { throw new Error('a test tried to use the network'); };
    }
  });
}
const pricing = () => market.potPricing('cad');
const order = (id) => broker.getOrder(id);
const cash = () => broker.getAccount().books.cad.cash;

await t('pot: daily without the gateway, delayed or live with it, daily again when it goes, and US prices are left alone', () => withPot(async ({ g, at }) => {
  assert.equal(pricing(), 'daily');
  assert.deepEqual([source.ibkrStatus().connected, source.ibkrStatus().data], [false, 'none']);
  await source.ibkrTick();
  assert.equal(pricing(), 'delayed');
  const s = market.priceSource('cad');
  assert.deepEqual([s.name, s.ready, s.pricing], ['ibkr', true, 'delayed']);
  assert.match(s.note, /15 minutes late/);
  assert.deepEqual(source.ibkrStatus(), { connected: true, port: g.port, data: 'delayed', note: 'Connected. Toronto prices arrive about 15 minutes late.', last_ok_at: '2026-12-30 16:00:00' });
  assert.deepEqual([market.potPricing('usd'), market.priceSource('usd').name], ['live', null]);
  g.kind = 1;
  at('11:04');
  await source.ibkrTick();
  assert.equal(pricing(), 'delayed'); // looked at every five minutes
  at('11:06');
  await source.ibkrTick();
  assert.equal(pricing(), 'live');
  g.drop();
  await sleep(20);
  assert.equal(pricing(), 'daily');
  await source.ibkrTick();
  assert.equal(pricing(), 'live', 'and back');
  g.errors.XIU = [10197, 'No market data during competing live session'];
  at('11:12');
  await source.ibkrTick();
  assert.equal(pricing(), 'daily');
  assert.match(source.ibkrStatus().note, /logged in somewhere else/);
  assert.equal(JSON.stringify(getState('ibkr')).includes('DU'), false);
}));
await t('pot: one slow answer does not end it, two do, and findings that are not renewed expire', () => withPot(async ({ g, at }) => {
  await source.ibkrTick();
  g.mute.add(SENDS.REQ_MARKET_DATA);
  at('11:06');
  await source.ibkrTick();
  assert.equal(pricing(), 'delayed');
  at('11:07');
  await source.ibkrTick();
  assert.equal(pricing(), 'daily');
  g.mute.clear();
  at('11:20');
  await source.ibkrTick();
  assert.equal(pricing(), 'delayed');
  at('11:24');
  assert.equal(pricing(), 'daily');
}));
await t('quotes: delayed ones say so, are never dated younger than the delay, and cannot fill a live order', () => withPot(async ({ trade }) => {
  await source.ibkrTick();
  trade('SHOP', '10:44', 100);
  let { quotes, errors } = await market.getQuotes(['SHOP.TO', 'NOPE.TO']);
  assert.deepEqual(quotes['SHOP.TO'], { price: 100, prev_close: 98, at: '2026-12-30 15:44:00', source: 'ibkr', delayed: true, note: 'About 15 minutes delayed, not a live price.' });
  assert.match(errors['NOPE.TO'], /does not know/);
  assert.equal(market.cachedQuotes()['SHOP.TO'].delayed, true);
  trade('SHOP', '11:00', 100); // a time that cannot be right for a delayed price
  ({ quotes } = await market.getQuotes(['SHOP.TO']));
  assert.equal(quotes['SHOP.TO'].at, '2026-12-30 15:45:00');
  const o = broker.placeOrder({ symbol: 'SHOP.TO', side: 'buy', shares: 1, thesis: THESIS, exit_plan: 'x', quote: quotes['SHOP.TO'], market_open: true, now: new Date() });
  assert.deepEqual([o.status, /not a live one/.test(o.reject_reason)], ['rejected', true]);
  const close = { price: 98, at: '2026-12-30 15:59:00', end_of_day: true };
  assert.equal(broker.placeOrder({ symbol: 'SHOP.TO', side: 'buy', shares: 1, thesis: THESIS, exit_plan: 'x', quote: close, market_open: true, now: new Date() }).status, 'rejected');
}));
await t('quotes: without a time from IBKR a delayed price counts as 20 minutes old; without any price the last close is used', () => withPot(async ({ g }) => {
  await source.ibkrTick();
  assert.equal((await market.getQuotes(['SHOP.TO'])).quotes['SHOP.TO'].at, '2026-12-30 15:40:00');
  g.errors.SHOP = [354, 'Requested market data is not subscribed'];
  const { quotes, errors } = await market.getQuotes(['SHOP.TO']);
  assert.deepEqual([quotes['SHOP.TO'].end_of_day, quotes['SHOP.TO'].price, errors], [true, 98, {}]);
}));
await t('live: with live prices the pot trades at once, like the US one', () => withPot(async ({ trade, place }) => {
  await source.ibkrTick();
  trade('SHOP', '10:20', 100.4); // no trade for a while, but there are buyers and sellers now
  const o = await place();
  assert.deepEqual([o.status, o.pricing, o.quote_price, o.quote_at], ['filled', 'live', 100.4, '2026-12-30 16:00:00']);
  near(o.price, 100.4502);
}, { kind: 1 }));

await t('delayed: an order never fills at a price from before it was placed, and does at the first one after', () => withPot(async ({ at, trade, place }) => {
  await source.ibkrTick();
  trade('SHOP', '10:44', 100);
  const o = await place();
  assert.deepEqual([o.status, o.pricing, o.quote_price, o.price], ['pending', 'delayed', 100, null]);
  near(o.reserved_cash, 306);
  assert.equal(cash(), 5000);
  assert.equal(await delayed.delayedTick(), null); // too early to even ask
  at('11:16');
  await source.ibkrTick();
  trade('SHOP', '10:59', 104);
  assert.equal(await delayed.delayedTick(), null);
  assert.equal(order(o.id).status, 'pending');
  trade('SHOP', '11:01', 103);
  assert.equal(await delayed.delayedTick(), null, 'asked again after three minutes, not sooner');
  at('11:19');
  await source.ibkrTick();
  assert.equal(await delayed.delayedTick({ checking: true }), null, 'a running check settles by itself');
  const id = await delayed.delayedTick();
  const f = order(o.id);
  assert.deepEqual([f.status, f.quote_price, f.at, f.quote_at, f.reserved_cash, f.settled_check], ['filled', 103, '2026-12-30 16:01:00', '2026-12-30 16:01:00', 0, id]);
  near(f.price, 103.0515);
  near(cash(), 5000 - 3 * 103.0515);
  const c = tdb.prepare('SELECT * FROM checks WHERE id = ?').get(id);
  assert.deepEqual([c.kind, c.status, c.headline, c.orders, c.cost_usd], ['daily', 'ok', 'Toronto orders: 1 order filled', 1, 0]);
  assert.equal(tdb.prepare(`SELECT COUNT(*) AS n FROM events WHERE check_id = ? AND type = 'order'`).get(id).n, 1);
  at('18:00');
  await daily.runDaily({ session: DAY, wait: async () => {} });
  assert.equal(cash(), 5000 - 3 * f.price, 'the evening run does not fill it again');
  assert.throws(() => broker.settleDelayed(o.id, { price: 1, at: '2026-12-30 17:00:00' }), /already filled/);
}));
await t('delayed: only while Toronto is open, whole or not at all, and other reserves are respected', () => withPot(async ({ at, trade, place }) => {
  await source.ibkrTick();
  trade('SHOP', '10:44', 100);
  const big = await place({ shares: 30 }); // reserves 3060
  const small = await place({ shares: 19 }); // reserves 1938
  assert.deepEqual([big.status, small.status], ['pending', 'pending']);
  assert.match((await place({ shares: 1 })).reject_reason, /reserved for waiting orders/);
  const q = { price: 103.5, at: '2026-12-30 16:02:00', source: 'ibkr' };
  assert.throws(() => broker.settleDelayed(big.id, { ...q, at: '2026-12-30 15:59:59' }), /from after it was placed/);
  const r = broker.settleDelayed(big.id, q); // 3106 of its own 3060 plus the 2 that are free
  assert.deepEqual([r.status, r.amount, /not reserved/.test(r.reject_reason)], ['rejected', 0, true]);
  assert.equal(broker.settleDelayed(small.id, { ...q, price: 101 }).status, 'filled');
  at('16:00');
  await source.ibkrTick({ open: false });
  assert.match((await place({ shares: 1 })).reject_reason, /closed/);
  assert.equal(market.potMarkets().cad.can_trade, false);
}));
await t('delayed: a wild price is not traded at', () => withPot(async ({ at, trade, place }) => {
  await source.ibkrTick();
  const o = await place();
  at('11:20');
  await source.ibkrTick();
  trade('SHOP', '11:04', 10);
  assert.equal(await delayed.delayedTick(), null);
  assert.equal(order(o.id).status, 'pending');
}));
await t('delayed: no price by the close, so it moves to the next opening price and fills there once', () => withPot(async ({ at, trade, place }) => {
  await source.ibkrTick();
  trade('SHOP', '10:44', 100); // and then it does not trade any more
  const o = await place();
  at('16:29');
  await source.ibkrTick({ open: false });
  assert.equal(await delayed.delayedTick(), null);
  at('16:31');
  const id = await delayed.delayedTick();
  assert.deepEqual([order(o.id).status, order(o.id).pricing], ['pending', 'daily']);
  near(order(o.id).reserved_cash, 306);
  assert.equal(tdb.prepare('SELECT headline FROM checks WHERE id = ?').get(id).headline, 'Toronto orders: 1 order left for the next opening price');
  at('18:00');
  await daily.dailyTick({ wait: async () => {} });
  assert.equal(order(o.id).status, 'pending', 'not at the opening price of the day it was placed');
  at('18:00', '2026-12-31');
  await daily.dailyTick({ wait: async () => {} });
  assert.deepEqual([order(o.id).status, order(o.id).quote_price, order(o.id).at], ['filled', 105, '2026-12-31 14:30:00']);
}));
await t('delayed: without an end-of-day source it is cancelled instead, and says why', () => withPot(async ({ at, place }) => {
  await source.ibkrTick();
  const o = await place();
  at('16:31');
  await delayed.delayedTick();
  assert.deepEqual([order(o.id).status, order(o.id).reserved_cash], ['cancelled', 0]);
  assert.match(order(o.id).cancel_reason, /No price from after the order/);
  assert.equal(pricing(), 'live');
  assert.equal(market.priceSource('cad').ready, false);
}, { key: false }));
await t('an order from an end-of-day hour keeps that rule when the gateway comes back: filled once, at the next open', () => withPot(async ({ at, trade, place }) => {
  const o = await place(); // the gateway is not connected yet
  assert.deepEqual([o.status, o.pricing], ['pending', 'daily']);
  at('11:20');
  await source.ibkrTick();
  trade('SHOP', '11:05', 100);
  assert.equal(pricing(), 'delayed');
  assert.equal(await delayed.delayedTick(), null);
  const { quotes } = await market.getQuotes(['SHOP.TO']);
  assert.deepEqual(delayed.settleWaiting(quotes, () => assert.fail('nothing to record')), { filled: 0, rejected: 0, cancelled: 0, moved: 0 });
  at('18:00', '2026-12-31');
  await source.ibkrTick({ open: false });
  assert.equal(pricing(), 'delayed');
  await daily.dailyTick({ wait: async () => {} }); // the evening run goes on although the pot is not on daily prices
  assert.deepEqual([order(o.id).status, order(o.id).quote_price], ['filled', 105]);
  near(cash(), 5000 - 3 * order(o.id).price);
}));
await t('history: from IBKR beside the end-of-day bars, which stay and take over when it has none', () => withPot(async ({ g }) => {
  await source.ibkrTick();
  g.bars.SHOP = [['20261229', 98.5], ['20261230', 99]];
  const h = await market.getHistory('SHOP.TO', 30);
  assert.deepEqual([h.source, h.bars, h.warning], ['ibkr', [{ date: '2026-12-29', close: 98.5 }], null]); // today's bar still moves
  await market.getHistory('SHOP.TO', 30);
  assert.equal(g.sent(SENDS.REQ_HISTORY).length, 1);
  assert.equal(tdb.prepare(`SELECT close FROM bars WHERE symbol = 'SHOP.TO'`).get().close, 98);
  g.errors['XIU history'] = [162, 'Historical Market Data Service error message:No market data permissions for TSE STK'];
  const x = await market.getHistory('XIU.TO', 30);
  assert.deepEqual([x.source, x.bars.length], ['alphavantage', 1]);
  assert.match(x.warning, /no market data permission for Toronto\. These are end-of-day prices from Alpha Vantage/);
  assert.equal(pricing(), 'delayed');
}));
await t('limits: so many lookups a check, so many a day', () => withPot(async ({ g }) => {
  await source.ibkrTick();
  const { errors, quotes } = await market.getQuotes(['XIU.TO', 'SHOP.TO', 'RCI-B.TO'], { budget: { left: 2 } });
  assert.equal(Object.keys(quotes).length, 2);
  assert.match(errors['RCI-B.TO'], /Too many prices/);
  setState('ibkr_used', { date: DAY, used: source.DAILY_CAP });
  const n = g.sent(SENDS.REQ_MARKET_DATA).length;
  assert.match((await market.getQuotes(['RCI-B.TO'])).errors['RCI-B.TO'], /used up/);
  assert.equal(g.sent(SENDS.REQ_MARKET_DATA).length, n);
}));

// ---------- a whole check ----------

let script = [];
let asked = [];
const ai = async (url, opts) => {
  assert.ok(String(url).startsWith('http://127.0.0.1:9/'));
  asked.push(JSON.parse(opts.body));
  const step = script.shift() ?? (() => []);
  const uses = await step();
  return new Response(JSON.stringify({ id: 'm', type: 'message', role: 'assistant', model: 'claude-haiku-5-5', stop_reason: 'tool_use', usage: { input_tokens: 10, output_tokens: 1 },
    content: uses.map(([name, input], i) => ({ type: 'tool_use', id: `t${asked.length}_${i}`, name, input })) }), { status: 200, headers: { 'content-type': 'application/json' } });
};
async function check(...steps) {
  script = steps;
  asked = [];
  globalThis.fetch = ai;
  const { id, done } = agent.startCheck('manual');
  await done;
  const c = tdb.prepare('SELECT * FROM checks WHERE id = ?').get(id);
  assert.equal(c.status, 'ok', c.error);
  return { id, c, told: asked[0].messages[0].content[0].text };
}
const finish = () => [['finish_check', { headline: 'Done', summary: 's', conclusion: 'c', handoff: 'h' }]];
const buy = () => [['place_order', { symbol: 'SHOP.TO', side: 'buy', shares: 3, thesis: THESIS, exit_plan: 'Sell below 90.' }]];

await t('check: the worker is told about the delay, its order waits, and the next check starts with it filled', () => withPot(async ({ g, at, trade }) => {
  await source.ibkrTick();
  trade('SHOP', '10:44', 100);
  const a = await check(buy, finish);
  assert.match(a.told, /15 minutes delayed, never live/);
  assert.match(a.told, /SHOP\.TO \$100\.00 CAD \(\+2\.0\d?% from the close before, 15 minutes delayed: the price of 2026-12-30 15:44:00 UTC, not live\)/);
  assert.match(JSON.stringify(asked[1].messages.at(-1)), /Accepted, pending: order #\d+[^"]*arrives in about 15 minutes/);
  assert.equal(a.c.orders, 0);
  at('11:20');
  await source.ibkrTick();
  trade('SHOP', '11:03', 102);
  const b = await check(finish);
  assert.equal(b.c.orders, 1);
  assert.match(b.told, /- SHOP\.TO: 3 shares, paid \$102\.05/);
  assert.doesNotMatch(b.told, /Waiting orders/);
  assert.ok(tdb.prepare(`SELECT 1 FROM equity WHERE check_id = ? AND book = 'cad'`).get(b.id));
  const everything = JSON.stringify([asked, ...['state', 'events', 'checks', 'orders'].map((x) => tdb.prepare(`SELECT * FROM ${x}`).all())]);
  assert.ok(!everything.includes('DU1234567') && !everything.includes(g.greeting));
}));
await t('check: when IBKR goes in the middle the check keeps its mode, and the next one is back on end-of-day prices', () => withPot(async ({ g, trade }) => {
  await source.ibkrTick();
  trade('SHOP', '10:44', 100);
  const a = await check(async () => { g.drop(); await sleep(20); return [['get_quotes', { symbols: ['RCI-B.TO'] }], ...buy()]; }, finish);
  assert.equal(pricing(), 'daily');
  assert.match(JSON.stringify(asked[1].messages.at(-1)), /closed the connection|not connected/);
  assert.deepEqual(tdb.prepare('SELECT status, pricing FROM orders WHERE check_id = ?').all(a.id).map((r) => ({ ...r })), [{ status: 'pending', pricing: 'delayed' }]);
  const b = await check(finish);
  assert.match(b.told, /Prices in this pot are end-of-day/);
  assert.match(b.told, /Waiting orders[^\n]*\n- #\d+ buy 3 SHOP\.TO/);
}));
await t('check: when IBKR goes while the prices are fetched, the check starts on end-of-day prices', () => withPot(async ({ g }) => {
  await source.ibkrTick();
  g.errors = { XIU: [10197, ''], SHOP: [10197, ''] };
  const a = await check(finish);
  assert.match(a.told, /Prices in this pot are end-of-day/);
  assert.match(a.told, /SHOP\.TO closed at \$98\.00 CAD on 2026-12-29/);
}));
await t('summary: says how Interactive Brokers is doing without touching the network', () => withPot(async ({ g }) => {
  await source.ibkrTick();
  await sleep(20);
  const routes = {};
  registerTradingRoutes((method, p, fn) => { routes[`${method} ${p}`] = fn; }, { fail: (s, m) => Object.assign(new Error(m), { status: s }) });
  const n = g.received.length;
  globalThis.fetch = () => assert.fail('no network');
  const s = await routes['GET /api/trading/summary']({ query: new URLSearchParams(), params: {}, body: {} });
  assert.equal(g.received.length, n);
  assert.deepEqual(Object.keys(s.status.ibkr).sort(), ['connected', 'data', 'last_ok_at', 'note', 'port']);
  assert.deepEqual([s.status.ibkr.data, s.status.price_sources.cad.pricing, s.accounts[1].pricing], ['delayed', 'delayed', 'delayed']);
  assert.ok(s.status.daily, 'the evening run goes on');
}));
await t('switched off with IBKR_PORT=0 or on test prices', () => {
  process.env.IBKR_PORT = '0';
  assert.equal(source.ibkrPort(), 0);
  assert.match(source.ibkrStatus().note, /switched off/);
  delete process.env.IBKR_PORT;
  assert.equal(source.ibkrPort(), 4002);
  process.env.TRADING_FAKE_QUOTES = '1';
  assert.equal(source.ibkrPort(), 0);
});

globalThis.fetch = realFetch;
source.resetIbkr();
for (const d of [db, tdb, rawdb]) d.close();
rmSync(dir, { recursive: true, force: true });
console.log(`\n${passed} passed, ${failed} failed`);
process.exitCode = failed ? 1 : 0;

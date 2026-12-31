// Checks for the paper trading building blocks: market hours, prices, the paper account, memory and saved keys.
// Run: node scripts/test-trading.mjs   Uses a throwaway data folder and never touches the network.
import assert from 'node:assert/strict';
import { mock } from 'node:test';
import { mkdtempSync, rmSync, statSync, readFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const dir = mkdtempSync(path.join(os.tmpdir(), 'trading-test-'));
process.env.DATA_DIR = dir;
process.env.TRADING_FAKE_QUOTES = '1';
const realFetch = globalThis.fetch;
globalThis.fetch = () => { throw new Error('a test tried to use the network'); };

const { db } = await import('../server/db.js');
const { tdb, rawdb, saveTradingSettings } = await import('../server/trading/db.js');
const market = await import('../server/trading/market.js');
const broker = await import('../server/trading/broker.js');
const memory = await import('../server/trading/memory.js');
const secrets = await import('../server/trading/secrets.js');

let passed = 0;
let failed = 0;
async function t(name, fn) {
  try {
    await fn();
    passed++;
    console.log(`ok    ${name}`);
  } catch (err) {
    failed++;
    console.log(`FAIL  ${name}\n      ${String(err.stack || err).split('\n').slice(0, 12).join('\n      ')}`);
  }
}
const near = (a, b, eps = 1e-6) => assert.ok(Math.abs(a - b) <= eps, `${a} is not close to ${b}`);
const clock = (iso) => market.marketClock(new Date(iso));

// ---------- market clock ----------

await t('clock: open on a normal day', () => {
  assert.deepEqual(clock('2026-12-30T15:00:00Z'), {
    open: true, now_et: '2026-12-30 10:00', reason: 'open', opens_at: null, closes_at: '2026-12-30T21:00:00.000Z',
    next_open: '2026-12-31T14:30:00.000Z', minutes_since_open: 30, minutes_to_close: 360,
  });
});
await t('clock: exact open and close minutes', () => {
  assert.equal(clock('2026-12-30T14:29:59Z').open, false);
  assert.equal(clock('2026-12-30T14:30:00Z').open, true);
  assert.equal(clock('2026-12-30T20:59:59Z').open, true);
  assert.equal(clock('2026-12-30T21:00:00Z').open, false);
});
await t('clock: before the open', () => {
  const c = clock('2026-12-30T13:00:00Z');
  assert.equal(c.reason, 'before the open');
  assert.equal(c.opens_at, '2026-12-30T14:30:00.000Z');
  assert.equal(c.next_open, c.opens_at);
  assert.equal(c.minutes_to_close, null);
});
await t('clock: after the close, next open skips the New Year holiday and weekend', () => {
  const c = clock('2026-12-31T22:00:00Z');
  assert.equal(c.reason, 'after the close');
  assert.equal(c.next_open, '2027-01-04T14:30:00.000Z');
});
await t('clock: weekend', () => assert.equal(clock('2026-12-19T16:00:00Z').reason, 'weekend'));
await t('clock: holidays in 2026 and 2027', () => {
  assert.equal(clock('2026-07-03T15:00:00Z').reason, 'holiday: Independence Day');
  assert.equal(clock('2027-03-26T15:00:00Z').reason, 'holiday: Good Friday');
  assert.equal(clock('2027-12-24T15:00:00Z').reason, 'holiday: Christmas Day');
});
await t('clock: early close at 13:00', () => {
  assert.equal(clock('2026-11-27T17:59:00Z').minutes_to_close, 1);
  const c = clock('2026-11-27T18:00:00Z');
  assert.equal(c.open, false);
  assert.equal(c.reason, 'after the close');
});
await t('clock: both daylight saving changes', () => {
  assert.equal(clock('2026-03-06T14:29:00Z').open, false); // Friday, still winter time
  assert.equal(clock('2026-03-06T22:00:00Z').next_open, '2026-03-09T13:30:00.000Z');
  assert.equal(clock('2026-03-09T13:30:00Z').open, true); // Monday, summer time
  assert.equal(clock('2026-10-30T21:00:00Z').next_open, '2026-11-02T14:30:00.000Z');
  assert.equal(clock('2026-11-02T13:30:00Z').open, false);
});
await t('clock: rules reproduce the official table and carry on after it', () => {
  for (const [year, { days, early }] of Object.entries(market.OFFICIAL)) {
    const rule = market.ruleCalendar(Number(year));
    assert.deepEqual([...rule.holidays.keys()], days.filter(Boolean).map((d) => `${year}-${d}`));
    assert.deepEqual([...rule.early].sort(), early.map((d) => `${year}-${d}`));
  }
  assert.equal(clock('2030-04-19T15:00:00Z').reason, 'holiday: Good Friday');
});

// ---------- stats and fake prices ----------

const flatBars = (closes) => closes.map((close, i) => ({ date: new Date(Date.UTC(2025, 0, 1 + i)).toISOString().slice(0, 10), close }));
await t('stats: hand-checked numbers', () => {
  const s = market.computeStats(flatBars([...Array(253).fill(100), 80, 120]));
  assert.equal(s.last, 120);
  assert.equal(s.change_1d_pct, 50);
  assert.equal(s.change_1y_pct, 20);
  assert.equal(s.sma20, 100);
  assert.deepEqual([s.high_52w, s.low_52w, s.pct_from_52w_high, s.max_drawdown_1y_pct], [120, 80, 0, -20]);
  assert.equal(s.days, 255);
  const moves = [...Array(18).fill(0), Math.log(0.8), Math.log(1.5)];
  const mean = moves.reduce((a, b) => a + b) / 20;
  near(s.vol_20d_annual_pct, Math.sqrt(moves.reduce((a, b) => a + (b - mean) ** 2, 0) / 19 * 252) * 100, 0.01);
});
await t('stats: null where there is too little data', () => {
  const s = market.computeStats(flatBars([10, 11]));
  assert.equal(s.change_1d_pct, 10);
  for (const k of ['change_5d_pct', 'change_1y_pct', 'sma20', 'high_52w', 'vol_20d_annual_pct', 'max_drawdown_1y_pct']) assert.equal(s[k], null, k);
  assert.equal(market.computeStats([]).last, null);
});
await t('fake quotes: repeatable, move by the minute, cached, bad symbols reported', async () => {
  mock.timers.enable({ apis: ['Date'], now: new Date('2026-12-30T15:00:00Z') });
  try {
    const a = await market.getQuotes(['aapl', 'AAPL', 'no good', 'SPY']);
    assert.deepEqual(Object.keys(a.quotes).sort(), ['AAPL', 'SPY']);
    assert.deepEqual(Object.keys(a.errors), ['NO GOOD']);
    assert.equal(a.quotes.AAPL.source, 'fake');
    assert.equal(a.quotes.AAPL.at, '2026-12-30 15:00:00');
    assert.deepEqual((await market.getQuotes(['AAPL'])).quotes.AAPL, a.quotes.AAPL);
    mock.timers.tick(60000);
    const b = await market.getQuotes(['AAPL']);
    assert.notEqual(b.quotes.AAPL.price, a.quotes.AAPL.price);
    assert.equal(b.quotes.AAPL.prev_close, a.quotes.AAPL.prev_close);
    assert.equal(market.cachedQuotes().AAPL.price, b.quotes.AAPL.price);
    assert.ok(market.cachedQuotes().SPY);
  } finally { mock.timers.reset(); }
});
await t('fake quotes: at most 40 symbols a call', async () => {
  const many = Array.from({ length: 42 }, (_, i) => `T${String.fromCharCode(65 + Math.floor(i / 26), 65 + (i % 26))}`);
  const r = await market.getQuotes(many);
  assert.equal(Object.keys(r.quotes).length, 40);
  assert.equal(Object.keys(r.errors).length, 2);
});
await t('fake history: stable, trading days only, matches the quote', async () => {
  const h = await market.getHistory('spy');
  assert.equal(h.bars.length, 260);
  assert.ok(h.bars.every((b) => ![0, 6].includes(new Date(`${b.date}T00:00:00Z`).getUTCDay())));
  assert.ok(h.bars[0].date < h.bars[259].date);
  assert.equal(h.stats.last, h.bars[259].close);
  assert.equal((await market.getQuotes(['SPY'])).quotes.SPY.prev_close, h.stats.last);
  assert.deepEqual((await market.getHistory('SPY', 5)).bars, h.bars.slice(-5));
});

// ---------- real providers, with a stand-in for the network ----------

const KEY = 'secret-key-1234567890';
async function withProvider(handler, fn) {
  const calls = [];
  delete process.env.TRADING_FAKE_QUOTES;
  globalThis.fetch = async (url, opts) => {
    calls.push({ url: String(url), headers: opts.headers, redirect: opts.redirect });
    const { status = 200, body } = handler(String(url));
    return new Response(JSON.stringify(body), { status });
  };
  try { await fn(calls); } finally {
    process.env.TRADING_FAKE_QUOTES = '1';
    globalThis.fetch = () => { throw new Error('a test tried to use the network'); };
    for (const s of secrets.KNOWN_SECRETS) secrets.deleteSecret(s.name);
  }
}
await t('providers: no key means no prices, and no fake prices without the variable', () => withProvider(() => ({}), async () => {
  assert.equal(market.priceSource().ready, false);
  assert.equal(market.historySource().ready, false);
  await assert.rejects(market.getQuotes(['SPY']), /Finnhub key/);
  await assert.rejects(market.getHistory('SPY'), /Twelve Data key/);
  assert.deepEqual(market.cachedQuotes(), {});
}));
await t('finnhub: parsing, unknown symbol, key only in the header', () => withProvider(
  (url) => ({ body: url.endsWith('=ZZZZ') ? { c: 0, pc: 0, t: 0 } : { c: 261.74, pc: 259.45, t: 1582641000 } }),
  async (calls) => {
    secrets.setSecret('finnhub', KEY);
    const r = await market.getQuotes(['AAPL', 'ZZZZ']);
    assert.deepEqual(r.quotes, { AAPL: { price: 261.74, prev_close: 259.45, at: '2020-02-25 14:30:00', source: 'finnhub' } });
    assert.match(r.errors.ZZZZ, /no price/);
    assert.equal(calls[0].headers['X-Finnhub-Token'], KEY);
    assert.ok(calls.every((c) => !c.url.includes(KEY) && c.redirect === 'error'));
  },
));
await t('finnhub: a 429 stops the rest early', () => withProvider(() => ({ status: 429, body: {} }), async (calls) => {
  secrets.setSecret('finnhub', KEY);
  const symbols = Array.from({ length: 20 }, (_, i) => `Q${String.fromCharCode(65 + i)}`);
  const r = await market.getQuotes(symbols);
  assert.ok(calls.length <= 4, `${calls.length} calls`);
  assert.equal(Object.keys(r.errors).length, 20);
  assert.match(r.errors.QT, /free limit/);
}));
await t('twelve data: history is cached, unfinished days dropped, errors never repeat the key', () => {
  let fail = false;
  return withProvider(
    () => (fail ? { body: { code: 401, message: `bad key ${KEY}`, status: 'error' } }
      : { body: { status: 'ok', values: [{ datetime: '2026-12-28', close: '100.5' }, { datetime: '2026-12-29', close: '101.5' }, { datetime: '2026-12-30', close: '999' }] } }),
    async (calls) => {
      secrets.setSecret('twelvedata', KEY);
      mock.timers.enable({ apis: ['Date'], now: new Date('2026-12-30T15:00:00Z') });
      try {
        const h = await market.getHistory('MSFT');
        assert.deepEqual(h.bars, [{ date: '2026-12-28', close: 100.5 }, { date: '2026-12-29', close: 101.5 }]);
        assert.equal(h.warning, null);
        await market.getHistory('MSFT');
        assert.equal(calls.length, 1);
        assert.equal(calls[0].headers.Authorization, `apikey ${KEY}`);
        assert.ok(!calls[0].url.includes(KEY));
        fail = true;
        mock.timers.tick(24 * 3600 * 1000);
        const stale = await market.getHistory('MSFT');
        assert.equal(stale.bars.length, 2);
        assert.match(stale.warning, /did not accept the saved key/);
        assert.ok(!stale.warning.includes(KEY));
        await assert.rejects(market.getHistory('NVDA'), (e) => !e.message.includes(KEY));
      } finally { mock.timers.reset(); }
    },
  );
});
await t('twelve data: quotes use the latest-minute time and stay within 8 a minute', () => withProvider(
  () => ({ body: { close: '148.85', previous_close: '149.09', timestamp: 1631772000, last_quote_at: 1631775600 } }),
  async (calls) => {
    secrets.setSecret('twelvedata', KEY);
    // A day later, so earlier lookups in this file no longer count against the minute.
    mock.timers.enable({ apis: ['Date'], now: Date.now() + 864e5 });
    try {
      const r = await market.getQuotes(['A', 'B', 'C', 'D', 'E', 'F', 'G', 'H', 'I', 'J']);
      assert.equal(r.quotes.A.at, '2021-09-16 07:00:00');
      assert.equal(calls.length, 8);
      assert.match(r.errors.J, /8 lookups a minute/);
    } finally { mock.timers.reset(); }
  },
));

// ---------- broker ----------

const NOW = new Date('2026-12-30T15:00:00Z');
const THESIS = 'Earnings beat and the guidance was raised.';
const order = (o) => broker.placeOrder({
  check_id: null, symbol: 'AAPL', side: 'buy', thesis: THESIS, exit_plan: 'Sell below 90.', confidence: 0.6,
  quote: { price: 100, at: '2026-12-30 14:55:00' }, market_open: true, now: NOW, ...o,
});
const rejected = (o, pattern) => {
  const before = JSON.stringify([broker.getAccount(), tdb.prepare('SELECT * FROM positions').all()]);
  const row = order(o);
  assert.equal(row.status, 'rejected');
  assert.match(row.reject_reason, pattern);
  assert.deepEqual([row.price, row.fee, row.amount, row.realized_pnl], [null, 0, 0, null]);
  assert.equal(JSON.stringify([broker.getAccount(), tdb.prepare('SELECT * FROM positions').all()]), before);
  assert.ok(tdb.prepare('SELECT 1 FROM orders WHERE id = ?').get(row.id));
};
saveTradingSettings({ fee_per_order: 1, slippage_bps: 5 });

await t('broker: nothing works before the account exists', () => {
  assert.equal(broker.getAccount(), null);
  assert.equal(broker.valuation({}), null);
  rejected({ shares: 1 }, /not been started/);
});
await t('broker: the account starts once and cannot be restarted', () => {
  broker.startAccount({ starting_cash: 10000, at: '2026-12-30 14:30:00' });
  assert.equal(broker.startAccount({ starting_cash: 5 }).cash, 10000);
  assert.equal(broker.getAccount().benchmark, null);
});
await t('broker: buy by dollars, with slippage and fee', () => {
  const row = order({ dollars: 1000 });
  assert.equal(row.status, 'filled');
  assert.equal(row.price, 100.05);
  assert.equal(row.shares, 9.995);
  near(row.amount, -(9.995 * 100.05 + 1));
  near(broker.getAccount().cash, 10000 + row.amount);
});
await t('broker: average cost includes the fees', () => {
  order({ shares: 10, quote: { price: 120, at: '2026-12-30 14:55:00' } });
  const p = tdb.prepare(`SELECT * FROM positions WHERE symbol = 'AAPL'`).get();
  near(p.shares, 19.995);
  near(p.avg_cost, (9.995 * 100.05 + 1 + 10 * 120.06 + 1) / 19.995);
});
await t('broker: partial sell and realized profit', () => {
  const { avg_cost } = tdb.prepare(`SELECT * FROM positions WHERE symbol = 'AAPL'`).get();
  const { cash } = broker.getAccount();
  const row = order({ side: 'sell', shares: 5, exit_plan: '', quote: { price: 130, at: '2026-12-30 14:55:00' } });
  assert.equal(row.price, 129.935);
  near(row.realized_pnl, (129.935 - avg_cost) * 5 - 1);
  near(broker.getAccount().cash, cash + 5 * 129.935 - 1);
  near(tdb.prepare(`SELECT * FROM positions WHERE symbol = 'AAPL'`).get().avg_cost, avg_cost);
});
await t('broker: equity is cash plus positions; missing prices are flagged', () => {
  const v = broker.valuation({ AAPL: { price: 110 } });
  near(v.equity, v.cash + 14.995 * 110);
  assert.equal(v.priced, true);
  near(v.positions[0].pnl, 14.995 * (110 - v.positions[0].avg_cost));
  const blind = broker.valuation({});
  assert.equal(blind.priced, false);
  assert.equal(blind.positions[0].pnl, 0);
});
await t('broker: benchmark is set once and valued', () => {
  broker.setBenchmark('SPY', 500);
  broker.setBenchmark('SPY', 1);
  assert.deepEqual(broker.getAccount().benchmark, { symbol: 'SPY', shares: 20, price: 500 });
  assert.equal(broker.valuation({ SPY: { price: 550 } }).benchmark_value, 11000);
  assert.equal(broker.valuation({}).benchmark_value, null);
  const v = broker.snapshot(7, { AAPL: { price: 110 }, SPY: { price: 550 } });
  const row = tdb.prepare('SELECT * FROM equity').get();
  assert.deepEqual([row.check_id, row.equity, row.cash, row.benchmark_value], [7, v.equity, v.cash, 11000]);
});
await t('broker: every rejection reason, with nothing moved', () => {
  rejected({ side: 'short', shares: 1 }, /buy or a sell/);
  rejected({ symbol: 'not a ticker', shares: 1 }, /valid ticker/);
  rejected({ shares: 1, market_open: false }, /market is closed/);
  rejected({ shares: 1, quote: null }, /no price/);
  rejected({ shares: 1, quote: { price: 0, at: '2026-12-30 14:55:00' } }, /not usable/);
  rejected({ shares: 1, quote: { price: 100, at: '2026-12-30 14:39:00' } }, /20 minutes old/);
  rejected({ shares: 1, quote: { price: 100, at: '2026-12-30 16:00:00' } }, /time of the/);
  rejected({ shares: 1, quote: { price: 100 } }, /time of the/);
  rejected({ shares: 1, dollars: 100 }, /not both/);
  rejected({}, /not both/);
  rejected({ shares: 0 }, /zero shares/);
  rejected({ shares: -5 }, /zero shares/);
  rejected({ dollars: 0.001 }, /zero shares/);
  rejected({ shares: 1, thesis: 'looks good' }, /real reason/);
  rejected({ shares: 1, exit_plan: ' ' }, /exit plan/);
  rejected({ side: 'sell', shares: 1, thesis: '' }, /needs a reason/);
  rejected({ shares: 1000 }, /in cash/);
  rejected({ side: 'sell', shares: 15 }, /Only 14.995/);
  rejected({ side: 'sell', symbol: 'TSLA', shares: 1 }, /no TSLA shares/);
});
await t('broker: at most 10 orders a check, rejected ones included', () => {
  for (let i = 0; i < 5; i++) assert.equal(order({ check_id: 50, shares: 0.01 }).status, 'filled');
  for (let i = 0; i < 5; i++) rejected({ check_id: 50, shares: 1, quote: null }, /no price/);
  rejected({ check_id: 50, shares: 0.01 }, /10 orders/);
  assert.equal(order({ check_id: 51, shares: 0.01 }).status, 'filled');
});
await t('broker: selling all, give or take a rounding error, closes the position', () => {
  const { shares } = tdb.prepare(`SELECT * FROM positions WHERE symbol = 'AAPL'`).get();
  const row = order({ side: 'sell', shares: shares - 0.0001 });
  assert.equal(row.shares, shares);
  assert.equal(tdb.prepare('SELECT COUNT(*) AS n FROM positions').get().n, 0);
});
await t('broker: cash never goes negative, even through the sell fee', () => {
  const { cash } = broker.getAccount();
  rejected({ dollars: cash }, /in cash/); // the fee does not fit
  const row = order({ dollars: cash - 1 });
  assert.equal(row.status, 'filled');
  assert.ok(broker.getAccount().cash >= 0 && broker.getAccount().cash < 0.02);
  rejected({ side: 'sell', shares: 0.005 }, /fee is more/);
});

// ---------- memory ----------

let noteId;
await t('memory: create', () => {
  const { doc, action } = memory.saveDoc({ kind: ' Lead ', title: 'Nvidia supplier', body: { company: 'Vertiv', tags: ['cooling', 3] }, confidence: 0.4, source: 'https://example.com/a' }, 3);
  noteId = doc.id;
  assert.equal(action, 'create');
  assert.deepEqual([doc.kind, doc.revision, doc.status, doc.created_check], ['lead', 1, 'active', 3]);
  assert.deepEqual(doc.body, { company: 'Vertiv', tags: ['cooling', 3] });
  assert.equal(doc.text, 'company Vertiv tags cooling 3');
});
await t('memory: revise keeps the rest and the history', () => {
  assert.throws(() => memory.saveDoc({ id: noteId, confidence: 0.9 }), /why/);
  const { doc, action } = memory.saveDoc({ id: noteId, body: 'Orders for turbines are growing.', confidence: 0.7, reason: 'Read the filing.' }, 4);
  assert.equal(action, 'revise');
  assert.deepEqual([doc.title, doc.kind, doc.revision, doc.updated_check, doc.created_check], ['Nvidia supplier', 'lead', 2, 4, 3]);
  const { revisions } = memory.getDoc(noteId);
  assert.deepEqual(revisions.map((r) => [r.revision, r.action, r.reason, r.confidence]), [[2, 'revise', 'Read the filing.', 0.7], [1, 'create', '', 0.4]]);
  assert.deepEqual(revisions[1].body, { company: 'Vertiv', tags: ['cooling', 3] });
});
await t('memory: search by word, prefix and kind', () => {
  memory.saveDoc({ kind: 'warning', title: 'Do not chase gaps', body: 'Bought after a big jump and lost.' });
  memory.saveDoc({ kind: 'lesson', title: 'Fees add up', body: 'Tiny trades lose to the fee.' });
  assert.deepEqual(memory.searchDocs({ q: 'turbine' }).docs.map((d) => d.id), [noteId]);
  assert.equal(memory.searchDocs({ q: 'supp' }).total, 1);
  assert.equal(memory.searchDocs({ q: 'vertiv' }).total, 0); // the old wording left the index
  assert.equal(memory.searchDocs({ q: 'gaps turbines' }).total, 2);
  assert.equal(memory.searchDocs({ kind: 'lesson' }).total, 1);
  assert.equal(memory.searchDocs({}).docs[0].kind, 'lesson');
  assert.equal(memory.searchDocs({ limit: 1, offset: 1 }).docs[0].kind, 'warning');
  for (const q of ['"', 'title:', 'a AND (', '*', "x' OR 1=1", 'NEAR(']) memory.searchDocs({ q });
  assert.deepEqual(memory.standingNotes(5).map((d) => d.kind), ['lesson', 'warning']);
});
await t('memory: retire', () => {
  assert.throws(() => memory.retireDoc(noteId, ' '), /why/);
  assert.equal(memory.retireDoc(noteId, 'It was a rumour.', 5).status, 'retired');
  assert.equal(memory.searchDocs({ q: 'turbines' }).total, 0);
  assert.equal(memory.searchDocs({ q: 'turbines', status: 'retired' }).total, 1);
  assert.equal(memory.searchDocs({ status: 'all' }).total, 3);
  assert.deepEqual(memory.kindCounts(), [{ kind: 'lesson', count: 1 }, { kind: 'warning', count: 1 }]);
  assert.equal(memory.getDoc(noteId).revisions[0].action, 'retire');
  assert.throws(() => memory.saveDoc({ id: noteId, title: 'Again', reason: 'x' }), /retired/);
});
await t('memory: invalid input is refused and leaves nothing behind', () => {
  const ok = { kind: 'fact', title: 'A title', body: 'text' };
  assert.throws(() => memory.saveDoc({ ...ok, kind: '9lives' }), /kind/);
  assert.throws(() => memory.saveDoc({ ...ok, title: 'ab' }), /title/);
  assert.throws(() => memory.saveDoc({ ...ok, body: undefined }), /body/);
  assert.throws(() => memory.saveDoc({ ...ok, body: 'x'.repeat(8000) }), /too long/);
  assert.throws(() => memory.saveDoc({ ...ok, confidence: 1.1 }), /confidence/);
  assert.throws(() => memory.saveDoc({ ...ok, source: 'x'.repeat(501) }), /source/);
  assert.throws(() => memory.saveDoc({ ...ok, id: 999, reason: 'x' }), /no note 999/);
  assert.equal(memory.getDoc('nonsense'), null);
  assert.equal(memory.searchDocs({ status: 'all' }).total, 3);
});

// ---------- secrets ----------

await t('secrets: saved, listed without the value, deleted', () => {
  secrets.setSecret('finnhub', `  ${KEY}\n`);
  assert.equal(secrets.getSecret('finnhub'), KEY);
  const listed = secrets.listSecrets();
  assert.deepEqual(listed.map((s) => [s.name, s.set]), [['finnhub', true], ['twelvedata', false]]);
  assert.match(listed[0].set_at, /^\d{4}-\d\d-\d\d \d\d:\d\d:\d\d$/);
  assert.deepEqual(Object.keys(listed[0]).sort(), ['help', 'label', 'name', 'set', 'set_at', 'url']);
  assert.ok(!JSON.stringify(listed).includes(KEY.slice(0, 6)));
  secrets.deleteSecret('finnhub');
  assert.equal(secrets.getSecret('finnhub'), null);
  assert.ok(!readFileSync(path.join(dir, 'secrets.json'), 'utf8').includes(KEY));
});
await t('secrets: bad names and values are refused without repeating them', () => {
  assert.throws(() => secrets.setSecret('constructor', KEY), /not a source/);
  for (const bad of ['short', 'has a space in it', 'x'.repeat(201), 'accént-key-123', null]) {
    assert.throws(() => secrets.setSecret('finnhub', bad), (e) => /API key/.test(e.message) && !(bad && e.message.includes(bad)));
  }
});
if (process.platform !== 'win32') {
  await t('secrets: only the owner can read the file', () => {
    secrets.setSecret('finnhub', KEY);
    assert.equal(statSync(path.join(dir, 'secrets.json')).mode & 0o777, 0o600);
  });
} else console.log('skip  secrets: file mode (Windows has no owner-only mode bits)');

// ---------- the end ----------

globalThis.fetch = realFetch;
for (const d of [db, tdb, rawdb]) d.close(); // Windows cannot delete open files
rmSync(dir, { recursive: true, force: true });
console.log(`\n${passed} passed, ${failed} failed`);
process.exitCode = failed ? 1 : 0;

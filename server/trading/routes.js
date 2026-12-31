// HTTP API for the Trade tab (contract in CLAUDE.md, "Trading API"). Read-only apart from settings, secrets,
// Mel's holdings and "check now". Nothing here calls the AI or a data source except POST /check.
import { tdb, tradingDbPath, rawDbPath, tradingSettings, saveTradingSettings, readRaw, currentPlaybook, plain } from './db.js';
import { traderSpend, hasTraderCredentials } from './ai.js';
import { signalSources } from './signals.js';
import { marketClocks, potMarkets, potPricing, historySource, cachedQuotes } from './market.js';
import { BOOKS, bookOf, orderOut, pendingOrders, getAccount, valuation } from './broker.js';
import { dailyStatus, potWarnings } from './daily.js';
import { ibkrStatus } from './ibkr-source.js';
import { getDoc, searchDocs, kindCounts } from './memory.js';
import { holdingsOut, holdingsCount, saveHolding, changeHolding, deleteHolding, clearHoldings, importHoldings } from './holdings.js';
import { listSecrets, setSecret, deleteSecret } from './secrets.js';
import { startCheck, runningCheck } from './agent.js';
import { nextCheckAt, fileBytes } from './scheduler.js';

const parse = (s, fallback) => { try { return JSON.parse(s); } catch { return fallback; } };
const int = (v, def, min, max) => { const n = Number.parseInt(v, 10); return Number.isFinite(n) ? Math.min(max, Math.max(min, n)) : def; };

// Both pots, US first, or null before the first check has started the account.
function accountsOut() {
  const acct = getAccount();
  if (!acct) return null;
  const quotes = cachedQuotes();
  const values = valuation(quotes);
  return Object.entries(BOOKS).map(([book, { currency, label, market }]) => {
    const v = values[book];
    const change = (value) => (value / v.starting_cash - 1) * 100;
    // Day change: against the last recorded value before the day of the newest snapshot.
    const lastPoint = tdb.prepare('SELECT at FROM equity WHERE book = ? ORDER BY id DESC LIMIT 1').get(book);
    const prev = lastPoint ? tdb.prepare('SELECT equity FROM equity WHERE book = ? AND date(at) < date(?) ORDER BY id DESC LIMIT 1').get(book, lastPoint.at) : null;
    const pricing = potPricing(book);
    const own = Object.entries(quotes).filter(([symbol]) => bookOf(symbol) === book).map(([, q]) => q);
    return {
      book, currency, label, market, pricing,
      started_at: acct.started_at,
      starting_cash: v.starting_cash,
      cash: v.cash,
      reserved_cash: v.reserved_cash,
      equity: v.equity,
      return_pct: change(v.equity),
      day_change: prev ? v.equity - prev.equity : null,
      benchmark: v.benchmark_value != null ? { symbol: v.benchmark_symbol, value: v.benchmark_value, return_pct: change(v.benchmark_value) } : null,
      positions: v.positions,
      pending: pendingOrders(book),
      warnings: potWarnings(book),
      // End-of-day prices: the date of the newest close behind the value. Live prices: the time of the newest quote.
      priced_at: (pricing === 'daily' && v.close_date) || (own.map((q) => (pricing === 'daily' ? q.date : q.at)).sort().pop() ?? null),
    };
  });
}

function spendOut() {
  const s = traderSpend();
  const avg = tdb.prepare(`SELECT AVG(cost_usd) AS a FROM checks WHERE status = 'ok' AND cost_usd > 0 AND started_at >= datetime('now', '-14 days')`).get().a;
  const now = new Date();
  const daysInMonth = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth() + 1, 0)).getUTCDate();
  return {
    month: s.month, cost_usd: s.cost_usd, budget_usd: s.budget_usd, calls: s.calls, searches: s.searches,
    today_cost_usd: s.today_cost_usd, today_searches: s.today_searches, avg_check_usd: avg ?? 0,
    projected_usd: (s.cost_usd / now.getUTCDate()) * daysInMonth,
  };
}

async function summary() {
  const settings = tradingSettings();
  const clocks = marketClocks();
  const pots = potMarkets(clocks);
  const clockOut = ({ open, now_et, reason, next_open, closes_at }) => ({ open, now_et, reason, next_open, closes_at });
  const running = runningCheck();
  const pb = currentPlaybook();
  const count = (sql) => tdb.prepare(sql).get().n;
  const last = tdb.prepare(`SELECT * FROM checks WHERE status != 'running' AND kind NOT IN ('review', 'daily') ORDER BY id DESC LIMIT 1`).get();
  return {
    settings,
    status: {
      enabled: settings.enabled,
      running: Boolean(running),
      mode: Object.values(pots).some((p) => p.can_trade) ? 'trade' : 'research',
      markets: { us: clockOut(clocks.us), tsx: clockOut(clocks.tsx) },
      any_open: clocks.any_open,
      next_check_at: nextCheckAt(),
      ai_ready: hasTraderCredentials(),
      price_sources: { usd: pots.usd.source, cad: pots.cad.source },
      history_source: historySource(),
      daily: dailyStatus(),
      ibkr: ibkrStatus(),
      signals: signalSources().map(({ name, label, ready, note }) => ({ name, label, ready, note })),
    },
    accounts: accountsOut(),
    spend: spendOut(),
    last_check: plain(last) ?? null,
    playbook: { version: pb.version, created_at: pb.created_at, author: pb.author, change_note: pb.change_note },
    counts: {
      checks: count('SELECT COUNT(*) AS n FROM checks'),
      errors: count(`SELECT COUNT(*) AS n FROM checks WHERE status = 'error'`),
      skipped: count(`SELECT COUNT(*) AS n FROM checks WHERE status = 'skipped'`),
      notes: count(`SELECT COUNT(*) AS n FROM docs WHERE status = 'active'`),
      orders: count(`SELECT COUNT(*) AS n FROM orders WHERE status = 'filled'`),
      holdings: holdingsCount(),
    },
    attention: searchDocs({ kind: 'for_mel', limit: 5 }).docs.map(({ id, title, updated_at }) => ({ id, title, updated_at })),
    disk: { db_bytes: await fileBytes(tradingDbPath), raw_bytes: await fileBytes(rawDbPath) },
  };
}

function spendDetail() {
  const s = traderSpend();
  const byDay = new Map(tdb.prepare(
    `SELECT date(at) AS date, SUM(cost_usd) AS cost_usd, COUNT(*) AS calls, SUM(searches) AS searches FROM usage
     WHERE at >= datetime('now', '-30 days') GROUP BY date(at)`,
  ).all().map((r) => [r.date, plain(r)]));
  const days = [];
  for (let i = 29; i >= 0; i--) {
    const date = new Date(Date.now() - i * 86_400_000).toISOString().slice(0, 10);
    days.push(byDay.get(date) ?? { date, cost_usd: 0, calls: 0, searches: 0 });
  }
  return {
    month: s.month,
    budget_usd: s.budget_usd,
    days,
    months: tdb.prepare(`SELECT strftime('%Y-%m', at) AS month, SUM(cost_usd) AS cost_usd, COUNT(*) AS calls, SUM(searches) AS searches FROM usage GROUP BY 1 ORDER BY 1 DESC LIMIT 24`).all().map(plain),
    by_model: tdb.prepare(`SELECT model, SUM(cost_usd) AS cost_usd, COUNT(*) AS calls FROM usage GROUP BY model ORDER BY 2 DESC`).all().map(plain),
  };
}

export function registerTradingRoutes(route, { HttpError, bad, notFound, reqId, obj }) {
  const guard = (fn) => { try { return fn(); } catch (err) { if (err instanceof HttpError) throw err; throw bad(err.message); } };

  route('GET', '/api/trading/summary', summary);
  route('PUT', '/api/trading/settings', ({ body }) => guard(() => saveTradingSettings(obj(body))));

  route('POST', '/api/trading/check', () => {
    if (runningCheck()) throw new HttpError(409, 'A check is already running.');
    const { id } = startCheck('manual');
    return [202, { check_id: id }];
  });

  route('GET', '/api/trading/checks', ({ query }) => {
    const limit = int(query.get('limit'), 30, 1, 100);
    const before = int(query.get('before'), Number.MAX_SAFE_INTEGER, 1, Number.MAX_SAFE_INTEGER);
    const status = query.get('status');
    const where = ['id < ?'];
    const args = [before];
    if (status === 'trades') where.push('orders > 0');
    else if (status === 'problems') where.push(`status IN ('error', 'skipped')`);
    else if (['ok', 'error', 'skipped', 'running'].includes(status)) { where.push('status = ?'); args.push(status); }
    const rows = tdb.prepare(`SELECT * FROM checks WHERE ${where.join(' AND ')} ORDER BY id DESC LIMIT ?`).all(...args, limit + 1);
    return { checks: rows.slice(0, limit).map(plain), has_more: rows.length > limit };
  });

  route('GET', '/api/trading/checks/:id', ({ params }) => {
    const check = tdb.prepare('SELECT * FROM checks WHERE id = ?').get(reqId(params.id, 'Check'));
    if (!check) throw notFound('Check');
    const events = tdb.prepare('SELECT id, seq, at, type, title, data, raw_id FROM events WHERE check_id = ? ORDER BY seq').all(check.id)
      .map((e) => ({ id: e.id, seq: e.seq, at: e.at, type: e.type, title: e.title, data: parse(e.data, {}), has_raw: e.raw_id != null }));
    return { check: plain(check), events };
  });

  route('GET', '/api/trading/events/:id/raw', ({ params }) => {
    const e = tdb.prepare('SELECT raw_id FROM events WHERE id = ?').get(reqId(params.id, 'Event'));
    const text = e?.raw_id != null ? readRaw(e.raw_id) : null;
    if (text == null) throw new HttpError(404, 'The full text for this step is no longer stored.');
    return { text };
  });

  route('GET', '/api/trading/memory', ({ query }) => {
    const status = ['active', 'retired', 'all'].includes(query.get('status')) ? query.get('status') : 'active';
    const found = guard(() => searchDocs({
      q: query.get('q') || undefined, kind: query.get('kind') || undefined, status,
      limit: int(query.get('limit'), 50, 1, 200), offset: int(query.get('offset'), 0, 0, 1e9),
    }));
    return { docs: found.docs, total: found.total, kinds: kindCounts() };
  });
  route('GET', '/api/trading/memory/:id', ({ params }) => {
    const found = getDoc(reqId(params.id, 'Note'));
    if (!found) throw notFound('Note');
    return found;
  });

  route('GET', '/api/trading/holdings', holdingsOut);
  route('POST', '/api/trading/holdings', ({ body }) => guard(() => saveHolding(obj(body))));
  route('POST', '/api/trading/holdings/import', ({ body }) => guard(() => importHoldings(obj(body))));
  route('PATCH', '/api/trading/holdings/:id', ({ params, body }) => guard(() => {
    const holding = changeHolding(reqId(params.id, 'Holding'), obj(body));
    if (!holding) throw notFound('Holding');
    return holding;
  }));
  route('DELETE', '/api/trading/holdings/:id', ({ params }) => {
    if (!deleteHolding(reqId(params.id, 'Holding'))) throw notFound('Holding');
    return { ok: true };
  });
  route('DELETE', '/api/trading/holdings', () => ({ ok: true, deleted: clearHoldings() }));

  route('GET', '/api/trading/orders', ({ query }) => {
    const before = int(query.get('before'), Number.MAX_SAFE_INTEGER, 1, Number.MAX_SAFE_INTEGER);
    const status = ['filled', 'rejected', 'pending', 'cancelled'].includes(query.get('status')) ? query.get('status') : null;
    return { orders: tdb.prepare('SELECT * FROM orders WHERE id < ? AND (? IS NULL OR status = ?) ORDER BY id DESC LIMIT ?').all(before, status, status, int(query.get('limit'), 100, 1, 500)).map(orderOut) };
  });

  route('GET', '/api/trading/equity', ({ query }) => {
    const days = int(query.get('days'), 90, 1, 3650);
    const book = query.get('book') || 'usd';
    if (!Object.hasOwn(BOOKS, book)) throw bad('The pot must be usd or cad.');
    const rows = tdb.prepare(`SELECT at, equity, benchmark_value FROM equity WHERE book = ? AND at >= datetime('now', ?) ORDER BY id`).all(book, `-${days} days`);
    // Keep the chart light on the phone: at most ~300 points, always including the newest.
    const step = Math.ceil(rows.length / 300) || 1;
    return { book, currency: BOOKS[book].currency, points: rows.filter((_, i) => i % step === 0 || i === rows.length - 1).map(plain) };
  });

  route('GET', '/api/trading/playbooks', () => {
    currentPlaybook(); // makes sure version 1 exists
    return { playbooks: tdb.prepare('SELECT version, created_at, author, check_id, change_note, LENGTH(text) AS chars FROM playbooks ORDER BY version DESC').all().map(plain) };
  });
  route('GET', '/api/trading/playbooks/:version', ({ params }) => {
    currentPlaybook();
    const version = reqId(params.version, 'Playbook version');
    const playbook = tdb.prepare('SELECT * FROM playbooks WHERE version = ?').get(version);
    if (!playbook) throw notFound('Playbook version');
    const prev = tdb.prepare('SELECT text FROM playbooks WHERE version < ? ORDER BY version DESC LIMIT 1').get(version);
    return { playbook: plain(playbook), previous_text: prev?.text ?? null };
  });

  route('GET', '/api/trading/spend', spendDetail);

  route('GET', '/api/trading/secrets', () => ({ secrets: listSecrets() }));
  route('PUT', '/api/trading/secrets/:name', ({ params, body }) => guard(() => { setSecret(params.name, obj(body).value); return { ok: true }; }));
  route('DELETE', '/api/trading/secrets/:name', ({ params }) => guard(() => { deleteSecret(params.name); return { ok: true }; }));
}

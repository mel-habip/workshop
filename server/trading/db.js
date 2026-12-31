// Paper trading storage. Two SQLite files, both separate from the app's workshop.db so that the bot can never
// touch food / gym / Pip data, its AI spending is a separate ledger, and its data stays out of the app's exports:
//   data/trading.db      decisions and bookkeeping: checks, events, memory notes, playbooks, orders, spend. Backed up daily.
//   data/trading-raw.db  bulky raw detail (page text, code output, model transcripts), gzipped. Not backed up, pruned by age.
import { DatabaseSync } from 'node:sqlite';
import { gzipSync, gunzipSync } from 'node:zlib';
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { dataDir } from '../db.js';

export const tradingDbPath = path.join(dataDir, 'trading.db');
export const rawDbPath = path.join(dataDir, 'trading-raw.db');
export const tdb = new DatabaseSync(tradingDbPath);
export const rawdb = new DatabaseSync(rawDbPath);

tdb.exec(`
  PRAGMA journal_mode = WAL;
  PRAGMA foreign_keys = ON;

  CREATE TABLE IF NOT EXISTS state (
    key   TEXT PRIMARY KEY,
    value TEXT NOT NULL
  );

  -- One row per check (a run of the worker model), including skipped and failed ones.
  CREATE TABLE IF NOT EXISTS checks (
    id               INTEGER PRIMARY KEY,
    kind             TEXT NOT NULL DEFAULT 'auto',     -- auto | manual | review (a playbook from the professor) | daily (bookkeeping with Toronto closing prices, no AI)
    mode             TEXT NOT NULL DEFAULT 'trade',    -- trade | research (neither pot has an open market and a price source: no orders)
    status           TEXT NOT NULL DEFAULT 'running',  -- running | ok | error | skipped
    started_at       TEXT NOT NULL DEFAULT (datetime('now')),
    finished_at      TEXT,
    headline         TEXT NOT NULL DEFAULT '',         -- one line for the feed
    summary          TEXT NOT NULL DEFAULT '',         -- what it did
    conclusion       TEXT NOT NULL DEFAULT '',         -- what it concluded and why
    handoff          TEXT NOT NULL DEFAULT '',         -- note to itself for the next check
    error            TEXT NOT NULL DEFAULT '',         -- error or skip reason, written for a person
    playbook_version INTEGER,
    model            TEXT NOT NULL DEFAULT '',
    model_calls      INTEGER NOT NULL DEFAULT 0,
    input_tokens     INTEGER NOT NULL DEFAULT 0,
    output_tokens    INTEGER NOT NULL DEFAULT 0,
    searches         INTEGER NOT NULL DEFAULT 0,
    fetches          INTEGER NOT NULL DEFAULT 0,
    orders           INTEGER NOT NULL DEFAULT 0,
    cost_usd         REAL NOT NULL DEFAULT 0,
    equity_usd       REAL,                             -- value of each pot at the end of the check, in its own currency
    equity_cad       REAL
  );
  CREATE INDEX IF NOT EXISTS checks_started ON checks(started_at);

  -- Everything a check did, in order. data is free-form JSON; raw_id points into trading-raw.db for the full text.
  -- type: system | note | thinking | search | search_results | fetch | code | code_output | memory_read |
  --       memory_write | quotes | history | watchlist | order | playbook | error
  CREATE TABLE IF NOT EXISTS events (
    id       INTEGER PRIMARY KEY,
    check_id INTEGER NOT NULL REFERENCES checks(id) ON DELETE CASCADE,
    seq      INTEGER NOT NULL,
    at       TEXT NOT NULL DEFAULT (datetime('now')),
    type     TEXT NOT NULL,
    title    TEXT NOT NULL DEFAULT '',
    data     TEXT NOT NULL DEFAULT '{}',
    raw_id   INTEGER
  );
  CREATE INDEX IF NOT EXISTS events_check ON events(check_id, seq);

  -- The bot's own AI spending ledger. The app's ai_usage table (workshop.db) never sees these rows.
  CREATE TABLE IF NOT EXISTS usage (
    id            INTEGER PRIMARY KEY,
    at            TEXT NOT NULL DEFAULT (datetime('now')),
    check_id      INTEGER,
    purpose       TEXT NOT NULL DEFAULT 'check',       -- check | review
    model         TEXT NOT NULL,
    input_tokens  INTEGER NOT NULL DEFAULT 0,          -- uncached input
    cache_read    INTEGER NOT NULL DEFAULT 0,
    cache_write   INTEGER NOT NULL DEFAULT 0,
    output_tokens INTEGER NOT NULL DEFAULT 0,
    searches      INTEGER NOT NULL DEFAULT 0,
    cost_usd      REAL NOT NULL DEFAULT 0               -- tokens + searches
  );
  CREATE INDEX IF NOT EXISTS usage_at ON usage(at);

  -- Memory: free-form documents. kind is any short word the bot chooses (fact, lead, suspicion, concept, lesson,
  -- warning, ...). body is any JSON value. text is the flattened body for search.
  CREATE TABLE IF NOT EXISTS docs (
    id            INTEGER PRIMARY KEY,
    kind          TEXT NOT NULL,
    title         TEXT NOT NULL,
    body          TEXT NOT NULL DEFAULT '""',
    text          TEXT NOT NULL DEFAULT '',
    confidence    REAL,                                 -- 0..1, how sure the bot was
    source        TEXT NOT NULL DEFAULT '',             -- URL or where it came from
    status        TEXT NOT NULL DEFAULT 'active',       -- active | retired
    revision      INTEGER NOT NULL DEFAULT 1,
    created_at    TEXT NOT NULL DEFAULT (datetime('now')),
    updated_at    TEXT NOT NULL DEFAULT (datetime('now')),
    created_check INTEGER,
    updated_check INTEGER
  );
  CREATE INDEX IF NOT EXISTS docs_kind ON docs(kind, status);

  -- Every version of every note, so the app can show how a note changed and why.
  CREATE TABLE IF NOT EXISTS doc_revisions (
    id         INTEGER PRIMARY KEY,
    doc_id     INTEGER NOT NULL REFERENCES docs(id) ON DELETE CASCADE,
    revision   INTEGER NOT NULL,
    at         TEXT NOT NULL DEFAULT (datetime('now')),
    check_id   INTEGER,
    action     TEXT NOT NULL,                           -- create | revise | retire
    reason     TEXT NOT NULL DEFAULT '',
    kind       TEXT NOT NULL,
    title      TEXT NOT NULL,
    body       TEXT NOT NULL,
    confidence REAL,
    source     TEXT NOT NULL DEFAULT '',
    status     TEXT NOT NULL
  );
  CREATE INDEX IF NOT EXISTS doc_revisions_doc ON doc_revisions(doc_id, revision);

  CREATE VIRTUAL TABLE IF NOT EXISTS docs_fts USING fts5(title, text, kind, tokenize = 'porter unicode61');

  -- Every playbook version ever used. author: professor model id, 'worker' (amended during a check) or 'seed'.
  CREATE TABLE IF NOT EXISTS playbooks (
    version     INTEGER PRIMARY KEY,
    created_at  TEXT NOT NULL DEFAULT (datetime('now')),
    author      TEXT NOT NULL,
    check_id    INTEGER,
    change_note TEXT NOT NULL DEFAULT '',
    text        TEXT NOT NULL
  );

  -- Paper orders. Written only by server/trading/broker.js (plain code, no AI). In a pot with live prices an order is filled or
  -- rejected at once. With end-of-day prices it waits as pending for the next session's opening price, and with delayed prices for the
  -- first price from after it was placed (about 15 minutes).
  CREATE TABLE IF NOT EXISTS orders (
    id            INTEGER PRIMARY KEY,
    check_id      INTEGER,
    placed_at     TEXT NOT NULL DEFAULT (datetime('now')), -- when the bot asked for it
    at            TEXT NOT NULL DEFAULT (datetime('now')), -- when it got its current status (a daily fill: that session's opening time)
    book          TEXT NOT NULL DEFAULT 'usd',         -- usd | cad: which pot of paper money
    symbol        TEXT NOT NULL,
    side          TEXT NOT NULL,                        -- buy | sell
    shares        REAL NOT NULL DEFAULT 0,
    quote_price   REAL,                                 -- the price the fill was based on (while pending: the last close)
    quote_at      TEXT,
    price         REAL,                                 -- fill price after slippage
    fee           REAL NOT NULL DEFAULT 0,
    amount        REAL NOT NULL DEFAULT 0,              -- cash moved: negative for a buy, positive for a sell (fee included)
    realized_pnl  REAL,                                 -- sells only
    status        TEXT NOT NULL,                        -- filled | rejected | pending | cancelled
    pricing       TEXT NOT NULL DEFAULT '',             -- live | delayed | daily: the rule that fills it ('' in older rows: live, or daily while pending)
    reject_reason TEXT NOT NULL DEFAULT '',
    cancel_reason TEXT NOT NULL DEFAULT '',
    reserved_cash REAL NOT NULL DEFAULT 0,              -- pending buys only: held back so waiting orders cannot overspend the pot
    settled_check INTEGER,                              -- the check that filled, rejected or cancelled a pending order
    thesis        TEXT NOT NULL DEFAULT '',
    exit_plan     TEXT NOT NULL DEFAULT '',
    confidence    REAL
  );
  CREATE INDEX IF NOT EXISTS orders_at ON orders(at);
  CREATE INDEX IF NOT EXISTS orders_status ON orders(status);

  CREATE TABLE IF NOT EXISTS positions (
    symbol    TEXT PRIMARY KEY,
    book      TEXT NOT NULL DEFAULT 'usd',
    shares    REAL NOT NULL,
    avg_cost  REAL NOT NULL,                            -- per share, fees included
    opened_at TEXT NOT NULL DEFAULT (datetime('now'))
  );

  -- Each pot's value over time against its index fund, one row per pot per check that had prices.
  CREATE TABLE IF NOT EXISTS equity (
    id              INTEGER PRIMARY KEY,
    at              TEXT NOT NULL DEFAULT (datetime('now')),
    check_id        INTEGER,
    book            TEXT NOT NULL DEFAULT 'usd',
    equity          REAL NOT NULL,
    cash            REAL NOT NULL,
    benchmark_value REAL
  );
  CREATE INDEX IF NOT EXISTS equity_at ON equity(at);

  -- Daily prices, cached (open, high and low only where the source is asked for them). source names the provider (some licences require deleting on leaving them).
  CREATE TABLE IF NOT EXISTS bars (
    symbol TEXT NOT NULL,
    date   TEXT NOT NULL,
    open   REAL,
    high   REAL,
    low    REAL,
    close  REAL NOT NULL,
    source TEXT NOT NULL DEFAULT '',
    PRIMARY KEY (symbol, date)
  );
  -- The same from Interactive Brokers, apart from the others: when the gateway is down the pot falls back to the bars above, so they must stay.
  CREATE TABLE IF NOT EXISTS ibkr_bars (
    symbol TEXT NOT NULL,
    date   TEXT NOT NULL,
    open   REAL,
    high   REAL,
    low    REAL,
    close  REAL NOT NULL,
    source TEXT NOT NULL DEFAULT '',
    PRIMARY KEY (symbol, date)
  );
`);
// Columns added after the first version.
if (!tdb.prepare('PRAGMA table_info(orders)').all().some((c) => c.name === 'pricing')) tdb.exec(`ALTER TABLE orders ADD COLUMN pricing TEXT NOT NULL DEFAULT ''`);

rawdb.exec(`
  PRAGMA journal_mode = WAL;
  CREATE TABLE IF NOT EXISTS raw (
    id    INTEGER PRIMARY KEY,
    at    TEXT NOT NULL DEFAULT (datetime('now')),
    kind  TEXT NOT NULL DEFAULT '',
    bytes INTEGER NOT NULL,          -- size before compression
    gz    BLOB NOT NULL
  );
  CREATE INDEX IF NOT EXISTS raw_at ON raw(at);
`);

// ---------- state and settings ----------

export function getState(key, fallback = null) {
  const row = tdb.prepare('SELECT value FROM state WHERE key = ?').get(key);
  return row ? JSON.parse(row.value) : fallback;
}
export function setState(key, value) {
  tdb.prepare('INSERT INTO state (key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value')
    .run(key, JSON.stringify(value));
  return value;
}

// [default, min, max] for numbers. The bot starts switched off: nothing is spent until Mel turns it on.
export const TRADING_DEFAULTS = {
  enabled: false,
  interval_min: 15,        // minutes between checks while the market is open
  budget_month: 40,        // USD per calendar month (UTC), tokens + web searches
  searches_per_day: 40,    // web searches cost $0.01 each, so this is the main cost dial
  starting_cash_usd: 5000, // US pot (NYSE, NASDAQ). Only used when the account is first started
  starting_cash_cad: 5000, // Canadian pot (TSX). The pots are separate: no currency conversion
  benchmark_usd: 'SPY',    // the index fund each pot is measured against
  benchmark_cad: 'XIU.TO',
  fee_per_order: 0,        // charged on every paper order, in the pot's currency (Mel: no broker fees)
  slippage_bps: 5,         // fills are this much worse than the quote (1 bp = 0.01%)
  raw_keep_days: 90,       // full page text / transcripts are dropped after this; summaries and links stay
  contact_email: '',       // sent in the User-Agent to SEC EDGAR, which asks for one
};
const LIMITS = {
  interval_min: [10, 60], budget_month: [0, 500], searches_per_day: [0, 500], starting_cash_usd: [100, 10000000], starting_cash_cad: [100, 10000000],
  fee_per_order: [0, 50], slippage_bps: [0, 200], raw_keep_days: [7, 3650],
};

export function tradingSettings() {
  return { ...TRADING_DEFAULTS, ...getState('settings', {}) };
}
/** Validates and saves a partial settings object. Throws Error with a message for a person. */
export function saveTradingSettings(patch) {
  const cur = getState('settings', {});
  for (const [k, v] of Object.entries(patch || {})) {
    if (!(k in TRADING_DEFAULTS)) continue;
    if (k === 'enabled') cur.enabled = Boolean(v);
    else if (k === 'benchmark_usd' || k === 'benchmark_cad') {
      const sym = typeof v === 'string' ? v.trim().toUpperCase() : '';
      if (!/^[A-Z][A-Z.\-]{0,11}$/.test(sym) || sym.endsWith('.TO') !== (k === 'benchmark_cad')) throw new Error(k === 'benchmark_cad' ? 'The Canadian index fund must be a Toronto symbol like XIU.TO.' : 'The US index fund must be a ticker symbol like SPY.');
      cur[k] = sym;
    } else if (k === 'contact_email') {
      if (typeof v !== 'string' || (v.trim() && !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(v.trim()))) throw new Error('That does not look like an email address.');
      cur.contact_email = v.trim().slice(0, 120);
    } else {
      const [min, max] = LIMITS[k];
      if (typeof v !== 'number' || !Number.isFinite(v) || v < min || v > max) throw new Error(`${k.replaceAll('_', ' ')} must be between ${min} and ${max}.`);
      cur[k] = v;
    }
  }
  setState('settings', cur);
  return tradingSettings();
}

// ---------- raw detail (gzipped) ----------

export function saveRaw(kind, text) {
  const buf = Buffer.from(String(text ?? ''), 'utf8');
  if (!buf.length) return null;
  return Number(rawdb.prepare('INSERT INTO raw (kind, bytes, gz) VALUES (?, ?, ?)').run(kind, buf.length, gzipSync(buf)).lastInsertRowid);
}
export function readRaw(id) {
  const row = rawdb.prepare('SELECT gz FROM raw WHERE id = ?').get(id);
  return row ? gunzipSync(row.gz).toString('utf8') : null;
}
/** Drops raw detail older than the setting. Event rows (titles, links, summaries) are kept forever. */
export function pruneRaw() {
  const days = tradingSettings().raw_keep_days;
  const r = rawdb.prepare(`DELETE FROM raw WHERE at < datetime('now', ?)`).run(`-${days} days`);
  return Number(r.changes);
}

// ---------- what a check did ----------

/** Adds one step to a check. rawText, when given, is the full text kept apart in trading-raw.db. */
export function logEvent(checkId, type, title, data = {}, rawText = null) {
  const seq = (tdb.prepare('SELECT COALESCE(MAX(seq), 0) AS n FROM events WHERE check_id = ?').get(checkId).n) + 1;
  const rawId = rawText ? saveRaw(type, rawText) : null;
  tdb.prepare('INSERT INTO events (check_id, seq, type, title, data, raw_id) VALUES (?, ?, ?, ?, ?, ?)')
    .run(checkId, seq, type, String(title ?? '').replace(/\s+/g, ' ').trim().slice(0, 200), JSON.stringify(data), rawId);
}

// ---------- playbook ----------

export function currentPlaybook() {
  let row = tdb.prepare('SELECT * FROM playbooks ORDER BY version DESC LIMIT 1').get();
  if (!row) {
    const seed = readFileSync(path.join(path.dirname(fileURLToPath(import.meta.url)), 'playbook-seed.md'), 'utf8');
    tdb.prepare(`INSERT INTO playbooks (version, author, change_note, text) VALUES (1, 'seed', 'Starting playbook.', ?)`).run(seed);
    row = tdb.prepare('SELECT * FROM playbooks WHERE version = 1').get();
  }
  return { ...row };
}
export function addPlaybook({ author, text, change_note, check_id = null }) {
  const version = currentPlaybook().version + 1;
  tdb.prepare('INSERT INTO playbooks (version, author, check_id, change_note, text) VALUES (?, ?, ?, ?, ?)')
    .run(version, author, check_id, change_note, text);
  return version;
}

export const plain = (row) => (row ? { ...row } : row);
/** Runs fn in one transaction. Inside another one it simply joins it. */
export function tx(fn) {
  if (tdb.isTransaction) return fn();
  tdb.exec('BEGIN IMMEDIATE');
  try { const out = fn(); tdb.exec('COMMIT'); return out; } catch (err) { tdb.exec('ROLLBACK'); throw err; }
}

// "My holdings": the stocks Mel really owns at real brokers, typed in or read from a broker's CSV export, so the bot
// follows them first. Information only: nothing here touches the paper pots. Personal financial data, so it stays in
// trading.db, and account numbers are dropped before anything is stored.
// The top half (reading a CSV) is pure functions; the bottom half is the table and the text the bot gets.
import { tdb, tx, plain } from './db.js';
import { SYMBOL_RE, bookOf } from './broker.js';

const MAX_CSV_BYTES = 200 * 1024;
const MAX_ROWS = 500;
const BLOCK_LINES = 60;

// ---------- small cleaners ----------

const isNum = (v) => typeof v === 'number' && Number.isFinite(v);
const round = (v, dp = 6) => Math.round(v * 10 ** dp) / 10 ** dp;
/** One short line: no line breaks, invisible characters or angle brackets (the bot's state message is fenced with tags). */
const line = (v, max) => String(v ?? '').replace(/[\p{Cc}\p{Cf}\p{Zl}\p{Zp}\uFFFD]/gu, ' ').replace(/[<>]/g, '').replace(/\s+/g, ' ').trim().slice(0, max).trim();
/** An account label like "TFSA". Whatever holds 4 or more digits, or is starred out, looks like an account number and is left out. */
export function accountLabel(v) {
  const digits = (w) => (w.match(/\d/g) ?? []).length;
  const words = line(v, 200).replace(/\d[\d\s.-]*\d/g, (m) => (digits(m) >= 4 ? '0000' : m)).split(' ').map((w) => {
    if (digits(w) < 4 && !/[*•]/.test(w)) return w;
    return /^([\p{L}]{3,})[-_/#:(]/u.exec(w)?.[1] ?? ''; // "TFSA-12345678" keeps the TFSA
  });
  return words.join(' ').replace(/\s+/g, ' ').replace(/^[\s\-:#()]+|[\s\-:#(]+$/g, '').slice(0, 40).trim();
}

function currencyOf(v) {
  const s = String(v ?? '').toUpperCase().replace(/[^A-Z$]/g, '');
  if (/^(USD?\$?|USDOLLARS?|\$US|UNITEDSTATESDOLLARS?)$/.test(s)) return 'USD';
  if (/^(CAD\$?|CA?\$|CDN\$?|CANADIANDOLLARS?|\$CA?D?)$/.test(s)) return 'CAD';
  return null;
}

// Endings of Canadian listings. Only .TO can ever get a price here; the smaller exchanges are for research.
const CANADIAN = /\.(TO|V|NE|CN)$/;
/** Upper case, with one way to write class shares: BRK.B in New York, RCI-B.TO in Toronto. */
export function tidySymbol(v) {
  let s = String(v ?? '').trim().toUpperCase().replace(/^\$/, '').replace(/[.:]CA$/, '.TO');
  const listing = /^(.+)\.(TO|V|NE|CN)$/.exec(s);
  if (listing) return `${listing[1].replace(/[./ ]/g, '-')}.${listing[2]}`;
  s = s.replace(/^([A-Z]+)[-/ ]([A-Z])$/, '$1.$2');
  return s;
}

// ---------- reading a CSV (pure) ----------

/** Text -> [{ line, cells }], blank lines left out. Quoted cells may hold separators, line breaks and doubled quotes. */
export function parseCsv(text, sep, quotes = true) {
  const rows = [];
  let cells = [];
  let cell = '';
  let quoted = false;
  let lineNo = 1;
  let start = 1;
  const endRow = () => {
    cells.push(cell.trim());
    if (cells.some(Boolean)) rows.push({ line: start, cells });
    cells = [];
    cell = '';
  };
  for (let i = 0; i < text.length; i++) {
    const c = text[i];
    if (c === '\n') lineNo++;
    if (quoted) {
      if (c !== '"') cell += c;
      else if (text[i + 1] === '"') { cell += '"'; i++; }
      else quoted = false;
    } else if (c === '"' && quotes && !cell.trim()) { quoted = true; cell = ''; }
    else if (c === sep) { cells.push(cell.trim()); cell = ''; }
    else if (c === '\n') { endRow(); start = lineNo; }
    else cell += c;
  }
  // A quote that never closes would swallow the rest of the file: read it again with quotes as ordinary characters.
  if (quoted) return parseCsv(text.replaceAll('"', ''), sep, false);
  endRow();
  return rows;
}

/** '1,234.50', '$12', '(5)', '1 234,5' -> number. Blank or a dash -> null. Not a number -> NaN. */
export function readNumber(v, commaDecimal = false) {
  let s = String(v ?? '').replace(/[\s\u00A0\u202F']/g, '').replace(/−/g, '-');
  if (!s || /^(-+|n\/?a|null)$/i.test(s)) return null;
  const negative = /^\(.*\)$/.test(s);
  if (negative) s = s.slice(1, -1);
  s = s.replace(/^([+-]?)(?:USD|US|CAD|CDN|CA|C)?[$€£]?([+-]?)/i, '$1$2').replace(/(?:USD|CAD|[$€£])$/i, '');
  const comma = s.lastIndexOf(',');
  const dot = s.lastIndexOf('.');
  if (comma >= 0 && dot >= 0) s = comma > dot ? s.replaceAll('.', '').replace(',', '.') : s.replaceAll(',', '');
  else if (comma >= 0) s = !commaDecimal && /^[+-]?\d{1,3}(,\d{3})+$/.test(s) ? s.replaceAll(',', '') : s.replace(',', '.');
  else if (s.split('.').length > 2) s = s.replaceAll('.', '');
  if (!/^[+-]?(\d+\.?\d*|\.\d+)(e[+-]?\d+)?$/i.test(s)) return NaN;
  return negative ? -Math.abs(Number(s)) : Number(s);
}

// Column names in order of preference, after headerWords(). A trailing currency ("Average cost (CAD)") is read separately.
const COLUMNS = {
  symbol: ['symbol', 'ticker', 'ticker symbol', 'security symbol', 'stock symbol', 'equity symbol', 'symbol ticker', 'security', 'financial instrument', 'instrument', 'stock'],
  shares: ['quantity', 'qty', 'shares', 'units', 'position', 'open quantity', 'open qty', 'number of shares', 'number of units', 'total quantity', 'total shares', 'current quantity', 'quantity held', 'shares held', 'no of shares'],
  avg_cost: ['average cost', 'avg cost', 'average price', 'avg price', 'average cost per share', 'avg cost per share', 'average price per share', 'average cost share', 'book cost per share', 'book value per share', 'book price', 'average book price',
    'cost per share', 'cost share', 'cost per unit', 'cost basis per share', 'cost basis share', 'average cost basis', 'unit cost', 'average unit cost', 'cost price', 'cost basis price', 'average purchase price', 'avg purchase price', 'average entry price', 'average open price', 'acb per share', 'purchase price'],
  total: ['book value market', 'book value', 'book cost', 'total book value', 'total cost', 'cost basis', 'cost basis total', 'total cost basis', 'cost basis money', 'adjusted cost base', 'acb', 'cost'],
  currency: ['currency', 'ccy', 'currency primary', 'market price currency', 'price currency', 'trading currency', 'security currency', 'listing currency', 'book value currency market', 'currency code'],
  account: ['account name', 'account nickname', 'account label', 'account alias', 'account description', 'account type', 'account', 'portfolio'],
  name: ['name', 'security name', 'company name', 'company', 'security description', 'symbol description', 'equity description', 'instrument name', 'investment name', 'description', 'investment'],
  exchange: ['exchange', 'mic', 'listing exchange', 'listing exch', 'primary exchange', 'exchange code', 'exch', 'market'],
  type: ['security type', 'asset type', 'asset class', 'asset category', 'instrument type', 'investment type', 'product type', 'sec type', 'type'],
  direction: ['position direction', 'direction'],
  level: ['data discriminator', 'level of detail'],
};
const REPORTED = ['symbol', 'shares', 'avg_cost', 'currency', 'account', 'name', 'exchange'];
const TRADE_LIST = new Set(['transaction date', 'trade date', 'transaction type', 'activity type', 'buy sell', 'date time']);

const headerWords = (h) => h.replace(/([a-z])([A-Z])/g, '$1 $2').toLowerCase().replace(/[^\p{L}\p{N}]+/gu, ' ').trim();
function splitHeader(h) {
  const words = headerWords(h);
  const m = /^(.+) (usd|cad|us|cdn)$/.exec(words);
  return m ? { words, base: m[1], currency: m[2].startsWith('u') ? 'USD' : 'CAD' } : { words, base: words, currency: null };
}

/** A row of cells -> { score, at: { field: [column numbers, best first] }, cells, currencies }, or null when no symbol column. */
function readHeader(cells) {
  const heads = cells.map(splitHeader);
  const at = {};
  for (const [field, names] of Object.entries(COLUMNS)) {
    const found = [];
    for (const name of names) heads.forEach((h, i) => { if ((h.words === name || h.base === name) && !found.includes(i)) found.push(i); });
    if (found.length) at[field] = found;
  }
  if (!at.symbol) return null;
  const score = Object.keys(at).length;
  if (score === 1 && !/symbol|ticker/.test(heads[at.symbol[0]].words)) return null;
  return { score, at, cells, currencies: heads.map((h) => h.currency), trades: heads.some((h) => TRADE_LIST.has(h.words)) };
}
function findHeader(rows) {
  let best = null;
  rows.forEach((r, index) => {
    const h = readHeader(r.cells);
    if (h && (!best || h.score > best.score)) best = { ...h, index };
  });
  return best;
}

// Interactive Brokers statements stack many tables in one file; the first two cells say which table and what kind of line.
// Keeps the Open Positions table, and looks up each symbol's exchange and name in Financial Instrument Information.
function ibkrStatement(rows) {
  const table = (name) => rows.filter((r) => r.cells[0] === name && /^(Header|Data)$/.test(r.cells[1] ?? ''))
    .map((r) => ({ line: r.line, cells: r.cells.slice(2) }));
  const positions = table('Open Positions');
  if (!positions.length) return null;
  const info = new Map();
  let head = null;
  for (const r of table('Financial Instrument Information')) {
    const h = readHeader(r.cells);
    if (h) { head = h; continue; }
    const cell = (f) => (head?.at[f] ? r.cells[head.at[f][0]] ?? '' : '');
    for (const s of cell('symbol').split(',')) info.set(s.trim(), { exchange: cell('exchange'), name: cell('name') });
  }
  return { rows: positions, info, columns: { exchange: head?.at.exchange && head.cells[head.at.exchange[0]], name: head?.at.name && head.cells[head.at.name[0]] } };
}

/** Exchange text -> the ending its symbols need: '' (US), '.TO', '.V', '.NE', '.CN', or null when unknown. */
function endingOf(exchange) {
  const x = String(exchange ?? '').toUpperCase().replace(/[^A-Z]/g, '');
  if (/VENTURE|^(TSXV|XTSX|TSV|CVE|CDNX)$/.test(x)) return '.V';
  if (/^(NEO|NEOE|XNEO|NEOEXCHANGE|AEQLIT|AEQUITAS|CBOECANADA)$/.test(x)) return '.NE';
  if (/^(CSE|CNSX|XCNQ|CNQ)$|CANADIANSECURITIES/.test(x)) return '.CN';
  if (/^(TSX|XTSE|TSE|TOR|TO|CA|CAN|CANADA)$|TORONTO/.test(x)) return '.TO';
  if (/NYSE|NASDAQ|NEWYORK|^(ARCA|ARCX|AMEX|ASE|BATS|BATO|BZX|CBOE|IEX|IEXG|XNAS|XNGS|XNMS|XNCM|XNYS|XASE|NMS|NGS|NGM|NCM|NYQ|PCX|US|USA|UNITEDSTATES|OTC|OTCM|OTCMKTS|PINK|OOTC)$/.test(x)) return '';
  return null;
}

const NOT_STOCK = /\b(opt|options?|fut|futures?|forex|cash|currency|crypto\w*|bonds?|fixed income|war|warrants?|cfds?|t bills?)\b/;
const CASH_WORDS = new Set(['CASH', 'USD', 'CAD', 'USD.CAD', 'CAD.USD']);

/** Which holding one line describes. `ok: false` lines are left out, with the reason in `problem`. */
function readRow({ line: lineNo, cells }, head, { commaDecimal, info }) {
  const all = (field) => (head.at[field] ?? []).map((i) => cells[i] ?? '');
  const first = (field) => all(field).find(Boolean) ?? '';
  const raw = first('symbol');
  const extra = info?.get(raw);
  const row = {
    line: lineNo, symbol: line(raw, 40), shares: null, avg_cost: null, currency: null,
    account: all('account').map(accountLabel).find(Boolean) ?? '', name: line(first('name') || extra?.name, 80), ok: false, problem: null,
  };
  const skip = (problem) => ({ ...row, problem });

  // ---- the symbol, with the ending of the exchange it is listed on
  if (!raw) return skip('No ticker symbol on this line.');
  if (/^(grand |sub ?)?totals?\b/i.test(raw)) return skip('A total, not a position.');
  const type = headerWords(first('type'));
  if (NOT_STOCK.test(type)) return skip(`Only stocks and funds are followed, not "${line(first('type'), 30)}".`);
  const prefixed = /^([A-Za-z ]+):\s*(\S+)$/.exec(raw);
  const usePrefix = prefixed && endingOf(prefixed[1]) !== null;
  let symbol = tidySymbol(usePrefix ? prefixed[2] : raw);
  const exchanges = [...all('exchange'), extra?.exchange, usePrefix ? prefixed[1] : ''].filter(Boolean);
  if (CASH_WORDS.has(symbol) && !exchanges.length) return skip('Cash, not a position.');
  const notes = [];
  if (!CANADIAN.test(symbol)) {
    const ending = exchanges.map(endingOf).find((e) => e !== null);
    if (ending) symbol = tidySymbol(symbol + ending);
    else if (ending === undefined && exchanges.length) notes.push(`Check the symbol: "${line(exchanges[0], 30)}" is not an exchange this list knows.`);
  }
  if (!SYMBOL_RE.test(symbol)) return skip('Not a stock or fund symbol (options, mutual fund codes and cash are left out).');
  const filled = cells.filter(Boolean).length;
  if (filled === 1 && head.cells.length > 1 && raw !== raw.toUpperCase()) return skip('Not a position.');
  row.symbol = symbol;

  // ---- the numbers
  const shares = readNumber(first('shares'), commaDecimal);
  if (Number.isNaN(shares)) return skip('The number of shares could not be read.');
  if (shares === 0) return skip('Zero shares.');
  if (shares < 0 || /^short$/i.test(first('direction'))) return skip('A short position (negative shares), which this list does not follow.');
  row.shares = shares === null ? null : round(shares);

  const cur = first('currency');
  row.currency = currencyOf(cur);
  const foreign = cur && !row.currency;
  // A cost column can name its own currency, e.g. "Book Value (CAD)". It only counts when that is the currency of the row.
  const costFrom = (field) => {
    const usable = (head.at[field] ?? []).filter((i) => cells[i] && !foreign && (!head.currencies[i] || !row.currency || head.currencies[i] === row.currency));
    const v = usable.length ? readNumber(cells[usable[0]], commaDecimal) : null;
    return v !== null && v >= 0 ? { value: v, currency: head.currencies[usable[0]] } : null;
  };
  const each = costFrom('avg_cost');
  const total = each ? null : costFrom('total');
  const cost = each ?? (total && shares ? { ...total, value: total.value / shares } : null);
  if (cost) { row.avg_cost = round(cost.value); row.currency ??= cost.currency; }
  if (foreign) notes.push(`Prices in "${line(cur, 12)}" are not supported, so the average cost was left out.`);

  if (row.currency === 'CAD' && !CANADIAN.test(symbol) && !exchanges.length) notes.push('Check the symbol: is this the Toronto listing? If so, it should end in .TO.');
  return { ...row, ok: true, problem: notes.join(' ') || null };
}

/** The whole reader. Throws an Error with a message for a person when the text cannot be a list of holdings. */
export function readHoldingsCsv(csv) {
  if (typeof csv !== 'string' || !csv.trim()) throw new Error('There is nothing to read. Pick a CSV file or paste its text.');
  if (Buffer.byteLength(csv) > MAX_CSV_BYTES) throw new Error('That is too much text for a list of holdings (the limit is 200 KB).');
  const text = csv.replace(/^\uFEFF/, '').replaceAll('\0', '').replace(/\r\n?/g, '\n');

  // The right separator is the one that makes the header row readable; without a header, the one that makes most columns.
  const tries = [',', ';', '\t', '|'].map((sep) => {
    const all = parseCsv(text, sep);
    const ibkr = sep === ',' ? ibkrStatement(all) : null;
    const rows = ibkr?.rows ?? all;
    return { sep, rows, ibkr, head: findHeader(rows), width: Math.max(...rows.map((r) => r.cells.length)) };
  });
  const best = tries.reduce((a, b) => {
    const d = (b.head?.score ?? 0) - (a.head?.score ?? 0);
    return d > 0 || (d === 0 && b.width > a.width) ? b : a;
  });
  let { head } = best;
  const { rows, ibkr, sep } = best;
  const opts = { commaDecimal: sep === ';', info: ibkr?.info };

  let body;
  let columns;
  if (head) {
    if (head.trades && !ibkr) throw new Error('This looks like a list of trades, not of what you own now. Export your holdings or positions instead.');
    body = rows.slice(head.index + 1);
    const label = (f) => { const i = (head.at[f] ?? (f === 'avg_cost' ? head.at.total : null))?.[0]; return i === undefined ? ibkr?.columns[f] || null : line(head.cells[i], 60); };
    columns = Object.fromEntries(REPORTED.map((f) => [f, label(f)]));
  } else {
    // No header row: a plain list with the symbol first, then perhaps shares and average cost.
    const width = Math.min(3, best.width);
    head = { at: Object.fromEntries(['symbol', 'shares', 'avg_cost'].slice(0, width).map((f, i) => [f, [i]])), cells: Array(width).fill(''), currencies: Array(width).fill(null) };
    body = rows;
    columns = Object.fromEntries(REPORTED.map((f, i) => [f, i < width ? `column ${i + 1}` : null]));
  }
  if (body.length > MAX_ROWS) throw new Error(`That file has more than ${MAX_ROWS} lines. A list of holdings should be much shorter.`);

  const out = [];
  for (const r of body) {
    const again = readHeader(r.cells);
    const same = r.cells.join() === head.cells.join();
    if (same || again?.score >= 3) {
      if (ibkr) head = again; // one table, with a new header for each kind of investment
      else if (!same) {
        out.push({ line: r.line, symbol: '', shares: null, avg_cost: null, currency: null, account: '', name: '', ok: false, problem: 'Another table starts here. Only the first one was read.' });
        break;
      }
      continue;
    }
    if (/^lot$/i.test(r.cells[head.at.level?.[0]] ?? '')) continue; // the purchases behind a position already listed
    out.push(readRow(r, head, opts));
  }
  if (!best.head && !out.some((r) => r.ok)) throw new Error('No ticker symbols found. The file needs a column called "Symbol" or "Ticker".');

  const seen = new Map();
  for (const r of out) {
    if (!r.ok) continue;
    const key = keyOf(r);
    if (seen.has(key)) r.problem = [r.problem, `Added together with line ${seen.get(key)}: same symbol and account.`].filter(Boolean).join(' ');
    else seen.set(key, r.line);
  }
  const importable = out.filter((r) => r.ok).length;
  return { columns, rows: out, importable, skipped: out.length - importable };
}

const keyOf = (h) => `${h.symbol}|${h.account.toLowerCase()}`;
/** Adds up several lots: shares summed, average cost weighted. A number that is missing in one lot is unknown for the sum. */
function addUp(lots) {
  const known = lots.every((l) => l.shares != null);
  const shares = known ? round(lots.reduce((n, l) => n + l.shares, 0)) : null;
  const sameMoney = new Set(lots.map((l) => l.currency)).size === 1;
  const avg_cost = lots.length === 1 ? lots[0].avg_cost
    : known && sameMoney && lots.every((l) => l.avg_cost != null) ? round(lots.reduce((n, l) => n + l.shares * l.avg_cost, 0) / shares) : null;
  return { shares, avg_cost, currency: sameMoney ? lots[0].currency : null };
}
const groupBy = (list, key) => {
  const map = new Map();
  for (const x of list) map.set(key(x), [...(map.get(key(x)) ?? []), x]);
  return [...map.values()];
};

// ---------- the table ----------

tdb.exec(`
  -- What Mel really owns at real brokers. Information for the bot only; the paper pots never read it.
  CREATE TABLE IF NOT EXISTS holdings (
    id         INTEGER PRIMARY KEY,
    symbol     TEXT NOT NULL,
    shares     REAL,
    avg_cost   REAL,                                    -- per share, in currency
    currency   TEXT,                                    -- USD | CAD | null
    account    TEXT NOT NULL DEFAULT '' COLLATE NOCASE, -- a label like TFSA, never a number
    name       TEXT NOT NULL DEFAULT '',
    note       TEXT NOT NULL DEFAULT '',
    updated_at TEXT NOT NULL DEFAULT (datetime('now')),
    UNIQUE (symbol, account)
  );
`);

const FIELDS = ['symbol', 'shares', 'avg_cost', 'currency', 'account', 'name', 'note'];
const amount = (what, min) => (v) => {
  if (v === null || v === '') return null;
  if (!isNum(v) || v < min || v > 1e9) throw new Error(`The ${what} must be a number above zero, or left empty.`);
  return round(v);
};
const CLEAN = {
  symbol(v) {
    const s = tidySymbol(v);
    if (!SYMBOL_RE.test(s)) throw new Error('That is not a stock symbol. Use a ticker like MSFT, or SHOP.TO for Toronto.');
    return s;
  },
  shares: amount('number of shares', 0.000001),
  avg_cost: amount('average cost', 0),
  currency(v) {
    if (v === null || v === '') return null;
    const c = currencyOf(v);
    if (!c) throw new Error('The currency must be USD or CAD.');
    return c;
  },
  account: accountLabel,
  name: (v) => line(v, 80),
  note: (v) => line(v, 200),
};
const clean = (body) => Object.fromEntries(FIELDS.filter((f) => body[f] !== undefined).map((f) => [f, CLEAN[f](body[f])]));

const byId = (id) => plain(tdb.prepare('SELECT * FROM holdings WHERE id = ?').get(id));
const byKey = (h) => plain(tdb.prepare('SELECT * FROM holdings WHERE symbol = ? AND account = ?').get(h.symbol, h.account ?? ''));
function write(id, fields) {
  const keys = Object.keys(fields);
  if (id == null) return Number(tdb.prepare(`INSERT INTO holdings (${keys.join(', ')}) VALUES (${keys.map(() => '?').join(', ')})`).run(...Object.values(fields)).lastInsertRowid);
  if (keys.length) tdb.prepare(`UPDATE holdings SET ${keys.map((k) => `${k} = ?`).join(', ')}, updated_at = datetime('now') WHERE id = ?`).run(...Object.values(fields), id);
  return id;
}

export const listHoldings = () => tdb.prepare('SELECT * FROM holdings ORDER BY symbol, account').all().map(plain);
export const holdingsCount = () => tdb.prepare('SELECT COUNT(DISTINCT symbol) AS n FROM holdings').get().n;
/** The list as the app shows it. */
export function holdingsOut() {
  const holdings = listHoldings();
  return { holdings, updated_at: holdings.map((h) => h.updated_at).sort().pop() ?? null };
}

/** Adds a holding, or changes the one with the same symbol and account (fields left out keep their value). */
export function saveHolding(body) {
  const h = clean({ symbol: '', ...body });
  return byId(write(byKey(h)?.id ?? null, h));
}
/** Returns null when there is no such holding. */
export function changeHolding(id, body) {
  const old = byId(id);
  if (!old) return null;
  const patch = clean(body);
  const twin = byKey({ ...old, ...patch });
  if (twin && twin.id !== old.id) throw new Error(`${twin.symbol}${twin.account ? ` in ${twin.account}` : ''} is already on the list.`);
  return byId(write(old.id, patch));
}
export const deleteHolding = (id) => Number(tdb.prepare('DELETE FROM holdings WHERE id = ?').run(id).changes) > 0;
export const clearHoldings = () => Number(tdb.prepare('DELETE FROM holdings').run().changes);

/** mode: 'preview' saves nothing, 'replace' swaps the whole list, 'merge' adds to it and updates what is already there. */
export function importHoldings({ csv, mode } = {}) {
  if (!['preview', 'replace', 'merge'].includes(mode)) throw new Error('Choose whether to replace the list or add to it.');
  const read = readHoldingsCsv(csv);
  if (mode === 'preview') return read;
  if (!read.importable) throw new Error('There is nothing to import in that file, so your list was not changed.');
  const fresh = groupBy(read.rows.filter((r) => r.ok), keyOf)
    .map((lots) => ({ symbol: lots[0].symbol, account: lots[0].account, name: lots.find((l) => l.name)?.name ?? '', ...addUp(lots) }));
  tx(() => {
    const old = new Map(listHoldings().map((h) => [keyOf(h), h]));
    if (mode === 'replace') clearHoldings();
    for (const h of fresh) {
      const was = old.get(keyOf(h));
      if (mode === 'replace') write(null, { ...h, note: was?.note ?? '' }); // the file cannot know Mel's own notes
      else write(was?.id ?? null, Object.fromEntries(Object.entries(h).filter(([, v]) => !was || (v !== null && v !== ''))));
    }
  });
  return { ...read, holdings: listHoldings() };
}

// ---------- what the bot gets ----------

// The bot has no price source for the smaller Canadian exchanges, so asking would only use up lookups.
const canPrice = (symbol) => !/\.(V|NE|CN)$/.test(symbol);
/** One entry per symbol, whatever number of accounts it is in. */
const bySymbol = (holdings) => groupBy(holdings, (h) => h.symbol).map((lots) => ({
  symbol: lots[0].symbol, name: lots.find((l) => l.name)?.name ?? '', ...addUp(lots),
  accounts: [...new Set(lots.map((l) => l.account).filter(Boolean))], notes: lots.map((l) => l.note).filter(Boolean),
}));
export const holdingSymbols = () => bySymbol(listHoldings()).map((h) => h.symbol).filter(canPrice);

const dollars = (n) => `$${n.toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;
const pct = (n) => `${n >= 0 ? '+' : ''}${n.toFixed(1)}%`;

/** The <mel_holdings> lines for the state message, or [] with an empty list. Names, accounts and notes are untrusted text. */
export function holdingsBlock(quotes = {}, holdings = listHoldings()) {
  const list = bySymbol(holdings);
  if (!list.length) return [];
  const out = list.slice(0, BLOCK_LINES).map((h) => {
    const listed = bookOf(h.symbol) === 'cad' || !canPrice(h.symbol) ? 'CAD' : 'USD';
    const paidIn = h.currency ?? listed;
    const q = quotes[h.symbol];
    const parts = [
      h.shares != null ? `${h.shares} shares` : '',
      h.avg_cost != null ? `paid ${dollars(h.avg_cost)} ${paidIn} each` : '',
      h.accounts.length ? `in ${line(h.accounts.slice(0, 4).join(', '), 60)}` : '',
      q ? `${q.end_of_day ? `closed on ${q.date} at` : q.delayed ? '15 minutes ago' : 'now'} ${dollars(q.price)} ${listed}${q.prev_close ? ` (${pct((q.price / q.prev_close - 1) * 100)} ${q.end_of_day ? 'that day' : 'today'})` : ''}` : 'no price',
      q && h.avg_cost > 0 && paidIn === listed ? `${pct((q.price / h.avg_cost - 1) * 100)} since bought` : '',
      h.notes.length ? `Mel's note: ${line(h.notes.join(' / '), 100)}` : '',
    ].filter(Boolean);
    return `- ${h.symbol}${h.name ? ` (${line(h.name, 40)})` : ''}: ${parts.join(', ')}`;
  });
  if (list.length > BLOCK_LINES) out.push(`and ${list.length - BLOCK_LINES} more: ${line(list.slice(BLOCK_LINES).map((h) => h.symbol).join(', '), 400)}`);
  return ['', '<mel_holdings>', "Mel's real positions at real brokers. Information only: not part of the paper pots.", ...out, '</mel_holdings>'];
}

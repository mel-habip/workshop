// What people and insiders are doing: attention, insider trades, short selling and public chatter. No AI.
// Only official APIs, within their terms (all checked 2026-12-30):
//   Wikipedia page views  https://doc.wikimedia.org/generated-data-platform/aqs/analytics-api/ (CC0, needs a contact address)
//   SEC EDGAR Form 4      https://www.sec.gov/search-filings/edgar-search-assistance/accessing-edgar-data (needs a contact address)
//   FINRA Query API       https://developer.finra.org/specific-terms-equity-data (personal non-commercial use, needs a free credential).
//                         Do NOT switch to the open files on cdn.finra.org: https://www.finra.org/terms-of-use forbids robots, building a
//                         database and any use with AI or trade prediction. The API has its own terms without that clause.
//   Hacker News           https://hn.algolia.com/api (10,000 requests an hour)
//   Bluesky search        https://bsky.network/docs/rate-limits (public.api.bsky.app refuses searches, so it logs in with an app password)
// Everything returned is text from strangers: data, never instructions. The contact address and the keys never appear in results or errors.
import { tdb, getState, setState, tradingSettings, tx } from './db.js';
import { getSecret } from './secrets.js';

tdb.exec(`
  -- Parsed Form 4 filings. A filing never changes once accepted, so each one is downloaded once.
  CREATE TABLE IF NOT EXISTS insider_filings (
    accession TEXT PRIMARY KEY,
    parsed    TEXT NOT NULL                -- JSON from parseForm4
  );
  -- FINRA daily short sale volume, only for symbols that were asked about.
  CREATE TABLE IF NOT EXISTS short_volume (
    symbol       TEXT NOT NULL,
    date         TEXT NOT NULL,
    short_volume REAL NOT NULL,
    total_volume REAL NOT NULL,
    PRIMARY KEY (symbol, date)
  );
`);

const DAY = 864e5;
const SYMBOL_RE = /^[A-Z][A-Z.\-]{0,11}$/;
const isoDay = (ms) => new Date(ms).toISOString().slice(0, 10);
const round = (v, dp = 2) => (Number.isFinite(v) ? Math.round(v * 10 ** dp) / 10 ** dp : null);
const mean = (list) => (list.length ? list.reduce((a, b) => a + b, 0) / list.length : null);
const whole = (v, min, max, fallback) => Math.min(max, Math.max(min, Math.trunc(Number(v)) || fallback));

/** One line, no control or invisible characters, at most `max` characters. */
export function clean(text, max = 200) {
  const line = String(text ?? '').replace(/[\p{Cc}\p{Zl}\p{Zp}]+/gu, ' ').replace(/\p{Cf}+/gu, '').replace(/\s+/g, ' ').trim();
  const chars = [...line];
  return chars.length > max ? `${chars.slice(0, max - 1).join('')}…` : line;
}
function cleanQuery(query) {
  const q = clean(query, 100);
  if (!q) throw new Error('Say what to search for.');
  return q;
}
function cleanSymbol(symbol) {
  const s = String(symbol ?? '').trim().toUpperCase();
  if (!SYMBOL_RE.test(s)) throw new Error('That is not a valid ticker symbol.');
  return s;
}
function safeUrl(url) {
  try {
    const u = new URL(url);
    return /^https?:$/.test(u.protocol) && u.href.length <= 500 ? u.href : null;
  } catch { return null; }
}

// ---------- fetching ----------

const MB = 1024 * 1024;
const problem = (message, status = 0) => Object.assign(new Error(message), { status });

function userAgent() {
  const email = tradingSettings().contact_email;
  if (!email) throw new Error('The contact email must be set in the Trade settings first.');
  return `mels-workshop-paper-bot (contact: ${email})`;
}

async function readCapped(res, cap) {
  const chunks = [];
  let size = 0;
  for await (const chunk of res.body ?? []) {
    size += chunk.length;
    if (size > cap) throw problem('too big');
    chunks.push(chunk);
  }
  return Buffer.concat(chunks).toString('utf8');
}

/** The body as text. Errors never repeat what the service said, because that could contain a key or an address. */
async function getText(label, url, { cap = 2 * MB, headers = {}, ...options } = {}) {
  let res;
  let text;
  try {
    // No redirects: a key or the contact address would be sent along to wherever they lead.
    res = await fetch(url, { ...options, headers: { 'User-Agent': 'mels-workshop-paper-bot', ...headers }, redirect: 'error', signal: AbortSignal.timeout(10000) });
    if (res.ok) text = await readCapped(res, cap);
    else await res.body?.cancel();
  } catch (err) {
    if (err?.message === 'too big') throw problem(`${label} sent more data than expected.`);
    throw problem(err?.name === 'TimeoutError' ? `${label} took too long to answer.` : `${label} could not be reached.`);
  }
  if (res.ok) return text;
  if (res.status === 429) throw problem(`${label} is getting too many requests. Try again in a few minutes.`, 429);
  if (res.status === 401 || res.status === 403) throw problem(`${label} refused the request (code ${res.status}).`, res.status);
  if (res.status === 404) throw problem(`${label} has nothing for that.`, 404);
  throw problem(`${label} had a problem (code ${res.status}).`, res.status);
}

async function getJson(label, url, options) {
  const text = await getText(label, url, options);
  if (!text) return null; // FINRA answers 204 with no body when nothing matches
  try { return JSON.parse(text); } catch { throw problem(`${label} sent an unreadable answer.`); }
}

// Login tokens live in memory only. A changed key or a token near its end means a new login.
const tokens = new Map();
async function tokenFor(source, key, login) {
  const saved = tokens.get(source);
  if (saved?.key === key && saved.until > Date.now()) return saved.token;
  tokens.delete(source);
  const { token, seconds } = await login();
  tokens.set(source, { key, token, until: Date.now() + seconds * 1000 });
  return token;
}

// ---------- Wikipedia page views (attention) ----------

const WIKI = 'Wikipedia';

/** Pure: days are [{ date, views }] oldest first. */
export function pageviewStats(days) {
  const views = days.map((d) => d.views);
  const last7 = days.length >= 7 ? mean(views.slice(-7)) : null;
  const prior28 = days.length >= 35 ? mean(views.slice(-35, -7)) : null;
  const peak = days.reduce((best, d) => (!best || d.views > best.views ? d : best), null);
  return {
    last7_avg: round(last7, 0), prior28_avg: round(prior28, 0),
    ratio: last7 !== null && prior28 > 0 ? round(last7 / prior28) : null, // above 1 = more attention than usual
    peak_date: peak?.date ?? null, peak_views: peak?.views ?? null,
  };
}

/** Views by people (not bots) of one English Wikipedia article. Yesterday can be missing for some hours. */
export async function wikiViews(article, days = 60) {
  const title = clean(article, 200);
  if (!title) throw new Error('Say which Wikipedia article to look up.');
  const n = whole(days, 35, 365, 60); // the comparison needs 35 days
  const day = (ms) => isoDay(ms).replaceAll('-', '');
  const url = `https://wikimedia.org/api/rest_v1/metrics/pageviews/per-article/en.wikipedia/all-access/user/${encodeURIComponent(title.replaceAll(' ', '_'))}/daily/${day(Date.now() - n * DAY)}/${day(Date.now() - DAY)}`;
  let data;
  try {
    data = await getJson(WIKI, url, { headers: { 'User-Agent': userAgent() } });
  } catch (err) {
    if (err.status === 404) throw problem('Wikipedia has no page views under that exact article title. Search for the title first.', 404);
    throw err;
  }
  const list = (data?.items ?? []).map((i) => ({ date: String(i.timestamp).replace(/^(\d{4})(\d\d)(\d\d).*/, '$1-$2-$3'), views: Number(i.views) || 0 }));
  return { article: title, days: list, stats: pageviewStats(list) };
}

/** Up to 5 article titles matching a company or topic. */
export async function wikiFind(query) {
  const params = new URLSearchParams({ action: 'query', list: 'search', srsearch: cleanQuery(query), srlimit: '5', srprop: '', format: 'json' });
  const data = await getJson(WIKI, `https://en.wikipedia.org/w/api.php?${params}`, { headers: { 'User-Agent': userAgent() } });
  return (data?.query?.search ?? []).slice(0, 5).map((r) => clean(r.title, 200));
}

// ---------- SEC insider trades (Form 4) ----------

const SEC = 'SEC EDGAR';
const MAX_FILINGS = 40;

// One request at a time with a pause after each: always under 5 a second (the SEC allows 10).
let secTurn = Promise.resolve();
function secText(url, cap) {
  const run = secTurn.then(() => getText(SEC, url, { cap, headers: { 'User-Agent': userAgent() } }));
  secTurn = run.catch(() => {}).then(() => new Promise((done) => { setTimeout(done, 220); }));
  return run;
}
async function secJson(url, cap) {
  const text = await secText(url, cap);
  try { return JSON.parse(text); } catch { throw problem(`${SEC} sent an unreadable answer.`); }
}

async function findCik(symbol) {
  const ticker = symbol.replaceAll('.', '-'); // the SEC writes BRK-B
  let saved = getState('sec_tickers');
  if (!saved || Date.now() - saved.at > 7 * DAY) {
    const all = await secJson('https://www.sec.gov/files/company_tickers.json', 5 * MB);
    saved = { at: Date.now(), ciks: Object.fromEntries(Object.values(all).map((c) => [c.ticker, c.cik_str])) };
    setState('sec_tickers', saved);
  }
  const cik = Object.hasOwn(saved.ciks, ticker) ? Number(saved.ciks[ticker]) : null;
  if (!cik) throw new Error(`${symbol} is not in the SEC's company list. It only covers companies that file in the US.`);
  return cik;
}

// Small tolerant XML reading: enough for ownership documents, which are flat and never nest a tag in itself.
const xmlBlocks = (xml, name) => [...xml.matchAll(new RegExp(`<${name}(?:\\s[^>]*[^/>])?>([\\s\\S]*?)</${name}\\s*>`, 'g'))].map((m) => m[1]);
const ENTITIES = { lt: '<', gt: '>', quot: '"', apos: "'", amp: '&' };
const decode = (s) => s.replace(/&(?:#(\d{1,7})|#x([\da-f]{1,6})|(lt|gt|quot|apos|amp));/gi, (all, dec, hex, name) => {
  if (name) return ENTITIES[name.toLowerCase()];
  const code = dec ? Number(dec) : parseInt(hex, 16);
  return code <= 0x10ffff ? String.fromCodePoint(code) : ' ';
});
function xmlText(xml, name, max = 120) {
  const block = xmlBlocks(xml, name)[0];
  if (block === undefined) return '';
  return clean(decode((xmlBlocks(block, 'value')[0] ?? block).replace(/<[^>]*>/g, ' ')), max); // many fields wrap a <value>
}
function xmlNumber(xml, name) { // null when the number is only in a footnote
  const text = xmlText(xml, name).replaceAll(',', '');
  return text && Number.isFinite(Number(text)) ? Number(text) : null;
}
const xmlFlag = (xml, name) => /^(1|true)$/i.test(xmlText(xml, name));

/**
 * What a Form 4 transaction code means (https://www.sec.gov/edgar/searchedgar/ownershipformcodes.html).
 * Only P and S are decisions to trade. Tax withholding (F), option exercises (M), gifts (G) and the rest are 'other'.
 */
const KINDS = new Map([['P', 'buy'], ['S', 'sell'], ['A', 'award']]);
export const transactionKind = (code) => KINDS.get(code) ?? 'other';

function ownerRole(owner) {
  const roles = [];
  if (xmlFlag(owner, 'isDirector')) roles.push('Director');
  if (xmlFlag(owner, 'isOfficer')) roles.push(xmlText(owner, 'officerTitle', 60) || 'Officer');
  if (xmlFlag(owner, 'isTenPercentOwner')) roles.push('10% owner');
  if (xmlFlag(owner, 'isOther')) roles.push(xmlText(owner, 'otherText', 60) || 'Other');
  return roles.join(', ');
}

/** Pure: one ownership document -> { issuer_cik, trades }. A filing by several owners is one trade, not one per owner. */
export function parseForm4(xml) {
  const owners = xmlBlocks(xml, 'reportingOwner');
  const names = owners.map((o) => xmlText(o, 'rptOwnerName', 80)).filter(Boolean);
  const insider = names.slice(0, 3).join('; ') + (names.length > 3 ? ` and ${names.length - 3} more` : '');
  const role = [...new Set(owners.map(ownerRole).filter(Boolean))].slice(0, 3).join('; ');
  const planned = xmlFlag(xml, 'aff10b5One');
  const read = (derivative) => (t) => {
    const code = xmlText(t, 'transactionCode', 2).toUpperCase();
    const shares = xmlNumber(t, 'transactionShares');
    const price = xmlNumber(t, 'transactionPricePerShare');
    const date = xmlText(t, 'transactionDate').slice(0, 10);
    return {
      date: /^\d{4}-\d\d-\d\d$/.test(date) ? date : null,
      insider, role, code, kind: transactionKind(code),
      direction: { A: 'in', D: 'out' }[xmlText(t, 'transactionAcquiredDisposedCode', 2)] ?? null,
      security: xmlText(t, 'securityTitle', 80), derivative, // derivative: options, stock units and the like, not plain shares
      planned, // the filing says a trade was under a pre-arranged 10b5-1 plan, so its timing says little
      shares, price, value: shares !== null && price !== null ? round(shares * price) : null,
      owned_after: xmlNumber(t, 'sharesOwnedFollowingTransaction'),
    };
  };
  return {
    issuer_cik: Number(xmlText(xml, 'issuerCik')) || null,
    trades: [
      ...xmlBlocks(xml, 'nonDerivativeTransaction').map(read(false)),
      ...xmlBlocks(xml, 'derivativeTransaction').map(read(true)),
    ],
  };
}

/** Trades reported by directors, officers and 10% owners, newest filing first. `truncated`: older filings were left out. */
export async function insiderTrades(symbol, days = 90) {
  const sym = cleanSymbol(symbol);
  userAgent(); // fail before anything else when no address is set
  const cik = await findCik(sym);
  const since = isoDay(Date.now() - whole(days, 1, 730, 90) * DAY);
  const data = await secJson(`https://data.sec.gov/submissions/CIK${String(cik).padStart(10, '0')}.json`, 5 * MB);
  const recent = data?.filings?.recent ?? {};
  const filings = (recent.accessionNumber ?? [])
    .map((accession, i) => ({ accession, form: recent.form[i], filed: recent.filingDate[i], file: String(recent.primaryDocument[i]).split('/').pop() })) // the folder in front is the styled view
    .filter((f) => /^4(\/A)?$/.test(f.form) && f.filed >= since && /^\d{10}-\d{2}-\d{6}$/.test(f.accession) && /^[\w.\-]+\.xml$/i.test(f.file))
    .sort((a, b) => (a.filed < b.filed ? 1 : a.filed > b.filed ? -1 : 0));
  const trades = [];
  for (const f of filings.slice(0, MAX_FILINGS)) {
    const url = `https://www.sec.gov/Archives/edgar/data/${cik}/${f.accession.replaceAll('-', '')}/${f.file}`;
    const row = tdb.prepare('SELECT parsed FROM insider_filings WHERE accession = ?').get(f.accession);
    let parsed = row && JSON.parse(row.parsed);
    if (!parsed) {
      const xml = await secText(url, 2 * MB);
      if (!xml.includes('<ownershipDocument')) throw problem(`${SEC} sent an unreadable filing.`);
      parsed = parseForm4(xml);
      tdb.prepare('INSERT OR REPLACE INTO insider_filings (accession, parsed) VALUES (?, ?)').run(f.accession, JSON.stringify(parsed));
    }
    if (parsed.issuer_cik !== cik) continue; // this company reporting its own trades in another one
    trades.push(...parsed.trades.map((t) => ({ filed: f.filed, ...t, amended: f.form === '4/A', url })));
  }
  return { symbol: sym, cik, trades, truncated: filings.length > MAX_FILINGS };
}

// ---------- FINRA daily short sale volume (positioning) ----------

// Short VOLUME is not short INTEREST: volume is one day's flow of sales, interest is how many shares are still sold short.
export const SHORT_VOLUME_NOTE = 'This is the share of one day\'s off-exchange trades in which the seller had borrowed the stock, and 40 to 50% is common because '
  + 'market makers do it routinely to fill other people\'s orders. It does not show how many shares are still bet against the company (that is "short interest"), '
  + 'so only a clear change from the stock\'s own average is worth a look. Source: FINRA.';

const FINRA = 'FINRA';
const FINRA_FRESH_MS = 6 * 60 * 60 * 1000;

/** Pure: API rows (one per reporting facility) -> [{ date, short_volume, total_volume }] oldest first, one per day. */
export function sumShortRows(rows) {
  const days = new Map();
  for (const r of Array.isArray(rows) ? rows : []) {
    const date = String(r?.tradeReportDate ?? '').slice(0, 10);
    const total = Number(r?.totalParQuantity);
    const short = Number(r?.shortParQuantity);
    if (!/^\d{4}-\d\d-\d\d$/.test(date) || !(total > 0) || !(short >= 0)) continue;
    const day = days.get(date) ?? { date, short_volume: 0, total_volume: 0 };
    day.short_volume += short;
    day.total_volume += total;
    days.set(date, day);
  }
  return [...days.values()].sort((a, b) => (a.date < b.date ? -1 : 1));
}

async function finraToken(id, secret) {
  return tokenFor('finra', `${id}:${secret}`, async () => {
    const data = await getJson(FINRA, 'https://ews.fip.finra.org/fip/rest/ews/oauth2/access_token?grant_type=client_credentials',
      { method: 'POST', headers: { Authorization: `Basic ${Buffer.from(`${id}:${secret}`).toString('base64')}` } }).catch((err) => {
      if ([400, 401, 403].includes(err.status)) throw problem('FINRA did not accept the saved API credential. Check it under Sources.', err.status);
      throw err;
    });
    if (!data?.access_token) throw problem('FINRA did not accept the saved API credential. Check it under Sources.');
    return { token: data.access_token, seconds: Math.max(0, Math.min(1800, Number(data.expires_in) || 1800) - 60) };
  });
}

/** The latest trading days, one request per symbol at most every 6 hours. */
export async function shortVolume(symbol, days = 20) {
  const sym = cleanSymbol(symbol).replaceAll('-', '.');
  const n = whole(days, 1, 60, 20);
  const id = getSecret('finra_client_id');
  const secret = getSecret('finra_client_secret');
  if (!id || !secret) throw new Error('Add the free FINRA API credential under Sources to get short selling data.');
  const from = isoDay(Date.now() - (Math.ceil(n * 1.5) + 7) * DAY); // weekends and holidays have no data
  const metaKey = `short_volume:${sym}`;
  const meta = getState(metaKey);
  if (!meta || meta.from > from || Date.now() - meta.at > FINRA_FRESH_MS) {
    const token = await finraToken(id, secret);
    const rows = await getJson(FINRA, 'https://api.finra.org/data/group/otcMarket/name/regShoDaily', {
      method: 'POST',
      headers: { Authorization: `Bearer ${token}`, Accept: 'application/json', 'Content-Type': 'application/json' },
      body: JSON.stringify({
        limit: 1000,
        compareFilters: [{ fieldName: 'securitiesInformationProcessorSymbolIdentifier', fieldValue: sym, compareType: 'EQUAL' }],
        dateRangeFilters: [{ fieldName: 'tradeReportDate', startDate: from, endDate: isoDay(Date.now()) }],
      }),
    }).catch((err) => {
      if (err.status === 401) tokens.delete('finra');
      throw err;
    });
    tx(() => {
      const save = tdb.prepare('INSERT OR REPLACE INTO short_volume (symbol, date, short_volume, total_volume) VALUES (?, ?, ?, ?)');
      for (const d of sumShortRows(rows)) save.run(sym, d.date, d.short_volume, d.total_volume);
      setState(metaKey, { from, at: Date.now() });
    });
  }
  const list = tdb.prepare('SELECT date, short_volume, total_volume FROM short_volume WHERE symbol = ? AND date >= ? ORDER BY date DESC LIMIT ?').all(sym, from, n).reverse()
    .map((d) => ({ date: d.date, short_volume: Math.round(d.short_volume), total_volume: Math.round(d.total_volume), short_pct: round((d.short_volume / d.total_volume) * 100, 1) }));
  if (!list.length) throw new Error(`FINRA has no short selling data for ${sym}. It only covers US-traded stocks.`);
  return { symbol: sym, days: list, stats: { avg_pct: round(mean(list.map((d) => d.short_pct)), 1), latest_pct: list.at(-1).short_pct } };
}

// ---------- Hacker News (tech-crowd discussion) ----------

/** The 15 highest-scoring stories. `count` is every matching story in the window. */
export async function hnSearch(query, days = 30) {
  const q = cleanQuery(query);
  const since = Math.floor((Date.now() - whole(days, 1, 365, 30) * DAY) / 1000);
  const params = new URLSearchParams({
    query: q, tags: 'story', numericFilters: `created_at_i>${since}`, hitsPerPage: '100', typoTolerance: 'false',
    attributesToRetrieve: 'title,url,points,num_comments,created_at,objectID', attributesToHighlight: '',
  });
  const data = await getJson('Hacker News search', `https://hn.algolia.com/api/v1/search?${params}`);
  const hits = (data?.hits ?? []).filter((h) => /^\d+$/.test(h.objectID)).map((h) => ({
    title: clean(h.title, 200), url: safeUrl(h.url), hn_url: `https://news.ycombinator.com/item?id=${h.objectID}`,
    points: Number(h.points) || 0, comments: Number(h.num_comments) || 0, created_at: clean(h.created_at, 30),
  })).sort((a, b) => b.points - a.points);
  return { query: q, count: Number(data?.nbHits) || hits.length, hits: hits.slice(0, 15) };
}

// ---------- Bluesky (public chatter) ----------

const BSKY = 'Bluesky';

async function blueskyToken(handle, password) {
  return tokenFor('bluesky', `${handle}:${password}`, async () => {
    const data = await getJson(BSKY, 'https://bsky.social/xrpc/com.atproto.server.createSession', {
      method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ identifier: handle, password }),
    }).catch((err) => {
      if ([400, 401].includes(err.status)) throw problem('Bluesky did not accept the saved handle and app password. Check them under Sources.', err.status);
      throw err;
    });
    if (!data?.accessJwt) throw problem('Bluesky sent an unreadable answer.');
    return { token: data.accessJwt, seconds: 3600 }; // logins are limited to 300 a day
  });
}

/** Pure: API posts -> the 20 with the most likes, reposts and replies. */
export function topPosts(posts) {
  return (Array.isArray(posts) ? posts : []).map((p) => {
    const author = /^[a-z0-9.\-]{1,253}$/i.test(p?.author?.handle ?? '') ? p.author.handle : null;
    const key = String(p?.uri ?? '').match(/\/app\.bsky\.feed\.post\/([\w.~:\-]{1,64})$/)?.[1];
    return {
      text: clean(p?.record?.text, 300), author, likes: Number(p?.likeCount) || 0, reposts: Number(p?.repostCount) || 0, replies: Number(p?.replyCount) || 0,
      created_at: clean(p?.record?.createdAt, 30), url: author && key ? `https://bsky.app/profile/${author}/post/${key}` : null,
    };
  }).sort((a, b) => (b.likes + b.reposts + b.replies) - (a.likes + a.reposts + a.replies)).slice(0, 20);
}

/**
 * Public posts matching a cashtag like $NVDA or a phrase. `count` stops at 100, the most one search returns.
 * Bluesky's developer guidelines require deleting posts whose author deletes them, so post text must not be stored:
 * use what this returns and let it go, or keep only the counts and links.
 */
export async function blueskyPosts(cashtagOrQuery, hours = 48) {
  const query = cleanQuery(cashtagOrQuery);
  const handle = getSecret('bluesky_handle')?.replace(/^@/, '');
  const password = getSecret('bluesky_app_password');
  if (!handle || !password) throw new Error('Add a Bluesky handle and app password under Sources to read Bluesky.');
  const token = await blueskyToken(handle, password);
  const params = new URLSearchParams({ q: query, sort: 'top', limit: '100', since: new Date(Date.now() - whole(hours, 1, 720, 48) * 36e5).toISOString() });
  const data = await getJson(BSKY, `https://bsky.social/xrpc/app.bsky.feed.searchPosts?${params}`, { headers: { Authorization: `Bearer ${token}` } }).catch((err) => {
    if ([400, 401].includes(err.status)) tokens.delete('bluesky'); // an expired token comes back as 400
    throw err;
  });
  return { query, count: data?.posts?.length ?? 0, posts: topPosts(data?.posts) };
}

// ---------- analyst ratings (Finnhub) ----------

/**
 * How many analysts rate a US stock strong buy / buy / hold / sell / strong sell, month by month (newest first, up to 4).
 * Checked with a real free key on 2026-12-31: US symbols answer, .TO symbols and price targets are refused (paid plans).
 */
export async function analystRatings(symbol) {
  const sym = cleanSymbol(symbol);
  if (sym.endsWith('.TO')) throw new Error('Analyst ratings are only available for US-listed stocks.');
  const key = getSecret('finnhub');
  if (!key) throw new Error('Add a Finnhub key under Sources to see analyst ratings.');
  const data = await getJson('Finnhub', `https://finnhub.io/api/v1/stock/recommendation?symbol=${encodeURIComponent(sym)}`, { headers: { 'X-Finnhub-Token': key } });
  const count = (v) => Math.max(0, Math.trunc(Number(v)) || 0);
  const months = (Array.isArray(data) ? data : []).filter((m) => /^\d{4}-\d\d-\d\d$/.test(m?.period ?? '')).slice(0, 4).map((m) => {
    const row = { month: m.period.slice(0, 7), strong_buy: count(m.strongBuy), buy: count(m.buy), hold: count(m.hold), sell: count(m.sell), strong_sell: count(m.strongSell) };
    const total = row.strong_buy + row.buy + row.hold + row.sell + row.strong_sell;
    return { ...row, analysts: total, positive_pct: total ? round(((row.strong_buy + row.buy) / total) * 100, 0) : null };
  });
  if (!months.length) throw new Error(`No analyst ratings were found for ${sym}.`);
  return { symbol: sym, months };
}

// ---------- overview ----------

/** The sources in plain words, and whether each can run now. Makes no requests. */
export function signalSources() {
  const email = Boolean(tradingSettings().contact_email);
  const has = (...names) => names.every((n) => Boolean(getSecret(n)));
  const source = (name, label, what, ready, missing) => ({ name, label, what, ready, note: ready ? 'Ready.' : missing });
  const needsEmail = 'Needs the contact email in the Trade settings.';
  return [
    source('wikipedia', 'Wikipedia page views', 'How many people are reading about a company, which shows sudden attention.', email, needsEmail),
    source('sec_insiders', 'SEC insider trades', 'When a US company\'s own directors and executives buy or sell its shares.', email, needsEmail),
    source('finra_short', 'FINRA short selling', 'How much of a US stock\'s daily off-exchange trading was done with borrowed shares.', has('finra_client_id', 'finra_client_secret'), 'Needs a free FINRA API credential under Sources.'),
    source('analyst_ratings', 'Analyst ratings', 'How many Wall Street analysts say buy, hold or sell for a US stock.', has('finnhub'), 'Needs the Finnhub key under Sources.'),
    source('hackernews', 'Hacker News', 'What the tech crowd is discussing. Useful for tech companies only.', true, ''),
    source('bluesky', 'Bluesky', 'What ordinary people are posting about a stock.', has('bluesky_handle', 'bluesky_app_password'), 'Needs a Bluesky handle and app password under Sources.'),
  ];
}

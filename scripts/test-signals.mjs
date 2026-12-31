// Checks for the "what people and insiders are doing" sources (server/trading/signals.js).
// Run: node scripts/test-signals.mjs                          no network, throwaway data folder
//      node scripts/test-signals.mjs --live --email=ADDRESS   a small real lookup per source; ADDRESS goes to Wikimedia and the SEC
// The live run skips FINRA and Bluesky unless their keys are in the environment (FINRA_CLIENT_ID, FINRA_CLIENT_SECRET,
// BLUESKY_HANDLE, BLUESKY_APP_PASSWORD).
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const live = process.argv.includes('--live');
const email = process.argv.find((a) => a.startsWith('--email='))?.slice(8);
const dir = mkdtempSync(path.join(os.tmpdir(), 'signals-test-'));
process.env.DATA_DIR = dir;

const { db } = await import('../server/db.js');
const { tdb, rawdb, saveTradingSettings } = await import('../server/trading/db.js');
const { KNOWN_SECRETS, setSecret, deleteSecret } = await import('../server/trading/secrets.js');
const s = await import('../server/trading/signals.js');

let failed = 0;
let passed = 0;
async function t(name, fn) {
  try {
    const note = await fn();
    passed++;
    console.log(`ok    ${name}${note ? `\n      ${note}` : ''}`);
  } catch (err) {
    failed++;
    console.log(`FAIL  ${name}\n      ${live ? err.message : err.stack}`);
  }
}

async function liveRun() {
  if (email) saveTradingSettings({ contact_email: email });
  for (const { name } of KNOWN_SECRETS) if (process.env[name.toUpperCase()]) setSecret(name, process.env[name.toUpperCase()]);
  const lookups = {
    wikipedia: async () => {
      const titles = await s.wikiFind('Nvidia company');
      const r = await s.wikiViews('Nvidia');
      return `titles: ${titles.join(' | ')}\n      ${r.days.length} days, latest ${JSON.stringify(r.days.at(-1))}, stats ${JSON.stringify(r.stats)}`;
    },
    sec_insiders: async () => {
      const r = await s.insiderTrades('NVDA', 14);
      return `CIK ${r.cik}, ${r.trades.length} trades, first: ${JSON.stringify(r.trades[0])}`;
    },
    finra_short: async () => {
      const r = await s.shortVolume('NVDA');
      return `${r.days.length} days, latest ${JSON.stringify(r.days.at(-1))}, stats ${JSON.stringify(r.stats)}`;
    },
    hackernews: async () => {
      const r = await s.hnSearch('nvidia');
      return `${r.count} stories, top: ${JSON.stringify(r.hits[0])}`;
    },
    bluesky: async () => {
      const r = await s.blueskyPosts('$NVDA');
      return `${r.count} posts, top one has ${r.posts[0]?.likes} likes and ${r.posts[0]?.text.length} characters`;
    },
  };
  for (const source of s.signalSources()) {
    if (source.ready) await t(source.label, lookups[source.name]);
    else console.log(`skip  ${source.label}: ${source.note}`);
  }
}

// ---------- fixtures ----------

// Real filings, trimmed. Apple 0001140361-26-048649: units vest (M), shares withheld for tax (F), a planned sale (S).
const amounts = (shares, price, way, after) => `<transactionAmounts><transactionShares><value>${shares}</value></transactionShares>
  <transactionPricePerShare>${price ? `<value>${price}</value>` : '<footnoteId id="F1"/>'}</transactionPricePerShare>
  <transactionAcquiredDisposedCode><value>${way}</value></transactionAcquiredDisposedCode></transactionAmounts>
  <postTransactionAmounts><sharesOwnedFollowingTransaction><value>${after}</value></sharesOwnedFollowingTransaction></postTransactionAmounts>`;
const row = (tag, title, date, code, ...rest) => `<${tag}><securityTitle><value>${title}</value><footnoteId id="F2"/></securityTitle>
  <transactionDate><value>${date}</value></transactionDate><transactionCoding><transactionFormType>4</transactionFormType>
  <transactionCode>${code}</transactionCode><equitySwapInvolved>false</equitySwapInvolved></transactionCoding>${amounts(...rest)}</${tag}>`;
const DERIVATIVE = `<?xml version="1.0"?>
<ownershipDocument><documentType>4</documentType><issuer><issuerCik>0000320193</issuerCik><issuerTradingSymbol>AAPL</issuerTradingSymbol></issuer>
<reportingOwner><reportingOwnerId><rptOwnerCik>0002100523</rptOwnerCik><rptOwnerName>Borders Ben</rptOwnerName></reportingOwnerId>
<reportingOwnerRelationship><isDirector>false</isDirector><isOfficer>true</isOfficer><isTenPercentOwner>false</isTenPercentOwner><isOther>false</isOther>
<officerTitle>Principal Accounting Officer</officerTitle></reportingOwnerRelationship></reportingOwner><aff10b5One>true</aff10b5One>
<nonDerivativeTable>${row('nonDerivativeTransaction', 'Common Stock', '2026-12-15', 'M', 239, null, 'A', 38527)}
${row('nonDerivativeTransaction', 'Common Stock', '2026-12-15', 'F', 125, 327.68, 'D', 38402)}
${row('nonDerivativeTransaction', 'Common Stock', '2026-12-16', 'S', 114, 326.64, 'D', 38288)}</nonDerivativeTable>
<derivativeTable>${row('derivativeTransaction', 'Restricted Stock Unit', '2026-12-15', 'M', 239, null, 'D', 1437)}</derivativeTable></ownershipDocument>`;

// Occidental 0000950170-25-018266: one purchase reported by two owners, plus holdings that are not trades.
const owner = (name) => `<reportingOwner><reportingOwnerId><rptOwnerName>${name}</rptOwnerName></reportingOwnerId><reportingOwnerRelationship>
  <isDirector>false</isDirector><isOfficer>false</isOfficer><isTenPercentOwner>true</isTenPercentOwner><isOther>false</isOther></reportingOwnerRelationship></reportingOwner>`;
const MULTI_OWNER = `<ownershipDocument><issuer><issuerCik>0000797468</issuerCik></issuer>${owner('BERKSHIRE HATHAWAY INC')}${owner('BUFFETT WARREN E')}
<aff10b5One>false</aff10b5One><nonDerivativeTable>${row('nonDerivativeTransaction', 'Common Stock', '2025-02-07', 'P', 763017, 46.8195, 'A', 264941431)}
<nonDerivativeHolding><securityTitle><value>Series A Preferred Stock</value></securityTitle></nonDerivativeHolding></nonDerivativeTable>
<derivativeTable><derivativeHolding><securityTitle><value>Warrants</value></securityTitle></derivativeHolding></derivativeTable></ownershipDocument>`;

// Made up, in the field layout of FINRA's regShoDaily dataset: one row per reporting facility.
const shortRow = (date, short, total, facility) => ({ tradeReportDate: date, securitiesInformationProcessorSymbolIdentifier: 'TEST', shortParQuantity: short, shortExemptParQuantity: 5, totalParQuantity: total, marketCode: 'Q', reportingFacilityCode: facility });

const answer = (body, status = 200) => new Response(body === null ? null : typeof body === 'string' ? body : JSON.stringify(body), { status });

async function unitRun() {
  let calls = [];
  const fake = (handler) => { calls = []; globalThis.fetch = async (url, options) => { calls.push({ url: String(url), options }); return handler(String(url), options); }; };
  fake(() => { throw new Error('a test tried to use the network'); });

  await t('transaction codes', () => {
    assert.deepEqual(['P', 'S', 'A', 'F', 'M', 'G', '', undefined, 'constructor'].map(s.transactionKind),
      ['buy', 'sell', 'award', 'other', 'other', 'other', 'other', 'other', 'other']);
  });

  await t('Form 4: plain and derivative trades', () => {
    const r = s.parseForm4(DERIVATIVE);
    assert.equal(r.issuer_cik, 320193);
    assert.deepEqual(r.trades.map((x) => [x.code, x.kind, x.direction, x.derivative, x.shares, x.price, x.value, x.owned_after]), [
      ['M', 'other', 'in', false, 239, null, null, 38527], ['F', 'other', 'out', false, 125, 327.68, 40960, 38402],
      ['S', 'sell', 'out', false, 114, 326.64, 37236.96, 38288], ['M', 'other', 'out', true, 239, null, null, 1437]]);
    assert.equal(r.trades[2].insider, 'Borders Ben');
    assert.equal(r.trades[2].role, 'Principal Accounting Officer');
    assert.equal(r.trades[2].date, '2026-12-16');
    assert.equal(r.trades[2].planned, true);
    assert.equal(r.trades[3].security, 'Restricted Stock Unit');
  });

  await t('Form 4: several owners are one trade, holdings are ignored', () => {
    const r = s.parseForm4(MULTI_OWNER);
    assert.equal(r.trades.length, 1);
    assert.equal(r.trades[0].insider, 'BERKSHIRE HATHAWAY INC; BUFFETT WARREN E');
    assert.equal(r.trades[0].role, '10% owner');
    assert.equal(r.trades[0].kind, 'buy');
    assert.equal(r.trades[0].value, 35724074.43);
  });

  await t('Form 4: entities and broken documents', () => {
    const r = s.parseForm4(DERIVATIVE.replace('Principal Accounting Officer', 'EVP &amp;\n CFO &#8211; x &amp;lt; &#99999999;'));
    assert.equal(r.trades[0].role, 'EVP & CFO – x &lt; &#99999999;');
    assert.deepEqual(s.parseForm4('<ownershipDocument><nonDerivativeTransaction>'), { issuer_cik: null, trades: [] });
  });

  await t('page view numbers', () => {
    const days = Array.from({ length: 35 }, (_, i) => ({ date: `d${i}`, views: i < 28 ? 100 : 250 }));
    days[30].views = 600;
    assert.deepEqual(s.pageviewStats(days), { last7_avg: 300, prior28_avg: 100, ratio: 3, peak_date: 'd30', peak_views: 600 });
    assert.deepEqual(s.pageviewStats([]), { last7_avg: null, prior28_avg: null, ratio: null, peak_date: null, peak_views: null });
  });

  await t('FINRA rows are added up per day', () => {
    const rows = [shortRow('2026-12-29', 30, 100, 'NCTRF'), shortRow('2026-12-28', 10, 40, 'NQTRF'), shortRow('2026-12-29', 20.5, 100, 'NYTRF'), shortRow('bad', 1, 1, 'X'), shortRow('2026-12-24', 0, 0, 'X')];
    assert.deepEqual(s.sumShortRows(rows), [{ date: '2026-12-28', short_volume: 10, total_volume: 40 }, { date: '2026-12-29', short_volume: 50.5, total_volume: 200 }]);
    assert.deepEqual(s.sumShortRows(null), []);
  });

  await t('text from the internet is flattened and capped', () => {
    assert.equal(s.clean('a\n\n<b>\u202e\u200b x\u0000y'), 'a <b> x y');
    assert.equal([...s.clean('😀'.repeat(400), 300)].length, 300);
  });

  await t('Bluesky posts are ranked and links are checked', () => {
    const post = (likeCount, handle, uri) => ({ uri, author: { handle }, record: { text: 'x'.repeat(500), createdAt: '2026-12-29T20:19:51.154Z' }, likeCount });
    const r = s.topPosts([post(1, 'a.bsky.social', 'at://did:plc:x/app.bsky.feed.post/3abc'), post(9, 'bad/handle', 'nonsense')]);
    assert.deepEqual(r.map((p) => [p.likes, p.author, p.url, p.text.length]), [[9, null, null, 300], [1, 'a.bsky.social', 'https://bsky.app/profile/a.bsky.social/post/3abc', 300]]);
  });

  await t('missing settings are explained before anything is sent', async () => {
    fake(() => answer({}));
    await assert.rejects(s.wikiViews('Nvidia'), /contact email must be set/);
    await assert.rejects(s.wikiFind('Nvidia'), /contact email must be set/);
    await assert.rejects(s.insiderTrades('NVDA'), /contact email must be set/);
    await assert.rejects(s.shortVolume('NVDA'), /FINRA API credential/);
    await assert.rejects(s.blueskyPosts('$NVDA'), /app password/);
    assert.equal(calls.length, 0);
    assert.deepEqual(s.signalSources().map((x) => x.ready), [false, false, false, false, true, false]);
  });

  saveTradingSettings({ contact_email: 'test@example.com' });

  await t('insider trades: skips other issuers, downloads each filing once', async () => {
    const today = new Date().toISOString().slice(0, 10);
    fake((url) => {
      if (url.includes('company_tickers')) return answer({ 0: { cik_str: 320193, ticker: 'AAPL', title: 'Apple Inc.' } });
      if (url.includes('submissions')) return answer({ filings: { recent: { accessionNumber: ['0000000001-26-000001', '0000000001-26-000002', '0000000001-26-000003'], form: ['4', '4', '10-K'], filingDate: [today, today, today], primaryDocument: ['xslF345X06/a.xml', 'b.xml', 'c.htm'] } } });
      return answer(url.endsWith('/a.xml') ? DERIVATIVE : MULTI_OWNER);
    });
    const r = await s.insiderTrades('aapl');
    assert.equal(r.trades.length, 4);
    assert.equal(r.trades[0].url, 'https://www.sec.gov/Archives/edgar/data/320193/000000000126000001/a.xml');
    assert.equal(calls.length, 4);
    assert.ok(calls.every((c) => c.options.headers['User-Agent'].includes('test@example.com')));
    assert.ok(!JSON.stringify(r).includes('example.com'));
    await s.insiderTrades('AAPL');
    assert.equal(calls.length, 5); // only the filing list again
    await assert.rejects(s.insiderTrades('SHOP.TO'), /not in the SEC's company list/);
  });

  await t('short volume: logs in, saves, and does not ask again', async () => {
    setSecret('finra_client_id', 'test-client-id');
    setSecret('finra_client_secret', 'test-client-secret');
    const day = new Date(Date.now() - 864e5).toISOString().slice(0, 10);
    fake((url) => answer(url.includes('access_token') ? { access_token: 'tok', expires_in: '1800' } : [shortRow(day, 30, 100, 'NCTRF'), shortRow(day, 20, 100, 'NYTRF')]));
    const r = await s.shortVolume('BRK-B');
    assert.deepEqual(r, { symbol: 'BRK.B', days: [{ date: day, short_volume: 50, total_volume: 200, short_pct: 25 }], stats: { avg_pct: 25, latest_pct: 25 } });
    assert.equal(calls[1].options.headers.Authorization, 'Bearer tok');
    await s.shortVolume('BRK.B', 10);
    assert.equal(calls.length, 2);
    fake(() => answer(null, 204));
    await assert.rejects(s.shortVolume('NOPE'), /no short selling data/);
  });

  await t('Bluesky: one login for many searches, errors never show the password', async () => {
    setSecret('bluesky_handle', '@test.bsky.social');
    setSecret('bluesky_app_password', 'aaaa-bbbb-cccc-dddd');
    fake(() => answer('no aaaa-bbbb-cccc-dddd', 401));
    await assert.rejects(s.blueskyPosts('$NVDA'), (err) => /did not accept/.test(err.message) && !err.message.includes('aaaa'));
    fake((url) => answer(url.includes('createSession') ? { accessJwt: 'jwt' } : { posts: [] }));
    assert.deepEqual(await s.blueskyPosts('$NVDA'), { query: '$NVDA', count: 0, posts: [] });
    await s.blueskyPosts('$AAPL');
    assert.equal(calls.length, 3);
    assert.equal(JSON.parse(calls[0].options.body).identifier, 'test.bsky.social');
    assert.ok(s.signalSources().every((x) => x.ready || x.name === 'analyst_ratings'));
    deleteSecret('bluesky_app_password');
    await assert.rejects(s.blueskyPosts('$NVDA'), /app password/);
  });

  await t('Hacker News: sorted, only web links, failures in plain words', async () => {
    fake(() => answer({ nbHits: 2, hits: [{ objectID: '1', title: 'low', url: 'javascript:alert(1)', points: 1 }, { objectID: '2', title: 'high', url: 'https://example.com/', points: 9, num_comments: 3 }] }));
    const r = await s.hnSearch('nvidia');
    assert.deepEqual([r.count, r.hits.map((h) => [h.title, h.url])], [2, [['high', 'https://example.com/'], ['low', null]]]);
    fake(() => answer('x'.repeat(3 * 1024 * 1024)));
    await assert.rejects(s.hnSearch('nvidia'), /more data than expected/);
    fake(() => answer('<html>', 200));
    await assert.rejects(s.hnSearch('nvidia'), /unreadable answer/);
    fake(() => { throw new DOMException('x', 'TimeoutError'); });
    await assert.rejects(s.hnSearch('nvidia'), /took too long/);
    fake(() => answer('', 429));
    await assert.rejects(s.hnSearch('nvidia'), /too many requests/);
  });
}

try {
  await (live ? liveRun() : unitRun());
} finally {
  for (const handle of [db, tdb, rawdb]) handle.close();
  rmSync(dir, { recursive: true, force: true });
}
console.log(`\n${passed} passed, ${failed} failed`);
process.exitCode = failed ? 1 : 0;

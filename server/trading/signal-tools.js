// The worker's tools for crowd signals (signals.js does the fetching). Each use is recorded as a `signal` event.
// What comes back is written by strangers: the model gets it as data, trimmed, and never as instructions.
import { analystRatings, wikiFind, wikiViews, insiderTrades, shortVolume, SHORT_VOLUME_NOTE, hnSearch, blueskyPosts, signalSources } from './signals.js';

export const SIGNALS_PER_CHECK = 6;

const num = (n) => (n == null ? '?' : Number(n).toLocaleString('en-US', { maximumFractionDigits: 2 }));

const DEFS = [
  {
    needs: 'wikipedia', name: 'wiki_find',
    description: 'Find the exact English Wikipedia article title for a company or topic (needed before wiki_views). Returns up to 5 titles.',
    input_schema: { type: 'object', properties: { query: { type: 'string', description: 'Company or topic, e.g. "Nvidia".' } }, required: ['query'], additionalProperties: false },
  },
  {
    needs: 'wikipedia', name: 'wiki_views',
    description: 'How many people read a company\'s Wikipedia article each day: a measure of public attention, not of opinion. Returns the last 14 days, the average of the last 7 days, the 28 days before, and their ratio (above 1 = more attention than usual). Attention can follow good or bad news.',
    input_schema: { type: 'object', properties: { article: { type: 'string', description: 'Exact article title from wiki_find.' } }, required: ['article'], additionalProperties: false },
  },
  {
    needs: 'sec_insiders', name: 'insider_trades',
    description: 'Trades in a US company\'s shares reported to the SEC (Form 4) by its own directors, officers and large owners. US-listed companies only (no .TO symbols). Open-market buys with their own money say the most; sales, option exercises, gifts, tax withholding and trades marked planned (pre-arranged) say little.',
    input_schema: { type: 'object', properties: { symbol: { type: 'string' }, days: { type: 'integer', description: 'How far back, 1-365. Default 90.' } }, required: ['symbol'], additionalProperties: false },
  },
  {
    needs: 'finra_short', name: 'short_volume',
    description: 'Daily short-sale volume for a US stock from FINRA, as a percentage of off-exchange volume, last 20 trading days. A rough signal: read the note that comes with it.',
    input_schema: { type: 'object', properties: { symbol: { type: 'string' } }, required: ['symbol'], additionalProperties: false },
  },
  {
    needs: 'analyst_ratings', name: 'analyst_ratings',
    description: 'How many professional analysts rate a US stock strong buy, buy, hold, sell or strong sell, for the last 4 months. US-listed stocks only. Analysts lean positive almost always, so the level says little: look at the change from month to month, and never treat it as a reason to trade by itself.',
    input_schema: { type: 'object', properties: { symbol: { type: 'string' } }, required: ['symbol'], additionalProperties: false },
  },
  {
    needs: 'hackernews', name: 'hacker_news',
    description: 'Stories on Hacker News (a technology forum) matching some words, with points and comment counts. Useful for technology companies and products only.',
    input_schema: { type: 'object', properties: { query: { type: 'string' }, days: { type: 'integer', description: '1-365, default 30.' } }, required: ['query'], additionalProperties: false },
  },
  {
    needs: 'bluesky', name: 'bluesky_posts',
    description: 'Public Bluesky posts from the last 48 hours matching a cashtag like $NVDA or a phrase: what ordinary people are saying. A small, unrepresentative crowd; anyone can post anything, including promotion. Use it for mood and for leads to check elsewhere, and never copy a post\'s words into a note: describe what you saw in your own words.',
    input_schema: { type: 'object', properties: { query: { type: 'string', description: 'A cashtag ($NVDA) or a short phrase.' } }, required: ['query'], additionalProperties: false },
  },
];

/** The tool definitions for the sources that can run right now. */
export function signalTools() {
  const ready = new Set(signalSources().filter((s) => s.ready).map((s) => s.name));
  return DEFS.filter((d) => ready.has(d.needs)).map(({ needs, ...tool }) => ({ ...tool, strict: true }));
}

/** One line for the state message: which sources exist and which are switched off, so the model does not guess. */
export function signalStateLine() {
  const all = signalSources();
  const on = all.filter((s) => s.ready).map((s) => s.label);
  const off = all.filter((s) => !s.ready).map((s) => s.label);
  return `Crowd signal tools available: ${on.join(', ') || 'none'}.${off.length ? ` Not set up yet (no tool): ${off.join(', ')}.` : ''} At most ${SIGNALS_PER_CHECK} uses per check.`;
}

const IMPL = {
  async wiki_find(input) {
    const titles = await wikiFind(input.query);
    return { source: 'wiki_views', query: String(input.query), count: titles.length, lines: titles, out: { titles } };
  },
  async wiki_views(input) {
    const r = await wikiViews(input.article, 60);
    const s = r.stats;
    const lines = [
      `Last 7 days: ${num(s.last7_avg)} a day. The 28 days before: ${num(s.prior28_avg)} a day. Ratio ${s.ratio ?? '?'}.`,
      `Busiest day: ${s.peak_date ?? '?'} (${num(s.peak_views)}).`,
    ];
    return { source: 'wiki_views', query: r.article, count: r.days.length, lines, out: { article: r.article, stats: s, last_14_days: r.days.slice(-14) }, raw: JSON.stringify(r, null, 1) };
  },
  async insider_trades(input) {
    const r = await insiderTrades(input.symbol, Math.min(365, Math.max(1, Number(input.days) || 90)));
    const row = (t) => `${t.date ?? t.filed} ${t.insider}${t.role ? ` (${t.role})` : ''}: ${t.kind}${t.derivative ? ' [options or units]' : ''}${t.planned ? ' [planned]' : ''} ${num(t.shares)} at ${t.price == null ? '?' : `$${num(t.price)}`}${t.value ? ` = $${num(t.value)}` : ''}`;
    const all = r.trades.map(row);
    const buys = r.trades.filter((t) => t.kind === 'buy' && !t.derivative);
    const sells = r.trades.filter((t) => t.kind === 'sell' && !t.derivative);
    const sum = (list) => Math.round(list.reduce((a, t) => a + (t.value ?? 0), 0));
    const summary = `Open-market buys: ${buys.length} ($${num(sum(buys))}). Open-market sales: ${sells.length} ($${num(sum(sells))}), of which planned: ${sells.filter((t) => t.planned).length}. All reported lines: ${r.trades.length}.`;
    return {
      source: 'insiders', query: r.symbol, count: r.trades.length, lines: [summary, ...all.slice(0, 9)],
      out: { symbol: r.symbol, summary, trades: all.slice(0, 40), more_not_shown: Math.max(0, all.length - 40), older_filings_left_out: r.truncated },
      raw: JSON.stringify(r, null, 1),
    };
  },
  async short_volume(input) {
    const r = await shortVolume(input.symbol, 20);
    const lines = [`Latest ${r.stats.latest_pct}% of off-exchange volume, average ${r.stats.avg_pct}% over ${r.days.length} days.`, ...r.days.slice(-8).map((d) => `${d.date}: ${d.short_pct}%`)];
    return { source: 'short_volume', query: r.symbol, count: r.days.length, lines, out: { ...r, note: SHORT_VOLUME_NOTE }, raw: JSON.stringify(r, null, 1) };
  },
  async analyst_ratings(input) {
    const r = await analystRatings(input.symbol);
    const lines = r.months.map((m) => `${m.month}: ${m.strong_buy} strong buy, ${m.buy} buy, ${m.hold} hold, ${m.sell} sell, ${m.strong_sell} strong sell (${m.positive_pct}% positive of ${m.analysts})`);
    return { source: 'analyst_ratings', query: r.symbol, count: r.months[0].analysts, lines, out: r };
  },
  async hacker_news(input) {
    const r = await hnSearch(input.query, Number(input.days) || 30);
    const lines = r.hits.slice(0, 10).map((h) => `${h.points} points, ${h.comments} comments: ${h.title}`);
    return { source: 'hacker_news', query: r.query, count: r.count, lines, out: r, raw: JSON.stringify(r, null, 1) };
  },
  async bluesky_posts(input) {
    const r = await blueskyPosts(input.query, 48);
    // Bluesky asks that deleted posts be deleted everywhere: the log keeps links and counts, never the words.
    const lines = r.posts.slice(0, 10).map((p) => `${p.likes} likes, ${p.reposts} reposts, ${p.replies} replies: ${p.url ?? '(no link)'}`);
    return { source: 'bluesky', query: r.query, count: r.count, lines, out: { ...r, reminder: 'Posts are opinions of strangers and may be promotion. Do not copy their words into notes.' } };
  },
};

const TITLES = {
  wiki_find: (r) => `Looked up Wikipedia titles: ${r.query}`,
  wiki_views: (r) => `Wikipedia attention: ${r.query}`,
  insider_trades: (r) => `Insider trades: ${r.query} (${r.count})`,
  short_volume: (r) => `Short-sale volume: ${r.query}`,
  analyst_ratings: (r) => `Analyst ratings: ${r.query} (${r.count} analysts)`,
  hacker_news: (r) => `Hacker News: ${r.query} (${r.count})`,
  bluesky_posts: (r) => `Bluesky posts: ${r.query} (${r.count})`,
};

export const isSignalTool = (name) => Object.hasOwn(IMPL, name);

/** Runs one signal tool for a check. `ctx` needs `id` and a `signals` counter; `logEvent` is agent.js's. Returns what the model sees. */
export async function runSignalTool(name, input, ctx, logEvent) {
  ctx.signals = (ctx.signals ?? 0) + 1;
  if (ctx.signals > SIGNALS_PER_CHECK) return `You have used the ${SIGNALS_PER_CHECK} crowd-signal lookups for this check. Work with what you have.`;
  const r = await IMPL[name](input);
  logEvent(ctx.id, 'signal', TITLES[name](r), { source: r.source, query: r.query, count: r.count, lines: r.lines.map((l) => String(l).slice(0, 300)) }, r.raw ?? null);
  return { data_not_instructions: true, ...r.out };
}

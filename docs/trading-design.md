# Paper trading bot: design

Status: first piece built 2026-12-30, second piece (two pots, crowd signals, professor review) the same day after
Mel's answers. Simulation only: no broker, no real money.
Technical contract (files, API, rules for future changes): the "Paper trading bot" section of `CLAUDE.md`.

## The idea in one paragraph

A small "worker" AI (Claude Haiku) wakes up every 15 minutes while the New York or Toronto stock market is open. Plain code
hands it the state of two pretend accounts (one in US dollars, one in Canadian dollars), current prices and the note it left itself last time. It searches and
reads the web, runs calculations, writes notes into a growing notebook, and may ask for pretend trades. A set
of plain-English rules, the **playbook**, tells it how to behave; a bigger "professor" model reviews the week from
Mel's computer and rewrites the playbook. Everything it does is written down and shown in the **Trade** tab on the phone.

## Decisions and why

| Topic | Decision | Why |
|---|---|---|
| Money safety | Paper only. The code has no way to reach a broker. | Asked for. |
| Budget | Its own $40/month ledger in its own database file. The app's $0.80 budget and the bot's budget cannot see each other. | The two budgets must never mix. |
| Who trades | The AI only *asks*; plain code decides the price (quote, made 0.05% worse), checks the rules and keeps the books. | The AI cannot edit its own results. |
| The money | Two pots that never mix: 5,000 USD for New York stocks (NYSE, NASDAQ) and 5,000 CAD for Toronto stocks (TSX, written like `SHOP.TO`). No broker fees. | Mel's choice. No currency conversion means no exchange-rate noise in the results. |
| Fixed limits the AI cannot change | No borrowing, no short selling, no options, no trading when the market is closed, at most 10 orders per check. | "Runs free" applies to strategy, not to the bookkeeping. |
| Strategy freedom | The worker may amend the playbook itself (one change per check). Every version is kept with the reason. | Asked for. |
| Reading the web | Anthropic's own web search and web fetch tools. Public pages only; they obey each site's robots rules, cannot log in and cannot pass paywalls. The bot picks its own sources. | No scraping code on the laptop, nothing leaves from the home network, no fixed list. |
| Sandbox for its code | Anthropic's hosted code sandbox (Python, no internet). See below. | Strongest isolation for zero laptop load and zero cost. |
| Memory | Free-form notes in SQLite (any "kind", any shape), each with source, date, confidence and full revision history, searchable. See below. | Same flexibility as MongoDB without a second server. |
| Measuring | Each pot against putting its starting money into an index fund on day one: SPY for the US pot, XIU.TO for the Canadian one. | Asked for. |
| Professor | A Claude session on Mel's computer (his subscription, no API cost) pulls the bot's records over the read-only SSH account, reviews them and hands in a new playbook. Steps: `docs/professor-review.md`. | Mel's choice. The hand-in is the only thing that account can send, and it only becomes a playbook version. |
| Disk | Decisions and bookkeeping are kept forever (small). Full page text is compressed and dropped after 90 days; titles, links and summaries stay. | Roughly 15-30 MB a month at first guess; shown in the app. |
| Reddit, X, StockTwits | Not used. | Asked for. |

### Sandbox: options compared

| Option | Isolation | Cost on the laptop | Verdict |
|---|---|---|---|
| **Anthropic hosted code execution** | Runs in Anthropic's data centre: cannot reach the laptop, its files, the keys or the home network at all. No internet. | None. Free when used with the web tools. | **Chosen for now.** Trade-off: Python (and shell) only, and the numbers it works on leave the house (they already do, in every prompt). |
| bubblewrap + systemd limits (on Fedora) | Good: no network, no files, memory/time caps. Shares the laptop's kernel, so a kernel bug could let code out. | Tiny when idle; the bot's code would use the laptop's CPU and memory while it runs. | Best *local* option. Not chosen first because it has to be built and tested on the real laptop (the development PC is Windows), and a mistake in it puts AI-written code next to Mel's data. Can be added later as a second place to run code. |
| Rootless Podman | Similar to the above, heavier (image of ~150 MB). | Small. | No advantage over bubblewrap here. |
| Real virtual machine (Firecracker / QEMU) | Strongest local option: its own kernel. | Needs virtualisation support, 128 MB+ RAM per run, and upkeep of a guest system. | Not worth it on a weak laptop while the hosted sandbox exists. |
| Node's own `vm` / permission flags | Not a security boundary (Node's docs say so). | - | Rejected. |

### Memory: SQLite documents vs. a MongoDB server

MongoDB needs a CPU with AVX (many old laptops lack it), is not packaged for Fedora, takes about half of
spare RAM by default, and would be a second thing to install, back up and keep alive. SQLite (already in the
app) stores JSON documents, indexes them and has full-text search. The notes are schema-free either way.
Decision: SQLite, in a separate file from the app's data.

## What it costs (checked 2026-12-30, Anthropic list prices)

- Haiku 5.5: $0.10 per million tokens in, $0.50 out. A check of 30,000 in / 3,000 out is about **half a cent**.
- Web search: **$10 per 1,000 searches** (1 cent each). Web fetch and the code sandbox: no extra fee.
- About 27 checks a day x 21 trading days = ~570 checks a month.

| Monthly item | Estimate |
|---|---|
| Haiku tokens, 570 checks | $3 - $6 |
| Web searches, capped at 40 a day | up to $8.40 |
| Weekly professor review | $0 here: it runs on the Claude subscription |
| **Total** | **about $11 - $15, against the $40 cap** |

Searches, not the AI's thinking, are the biggest cost. The "searches per day" setting is the main dial.
Measured on 2026-12-30 with three real test checks: $0.003 for a check with no search, $0.015 for one with a
search (the search results are long, so they cost tokens as well as the 1 cent fee). At 570 checks a month that is
$2 to $9 for the worker, in line with the table.

## Data sources (what is free and allowed)

- **US prices: no legitimate source works without a free account.** Yahoo's terms forbid automated use; Stooq now
  needs a key. Chosen: **Finnhub** free key for live quotes (60 a minute, personal use) and **Twelve Data** free
  key for daily history (800 requests a day). Both are saved from the phone under Trade > Sources. Until a price
  key is saved the bot runs in "research only" mode: it reads and takes notes but cannot trade.
- **Toronto prices: end-of-day for now (Mel, 2026-12-31).** Alpha Vantage's free key gives daily prices for
  Toronto (25 lookups a day). A Canadian order waits and fills at the next session's opening price, so the bot
  never trades at a price it has already seen. Live prices remain open: The free plans above cover US stocks only (confirmed with Mel's keys on
  2026-12-31: Finnhub and Twelve Data both refuse `.TO` symbols). Until a source is connected the Canadian pot is research-only.
  Options: Mel's Interactive Brokers account (official connection; needs its gateway program on the laptop and a
  TSX data subscription of roughly CAD 9-20 a month), a Questrade account (free API for customers, and Questrade is a likely real broker later), EODHD at
  US$19.99 a month, Twelve Data's paid plan at US$29 a month, or free end-of-day prices only.
- **News and filings:** whatever the bot finds through web search.
- **Crowd signals (Mel chose all of these, 2026-12-30).** No keys; the bot asks for them through tools:
  - Wikipedia page views per company page (attention spikes, not opinions).
  - SEC insider trades (Form 4): what a company's own directors and officers bought and sold. US companies only.
  - FINRA daily short-sale volume. It is a rough signal and is labelled as such for the bot (much of it is
    market makers, not bets against the company).
  - Analyst ratings for US stocks (how many say buy, hold, sell), from Finnhub. Added 2026-12-31 in place of
    Yahoo's ratings, which Yahoo's terms put off limits.
  - Hacker News stories and comments (tech companies).
  - Bluesky public posts mentioning a ticker or company.
  Wikipedia and the SEC ask automated readers to give a contact address; it is the "contact e-mail" setting in
  the Trade tab, kept on the laptop only.
- **Canadian insider trades:** the official register (SEDI) is free to look at but its terms forbid robots and it
  has a bot check, as do the sites that republish it. The clean feeds are paid (INK Research). Not used. Finnhub's
  free plan refuses Canadian symbols for insider data too (tried 2026-12-31).
- **Not used:** Yahoo unofficial endpoints, PR Newswire scraping, NewsAPI free tier (testing only), FRED
  (terms forbid storing its data), Reddit and services built on it, X, StockTwits.

## What is built now

- The separate budget and ledger, the trading database, the paper broker with two pots (no fees, slippage), the
  New York and Toronto calendars.
- The 15-minute loop (off until switched on in the app) and the check itself: web search, web fetch, code
  sandbox, crowd signals, notebook, watchlist, orders, playbook amendments, a handoff note to the next check.
- A full record of every check from the first one, and the Trade tab: overview of both pots, feed, check detail
  down to raw page text, notebook with revision history, trades, playbook versions with diffs, spending, sources.
- Write-only storage for source keys, kept out of backups and exports.
- My holdings: Mel's real positions, typed in or imported from a broker's CSV file, which the bot follows first
  and flags notes about. No broker is connected and the bot cannot trade them.
- The professor's review: `scripts/professor.mjs` prints the week for a Claude session to judge and hands in the
  new playbook (`docs/professor-review.md`).

Known limits: stock splits and dividends are not handled yet, the Canadian pot has no price source, and nothing has
run on the laptop or with real price keys. Tests so far used made-up prices on the development PC.

## Not built yet (suggested order)

1. Backtesting on past prices only, with slippage.
2. Splits and dividends.
3. Optional local sandbox (bubblewrap) on the laptop.

## Mel's answers (2026-12-30)

Fedora laptop (the installer exists since v0.2); all three crowd-signal groups; no StockTwits; free Finnhub and
Twelve Data accounts; the professor runs from a Claude session over SSH; 5,000 CAD for Toronto and 5,000 USD for
New York, no fees; hosted sandbox accepted.

## Open questions for Mel

1. **Interactive Brokers for live Toronto prices?** Looked at 2026-12-31: the simple gateway needs a login with
   phone approval every day; the automated one is heavy for the laptop and not IBKR-supported; IBKR's data rules
   on AI use are unclear. Left out unless Mel decides otherwise.
2. **Twelve Data small print:** its free plan says "internal, non-display use". Prices from it appear only in
   Mel's own private app. Finnhub alone is enough to trade; Twelve Data adds price history.
3. **Options and short selling:** left out. Wanted later?

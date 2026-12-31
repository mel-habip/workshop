# Paper trading bot: design

Status: first piece built 2026-12-30. Simulation only: no broker, no real money.
Technical contract (files, API, rules for future changes): the "Paper trading bot" section of `CLAUDE.md`.

## The idea in one paragraph

A small "worker" AI (Claude Haiku) wakes up every 15 minutes while the US stock market is open. Plain code
hands it the state of a pretend account, current prices and the note it left itself last time. It searches and
reads the web, runs calculations, writes notes into a growing notebook, and may ask for pretend trades. A set
of plain-English rules, the **playbook**, tells it how to behave; a bigger "professor" model writes and
rewrites the playbook. Everything it does is written down and shown in the **Trade** tab on the phone.

## Decisions and why

| Topic | Decision | Why |
|---|---|---|
| Money safety | Paper only. The code has no way to reach a broker. | Asked for. |
| Budget | Its own $40/month ledger in its own database file. The app's $0.80 budget and the bot's budget cannot see each other. | The two budgets must never mix. |
| Who trades | The AI only *asks*; plain code decides the price (quote, made 0.05% worse, plus a $1 fee), checks the rules and keeps the books. | The AI cannot edit its own results. |
| Fixed limits the AI cannot change | No borrowing, no short selling, no options, no trading when the market is closed, at most 10 orders per check. | "Runs free" applies to strategy, not to the bookkeeping. |
| Strategy freedom | The worker may amend the playbook itself (one change per check). Every version is kept with the reason. | Asked for. |
| Reading the web | Anthropic's own web search and web fetch tools. Public pages only; they obey each site's robots rules, cannot log in and cannot pass paywalls. The bot picks its own sources. | No scraping code on the laptop, nothing leaves from the home network, no fixed list. |
| Sandbox for its code | Anthropic's hosted code sandbox (Python, no internet). See below. | Strongest isolation for zero laptop load and zero cost. |
| Memory | Free-form notes in SQLite (any "kind", any shape), each with source, date, confidence and full revision history, searchable. See below. | Same flexibility as MongoDB without a second server. |
| Measuring | Against putting the same starting money into an index fund (SPY) on day one. | Asked for. |
| Disk | Decisions and bookkeeping are kept forever (small). Full page text is compressed and dropped after 90 days; titles, links and summaries stay. | Roughly 15-30 MB a month at first guess; shown in the app. |
| Reddit, X | Not used. | Asked for. |

### Sandbox: options compared

| Option | Isolation | Cost on the laptop | Verdict |
|---|---|---|---|
| **Anthropic hosted code execution** | Runs in Anthropic's data centre: cannot reach the laptop, its files, the keys or the home network at all. No internet. | None. Free when used with the web tools. | **Chosen for now.** Trade-off: Python (and shell) only, and the numbers it works on leave the house (they already do, in every prompt). |
| bubblewrap + systemd limits (on Fedora) | Good: no network, no files, memory/time caps. Shares the laptop's kernel, so a kernel bug could let code out. | Tiny. | Best *local* option if code must run at home later. Needs building and testing on the real laptop. |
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
| Weekly professor review (Opus 5.6, ~150K tokens in) | about $3.50 (about $7 with Fable) |
| **Total** | **about $15 - $18, against the $40 cap** |

Searches, not the AI's thinking, are the biggest cost. The "searches per day" setting is the main dial.
Measured on 2026-12-30 with three real test checks: $0.003 for a check with no search, $0.015 for one with a
search (the search results are long, so they cost tokens as well as the 1 cent fee). At 570 checks a month that is
$2 to $9 for the worker, in line with the table.

## Data sources (what is free and allowed)

- **Prices: no legitimate source works without a free account.** Yahoo's terms forbid automated use; Stooq now
  needs a key. Recommended: **Finnhub** free key for live quotes (60 a minute, email sign-up, personal use) and
  **Twelve Data** free key for daily history (800 requests a day; its help pages explicitly allow personal
  algo trading and feeding data to AI tools). Both are saved from the phone under Trade > Sources.
  Until a price key is saved the bot runs in "research only" mode: it reads and takes notes but cannot trade.
- **News and filings:** whatever the bot finds through web search, plus SEC EDGAR (free, allowed, asks for a
  contact email in the request).
- **Not used:** Yahoo unofficial endpoints, PR Newswire scraping, NewsAPI free tier (testing only), FRED
  (terms forbid storing its data).

## What is built now

- The separate budget and ledger, the trading database, the paper broker (fees and slippage), the NYSE calendar.
- The 15-minute loop (off until switched on in the app) and the check itself: web search, web fetch, code
  sandbox, notebook, watchlist, orders, playbook amendments, a handoff note to the next check.
- A full record of every check from the first one, and the Trade tab: overview, feed, check detail down to raw
  page text, notebook with revision history, trades, playbook versions with diffs, spending, sources.
- Write-only storage for source keys, kept out of backups and exports.

Known limits: stock splits and dividends are not handled yet, and nothing has run on the laptop or with real
price keys. Tests so far used made-up prices on the development PC.

## Not built yet (next pieces, in suggested order)

1. Weekly professor review that reads the week's logs and rewrites the playbook.
2. Backtesting on past prices only, with fees and slippage.
3. A crowd-sentiment source (your pick, see questions).
4. Fedora installer and service (the repo still only has the Windows `install.bat`).
5. Optional local sandbox (bubblewrap) if the hosted one proves limiting.

## Open questions for Mel

1. **Laptop:** the project notes say a Windows laptop with `install.bat`; you now say Fedora. Has it moved? If
   so the installer needs a Fedora version before this can run there.
2. **What people are saying (instead of Reddit).** Nothing free and permitted matches Reddit's volume. Options:
   a. **Bluesky** public stream: real posts with $TICKER tags, free and open; a smaller, different crowd.
   b. **Wikipedia page views:** free, clearly allowed; shows attention spikes, not opinions.
   c. **Hacker News:** free official API; useful for tech companies only.
   d. **SEC insider trades (Form 4) and FINRA short-selling data:** free; what insiders and short sellers do
      rather than what people say.
   e. **StockTwits:** the best match, but new API sign-ups are closed; you could email them to ask.
   My suggestion: (b) and (d) first because they are cheap and unambiguous, then (a) as an experiment.
3. **Price keys:** are you happy to create free Finnhub and Twelve Data accounts? (An Alpaca paper-only login
   is an alternative, but its availability in Canada is unclear.)
4. **Professor:** should the weekly review be an automatic Opus call from the laptop inside the $40 (about
   $3.50 a month), or do you want to run it by hand in a Claude session? And Opus or Fable? An OpenAI model
   would need a second API key and a second bill.
5. **Starting paper money and fees:** $10,000 with $1 per order and 0.05% slippage is the default. Should it
   mirror the account you eventually plan to open (amount, broker's real fees, CAD or USD)?
6. **Contact email for SEC EDGAR:** which address should the bot give? (Trade > settings.)
7. **Hosted sandbox:** OK that the bot's calculations run on Anthropic's servers rather than on the laptop?
8. **Twelve Data small print:** its free plan says "internal, non-display use". Prices from it would appear in your
   own private app. I read that as fine for one person, but it is your call; Finnhub alone is enough to start.
9. **Options and short selling:** left out. Want them later (options would need a paid data source)?

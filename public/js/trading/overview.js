// Overview: is it running, how is the paper account doing, what happened last. Refreshes every 30 s while on screen.
import { api, esc, $, $$, toast, attempt, confirmSheet } from '../core.js';
import { load, parseTs, when, day, money, cost, pct, tone, count, shares, bytes, dot, headlineOf, statBox, BOOKS, CUR, POT, cash, closeDay, isReview, checkHref, kindTag } from './common.js';
import { equityChart } from './chart.js';
import { openBotSettings } from './botsettings.js';

const CONFIRM_KEY = 'trade.confirmed';
let timer = null;
let chartBook = 'usd';

function stop() {
  clearInterval(timer);
  timer = null;
  window.removeEventListener('hashchange', stop);
}

export async function render(body) {
  stop();
  let busy = false;
  const points = { usd: [], cad: [] };

  async function refresh({ quiet = false } = {}) {
    if (busy) return;
    busy = true;
    try {
      let s;
      if (quiet) {
        try { s = await api('GET', '/api/trading/summary'); } catch { return; } // keep the last good screen
      } else {
        s = await load(body, '/api/trading/summary', () => render(body));
      }
      if (!s) return;
      await Promise.all(BOOKS.map(async (book) => {
        try { points[book] = (await api('GET', `/api/trading/equity?book=${book}&days=90`)).points; } catch { /* keep the old chart */ }
      }));
      if (body.isConnected) paint(s);
    } finally {
      busy = false;
    }
  }

  function paint(s) {
    const st = s.status;
    const overBudget = s.spend.budget_usd <= s.spend.cost_usd;
    const on = Boolean(st.enabled);
    body.innerHTML = `
      <div class="row between t-head">
        <h1 class="title">Paper trading <span class="t-tag">no real money</span></h1>
        <button class="btn btn-icon" id="t-gear" aria-label="Bot settings">
          <svg viewBox="0 0 24 24" aria-hidden="true"><circle cx="12" cy="12" r="3"/><path d="M12 2v3M12 19v3M2 12h3M19 12h3M4.9 4.9 7 7M17 17l2.1 2.1M4.9 19.1 7 17M17 7l2.1-2.1"/></svg>
        </button>
      </div>
      ${statusCard(s, on, overBudget)}
      ${forYouCard(s.attention ?? [])}
      ${potsCard(s, points)}
      ${pendingCard(s)}
      ${positionsCard(s)}
      ${chartCard(s, points)}
      ${lastCard(s.last_check)}
      ${spendCard(s.spend)}
      <div class="stats t-stats">
        ${statBox(s.counts.holdings ?? 0, 'my holdings', '#trade/holdings')}
        ${statBox(`v${s.playbook?.version ?? '-'}`, 'playbook', '#trade/playbook')}
        ${statBox(s.counts.checks, 'checks', '#trade/feed')}
        ${statBox(s.counts.notes, 'memory notes', '#trade/memory')}
        ${statBox(s.counts.orders, 'paper orders', '#trade/trades')}
        ${statBox(s.counts.errors, `errors, ${s.counts.skipped} skipped`, '#trade/feed')}
        ${statBox(bytes((s.disk.db_bytes ?? 0) + (s.disk.raw_bytes ?? 0)), 'disk used')}
      </div>`;

    $('#t-gear', body).onclick = () => openBotSettings(s.settings, () => refresh());

    for (const b of $$('[data-book]', body)) b.onclick = () => { chartBook = b.dataset.book; paint(s); };

    $('#t-switch', body).onclick = () => attempt(async () => {
      if (!on && !localStorage.getItem(CONFIRM_KEY)) {
        const ok = await confirmSheet(
          `Turn the bot on? This is a simulation with no real money. It will call the AI every ${s.settings.interval_min} minutes while the US or Toronto stock market is open, and spending is capped at ${money(s.spend.budget_usd)} a month.`,
          { confirmLabel: 'Turn on', danger: false });
        if (!ok) return;
        localStorage.setItem(CONFIRM_KEY, '1');
      }
      await api('PUT', '/api/trading/settings', { enabled: !on });
      toast(on ? 'Bot paused' : 'Bot turned on');
      await refresh();
    });

    $('#t-check', body).onclick = (e) => attempt(async () => {
      e.target.disabled = true;
      try {
        await api('POST', '/api/trading/check');
        toast(st.any_open ? 'Check started' : takesOrdersAnytime(s) ? 'Check started: Canadian orders will wait' : 'Markets are closed: research only');
      } finally {
        await refresh();
      }
    });
  }

  await refresh();
  if (!body.isConnected) return;
  stop();
  timer = setInterval(() => {
    if (!body.isConnected) stop();
    else if (!document.hidden) refresh({ quiet: true });
  }, 30000);
  window.addEventListener('hashchange', stop);
}

function opensText(clock) {
  const open = parseTs(clock.next_open);
  const opens = open
    ? `${open.toLocaleString('en-US', { timeZone: 'America/New_York', weekday: 'short', hour: 'numeric', minute: '2-digit' })} New York time`
    : clock.next_open;
  return opens ? ` Opens ${opens}.` : '';
}
const closedText = (name, clock) => `${name} is closed${clock.reason ? ` (${clock.reason})` : ''}.${opensText(clock)}`;

/** The two exchanges share hours and differ only on holidays, so they usually fit in one sentence. */
function marketText({ us, tsx }) {
  if (us.open === tsx.open && (us.open || (us.next_open === tsx.next_open && us.reason === tsx.reason))) {
    return us.open ? 'Markets are open.' : closedText('The market', us);
  }
  return [['US market', us], ['Toronto (TSX)', tsx]].map(([name, c]) => (c.open ? `${name} is open.` : closedText(name, c))).join(' ');
}

function statusLine(s, overBudget) {
  const st = s.status;
  if (st.running) return 'Checking now...';
  if (overBudget) return `Paused: this month's ${money(s.spend.budget_usd, s.spend.budget_usd % 1 ? 2 : 0)} is used up.`;
  if (!st.ai_ready) return 'The server has no AI key, so it cannot run checks.';
  if (!st.enabled) return 'Nothing runs and nothing is spent until you turn it on.';
  if (BOOKS.every((b) => st.price_sources?.[b] && !st.price_sources[b].ready)) return 'Research only: add a price source under Sources to let it trade.';
  const market = marketText(st.markets);
  if (!st.any_open) return market;
  const next = parseTs(st.next_check_at);
  if (!next) return `${market} Next check soon.`;
  const min = Math.ceil((next - Date.now()) / 60000);
  return `${market} ${min <= 0 ? 'Next check any moment.' : `Next check in ${min} min.`}`;
}

/** A pot with end-of-day prices takes orders at any hour. */
const takesOrdersAnytime = (s) => Object.values(s.status.price_sources ?? {}).some((p) => p?.pricing === 'daily' && p.ready);

function statusCard(s, on, overBudget) {
  const running = on && !overBudget;
  return `
    <section class="card stack t-status">
      <button class="t-switch${running ? ' on' : ''}" id="t-switch" role="switch" aria-checked="${on}">
        <span class="t-knob" aria-hidden="true"></span>
        <b>${running ? 'Bot is running' : 'Bot is paused'}</b>
      </button>
      <div class="row">
        <p class="grow small muted" id="t-line">${esc(statusLine(s, overBudget))}</p>
        <button class="btn" id="t-check" ${s.status.running || !s.status.ai_ready || overBudget ? 'disabled' : ''}>Check now</button>
      </div>
      ${!s.status.any_open && !s.status.running ? `<p class="small muted">${takesOrdersAnytime(s) ? 'While the markets are closed, a check can only place Canadian orders, which wait for the next open.' : 'A check while the markets are closed is research only: no orders.'}</p>` : ''}
    </section>`;
}

function verdictOf(a, points) {
  const b = a.benchmark;
  const days = new Set(points.map((p) => String(p.at).slice(0, 10))).size;
  if (!b || days < 5) return ['Too early to tell', 'muted'];
  const diff = a.return_pct - b.return_pct;
  if (Math.abs(diff) < 0.05) return ['Level with the fund', 'muted'];
  return [`${diff > 0 ? 'Ahead' : 'Behind'} by ${Math.abs(diff).toFixed(1)}%`, tone(diff)];
}

function potColumn(a, s, points) {
  const b = a.benchmark;
  const source = s.status.price_sources?.[a.book];
  const unpriced = source && !source.ready;
  const symbol = b?.symbol ?? s.settings[`benchmark_${a.book}`];
  const [verdict, cls] = verdictOf(a, points);
  const daily = a.pricing === 'daily' && !unpriced;
  return `
    <section class="card t-pot" data-pot="${esc(a.book)}">
      <h2 class="subtitle">${esc(POT[a.book])} · ${esc(a.currency)}</h2>
      <b class="num">${esc(cash(a.equity, a.book))}</b>
      <span class="num ${tone(a.return_pct)}">${esc(pct(a.return_pct))}</span>
      <span class="small num"><span class="muted">${esc(symbol)}</span> <span class="${tone(b?.return_pct)}">${esc(b ? pct(b.return_pct) : 'no prices yet')}</span></span>
      ${unpriced ? '' : `<span class="small t-verdict ${cls}">${esc(verdict)}</span>`}
      <span class="small muted num">Cash ${esc(cash(a.cash, a.book))}${a.reserved_cash ? `, ${esc(cash(a.reserved_cash, a.book, 0))} reserved` : ''}</span>
      ${daily ? `<span class="small muted">End-of-day prices${a.priced_at ? `, close of ${esc(closeDay(a.priced_at))}` : ': the first ones arrive in the evening'}</span>` : ''}
      ${a.pricing === 'delayed' ? `<span class="small muted">15 minutes delayed${a.priced_at ? `, prices of ${esc(when(a.priced_at))}` : ''}</span>` : ''}
      ${unpriced ? `<p class="small t-warn">Research only until a ${a.book === 'cad' ? 'TSX' : 'US'} price source is connected.</p>` : ''}
    </section>`;
}

function potsCard(s, points) {
  if (!s.accounts) {
    return `<section class="card stack"><h2 class="subtitle">Paper account</h2>
      <p class="muted small">Starts with the first check, with two separate pots of paper money: ${esc(cash(s.settings.starting_cash_usd, 'usd', 0))} and ${esc(cash(s.settings.starting_cash_cad, 'cad', 0))}.</p></section>`;
  }
  return `<div class="t-pots">${s.accounts.map((a) => potColumn(a, s, points[a.book] ?? [])).join('')}</div>`;
}

/** Orders that wait for a price, and prices that look wrong. */
function pendingCard(s) {
  const pending = (s.accounts ?? []).flatMap((a) => a.pending ?? []);
  const warnings = (s.accounts ?? []).flatMap((a) => a.warnings ?? []);
  return `${warnings.map((w) => `<section class="card"><p class="small t-wrap t-warn">${esc(w)}</p></section>`).join('')}
    ${pending.length ? `<section class="card t-foryou">
      <h2 class="subtitle">Waiting orders</h2>
      ${pending.map((o) => `<a class="list-item t-item" href="#trade/trades/pending"><span class="grow">${o.side === 'sell' ? 'Sell' : 'Buy'} ${esc(shares(o.shares))} ${esc(o.symbol)}, waiting for ${o.pricing === 'delayed' ? 'its price (about 15 minutes)' : 'the next open'}</span><span class="muted">&#8250;</span></a>`).join('')}
    </section>` : ''}`;
}

/** Notes the bot flagged for Mel, mostly about the real holdings. */
function forYouCard(notes) {
  if (!notes.length) return '';
  return `
    <section class="card t-foryou">
      <h2 class="subtitle">For you</h2>
      ${notes.map((n) => `<a class="list-item t-item" href="#trade/note/${esc(n.id)}"><span class="grow"><span class="t-clamp">${esc(n.title)}</span></span><span class="muted small">${esc(day(n.updated_at))} &#8250;</span></a>`).join('')}
    </section>`;
}

function positionsCard(s) {
  const held = (s.accounts ?? []).filter((a) => a.positions.length);
  if (!s.accounts) return '';
  if (!held.length) return '<section class="card"><p class="muted small">No paper positions yet: both pots are all cash.</p></section>';
  return `
    <section class="card t-holdings">
      <table class="t-table num">
        <thead><tr><th>Paper position</th><th>Shares</th><th>Value</th><th>Gain/loss</th></tr></thead>
        ${held.map((a) => `<tbody>
          <tr class="t-group"><th colspan="4">${esc(POT[a.book])} · ${esc(a.currency)}${a.priced_at ? `, ${a.pricing === 'daily' ? `closing prices of ${esc(closeDay(a.priced_at))}` : `prices from ${esc(when(a.priced_at))}${a.pricing === 'delayed' ? ' (15 minutes delayed)' : ''}`}` : ''}</th></tr>
          ${a.positions.map((p) => `<tr><td><a href="#trade/trades">${esc(p.symbol)}</a></td><td>${esc(shares(p.shares))}</td><td>${esc(cash(p.value, a.book))}</td><td class="${tone(p.pnl_pct)}">${esc(pct(p.pnl_pct, 1))}</td></tr>`).join('')}
        </tbody>`).join('')}
      </table>
    </section>`;
}

function chartCard(s, points) {
  if (!s.accounts) return '';
  return `
    <section class="card stack t-tight">
      <div class="row between"><h2 class="subtitle">Against the index fund</h2>
        <div class="chips">${BOOKS.map((b) => `<button class="chip t-chip${b === chartBook ? ' active' : ''}" data-book="${b}" aria-pressed="${b === chartBook}">${CUR[b]}</button>`).join('')}</div></div>
      ${equityChart(points[chartBook], chartBook)}
    </section>`;
}

function lastCard(c) {
  if (!c) return '<section class="card"><p class="muted small">No checks yet. Turn the bot on or tap Check now.</p></section>';
  return `
    <a class="card stack t-tight" href="${checkHref(c)}">
      <div class="row between"><h2 class="subtitle">Latest check</h2><span class="muted small">${esc(when(c.started_at))}${isReview(c) ? '' : `, ${esc(cost(c.cost_usd))}`} &#8250;</span></div>
      <p class="row t-top">${dot(c.status)}<span class="grow">${kindTag(c)}${esc(headlineOf(c))}</span></p>
      ${c.error ? `<p class="small ${c.status === 'error' ? 't-down' : 't-warn'}">${esc(c.error)}</p>` : ''}
    </a>
    ${c.handoff ? `<section class="card stack t-tight"><h2 class="subtitle">What it plans next</h2><p class="small t-wrap">${esc(c.handoff)}</p></section>` : ''}`;
}

function spendCard(m) {
  const p = m.budget_usd > 0 ? Math.min(100, (m.cost_usd / m.budget_usd) * 100) : 100;
  const color = p >= 100 ? 'var(--danger)' : p >= 75 ? 'var(--warn)' : 'var(--accent)';
  return `
    <a class="card stack t-tight" href="#trade/spend">
      <div class="row between"><span>This month: <b class="num">${esc(cost(m.cost_usd))}</b> of ${esc(money(m.budget_usd))}</span><span class="muted">&#8250;</span></div>
      <div class="bar" style="--pct:${p};--bar-color:${color}"><i></i></div>
      <p class="muted small">${esc(count(m.today_searches, 'web search', 'web searches'))} today. On track for about ${esc(money(m.projected_usd))} this month.</p>
    </a>`;
}

// What the bot costs.
import { esc } from '../core.js';
import { load, money, cost, count } from './common.js';
import { costBars } from './chart.js';

const SEARCH_PRICE = 0.01;
const monthName = (key) => new Date(`${key}-15T12:00:00`).toLocaleDateString(undefined, { month: 'short', year: 'numeric' });

export async function render(body) {
  const s = await load(body, '/api/trading/spend', () => render(body));
  if (!s || !body.isConnected) return;
  const cur = s.months.find((m) => m.month === s.month) ?? { cost_usd: 0, calls: 0, searches: 0 };
  const p = s.budget_usd > 0 ? Math.min(100, (cur.cost_usd / s.budget_usd) * 100) : 100;
  const color = p >= 100 ? 'var(--danger)' : p >= 75 ? 'var(--warn)' : 'var(--accent)';
  const months = [...s.months].sort((a, b) => b.month.localeCompare(a.month));
  body.innerHTML = `
    <section class="card stack t-tight">
      <p><b class="num t-big">${esc(cost(cur.cost_usd))}</b> <span class="muted">of ${esc(money(s.budget_usd))} in ${esc(monthName(s.month))}</span></p>
      <div class="bar" style="--pct:${p};--bar-color:${color}"><i></i></div>
      <p class="small muted">${esc(count(cur.calls, 'AI call'))}. ${esc(count(cur.searches, 'web search', 'web searches'))}, which cost ${esc(money(cur.searches * SEARCH_PRICE))} of the total (${esc(money(SEARCH_PRICE))} each).</p>
    </section>
    <section class="card stack t-tight"><h2 class="subtitle">Last 30 days</h2>${costBars(s.days)}</section>
    <section class="card stack t-tight"><h2 class="subtitle">By month</h2>
      <table class="t-table num"><thead><tr><th>Month</th><th>Calls</th><th>Searches</th><th>Cost</th></tr></thead>
        <tbody>${months.map((m) => `<tr><td>${esc(monthName(m.month))}</td><td>${esc(m.calls)}</td><td>${esc(m.searches)}</td><td>${esc(cost(m.cost_usd))}</td></tr>`).join('') || '<tr><td colspan="4">Nothing yet.</td></tr>'}</tbody></table></section>
    <section class="card stack t-tight"><h2 class="subtitle">By AI model</h2>
      <table class="t-table num"><thead><tr><th>Model</th><th>Calls</th><th>Cost</th></tr></thead>
        <tbody>${s.by_model.map((m) => `<tr><td>${esc(m.model)}</td><td>${esc(m.calls)}</td><td>${esc(cost(m.cost_usd))}</td></tr>`).join('') || '<tr><td colspan="3">Nothing yet.</td></tr>'}</tbody></table></section>
    <p class="small muted">This is separate from the app's own AI budget in Settings; neither counts against the other.</p>`;
}

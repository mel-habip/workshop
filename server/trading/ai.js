// The paper trading bot's own door to the model. It is deliberately separate from askModel() in server/ai.js:
// its spending is recorded in trading.db (`usage`) and checked against the trading budget only, so the bot can
// never eat the app's small AI budget and the app can never eat the bot's.
import Anthropic from '@anthropic-ai/sdk';
import { tdb, tradingSettings } from './db.js';

// USD per million tokens, Anthropic list prices checked 2026-12-30 (platform.claude.com/docs/en/about-claude/pricing).
// in / out / 5-minute cache write / cache read. Haiku costs 5x more once a prompt passes 100K tokens.
const PRICES = {
  'claude-haiku-5-5': { in: 0.1, out: 0.5, cw: 0.125, cr: 0.01, big: { over: 100_000, in: 0.5, out: 2.5, cw: 0.625, cr: 0.05 } },
  'claude-sonnet-5-6': { in: 2, out: 10, cw: 2.5, cr: 0.1 },
  'claude-opus-5-6': { in: 4, out: 20, cw: 5, cr: 0.2 },
  'claude-fable-5-2': { in: 8, out: 40, cw: 10, cr: 0.2 },
};
export const SEARCH_USD = 0.01; // web search tool: $10 per 1,000 searches. Web fetch and hosted code execution add no fee.

export const WORKER_MODEL = () => process.env.TRADING_MODEL || 'claude-haiku-5-5';

export class TraderError extends Error {
  constructor(message, code = 'ai') {
    super(message);
    this.code = code; // budget | no_key | ai
  }
}

export function hasTraderCredentials() {
  return Boolean(process.env.ANTHROPIC_API_KEY || process.env.ANTHROPIC_AUTH_TOKEN);
}

/** Cost of one response in USD: tokens at the model's rates plus web searches. Unknown models are priced as Fable (the dearest). */
export function costOf(model, usage) {
  const u = usage ?? {};
  const inTok = u.input_tokens ?? 0;
  const cr = u.cache_read_input_tokens ?? 0;
  const cw = u.cache_creation_input_tokens ?? 0;
  const out = u.output_tokens ?? 0;
  const searches = u.server_tool_use?.web_search_requests ?? 0;
  let p = PRICES[model] ?? PRICES['claude-fable-5-2'];
  if (p.big && inTok + cr + cw > p.big.over) p = p.big;
  const tokens = (inTok * p.in + cr * p.cr + cw * p.cw + out * p.out) / 1e6;
  return { cost_usd: tokens + searches * SEARCH_USD, searches, input_tokens: inTok, cache_read: cr, cache_write: cw, output_tokens: out };
}

/** Trading spend for the current UTC month and day, against the trading budget. */
export function traderSpend() {
  const now = new Date().toISOString();
  const month = now.slice(0, 7);
  const day = now.slice(0, 10);
  const q = (where, arg) => tdb.prepare(
    `SELECT COUNT(*) AS calls, COALESCE(SUM(cost_usd), 0) AS cost_usd, COALESCE(SUM(searches), 0) AS searches FROM usage WHERE ${where}`,
  ).get(arg);
  const m = q(`strftime('%Y-%m', at) = ?`, month);
  const d = q(`date(at) = ?`, day);
  return {
    month, cost_usd: m.cost_usd, calls: m.calls, searches: m.searches, budget_usd: tradingSettings().budget_month,
    today_cost_usd: d.cost_usd, today_searches: d.searches,
  };
}

let client;

/**
 * One Messages API request for the trading bot. Returns the raw response with `cost` ({ cost_usd, searches, ...tokens }) added.
 * The budget is checked before every call, so a month can overrun by at most one request.
 */
export async function askTrader({ purpose = 'check', checkId = null, model = WORKER_MODEL(), system, messages, tools, maxTokens = 8000, effort = 'medium', container }) {
  const spend = traderSpend();
  if (spend.cost_usd >= spend.budget_usd) {
    throw new TraderError(`This month's paper trading budget ($${spend.budget_usd}) is used up. Checks resume next month, or raise it in the Trade settings.`, 'budget');
  }
  if (!hasTraderCredentials()) throw new TraderError('No Anthropic API key is set on the server.', 'no_key');
  client ??= new Anthropic({ maxRetries: 1, timeout: 180_000 });

  let response;
  try {
    response = await client.messages.create({
      model,
      max_tokens: maxTokens,
      system,
      messages,
      thinking: { type: 'adaptive', display: 'summarized' }, // summaries are logged so Mel can read the reasoning
      output_config: { effort },
      ...(tools?.length ? { tools } : {}),
      ...(container ? { container } : {}),
    });
  } catch (err) {
    if (err instanceof Anthropic.AuthenticationError) throw new TraderError('The Anthropic API key was rejected.', 'no_key');
    if (err instanceof Anthropic.RateLimitError) throw new TraderError('The AI service is rate limited right now.');
    if (err instanceof Anthropic.APIConnectionError) throw new TraderError("Could not reach the AI service. Check the laptop's internet connection.");
    if (err instanceof Anthropic.APIError) throw new TraderError(`AI service error (${err.status}): ${err.message}`);
    throw err;
  }

  const cost = costOf(model, response.usage);
  tdb.prepare(
    `INSERT INTO usage (check_id, purpose, model, input_tokens, cache_read, cache_write, output_tokens, searches, cost_usd)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
  ).run(checkId, purpose, model, cost.input_tokens, cost.cache_read, cost.cache_write, cost.output_tokens, cost.searches, cost.cost_usd);

  if (response.stop_reason === 'refusal') throw new TraderError('The AI declined to continue this check.');
  return Object.assign(response, { cost });
}

import Anthropic from '@anthropic-ai/sdk';
import { z } from 'zod';
import { zodOutputFormat } from '@anthropic-ai/sdk/helpers/zod';
import { db, getSettings } from './db.js';

// Claude Haiku 5.5 list price, USD per million tokens (prompts under 100K tokens).
const PRICE_IN = 0.1;
const PRICE_OUT = 0.5;

const FoodItem = z.object({
  name: z.string().describe('Short food name, e.g. "Scrambled eggs"'),
  quantity: z.string().describe('Amount eaten, e.g. "2 large" or "1 cup (240 g)"'),
  calories: z.number().describe('Total kcal for this quantity'),
  protein_g: z.number(),
  carbs_g: z.number(),
  fat_g: z.number(),
  fiber_g: z.number(),
  sugar_g: z.number(),
  health_score: z.number().describe('Integer 1-10. 10 = whole, nutrient-dense food; 1 = ultra-processed, sugary or fried'),
  health_note: z.string().describe('One short phrase explaining the score'),
});
const FoodAnalysis = z.object({ items: z.array(FoodItem) });

const SYSTEM = `You estimate nutrition for a personal food log.

The user describes what they ate in plain language, sends a photo of it, or both. Split it into the individual foods and estimate each one for the amount actually eaten. When the amount is not stated, assume one typical serving and say so in the quantity field. Use standard nutrition database values; for restaurant or branded items use the published figures if you know them. Totals for each item must cover the whole quantity, not per 100 g. Count every ingredient exactly once: either fold a spread, sauce or topping into the dish it was eaten with, or list it as its own item, never both. The text is often dictated by voice, so ignore filler words and read past obvious mis-hearings.

If the message contains no food or drink, return an empty items list.`;

let client;
export function hasCredentials() {
  return Boolean(process.env.ANTHROPIC_API_KEY || process.env.ANTHROPIC_AUTH_TOKEN);
}

export class AiError extends Error {
  constructor(message, status = 502) {
    super(message);
    this.status = status;
  }
}

/** This calendar month's (UTC) recorded AI cost against the monthly budget from Settings. */
export function monthlySpend() {
  const month = new Date().toISOString().slice(0, 7);
  const u = db.prepare(
    `SELECT COUNT(*) AS calls, COALESCE(SUM(cost_usd), 0) AS cost_usd FROM ai_usage WHERE strftime('%Y-%m', created_at) = ?`,
  ).get(month);
  return { month, calls: u.calls, cost_usd: u.cost_usd, budget: getSettings().ai_budget_month };
}

export async function analyzeFood({ text, image }) {
  // Spending guard first, so it holds even before a key is configured. Never lets a month overrun.
  const spend = monthlySpend();
  if (spend.cost_usd >= spend.budget) {
    throw new AiError("This month's AI budget is used up. Raise it in Settings or log manually.", 429);
  }
  if (!hasCredentials()) {
    throw new AiError('No Anthropic API key is set on the server. Add ANTHROPIC_API_KEY to the .env file and restart.', 503);
  }
  client ??= new Anthropic();

  const content = [];
  if (image) {
    const match = /^data:(image\/(?:jpeg|png|webp|gif));base64,(.+)$/s.exec(image);
    if (!match) throw new AiError('Unsupported image format.', 400);
    content.push({ type: 'image', source: { type: 'base64', media_type: match[1], data: match[2] } });
  }
  content.push({ type: 'text', text: text?.trim() || 'Estimate the nutrition for the food in this photo.' });

  let response;
  try {
    response = await client.messages.parse({
      model: process.env.FOOD_MODEL || 'claude-haiku-5-5',
      max_tokens: 4000,
      system: SYSTEM,
      messages: [{ role: 'user', content }],
      output_config: { effort: 'low', format: zodOutputFormat(FoodAnalysis) },
    });
  } catch (err) {
    if (err instanceof Anthropic.AuthenticationError) {
      throw new AiError('The Anthropic API key was rejected. Check ANTHROPIC_API_KEY in the .env file.', 503);
    }
    if (err instanceof Anthropic.RateLimitError) {
      throw new AiError('The AI service is rate limited right now. Try again in a minute.', 429);
    }
    if (err instanceof Anthropic.APIConnectionError) {
      throw new AiError('Could not reach the AI service. Check the server\'s internet connection.');
    }
    if (err instanceof Anthropic.APIError) {
      throw new AiError(`AI service error (${err.status}): ${err.message}`);
    }
    throw err;
  }

  const { input_tokens = 0, output_tokens = 0 } = response.usage ?? {};
  db.prepare('INSERT INTO ai_usage (input_tokens, output_tokens, cost_usd) VALUES (?, ?, ?)').run(
    input_tokens,
    output_tokens,
    (input_tokens * PRICE_IN + output_tokens * PRICE_OUT) / 1e6,
  );

  if (response.stop_reason === 'refusal') throw new AiError('The AI declined to analyse that. Try describing the food differently.');
  if (!response.parsed_output) throw new AiError('The AI returned an answer that could not be read. Try again.');

  return response.parsed_output.items.map((item) => ({
    name: item.name,
    quantity: item.quantity,
    calories: Math.round(item.calories),
    protein: round1(item.protein_g),
    carbs: round1(item.carbs_g),
    fat: round1(item.fat_g),
    fiber: round1(item.fiber_g),
    sugar: round1(item.sugar_g),
    health_score: Math.min(10, Math.max(1, Math.round(item.health_score))),
    health_note: item.health_note,
  }));
}

const round1 = (n) => Math.round(n * 10) / 10;

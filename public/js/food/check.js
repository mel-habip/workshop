// Do a food's numbers add up? Plain arithmetic, no AI (pure function). It only points at a line to look at; it never
// changes anything. Protein and carbs give about 4 kcal per gram and fat 9, fibre less than other carbs.
import { parseAmount } from './amount.js';

// Alcohol has calories of its own, so drinks have more than their protein, carbs and fat explain.
const ALCOHOL = /\b(alcohol\w*|beers?|lagers?|ales?|stouts?|ciders?|wines?|champagne|prosecco|vodka|whisk(e)?y|rum|gin|tequila|mezcal|brandy|cognac|liqueurs?|sake|soju|cocktails?|margaritas?|mojitos?|martinis?|negronis?|spritz|sangria|mimosas?|seltzer|daiquiris?|coladas?|bloody mary|(black|white) russian|cape cod)\b/i;

/** What looks wrong with { name, quantity, calories, protein, carbs, fat, fiber, sugar }, or null. */
export function checkNumbers(item) {
  const n = (v) => Number(v) || 0;
  const [cal, p, c, f, fib, sugar] = [item.calories, item.protein, item.carbs, item.fat, item.fiber, item.sugar].map(n);
  const { g, ml } = parseAmount(item.quantity);
  if (g && !ml) {
    if (p + c + f > g * 1.05 + 2) return 'More protein, carbs and fat than the food weighs.';
    if (cal > g * 9.2 + 20) return 'More calories than that weight can hold.';
  }
  if (sugar > c + 1.5) return 'More sugar than carbs.';
  // Room on both sides: labels round, and some count fibre inside carbs while others do not.
  const least = 4 * p + 4 * Math.max(0, c - fib) + 9 * f;
  const most = 4 * p + 4 * c + 9 * f + 2 * fib;
  if (cal < least * 0.75 - 25) return 'Calories look low for its protein, carbs and fat.';
  if (cal > most * 1.25 + 25 && !ALCOHOL.test(item.name || '')) return 'Calories look high for its protein, carbs and fat.';
  return null;
}

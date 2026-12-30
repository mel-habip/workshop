// The search box in "Add manually": finds foods as Mel types, forgiving typos, half-typed words and other names for
// the same thing. No AI and no network. (server/usda.js has its own stricter search for checking AI estimates.)
import { words } from './usda.js';

// Another word people use -> what the list calls it. Both sides are in the form words() gives (singular).
const OTHER_NAMES = {
  yoghurt: ['yogurt'], yogourt: ['yogurt'], prawn: ['shrimp'], mince: ['ground'], minced: ['ground'], courgette: ['zucchini'],
  aubergine: ['eggplant'], capsicum: ['pepper'], garbanzo: ['chickpea'], chickpea: ['garbanzo'], coriander: ['cilantro'],
  rocket: ['arugula'], porridge: ['oatmeal'], oat: ['oatmeal'], oatmeal: ['oat'], ketchup: ['catsup'], catsup: ['ketchup'],
  soda: ['cola', 'carbonated'], pop: ['carbonated'], biscuit: ['cookie'], crisp: ['chip'], filet: ['fillet'], spud: ['potato'],
  mayo: ['mayonnaise'], coke: ['cola'], sweetcorn: ['corn'], maize: ['corn'], beetroot: ['beet'], gammon: ['ham'], wholemeal: ['whole'],
};

// Words that only say how a food was prepared or which kind of the same food it is. Any other extra word in a name
// ("burrito", "salad", "creamer") makes it a different food, which costs much more in the ranking.
const HOW = new Set(words(`raw cooked boiled fried baked roasted grilled steamed poached scrambled broiled sauteed stewed
  rotisserie brewed fresh frozen canned drained whole plain nfs ns skin eaten not meat only no added fat regular
  enriched unenriched salt salted unsalted without broiler fryer all commercial variety white brown black red green
  yellow long medium short grain large small sliced chopped dry fluid lowfat nonfat reduced skim milkfat unspecified
  content dry heat mature seed year round average`));
// Headings the older list files foods under: "Fish, salmon, ...", "Nuts, almonds".
const HEADINGS = new Set(words('fish nuts seeds beverages cereals spices snacks sweets candies'));
// Whole searches that the list words differently.
const PHRASES = [[/^\s*(soda|pop|fizzy drink)\s*$/i, 'soft drink'], [/^\s*(diet (coke|cola)|coke zero)\s*$/i, 'soft drink cola diet'], [/^\s*(coke|cola)\s*$/i, 'soft drink cola']];
// An amount typed along with the food ("200g chicken", "1 cup rice"): it says how much, not what. "2%" stays.
export const AMOUNT = /(^|\s)\d+(?:[.,]\d+)?(?:\s*(?:g|gr|grams?|kg|ml|l|oz|lbs?|cups?|tbsp|tsp|slices?|pieces?|x))?(?=\s|$)/gi;

/** Edits (insert, delete, change, swap) to turn a into b, stopping once it passes `max`. */
function distance(a, b, max) {
  if (Math.abs(a.length - b.length) > max) return max + 1;
  let before = [];
  let row = Array.from({ length: b.length + 1 }, (_, j) => j);
  for (let i = 1; i <= a.length; i++) {
    const next = [i];
    let least = i;
    for (let j = 1; j <= b.length; j++) {
      let d = Math.min(row[j] + 1, next[j - 1] + 1, row[j - 1] + (a[i - 1] === b[j - 1] ? 0 : 1));
      if (i > 1 && j > 1 && a[i - 1] === b[j - 2] && a[i - 2] === b[j - 1]) d = Math.min(d, before[j - 2] + 1);
      next.push(d);
      least = Math.min(least, d);
    }
    if (least > max) return max + 1;
    before = row;
    row = next;
  }
  return row[b.length];
}

/**
 * Search over [{ name, survey?, portions? }]. Returns find(query, limit) -> { foods, partial }, `partial` when no food
 * had every word.
 */
export function buildSearch(foods) {
  const posts = new Map(); // word -> indexes of the foods that have it
  const entries = foods.map((food, i) => {
    const list = words(food.name);
    for (const w of new Set(list)) {
      if (!posts.has(w)) posts.set(w, []);
      posts.get(w).push(i);
    }
    const parts = food.name.split(',');
    if (parts.length > 1 && HEADINGS.has(words(parts[0]).join(' '))) parts.shift();
    return { food, list, lead: words(parts[0]) };
  });
  const vocabulary = [...posts.keys()];

  /** The list's words a typed word may mean, each with how sure that is. */
  function meanings(word) {
    const out = new Map();
    const add = (w, sure) => { if (posts.has(w) && !(out.get(w) >= sure)) out.set(w, sure); };
    add(word, 1);
    for (const other of OTHER_NAMES[word] || []) add(other, 0.95);
    // Half-typed: the likelier word is the one more foods have ("chick" is more often chicken than chickadee).
    if (word.length >= 2) for (const w of vocabulary) if (w.startsWith(word)) add(w, 0.7 + 0.15 * Math.min(1, posts.get(w).length / 200));
    if (!out.size && word.length >= 5) { // shorter words are too close to too much ("coke", "cake")
      const max = word.length >= 7 ? 2 : 1;
      for (const w of vocabulary) {
        const d = distance(word, w, max);
        if (d <= max) add(w, 0.75 - d * 0.1);
      }
    }
    return out;
  }

  return function find(query, limit = 25) {
    const plain = String(query || '').replace(AMOUNT, ' ');
    const typed = [...new Set(words(PHRASES.reduce((q, [from, to]) => q.replace(from, to), plain)))];
    if (!typed.length) return { foods: [], partial: false };
    const hits = new Map(); // food index -> per typed word [sureness, word of the food it matched]
    typed.forEach((word, n) => {
      for (const [w, sure] of meanings(word)) {
        for (const i of posts.get(w)) {
          if (!hits.has(i)) hits.set(i, new Array(typed.length));
          const got = hits.get(i);
          if (!got[n] || got[n][0] < sure) got[n] = [sure, w];
        }
      }
    });
    let most = 0;
    for (const got of hits.values()) most = Math.max(most, got.filter(Boolean).length);
    if (most * 2 < typed.length) return { foods: [], partial: false };

    const scored = [];
    for (const [i, got] of hits) {
      const matched = got.filter(Boolean);
      if (matched.length < most) continue;
      const { food, list, lead } = entries[i];
      const found = new Set(matched.map(([, w]) => w));
      let score = matched.reduce((a, [sure]) => a + sure, 0) / typed.length;
      // "Chicken breast, ..." before "Soup, chicken, with breast meat".
      if (found.has(lead[0])) score += 0.35;
      if (matched.every(([, w]) => lead.includes(w))) score += 0.2;
      for (const w of list) if (!found.has(w) && !HEADINGS.has(w)) score -= HOW.has(w) ? 0.015 : 0.11;
      if (/, (NFS|NS as to (fat|fat type|type|cooking method))$/.test(food.name)) score += 0.12; // the everyday version
      if (/roasted|baked|grilled/.test(food.name)) score += 0.02;
      if (list.includes('fried') && !found.has('fried')) score -= 0.03;
      if (food.survey) score += 0.08;
      if (food.portions?.length) score += 0.04;
      if (found.has('raw') || list.includes('raw')) score += 0.03;
      const brand = /\b[A-Z][A-Z'&]{2,}\b/.test(food.name.replace(/\b(NFS|USDA)\b/g, ''));
      if (brand || /restaurant|as ingredient|fast food|school|frozen meal/i.test(food.name)) score -= 0.2;
      if (list.some((w) => (w === 'powder' || w === 'dried' || w === 'dehydrated' || w === 'substitute') && !found.has(w))) score -= 0.15;
      scored.push({ food, score });
    }
    scored.sort((a, b) => b.score - a.score || a.food.name.length - b.food.name.length || (a.food.name < b.food.name ? -1 : 1));

    // The two USDA lists often have the same food twice ("Banana, raw" and "Bananas, raw").
    const seen = new Set();
    const out = [];
    for (const { food } of scored) {
      const same = words(food.name).sort().join(' ');
      if (seen.has(same)) continue;
      seen.add(same);
      out.push(food);
      if (out.length >= limit) break;
    }
    return { foods: out, partial: most < typed.length };
  };
}

// All the words: celebration lines, greetings, fortunes and the "useless but true" stats.
// Written by hand (no AI). Lines are picked at random without repeating recent ones (remembered in
// localStorage), so even daily moments take weeks to cycle. {placeholders} are filled from data.
// Rule for new copy: playful, a bit silly, never shaming. Mel is the only reader.

import { gymUnit, gymW } from '../core.js';

export const LINES = {
  first_meal: [
    'First bite of the day, logged. The tracker is awake now too.',
    'Fuel in. Systems online. Beep boop.',
    'First entry of the day. Somewhere, a dietitian sheds a single proud tear.',
    'Logged before the crumbs even settled.',
    'The food diary has been opened. Today\'s chapter: "Things Mel Ate".',
    'Day started, food logged. Peak administrative excellence.',
    'One down. The fridge is taking notes.',
    'Breakfast of champions. Or lunch. We do not judge timing.',
    'The first log of the day is the hardest. You made it look easy.',
    'Look at you, writing things down like a responsible adult.',
    'Entry one. The spreadsheet gods are pleased.',
    'Food: eaten. Data: captured. Mel: thriving.',
    'Logged. Future Mel will thank present Mel. Probably with a snack.',
    'The tracker has been fed. Now it is your turn. Oh wait, you already did.',
    'First one in the book. The book is very excited.',
    'Today\'s food diary is officially open for business.',
    'Calories have been counted. Every single one of them, the cheeky little things.',
    'Ding! The first log of the day just landed.',
    'Nutrition data acquired. Initiating "having a good day" protocol.',
    'Logged it. That is how you know it actually happened.',
    'First log. Small step for Mel, giant leap for the database.',
    'Good start. The rest of the day has been put on notice.',
  ],
  protein: [
    'Protein goal: obliterated. Your muscles have filed a thank-you note.',
    '{p} g of protein. That is a frankly irresponsible amount of gains.',
    'Protein target hit. Somewhere a chicken is nervously checking the news.',
    'Protein quest complete. Reward: muscles. Eventually. Be patient.',
    'All {goal} grams accounted for. Your biceps just sat up a little straighter.',
    'Protein goal reached. Muscles: fed. Vibes: immaculate.',
    'Certified swole fuel achieved. The gains goblin will not haunt you tonight.',
    '{p} g down. Eggs everywhere are tipping their little shells to you.',
    'Protein bar? You raised it.',
    'Your muscles just received a very large package. Signed for it themselves.',
    'Protein goal hit. Gym bros across the globe felt a disturbance in the Force.',
    'That is {p} g of protein. Greek yogurt sends its regards.',
    'Protein: done. The amino acids are throwing a party and you are invited.',
    'Goal smashed. Your future PRs are already warming up.',
    'Hit {goal} g. Somewhere a protein shake whispers: "I knew you could".',
    'Protein target? Destroyed. Muscles? Rebuilding. Mood? Excellent.',
    'You have consumed enough protein to qualify as a small gym.',
    'Protein goal complete. Please collect your free imaginary trophy at the counter.',
  ],
  healthy: [
    'Healthiness {score}/10 today. Your arteries just high-fived each other.',
    'A {score}/10 day so far. Vegetables are spreading rumours about you. Good ones.',
    'Your plate today looks like a nutrition poster. Frame it.',
    'Today is so clean the food pyramid wants to hang out.',
    '{score}/10 healthiness. Your grandmother would be insufferably proud.',
    'Wholesome eating detected. Kale is blushing.',
    'This is the kind of day that makes doctors use the word "excellent".',
    'Eating like a main character today. A very healthy main character.',
    'Green light from the healthiness meter. And the broccoli.',
    'A day so healthy it should come with a soundtrack of birds singing.',
  ],
  fast: [
    'Fast logged. Your stomach has been put on airplane mode.',
    'Zero calories, maximum discipline. Monks are taking notes.',
    'Fasted day #{month} this month. Your fork is enjoying its holiday.',
    'The kitchen is closed. The vibes are open.',
    'Fasting: the only meal plan with zero dishes to wash.',
    'Running on air, water and spite. Respect.',
    'Fast mode engaged. The fridge light will have to shine for someone else today.',
    'Nothing eaten, everything gained. Except calories. Those were very much not gained.',
    'A fasted day. Your digestive system has gone on a well-earned spa break.',
    'Fast #{total} in the books. The toaster misses you but understands.',
    'Today\'s menu: nothing, with a side of willpower.',
    'Stomach status: politely rumbling. Mel status: unbothered.',
    'You did not eat today and the app is somehow proud of you for that. What a world.',
    'Fasted. Somewhere, a buffet felt a sudden chill.',
    'Day off for the cutlery. They have unionised and they thank you.',
  ],
  fast_done: [
    '{time} without food. The kitchen has been formally reopened.',
    '{time}. Your fork has returned from its holiday, tanned and relaxed.',
    'Timer stopped at {time}. The first bite is going to be cinematic.',
    '{time} on the clock. The toaster stood by you the whole time.',
    'And that is {time}. Somewhere, a fridge light flickers with hope.',
  ],
  fast_goal: [
    '{time}, target {goal} h. Called it, did it.',
    'Target {goal} h, reached: {time}. Suspiciously punctual.',
    '{goal} h was the plan and {time} was the result. Smooth.',
    'Target reached at {goal} h, then {time} in total. The kitchen salutes you.',
  ],
  fast_best: [
    '{time}. The old best was {prev}. It has been moved to the museum.',
    'New longest fast: {time}, up from {prev}. The snack drawer did not see it coming.',
    '{time}! Previous best: {prev}. Go and enjoy a proper meal.',
  ],
  recap_target: [
    'Yesterday you landed right on your calorie goal. Sniper energy.',
    'Yesterday: {cal} kcal. Right on target. Robin Hood is jealous.',
    'Bullseye yesterday. Calories within 10% of goal. Good morning, marksman.',
    'Yesterday\'s calories were so on target they could audition for darts.',
    'Yesterday was calorie-perfect. Do it again, it was very satisfying to watch.',
  ],
  recap_protein: [
    'Yesterday\'s protein: goal crushed. Good morning, you absolute unit.',
    'Yesterday you hit {p} g of protein. Your muscles spent the night rebuilding. Gratefully.',
    'Protein goal hit yesterday. The gains were delivered overnight, free shipping.',
    'Yesterday\'s protein was elite. Today has big shoes to fill.',
  ],
  recap_both: [
    'Yesterday: calories on target AND protein hit. Frame it. Hang it in the kitchen.',
    'Yesterday was a perfect nutrition day. Somebody alert the newspapers.',
    'Calories on target, protein on point. Yesterday-you is today\'s role model.',
  ],
  recap_fast: [
    'Yesterday\'s fast is in the books. Breakfast is going to taste like victory.',
    'You fasted yesterday. Today, the fridge welcomes you back with open doors.',
    'Fast complete. Whatever you eat first today, make it ceremonial.',
    'Yesterday: zero calories, maximum legend. Morning, monk.',
  ],
  week: [
    'Last week: {workouts} workouts and {logged} days logged{fastBit}. Not bad for a carbon-based lifeform.',
    'Weekly report: {workouts} gym sessions, {logged} days of food logged{fastBit}. The board is pleased.',
    'New week! Last one had {workouts} workouts and {logged} logged days{fastBit}. Fresh page, same legend.',
    'Last week in numbers: {workouts} workouts, {logged} logged days{fastBit}. This week: who knows. Exciting.',
  ],
  pr: [
    'Gravity has been notified and is furious.',
    'The barbell did not see that coming.',
    'Your past self just got outlifted by your current self. Awkward.',
    'Somewhere, a protein shake is crying with pride.',
    'The plates are whispering about you.',
    'Physics remains undefeated, but you are closing in.',
    'Stronger than ever. Science cannot explain it. (Science can explain it. It is the reps.)',
    'Please do not let it go to your head. It should go to your quads.',
    'New record! The gym mirror has requested a better angle.',
    'Personal best. The weights would like to speak to your manager.',
    'Record broken. Someone sweep up the pieces.',
    'That one is going in the history books. The very sweaty history books.',
    'Strength levels rising. Doors everywhere are worried about their hinges.',
    'PR! Your muscles have been promoted.',
    'A new best. Last week\'s you is sitting in the corner, sulking.',
    'Look at that. Absolute textbook gains.',
    'Somebody call the record keepers. Actually it is us. We wrote it down.',
    'New PR. Even the dumbbells are clapping, which is weird and loud.',
    'Personal record. The squat rack has started telling stories about you.',
    'You just did a thing you had never done before. That is literally growth.',
  ],
  finish: [
    'Workout done. {sets} sets in the bag. Couch, you have been summoned.',
    'Finished in {dur}. Go drink some water, you magnificent machine.',
    'Done. Your muscles are now legally allowed to complain.',
    'Workout complete. Achievement: sweat. Rarity: common, but still cool.',
    'That session moved {pianos}. The removals company wants your number.',
    'And that is a wrap. The gym will remember this.',
    'Session over. Shower, snack, swagger. In that order.',
    '{sets} sets, zero excuses. Very tidy work.',
    'Workout logged. Future Mel just got a little bit stronger.',
    'Finished! The iron has been thoroughly bothered.',
    'Done and dusted. Mostly dusted with chalk.',
    'That was workout #{nth}. Each one counts, and somebody has to count them.',
    'Another one in the books. The books are getting heavy. Good for grip strength.',
    'Workout complete. Recovery mode: activated. Snack mode: highly recommended.',
    'You came, you lifted, you conquered. Then you tapped Finish. Classic.',
    '{reps} reps today. That is {reps} tiny favours for future you.',
  ],
  finish_prs: [
    '{prs} PRs in one session. Are you okay? Like, too okay?',
    '{prs} personal records today. The gym should check its insurance.',
    'Workout complete with {prs} PRs. That is not a workout, that is a press release.',
    '{prs} records broken. Someone notify the regional strength authorities.',
    '{prs} PRs?! Calm down. (Do not calm down.)',
  ],
  nth: [
    'Workout #{n}! The gym should name a bench after you.',
    'That is workout number {n}. Somewhere, a tiny marching band is playing just for you.',
    '{n} workouts logged. That is {n} times you chose the hard thing. Respect.',
    'Workout #{n}. A milestone so big it needed its own confetti budget.',
  ],
  goal: [
    'Weekly goal hit: {count}/{goal}. The rest of the week is officially bonus content.',
    '{goal} workouts this week. Goal met. Kick back, the week is yours.',
    'Weekly goal: DONE. Any more sessions this week are pure flex.',
    'Goal hit! {count} out of {goal}. Rest days now come with a gold star.',
    'That is your week sorted. The calendar salutes you.',
    '{count}/{goal}. Weekly quota of being awesome: fulfilled.',
  ],
  over: [
    'Workout {count} of a {goal}-workout week. Overachiever detected.',
    '{count} sessions this week. The goal was {goal}. Show-off. (Affectionate.)',
    'Bonus workout unlocked. Rest days are still allowed, you know. Encouraged, even.',
    'Above and beyond: {count} workouts this week. The extra one is just for fun.',
  ],
  best_week: [
    'Biggest week of volume ever: {vol}. The floor would like a word.',
    'New best week: {vol} lifted. Previous record: {prev}. Retired.',
    'This is your heaviest week on record. The plates are exhausted, you are not.',
  ],
  level: [
    'LEVEL {level}! You are now a {title}.',
    'Level up! Welcome to level {level}, {title}.',
    'Ding! Level {level}. New title: {title}. Wear it with pride.',
    'You levelled up to {level}. The council has named you {title}.',
  ],
  food_nth: [
    '{n} foods logged. That is a lot of typing about snacks.',
    'Entry #{n}! You have described your meals to a computer {n} times. Iconic.',
    '{n} entries. The food diary needs a bigger shelf.',
  ],
  fortune: [
    'Fortune cookie says: you will lift something heavy and put it back down.',
    'Fortune cookie: the protein you seek is already in your fridge.',
    'Fortune cookie: a great snack is in your near future. Possibly right now.',
    'Fortune cookie: rest days are where the magic happens. Also naps.',
    'Fortune cookie: you will log your lunch, and it will be glorious.',
    'Fortune cookie: an unexpected PR approaches. Look busy.',
    'Fortune cookie: help, I am trapped in a calorie tracker.',
    'Fortune cookie: the barbell remembers kindness.',
    'Fortune cookie: you will find a sock you lost in 2019. Unrelated, but nice.',
    'Fortune cookie: drink water. That is it. That is the fortune.',
    'Fortune cookie: today\'s lucky numbers are 8, 12 and "one more rep".',
    'Fortune cookie: someone is thinking about tacos. It might be you.',
  ],
  golden: [
    'GOLDEN BITE! One in a hundred and fifty. This entry is now legally delicious.',
  ],
  orb: [
    'The orb is pleased.', 'The orb demands more protein.', 'Do not taunt the orb.', 'The orb has seen your PRs. It approves.',
    'Boop.', 'The orb is ticklish. Who knew.', 'The orb accepts your offering.', 'Orb status: thoroughly poked.',
    'The orb remembers everything.', 'You have angered the orb. Just kidding. The orb loves you.',
    'The orb hums with the power of {xp} XP.', 'Careful. The orb bruises like a peach.',
  ],
};

/* ---------- picking without repeats ---------- */

const RECENT_KEY = 'fun.recent';
function recent() {
  try { return JSON.parse(localStorage.getItem(RECENT_KEY) || '[]'); } catch { return []; }
}
function remember(id) {
  try {
    const list = recent().filter((x) => x !== id);
    list.push(id);
    localStorage.setItem(RECENT_KEY, JSON.stringify(list.slice(-150)));
  } catch { /* storage full or private mode: repeats are fine */ }
}

/** Fill {placeholders}. Unknown ones become empty. */
export function fill(template, data = {}) {
  return template.replace(/\{(\w+)\}/g, (_, k) => (data[k] === undefined || data[k] === null ? '' : String(data[k])));
}

/** A random line from a pool that was not used recently. */
export function line(kind, data = {}) {
  const pool = LINES[kind];
  if (!pool?.length) return '';
  const used = new Set(recent());
  const fresh = pool.map((_, i) => i).filter((i) => !used.has(`${kind}:${i}`));
  const choices = fresh.length ? fresh : pool.map((_, i) => i);
  const i = choices[Math.floor(Math.random() * choices.length)];
  remember(`${kind}:${i}`);
  return fill(pool[i], data);
}

/* ---------- number formatting ---------- */

const fmt = (n, digits = 0) => Number(n || 0).toLocaleString(undefined, { maximumFractionDigits: digits, minimumFractionDigits: 0 });
const nice = (n) => (n >= 100 ? fmt(n) : n >= 10 ? fmt(n, 1) : fmt(n, 2));
export function fmtKg(kg) {
  if (gymUnit() === 'kg' && kg >= 10000) return `${fmt(kg / 1000, 1)} t`;
  return `${fmt(gymW(kg))} ${gymUnit()}`;
}
export function fmtDur(sec) {
  if (sec == null) return 'no time at all';
  const m = Math.round(sec / 60);
  return m < 60 ? `${m} min` : `${Math.floor(m / 60)} h ${String(m % 60).padStart(2, '0')} min`;
}
/** "2.3 grand pianos" style comparison for a weight. */
export function pianos(kg) {
  const n = kg / 450;
  return `${nice(n)} grand piano${Math.abs(n - 1) < 0.05 ? '' : 's'}`;
}

/* ---------- useless but true ---------- */

/** A list of silly-but-accurate comparisons built from lifetime totals (server /api/fun/trophies). */
export function facts(t) {
  const out = [];
  if (t.volume_month > 0) out.push(`You have lifted ${pianos(t.volume_month)} this month. Movers hate this one trick.`);
  if (t.volume > 1000) out.push(`Lifetime lifting: ${fmtKg(t.volume)}. That is about ${nice(t.volume / 1500)} adult hippos, gently.`);
  if (t.volume > 50000) out.push(`You have moved ${nice(t.volume / 150000 * 100)}% of a blue whale. Keep going, it is a big fish. (It is not a fish.)`);
  if (t.volume > 1300) out.push(`Total volume = ${nice(t.volume / 1300)} small hatchbacks, deadlifted one rep at a time.`);
  if (t.reps > 100) out.push(`${fmt(t.reps)} working reps. As stairs, that is the Eiffel Tower ${nice(t.reps / 1665)} times.`);
  if (t.distance > 0.5) out.push(`${fmt(t.distance, 1)} km of cardio: ${nice(t.distance / 2.737)} Golden Gate Bridges, end to end.`);
  if (t.distance > 5) out.push(`Your cardio adds up to ${nice(t.distance / 42.195)} marathons. Spread out. Very sensibly.`);
  if (t.calories > 1000) out.push(`${fmt(t.calories)} kcal logged. As electricity, that runs a 60 W bulb for ${fmt(t.calories * 4184 / 60 / 3600)} hours.`);
  if (t.calories > 1000) out.push(`You have logged the energy of ${fmt(t.calories / 780)} beef burritos. Not all of them were burritos.`);
  if (t.protein > 100) out.push(`${fmt(t.protein)} g of protein logged. That is about ${fmt(t.protein / 6)} eggs worth. Chickens are nervous.`);
  if (t.entries > 10) out.push(`You have told a computer what you ate ${fmt(t.entries)} times. It has never once judged you.`);
  if (t.fast_hours > 24) out.push(`${fmt(t.fast_hours)} hours of fasting in total. The kitchen has had ${nice(t.fast_hours / 24)} full days off.`);
  if (t.fasts > 0) out.push(`${t.fasts} fasted day${t.fasts === 1 ? '' : 's'}: roughly ${t.fasts * 3} meals politely declined.`);
  if (t.gym_hours > 1) out.push(`${fmt(t.gym_hours, 1)} hours in the gym. Enough time to watch the extended Lord of the Rings trilogy ${nice(t.gym_hours / 11.4)} times.`);
  if (t.prs > 0) out.push(`${t.prs} personal records. Your past self has lost every single argument.`);
  if (t.distinct_foods > 5) out.push(`${t.distinct_foods} different foods logged. A small, chaotic restaurant menu.`);
  if (t.workouts > 0) out.push(`${t.workouts} workout${t.workouts === 1 ? '' : 's'} logged. If each was a push-up, that would be a decent warm-up.`);
  if (!out.length) out.push('Nothing to compare yet. Log a meal or a workout and the useless facts will flow.');
  return out;
}

/* ---------- greetings and taglines ---------- */

function timeBand(h) {
  if (h >= 5 && h < 11) return 'morning';
  if (h >= 11 && h < 17) return 'afternoon';
  if (h >= 17 && h < 22) return 'evening';
  return 'night';
}

const TAGS = {
  morning: [
    'Morning, Mel. The coffee will not log itself.',
    'Good morning. Today is a fresh page in the food diary.',
    'Rise and grind. Or rise and have a nice breakfast. Both valid.',
    'Morning! Your muscles rebuilt themselves overnight. Little workaholics.',
    'Good morning, Mel. The fridge has been expecting you.',
    'Early bird gets the protein.',
  ],
  afternoon: [
    'Afternoon, Mel. Lunch thoughts are valid thoughts.',
    'Good afternoon. Hydration check: have a sip.',
    'Afternoon slump? Have you tried being a legend instead?',
    'Mid-day, mid-gains. Carry on.',
    'Afternoon, Mel. Snack o\'clock approaches.',
  ],
  evening: [
    'Good evening, Mel. The dinner plate awaits its moment.',
    'Evening. A fine time to log dinner and feel organised.',
    'Evening, Mel. Rest is a workout for your nervous system.',
    'Golden hour. Everything you log now looks more delicious.',
    'Evening. The couch called. It wants you after dinner.',
  ],
  night: [
    'It is late, Mel. The fridge is not a nightlight.',
    'Burning the midnight oil? Burning the midnight snack?',
    'Night mode. Muscles grow while you sleep, so... hint hint.',
    'Late night, quiet app. Just you and the data.',
    'The stars are out. So are you, apparently.',
  ],
  monday: ['Monday. Fresh week, clean slate, same legend.', 'It is Monday. The week has no idea what is coming.'],
  friday: ['Friday! Pizza is technically a weekend vegetable.', 'Friday, Mel. The weekend can smell your gains.'],
  weekend: ['Weekend mode: unlocked.', 'It is the weekend. Brunch is a food group.', 'Saturday energy, Sunday recovery. Or the reverse. Your call.'],
};

/** One line for the bottom of the food screen. `st` is /api/fun/state (or a check result). */
export function tagline(st, now = new Date()) {
  const m = now.getMonth() + 1;
  const d = now.getDate();
  const dow = now.getDay();
  const special = {
    '1-1': 'Happy New Year, Mel! The food diary is shiny and new.',
    '2-14': 'Happy Valentine\'s Day. Protein is the love language of muscles.',
    '3-14': 'Happy Pi Day. 3.14 servings of pie is a reasonable amount.',
    '4-1': 'Fun fact: calories eaten on April 1st do not count. (They do. Happy April Fools.)',
    '5-4': 'May the gains be with you.',
    '10-31': 'Happy Halloween! Fun-size chocolate bars are a trap. A delicious trap.',
    '12-24': 'Christmas Eve. Santa eats a cookie at every house and never logs it. Be better than Santa.',
    '12-25': 'Merry Christmas, Mel! Today the tracker looks the other way. Mostly.',
    '12-31': 'Last day of the year. Thanks for every log. See you on the other side.',
  }[`${m}-${d}`];
  if (special) return special;
  const pool = [...TAGS[timeBand(now.getHours())]];
  if (dow === 1) pool.push(...TAGS.monday);
  if (dow === 5) pool.push(...TAGS.friday);
  if (dow === 0 || dow === 6) pool.push(...TAGS.weekend);
  if (m === 12) pool.push('December: cookies are basically a seasonal vegetable.', 'Festive season. Gingerbread counts as cardio if you chase it.');
  if (m === 1) pool.push('January. Everybody is at the gym now. You were here first.');
  if (m >= 6 && m <= 8) pool.push('Summer! Ice cream logs itself. (It does not. Please log it.)');
  const q = st?.quick;
  if (q) {
    if (q.week_workouts >= q.goal) pool.push(`${q.week_workouts}/${q.goal} workouts this week. The rest is bonus.`);
    else if (q.week_workouts > 0) pool.push(`${q.week_workouts} workout${q.week_workouts === 1 ? '' : 's'} so far this week. Steady does it.`);
    if (q.fasts_month > 0) pool.push(`${q.fasts_month} fast${q.fasts_month === 1 ? '' : 's'} this month. Your fork is on holiday.`);
    if (q.food_days > 30) pool.push(`${q.food_days} days of food logged. A whole archive of snacks.`);
  }
  // A per-day pick (not per render), so the line does not flicker while moving around.
  const seed = now.getFullYear() * 400 + m * 32 + d + now.getHours();
  return pool[seed % pool.length];
}

/* ---------- food emoji (for the little toys) ---------- */

const EMOJI = [
  [/pizza/, '🍕'], [/burger/, '🍔'], [/fries|chips/, '🍟'], [/egg/, '🍳'], [/salmon|fish|tuna|cod/, '🐟'], [/sushi/, '🍣'],
  [/rice/, '🍚'], [/chicken|turkey/, '🍗'], [/steak|beef/, '🥩'], [/salad|lettuce/, '🥗'], [/apple/, '🍎'], [/banana/, '🍌'],
  [/cookie|biscuit/, '🍪'], [/coffee|latte|espresso/, '☕'], [/yogurt|yoghurt|oat|porridge|cereal/, '🥣'], [/avocado/, '🥑'],
  [/bagel/, '🥯'], [/bread|toast|sandwich/, '🍞'], [/soup|stew|chili/, '🍲'], [/burrito|wrap/, '🌯'], [/taco/, '🌮'],
  [/almond|peanut|nut/, '🥜'], [/cheese/, '🧀'], [/chocolate|protein bar|bar/, '🍫'], [/shake|smoothie/, '🥤'], [/milk/, '🥛'],
  [/pasta|spaghetti|noodle/, '🍝'], [/cake/, '🍰'], [/ice cream/, '🍦'], [/donut|doughnut/, '🍩'], [/broccoli/, '🥦'],
  [/potato/, '🥔'], [/carrot/, '🥕'], [/berr/, '🫐'], [/orange/, '🍊'], [/grape/, '🍇'], [/beer/, '🍺'], [/wine/, '🍷'],
];
export function foodEmoji(name) {
  const low = String(name || '').toLowerCase();
  return EMOJI.find(([re]) => re.test(low))?.[1] || '🍽️';
}

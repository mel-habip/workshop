// Fills the app with about a month of made-up food and gym data so the screens can be previewed.
// DEVELOPMENT ONLY: it deletes all existing food entries, workouts, routines, body weight and AI usage first.
// Usage: node scripts/seed-demo.js --reset      (never run this on the laptop that holds real data)
import '../server/env.js';

if (!process.argv.includes('--reset')) {
  console.error('This replaces ALL food and gym data with fake data. Re-run with --reset to confirm.');
  process.exit(1);
}

const { db } = await import('../server/db.js');
const DAYS = 30;

// Small deterministic random generator so every run produces the same month.
let seedState = 42;
const rand = () => ((seedState = (seedState * 1664525 + 1013904223) % 4294967296) / 4294967296);
const pick = (list) => list[Math.floor(rand() * list.length)];
// Separate generator for the gym extras (start times, body weight) so the food data stays exactly as before.
let gymSeed = 7;
const rand2 = () => ((gymSeed = (gymSeed * 1664525 + 1013904223) % 4294967296) / 4294967296);
// Local wall-clock time on a past day -> the UTC "YYYY-MM-DD HH:MM:SS" form the server stores.
const utcAt = (daysAgo, hours, minutes) => {
  const d = new Date();
  d.setHours(0, 0, 0, 0);
  d.setDate(d.getDate() - daysAgo);
  d.setHours(hours, minutes, 0, 0);
  return d.toISOString().slice(0, 19).replace('T', ' ');
};
const dateStr = (daysAgo) => {
  const d = new Date();
  d.setDate(d.getDate() - daysAgo);
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
};

// [name, quantity, kcal, protein, carbs, fat, fiber, sugar, health score, note]
const FOODS = {
  breakfast: [
    ['Scrambled eggs', '3 large', 273, 19, 2, 21, 0, 1, 7, 'High protein, whole food'],
    ['Oatmeal with banana', '1 bowl (300 g)', 310, 9, 58, 5, 8, 15, 9, 'Whole grain and fruit'],
    ['Greek yogurt with berries', '1 cup', 220, 20, 24, 5, 3, 18, 9, 'Protein rich, low fat'],
    ['Avocado toast', '2 slices', 380, 10, 36, 22, 10, 3, 8, 'Healthy fats and fibre'],
    ['Protein shake', '1 scoop with milk', 240, 30, 14, 6, 1, 12, 7, 'Convenient protein'],
    ['Bagel with cream cheese', '1 bagel', 420, 12, 58, 15, 2, 7, 4, 'Refined carbs'],
    ['Coffee with milk', '1 mug', 45, 2, 4, 2, 0, 4, 6, 'Low calorie'],
  ],
  lunch: [
    ['Chicken rice bowl', '1 bowl (450 g)', 620, 45, 68, 16, 4, 5, 8, 'Balanced, lean protein'],
    ['Turkey sandwich', '1 sandwich', 480, 30, 46, 18, 5, 6, 7, 'Lean protein, whole wheat'],
    ['Caesar salad with chicken', '1 large', 510, 38, 18, 32, 4, 4, 6, 'Protein rich, heavy dressing'],
    ['Beef burrito', '1 large', 780, 38, 82, 32, 9, 6, 5, 'Calorie dense'],
    ['Lentil soup with bread', '1 bowl + 1 slice', 420, 22, 62, 8, 14, 7, 9, 'High fibre, plant protein'],
    ['Sushi combo', '10 pieces', 540, 26, 84, 10, 3, 12, 7, 'Lean fish, white rice'],
  ],
  dinner: [
    ['Salmon with rice and broccoli', '1 plate', 640, 42, 56, 26, 6, 3, 9, 'Omega-3s and vegetables'],
    ['Steak with potatoes', '1 plate', 760, 52, 48, 38, 5, 3, 7, 'High protein, some saturated fat'],
    ['Chicken stir fry', '1 plate', 560, 40, 52, 20, 6, 10, 8, 'Lean protein and vegetables'],
    ['Spaghetti bolognese', '1 plate', 690, 34, 82, 24, 7, 11, 6, 'Refined pasta, decent protein'],
    ['Pepperoni pizza', '3 slices', 860, 36, 96, 36, 5, 9, 3, 'Processed, high sodium'],
    ['Cheeseburger and fries', '1 meal', 980, 38, 94, 50, 7, 10, 2, 'Fried and ultra-processed'],
    ['Turkey chili', '1 large bowl', 520, 40, 46, 18, 13, 9, 8, 'High fibre and protein'],
  ],
  snack: [
    ['Apple', '1 medium', 95, 0, 25, 0, 4, 19, 9, 'Whole fruit'],
    ['Protein bar', '1 bar', 210, 20, 22, 7, 3, 6, 6, 'Processed but high protein'],
    ['Almonds', '1 handful (30 g)', 174, 6, 6, 15, 4, 1, 8, 'Healthy fats'],
    ['Chocolate chip cookie', '2 cookies', 280, 3, 38, 14, 1, 22, 2, 'High sugar'],
    ['Cottage cheese', '1 cup', 180, 25, 8, 5, 0, 6, 8, 'Lean protein'],
    ['Banana with peanut butter', '1 banana + 1 tbsp', 200, 5, 30, 8, 4, 16, 8, 'Whole foods'],
  ],
};

// Workout rotation: [name, [[exercise, starting weight, reps, sets]]]
const ROUTINES = [
  ['Push day', [['Bench Press', 70, 8, 4], ['Overhead Press', 42.5, 8, 3], ['Incline Dumbbell Press', 22.5, 10, 3], ['Triceps Pushdown', 27.5, 12, 3], ['Lateral Raise', 8, 15, 3]]],
  ['Pull day', [['Deadlift', 100, 5, 3], ['Pull-Up', null, 8, 4], ['Barbell Row', 60, 8, 4], ['Face Pull', 22.5, 15, 3], ['Barbell Curl', 30, 10, 3]]],
  ['Leg day', [['Squat', 85, 6, 4], ['Romanian Deadlift', 70, 8, 3], ['Leg Press', 120, 10, 3], ['Leg Curl', 40, 12, 3], ['Calf Raise', 60, 15, 3]]],
];
const WORKOUT_WEEKDAYS = new Set([1, 2, 4, 6]); // Mon, Tue, Thu, Sat
const CARDIO_WEEKDAYS = new Set([3]); // Wed
const FASTED_DAYS_AGO = new Set([4, 11, 18, 25]); // a weekly fast
const UNLOGGED_DAYS_AGO = new Set([8, 21]); // days that were simply not logged

db.exec('BEGIN');
db.exec('DELETE FROM workout_sets; DELETE FROM workouts; DELETE FROM food_entries; DELETE FROM fasted_days; DELETE FROM fasts; DELETE FROM ai_usage;');
db.exec('DELETE FROM routine_exercises; DELETE FROM routines; DELETE FROM body_weight;');

const exerciseId = (name) => db.prepare('SELECT id FROM exercises WHERE name = ?').get(name).id;
const addFood = db.prepare(
  `INSERT INTO food_entries (date, meal, name, quantity, calories, protein, carbs, fat, fiber, sugar, health_score, health_note, source, created_at)
   VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
);
const addUsage = db.prepare('INSERT INTO ai_usage (created_at, input_tokens, output_tokens, cost_usd) VALUES (?, ?, ?, ?)');
const addWorkout = db.prepare('INSERT INTO workouts (date, name, notes, started_at, finished_at) VALUES (?, ?, ?, ?, ?)');
const addSet = db.prepare('INSERT INTO workout_sets (workout_id, exercise_id, weight, reps, minutes, distance, created_at, warmup) VALUES (?, ?, ?, ?, ?, ?, ?, ?)');
const addWorkoutExercise = db.prepare('INSERT INTO workout_exercises (workout_id, exercise_id, position) VALUES (?, ?, ?)');
const setRoutine = db.prepare('UPDATE workouts SET routine_id = ? WHERE id = ?');

// The three rotation workouts are saved routines; the first lift of each gets two warm-up sets.
const WARMUPS = [[0.5, 8], [0.7, 4]]; // [fraction of the working weight, reps]
const routineIds = ROUTINES.map(([name, plan], i) => {
  const id = Number(db.prepare('INSERT INTO routines (name, position) VALUES (?, ?)').run(name, i + 1).lastInsertRowid);
  plan.forEach(([exercise, weight, reps, sets], j) => {
    const planned = [];
    if (j === 0) for (const [f, r] of WARMUPS) planned.push({ weight: Math.round((weight * f) / 2.5) * 2.5, reps: r, minutes: null, distance: null, warmup: true });
    for (let k = 0; k < sets; k++) planned.push({ weight, reps, minutes: null, distance: null, warmup: false });
    db.prepare('INSERT INTO routine_exercises (routine_id, exercise_id, position, sets) VALUES (?, ?, ?, ?)')
      .run(id, db.prepare('SELECT id FROM exercises WHERE name = ?').get(exercise).id, j + 1, JSON.stringify(planned));
  });
  return id;
});
db.prepare("UPDATE exercises SET note = 'Bench notch 3, safeties on 5' WHERE name = 'Bench Press'").run();
db.prepare("UPDATE exercises SET note = 'Seat 4, back pad 2' WHERE name = 'Leg Press'").run();

let routineIndex = 0;
let foodCount = 0;
let workoutCount = 0;

for (let daysAgo = DAYS - 1; daysAgo >= 0; daysAgo--) {
  const date = dateStr(daysAgo);
  const weekday = new Date(Date.now() - daysAgo * 864e5).getDay();
  const progress = (DAYS - 1 - daysAgo) / 7; // weeks since the start

  // Food: three meals most days, usually a snack or two. Today only has breakfast and lunch so far.
  const meals = [['breakfast', '08:10'], ['lunch', '12:40'], ['dinner', '19:15'], ['snack', '15:30']];
  if (FASTED_DAYS_AGO.has(daysAgo)) db.prepare('INSERT INTO fasted_days (date) VALUES (?)').run(date);
  // Timed overnight fasts, 15 to 19 hours, a few times a week.
  if (daysAgo > 0 && daysAgo % 3 === 0 && !FASTED_DAYS_AGO.has(daysAgo) && !FASTED_DAYS_AGO.has(daysAgo - 1)) {
    db.prepare('INSERT INTO fasts (date, started_at, ended_at, goal_hours) VALUES (?, ?, ?, 16)')
      .run(date, utcAt(daysAgo, 19, 45), utcAt(daysAgo - 1, 10 + (daysAgo % 5), 50));
  }
  const skipFood = FASTED_DAYS_AGO.has(daysAgo) || UNLOGGED_DAYS_AGO.has(daysAgo);
  for (const [meal, time] of skipFood ? [] : meals) {
    if (daysAgo === 0 && (meal === 'dinner' || meal === 'snack')) continue;
    if (meal === 'snack' && rand() < 0.25) continue;
    const count = meal === 'snack' && rand() < 0.3 ? 2 : meal === 'breakfast' && rand() < 0.4 ? 2 : 1;
    const chosen = new Set();
    while (chosen.size < count) chosen.add(pick(FOODS[meal]));
    for (const f of chosen) {
      const source = rand() < 0.55 ? 'ai' : rand() < 0.7 ? 'relog' : 'barcode';
      addFood.run(date, meal, ...f, source, `${date} ${time}:00`);
      foodCount++;
      if (source === 'ai') {
        const input = 600 + Math.floor(rand() * 900);
        const output = 250 + Math.floor(rand() * 300);
        addUsage.run(`${date} ${time}:00`, input, output, (input * 0.1 + output * 0.5) / 1e6);
      }
    }
  }

  // Gym
  if (daysAgo > 0 && WORKOUT_WEEKDAYS.has(weekday)) {
    const index = routineIndex++ % ROUTINES.length;
    const [name, plan] = ROUTINES[index];
    // Evenings around 17:30 on weekdays, late morning on Saturdays; sets about three minutes apart.
    const startH = weekday === 6 ? 10 : 17;
    let minute = (weekday === 6 ? 0 : 20) + Math.floor(rand2() * 25);
    const startedAt = utcAt(daysAgo, startH, minute);
    const workoutId = addWorkout.run(date, name, '', startedAt, startedAt).lastInsertRowid;
    setRoutine.run(routineIds[index], workoutId);
    plan.forEach(([exercise, startWeight, reps, sets], j) => {
      const id = exerciseId(exercise);
      addWorkoutExercise.run(workoutId, id, j + 1);
      const weight = startWeight === null ? null : startWeight + Math.floor(progress) * 2.5;
      if (j === 0 && weight) {
        for (const [f, r] of WARMUPS) {
          minute += 2;
          addSet.run(workoutId, id, Math.round((weight * f) / 2.5) * 2.5, r, null, null, utcAt(daysAgo, startH, minute), 1);
        }
      }
      for (let s = 0; s < sets; s++) {
        const fatigue = s === sets - 1 && rand() < 0.5 ? 1 + Math.floor(rand() * 2) : 0;
        minute += 2 + Math.floor(rand2() * 3);
        addSet.run(workoutId, id, weight, reps - fatigue, null, null, utcAt(daysAgo, startH, minute), 0);
      }
    });
    db.prepare('UPDATE workouts SET finished_at = ? WHERE id = ?').run(utcAt(daysAgo, startH, minute + 4), workoutId);
    workoutCount++;
  } else if (daysAgo > 0 && CARDIO_WEEKDAYS.has(weekday)) {
    const km = 4 + Math.round(rand() * 20) / 10;
    const runMinutes = Math.round(km * 6.1);
    const startedAt = utcAt(daysAgo, 7, 5);
    const workoutId = addWorkout.run(date, 'Easy run', 'Felt good.', startedAt, utcAt(daysAgo, 7, 8 + runMinutes)).lastInsertRowid;
    addWorkoutExercise.run(workoutId, exerciseId('Running'), 1);
    addSet.run(workoutId, exerciseId('Running'), null, null, runMinutes, km, utcAt(daysAgo, 7, 6 + runMinutes), 0);
    workoutCount++;
  }
}

// Body weight: most mornings, drifting from about 81.2 kg down to about 79.6 kg with daily noise.
const addWeight = db.prepare('INSERT INTO body_weight (date, kg) VALUES (?, ?)');
let weightCount = 0;
for (let daysAgo = DAYS - 1; daysAgo >= 0; daysAgo--) {
  if (daysAgo > 0 && rand2() < 0.15) continue;
  const trend = 81.2 - ((DAYS - 1 - daysAgo) / (DAYS - 1)) * 1.6;
  addWeight.run(dateStr(daysAgo), Math.round((trend + (rand2() - 0.5) * 0.8) * 10) / 10);
  weightCount++;
}

db.exec('COMMIT');
console.log(`Seeded ${foodCount} food entries, ${workoutCount} workouts, ${ROUTINES.length} routines and ${weightCount} body weights across ${DAYS} days.`);

// Gym screens. The code lives in ./gym/; this file only gathers the screen entry points for main.js.
//   #gym          home: start/resume, week, consistency, PRs, muscles, body weight, history  (gym/home.js)
//   #workout/ID   logging a workout                                                       (gym/workout.js)
//   #exercises    exercise library;  #exercise/ID  one exercise's history                 (gym/exercises.js)
//   #routines     saved routines                                                          (gym/routines.js)
// The rest timer (gym/rest.js) lives outside #view so it survives screen changes.
export { render } from './gym/home.js';
export { renderWorkout } from './gym/workout.js';
export { renderLibrary, renderExercise } from './gym/exercises.js';
export { renderRoutines } from './gym/routines.js';

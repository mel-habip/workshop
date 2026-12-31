// Timed fasts: start / stop / edit, their history, and the longest single fast. No AI.
// index.js calls registerFastingRoutes(route, helpers); fun.js and assistant.js read fastSpans / timedFasts.
//
// Two kinds of evidence say that Mel ate nothing:
//  - a timed fast (table `fasts`), started and ended with the timer;
//  - a fasted day (table `fasted_days`), which is a full local calendar day.
// "Longest single fast" joins both: overlapping or touching stretches count as one, so three marked days in a
// row are at least 72 hours. A marked day that is not over yet does not count.
import { db } from './db.js';

const HOUR = 3600 * 1000;
const DAY = 24 * HOUR;
const MAX_DAYS = 14; // longer than this is a forgotten timer or a wrong date
const MAX_GOAL = 72;
const CLOCK_SLACK = 2 * 60 * 1000; // the phone's clock may run slightly ahead of the laptop's
const SOON_AFTER = 2 * HOUR; // food logged this soon after the start is usually the meal before the fast
const REAL_FOOD_KCAL = 15; // black coffee and water do not end a fast

const tsMs = (s) => Date.parse(`${s.replace(' ', 'T')}Z`);
const toSqlTs = (ms) => new Date(ms).toISOString().slice(0, 19).replace('T', ' ');

const COLS = 'id, date, started_at, ended_at, goal_hours';
const out = (r) => ({ ...r, duration_s: r.ended_at ? Math.round((tsMs(r.ended_at) - tsMs(r.started_at)) / 1000) : null });

/** The running fast, or null. */
export function activeFast() {
  const r = db.prepare(`SELECT ${COLS} FROM fasts WHERE ended_at IS NULL`).get();
  return r ? out(r) : null;
}
/** Real food logged since a running fast began (a late log of the last meal does not count). */
export const eatenSince = (fast) => db.prepare(
  'SELECT id, date, name, created_at FROM food_entries WHERE created_at > ? AND calories >= ? ORDER BY created_at LIMIT 20',
).all(toSqlTs(tsMs(fast.started_at) + SOON_AFTER), REAL_FOOD_KCAL).map((r) => ({ ...r }));
/** Finished timed fasts, newest first. */
export const timedFasts = () => db.prepare(`SELECT ${COLS} FROM fasts WHERE ended_at IS NOT NULL ORDER BY started_at DESC`).all().map(out);

/**
 * Stretches without food, oldest first: [{ start, end, seconds, days }] (ms, UTC). `days` is true when a marked day
 * is part of it, so the length is "at least". `tz` is Date.getTimezoneOffset(); `except` leaves out one fast.
 */
export function fastSpans(today, tz, { except = null } = {}) {
  const parts = [];
  for (const f of timedFasts()) if (f.id !== except) parts.push({ start: tsMs(f.started_at), end: tsMs(f.ended_at), days: false });
  const own = except == null ? null : db.prepare('SELECT marked FROM fasts WHERE id = ?').get(except)?.marked;
  const skip = new Set(own ? JSON.parse(own) : []);
  for (const { date } of db.prepare('SELECT date FROM fasted_days WHERE date < ?').all(today)) {
    if (skip.has(date)) continue;
    const start = Date.parse(`${date}T00:00:00Z`) + tz * 60000;
    parts.push({ start, end: start + DAY, days: true });
  }
  parts.sort((a, b) => a.start - b.start || b.end - a.end);
  const spans = [];
  for (const p of parts) {
    const last = spans.at(-1);
    if (last && p.start <= last.end) {
      // A marked day inside a timed fast adds nothing, so the timer's exact length stands.
      if (p.end > last.end) { last.end = p.end; last.days ||= p.days; }
    } else spans.push({ ...p });
  }
  return spans.map((s) => ({ ...s, seconds: Math.round((s.end - s.start) / 1000) }));
}
export const longestSpan = (spans) => spans.reduce((best, s) => (!best || s.seconds > best.seconds ? s : best), null);

export function registerFastingRoutes(route, { HttpError, bad, notFound, reqDate, reqId, obj }) {
  function reqTime(v, what) {
    if (typeof v !== 'string' || !/T\d{2}:\d{2}(:\d{2}(\.\d+)?)?(Z|[+-]\d{2}:?\d{2})$/.test(v) || Number.isNaN(Date.parse(v))) {
      throw bad(`Pick a valid ${what} time.`);
    }
    const ms = Date.parse(v);
    if (ms > Date.now() + CLOCK_SLACK) throw bad(`The ${what} time is in the future.`);
    return Math.floor(ms / 1000) * 1000;
  }
  function goal(v) {
    if (v == null) return null;
    if (!Number.isInteger(v) || v < 1 || v > MAX_GOAL) throw bad(`Pick a target between 1 and ${MAX_GOAL} hours.`);
    return v;
  }
  const getFast = (raw) => {
    const r = db.prepare('SELECT * FROM fasts WHERE id = ?').get(reqId(raw, 'Fast'));
    if (!r) throw notFound('Fast');
    return r;
  };

  /** Full local days inside the fast, worked out by the phone. */
  function fullDays(v, start, end) {
    if (v == null || end == null) return [];
    if (!Array.isArray(v)) throw bad('days must be a list of dates.');
    const days = [...new Set(v.map((d) => reqDate(d, 'days')))].sort();
    if (days.length * 23 * HOUR > end - start) throw bad('days does not match the length of the fast.'); // 23 h: clocks going forward
    return days;
  }

  function checkSpan(start, end, id) {
    if (end != null) {
      if (end <= start) throw bad('The end must be after the start.');
      if (end - start > MAX_DAYS * DAY) throw bad(`That is more than ${MAX_DAYS} days. Check the start and end.`);
    }
    const clash = db.prepare(
      'SELECT date, ended_at FROM fasts WHERE id <> ? AND started_at < ? AND (ended_at IS NULL OR ended_at > ?) LIMIT 1',
    ).get(id ?? -1, end == null ? '9999' : toSqlTs(end), toSqlTs(start));
    if (clash) {
      throw new HttpError(409, clash.ended_at ? `That overlaps the fast that started on ${clash.date}. Change that one instead.`
        : 'That overlaps the fast that is running now.');
    }
  }

  /** Days fully inside a finished fast become fasted days, unless food was logged. Returns the ones added here. */
  function mark(days, before = []) {
    for (const d of before) if (!days.includes(d)) db.prepare('DELETE FROM fasted_days WHERE date = ?').run(d);
    const add = db.prepare(`INSERT OR IGNORE INTO fasted_days (date)
      SELECT ? WHERE NOT EXISTS (SELECT 1 FROM food_entries WHERE date = ?)`);
    return days.filter((d) => add.run(d, d).changes > 0 || before.includes(d));
  }

  function tx(fn) {
    db.exec('BEGIN');
    try {
      const r = fn();
      db.exec('COMMIT');
      return r;
    } catch (err) {
      db.exec('ROLLBACK');
      throw err;
    }
  }
  const read = (id) => out(db.prepare(`SELECT ${COLS} FROM fasts WHERE id = ?`).get(id));

  route('GET', '/api/fasts', ({ query }) => {
    const today = reqDate(query.get('today'), 'today');
    const tzRaw = Number(query.get('tz'));
    const tz = Number.isInteger(tzRaw) && Math.abs(tzRaw) <= 840 ? tzRaw : 0;
    const active = activeFast();
    const done = timedFasts();
    const spans = fastSpans(today, tz);
    const top = longestSpan(spans);
    // Food logged since the start: the client offers to end the fast there. It decides what was really eaten then
    // (an entry for another day is a late log).
    const eaten = active ? eatenSince(active) : [];
    const lastFood = db.prepare('SELECT date, created_at FROM food_entries ORDER BY created_at DESC, id DESC LIMIT 1').get();
    const recent = done.slice(0, 10);
    return {
      active,
      fasts: done.slice(0, 60),
      eaten,
      last_food: lastFood ? { ...lastFood } : null,
      stats: {
        count: done.length,
        longest_s: top?.seconds ?? 0,
        longest_start: top ? toSqlTs(top.start) : null,
        longest_at_least: Boolean(top?.days),
        average_s: recent.length ? Math.round(recent.reduce((a, f) => a + f.duration_s, 0) / recent.length) : 0, // last 10
        total_s: spans.reduce((a, s) => a + s.seconds, 0),
        targets_hit: done.filter(hitTarget).length,
      },
    };
  });

  // Without ended_at the timer starts running; with it, a past fast is logged.
  route('POST', '/api/fasts', ({ body }) => {
    const b = obj(body);
    const date = reqDate(b.date);
    const start = reqTime(b.started_at, 'start');
    const end = b.ended_at == null ? null : reqTime(b.ended_at, 'end');
    const goalHours = goal(b.goal_hours);
    const days = fullDays(b.days, start, end);
    if (end == null && activeFast()) throw new HttpError(409, 'A fast is already running.');
    if (end == null && Date.now() - start > MAX_DAYS * DAY) throw bad('That start is too long ago. Log it as a past fast instead.');
    checkSpan(start, end, null);
    const id = tx(() => {
      const marked = mark(days);
      return Number(db.prepare('INSERT INTO fasts (date, started_at, ended_at, goal_hours, marked) VALUES (?, ?, ?, ?, ?)')
        .run(date, toSqlTs(start), end == null ? null : toSqlTs(end), goalHours, JSON.stringify(marked)).lastInsertRowid);
    });
    return [201, read(id)];
  });

  // Any of { date, started_at, ended_at, goal_hours, days }. Ending the running fast = sending ended_at.
  route('PATCH', '/api/fasts/:id', ({ params, body }) => {
    const row = getFast(params.id);
    const b = obj(body);
    const date = 'date' in b ? reqDate(b.date) : row.date;
    const start = 'started_at' in b ? reqTime(b.started_at, 'start') : tsMs(row.started_at);
    let end = row.ended_at ? tsMs(row.ended_at) : null;
    if ('ended_at' in b) {
      if (b.ended_at == null && row.ended_at) throw bad('A finished fast cannot be restarted.');
      end = b.ended_at == null ? null : reqTime(b.ended_at, 'end');
    }
    const goalHours = 'goal_hours' in b ? goal(b.goal_hours) : row.goal_hours;
    const before = JSON.parse(row.marked);
    const days = 'days' in b ? fullDays(b.days, start, end) : before;
    checkSpan(start, end, row.id);
    tx(() => {
      db.prepare('UPDATE fasts SET date = ?, started_at = ?, ended_at = ?, goal_hours = ?, marked = ? WHERE id = ?')
        .run(date, toSqlTs(start), end == null ? null : toSqlTs(end), goalHours, JSON.stringify(mark(days, before)), row.id);
    });
    return read(row.id);
  });

  route('DELETE', '/api/fasts/:id', ({ params }) => {
    const row = getFast(params.id);
    tx(() => {
      mark([], JSON.parse(row.marked));
      db.prepare('DELETE FROM fasts WHERE id = ?').run(row.id);
    });
    return { ok: true };
  });
}

export const hitTarget = (f) => f.goal_hours != null && f.duration_s >= f.goal_hours * 3600;

// The loop that makes the bot run by itself: a check every `interval_min` minutes while the US or the
// Toronto market is open and Mel has the bot switched on, and the evening run for end-of-day prices (daily.js). Also daily housekeeping for the trading files (backup, pruning old raw detail).
import { mkdir, readdir, readFile, rm, rename, stat } from 'node:fs/promises';
import path from 'node:path';
import { dataDir } from '../db.js';
import { tdb, getState, setState, tradingSettings, pruneRaw, addPlaybook } from './db.js';
import { marketClocks } from './market.js';
import { traderSpend, hasTraderCredentials } from './ai.js';
import { startCheck, runningCheck, recordSkip } from './agent.js';
import { dailyTick } from './daily.js';
import { delayedTick } from './delayed.js';
import { ibkrTick } from './ibkr-source.js';

const TICK_MS = 30_000;
const BACKUP_KEEP = 7;
const backupDir = path.join(dataDir, 'backups');

const utc = (d) => d.toISOString().slice(0, 19).replace('T', ' ');
const parseUtc = (s) => new Date(`${String(s).replace(' ', 'T')}Z`);

/** When the next automatic check is due (ISO), or null when none is scheduled. */
export function nextCheckAt(now = new Date()) {
  const s = tradingSettings();
  if (!s.enabled) return null;
  const { us, tsx, any_open } = marketClocks(now);
  const nextOpen = [us.next_open, tsx.next_open].sort()[0];
  if (!any_open) return nextOpen;
  const last = getState('last_auto_at');
  if (!last) return now.toISOString();
  const due = new Date(parseUtc(last).getTime() + s.interval_min * 60_000);
  const closes = [us, tsx].filter((c) => c.open).map((c) => c.closes_at).sort().pop(); // one can close early while the other goes on
  if (due >= new Date(closes)) return nextOpen;
  return (due < now ? now : due).toISOString();
}

// A skip reason is written down once a day, not every 15 minutes, so the feed stays readable.
function skipOncePerDay(code, reason) {
  const today = new Date().toISOString().slice(0, 10);
  const seen = getState('skip_seen', {});
  if (seen[code] === today) return;
  setState('skip_seen', { ...seen, [code]: today });
  recordSkip('auto', `${reason} Later checks today are skipped for the same reason.`);
}

function tick() {
  dailyTick()?.catch((err) => console.error('The Toronto evening run failed:', err)); // bookkeeping only: no AI, so no AI budget applies
  const now = new Date();
  const s = tradingSettings();
  const { any_open, tsx } = marketClocks(now);
  // Prices only, on this computer's own connection. Waiting orders are finished even when the bot has just been paused: no AI, no cost.
  ibkrTick({ open: tsx.open });
  delayedTick({ checking: Boolean(runningCheck()) }).catch((err) => console.error('Settling the waiting orders failed:', err));
  const beat = getState('heartbeat');
  setState('heartbeat', { at: utc(now), open: any_open, enabled: s.enabled });
  if (!s.enabled || !any_open || runningCheck()) return;

  const last = getState('last_auto_at');
  if (last && now - parseUtc(last) < s.interval_min * 60_000) return;

  // The app was off (or the laptop asleep) while a market was open: say so, because those checks cannot be recreated.
  if (beat?.enabled && beat.open && now - parseUtc(beat.at) > 2 * s.interval_min * 60_000) {
    recordSkip('auto', `The app was not running between ${beat.at} and ${utc(now)} (UTC), so the checks in that window were missed.`);
  }
  if (!hasTraderCredentials()) return skipOncePerDay('no_key', 'No Anthropic API key is set on the server.');
  const spend = traderSpend();
  if (spend.cost_usd >= spend.budget_usd) {
    return skipOncePerDay('budget', `This month's paper trading budget ($${spend.budget_usd}) is used up.`);
  }
  setState('last_auto_at', utc(now));
  try {
    startCheck('auto');
  } catch (err) {
    console.error('Could not start a trading check:', err);
  }
}

// ---------- the professor's inbox ----------

// A bigger model reviews the bot from Mel's computer (docs/professor-review.md) and hands in a new playbook over the
// reader account, which can only drop a text file here. This turns it into the next playbook version and says so in the feed.
const inboxDir = path.join(dataDir, 'playbook-inbox');
async function adoptPlaybooks() {
  let names = [];
  try { names = (await readdir(inboxDir)).filter((f) => f.endsWith('.md')).sort(); } catch { return; }
  for (const name of names) {
    let file = path.join(inboxDir, name);
    try {
      // Taken out of the inbox first, so a file that cannot be removed is never adopted twice.
      await rename(file, `${file}.taken`);
      file = `${file}.taken`;
      const raw = (await readFile(file, 'utf8')).replace(/\r\n/g, '\n').trim();
      const m = /^Change note: (.{20,})\n(?:Author: ([\w .()-]{1,60})\n)?\n?([\s\S]+)$/.exec(raw);
      const text = m?.[3].trim() ?? '';
      if (!m || text.length < 200 || text.length > 12000) throw new Error('It was not in the expected form or size.');
      const version = addPlaybook({ author: `professor${m[2] ? ` (${m[2].trim()})` : ''}`, text, change_note: m[1].trim().slice(0, 2000) });
      tdb.prepare(`INSERT INTO checks (kind, mode, status, finished_at, headline, summary, playbook_version, model)
                   VALUES ('review', 'research', 'ok', datetime('now'), ?, ?, ?, ?)`)
        .run(`The professor rewrote the playbook: version ${version}`, m[1].trim().slice(0, 2000), version, m[2]?.trim() ?? 'professor');
    } catch (err) {
      tdb.prepare(`INSERT INTO checks (kind, mode, status, finished_at, headline, error) VALUES ('review', 'research', 'error', datetime('now'), 'A playbook from the professor was refused', ?)`)
        .run(String(err.message).slice(0, 300));
    }
    await rm(file, { force: true });
  }
}

// ---------- housekeeping ----------

const localDay = (d = new Date()) => `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;

async function housekeeping() {
  try {
    const name = `trading-${localDay()}.db`;
    await mkdir(backupDir, { recursive: true });
    const have = (await readdir(backupDir)).filter((f) => /^trading-\d{4}-\d{2}-\d{2}\.db$/.test(f)).sort();
    if (!have.includes(name) && tdb.prepare('SELECT COUNT(*) AS n FROM checks').get().n > 0) {
      const tmp = path.join(backupDir, `${name}.tmp`);
      await rm(tmp, { force: true });
      tdb.exec(`VACUUM INTO '${tmp.replaceAll("'", "''")}'`);
      await rename(tmp, path.join(backupDir, name));
      have.push(name);
      for (const old of have.slice(0, -BACKUP_KEEP)) await rm(path.join(backupDir, old), { force: true });
      // Once a day is also the moment to drop raw page text past its keep-by date.
      pruneRaw(); // freed pages are reused by SQLite, so the file stops growing rather than shrinking
    }
  } catch (err) {
    console.error('Trading housekeeping failed:', err);
  }
}

export async function fileBytes(file) {
  let n = 0;
  for (const f of [file, `${file}-wal`]) {
    try { n += (await stat(f)).size; } catch { /* not there yet */ }
  }
  return n;
}

export function startTrading() {
  // A check that was cut off by a restart would otherwise look as if it were still running.
  const cut = tdb.prepare(`UPDATE checks SET status = 'error', finished_at = datetime('now'), headline = 'Check interrupted', error = 'The app restarted while this check was running.' WHERE status = 'running'`).run();
  if (cut.changes) console.log(`Trading: marked ${cut.changes} interrupted check(s).`);
  setTimeout(tick, 5_000).unref();
  setInterval(() => adoptPlaybooks().catch((err) => console.error('Playbook inbox failed:', err)), 60_000).unref();
  setInterval(tick, TICK_MS).unref();
  setTimeout(housekeeping, 60_000).unref();
  setInterval(housekeeping, 30 * 60_000).unref();
}

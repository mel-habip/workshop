// Answers one read-only request on stdin/stdout. systemd starts it per connection (workshop-read@.service)
// as the app's account, with .env and data/secrets.json hidden from it. Installed as a root-owned copy, so
// app updates cannot change what it does.
import { DatabaseSync } from 'node:sqlite';
import { execFileSync, spawnSync } from 'node:child_process';
import { existsSync, mkdtempSync, readFileSync, readdirSync, rmSync, statSync, writeFileSync, writeSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';

const APP = process.env.WORKSHOP_DIR || '/opt/mels-workshop';
const DATA = path.join(APP, 'data');
const UNITS = ['mels-workshop', 'mels-workshop-update'];

const request = readFileSync(0, 'utf8').trim();

function run(cmd, args) {
  try {
    return execFileSync(cmd, args, { encoding: 'utf8', maxBuffer: 64 * 1024 * 1024 }).trimEnd();
  } catch (e) {
    return `(could not run ${cmd}: ${String(e.message).split('\n')[0]})`;
  }
}
const redact = (text) => text.replace(/sk-ant-[A-Za-z0-9_-]+/g, 'sk-ant-[removed]');
function send(text) {
  const buf = Buffer.from(`${redact(text)}\n`);
  for (let at = 0; at < buf.length;) at += writeSync(1, buf, at);
}
function tar(args) {
  const r = spawnSync('tar', args, { stdio: ['ignore', 1, 'inherit'] });
  if (r.status !== 0) process.exit(1);
}

// Removes saved keys from a COPY of a database: the phone notification keys, and anything stored under a
// key-like settings name.
function scrub(file) {
  const db = new DatabaseSync(file);
  db.exec('PRAGMA secure_delete = ON; PRAGMA journal_mode = DELETE;');
  const tables = db.prepare("SELECT name FROM sqlite_master WHERE type = 'table'").all().map((t) => t.name);
  if (tables.includes('push_subscriptions')) db.exec('DELETE FROM push_subscriptions');
  for (const t of ['notify_state', 'settings', 'state', 'fun_state']) {
    if (!tables.includes(t)) continue;
    db.exec(`DELETE FROM "${t}" WHERE lower(key) LIKE '%vapid%' OR lower(key) LIKE '%secret%' OR lower(key) LIKE '%password%'
             OR lower(key) LIKE '%token%' OR lower(key) LIKE '%api_key%' OR lower(key) LIKE '%apikey%'`);
  }
  db.exec('VACUUM');
  db.close();
}

// A consistent copy taken through a read-only connection; the running app carries on.
function snapshot(name, dir) {
  const source = path.join(DATA, name);
  if (!existsSync(source)) return false;
  const target = path.join(dir, name);
  const db = new DatabaseSync(source, { readOnly: true });
  db.exec('PRAGMA busy_timeout = 10000');
  db.prepare('VACUUM INTO ?').run(target);
  db.close();
  scrub(target);
  return true;
}

function sizes() {
  return readdirSync(DATA, { withFileTypes: true })
    .filter((e) => e.isFile() && /\.db(-wal)?$/.test(e.name))
    .map((e) => `${e.name}: ${statSync(path.join(DATA, e.name)).size} bytes`)
    .join('\n');
}

const logDays = /^logs(?: ([0-9]{1,3}))?$/.exec(request);

if (request === 'status') {
  send([
    `== time\n${new Date().toISOString()}`,
    `== version\n${run('git', ['-c', `safe.directory=${APP}`, '-C', APP, 'log', '-1', '--format=%h %cs %s'])}`,
    `== service\n${run('systemctl', ['show', 'mels-workshop', '-p', 'ActiveState', '-p', 'SubState', '-p', 'NRestarts',
      '-p', 'ActiveEnterTimestamp', '-p', 'MemoryCurrent'])}`,
    `== last update\n${run('cat', ['/run/mels-workshop-update/status'])}`,
    `== disk\n${run('df', ['-h', DATA])}`,
    `== uptime\n${run('uptime', [])}`,
    `== data files\n${sizes()}`,
  ].join('\n\n'));
} else if (logDays) {
  const days = Math.max(1, Number(logDays[1] || 14));
  send(run('journalctl', [...UNITS.flatMap((u) => ['-u', u]), '--since', `-${days} days`, '-o', 'short-iso', '--no-pager']));
} else if (request === 'data' || request === 'data raw') {
  const dir = mkdtempSync(path.join(process.env.WORKSHOP_TMP || (process.platform === 'linux' ? '/var/tmp' : tmpdir()), 'read-'));
  try {
    const names = ['workshop.db', 'trading.db', ...(request === 'data raw' ? ['trading-raw.db'] : [])];
    const included = names.filter((n) => snapshot(n, dir));
    writeFileSync(path.join(dir, 'manifest.txt'),
      `taken ${new Date().toISOString()}\nincluded ${included.join(' ')}\nsaved keys removed\n`);
    tar(['-czf', '-', '-C', dir, ...included, 'manifest.txt']);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
} else if (request === 'photos') {
  tar(['-cf', '-', '-C', DATA, ...(existsSync(path.join(DATA, 'photos')) ? ['photos'] : ['-T', '/dev/null'])]);
} else {
  send('Not allowed.');
}

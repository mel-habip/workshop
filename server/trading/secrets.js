// API keys for the trading bot's data sources, kept in data/secrets.json (owner-only file, in no backup or export).
// Write-only from the outside: listSecrets() says whether a key is saved, never any part of it.
import { readFileSync, writeFileSync, renameSync, unlinkSync } from 'node:fs';
import { randomUUID } from 'node:crypto';
import path from 'node:path';
import { dataDir } from '../db.js';

const file = path.join(dataDir, 'secrets.json');

export const KNOWN_SECRETS = [
  { name: 'finnhub', label: 'Finnhub', help: 'Live US stock quotes and company news. Free account, email only.', url: 'https://finnhub.io/register' },
  { name: 'twelvedata', label: 'Twelve Data', help: 'Daily price history for the benchmark and backtests. Free account.', url: 'https://twelvedata.com/pricing' },
  { name: 'alphavantage', label: 'Alpha Vantage', help: 'Toronto end-of-day prices, so the Canadian pot can trade. The free key allows 25 lookups a day, one stock each.', url: 'https://www.alphavantage.co/support/#api-key' },
  { name: 'finra_client_id', label: 'FINRA API client ID', help: 'Daily short selling figures. Create a free Individual User account, then a Public credential in the API Console. This is its ID.', url: 'https://developer.finra.org/docs' },
  { name: 'finra_client_secret', label: 'FINRA API client secret', help: 'The secret that belongs to the FINRA client ID.', url: 'https://developer.finra.org/docs' },
  { name: 'bluesky_handle', label: 'Bluesky handle', help: 'Your Bluesky user name, like name.bsky.social. Used to search public posts.', url: 'https://bsky.app/settings/app-passwords' },
  { name: 'bluesky_app_password', label: 'Bluesky app password', help: 'Create a separate app password on this page. Never use your main Bluesky password here.', url: 'https://bsky.app/settings/app-passwords' },
];

function readAll() {
  let text;
  try {
    text = readFileSync(file, 'utf8');
  } catch (err) {
    if (err.code === 'ENOENT') return {};
    throw new Error('The saved keys could not be read from disk.');
  }
  // A JSON error message quotes the text it failed on, which could be a key, so it must not travel further.
  try {
    const all = JSON.parse(text);
    return all && typeof all === 'object' ? all : {};
  } catch {
    return {};
  }
}

function writeAll(all) {
  const tmp = `${file}.${randomUUID().slice(0, 8)}.tmp`;
  try {
    writeFileSync(tmp, JSON.stringify(all, null, 2), { mode: 0o600, flag: 'wx' });
    renameSync(tmp, file);
  } catch {
    try { unlinkSync(tmp); } catch { /* never created */ }
    throw new Error('The keys could not be saved to disk.');
  }
}

function assertKnown(name) {
  if (!KNOWN_SECRETS.some((s) => s.name === name)) throw new Error('That is not a source this app knows.');
}

export function listSecrets() {
  const all = readAll();
  return KNOWN_SECRETS.map((s) => ({ ...s, set: Boolean(all[s.name]?.value), set_at: all[s.name]?.set_at ?? null }));
}

export function setSecret(name, value) {
  assertKnown(name);
  const v = typeof value === 'string' ? value.trim() : '';
  if (!/^[\x21-\x7e]{8,200}$/.test(v)) throw new Error('That does not look like an API key. It should be 8 to 200 characters with no spaces.');
  const all = readAll();
  all[name] = { value: v, set_at: new Date().toISOString().slice(0, 19).replace('T', ' ') };
  writeAll(all);
}

export function deleteSecret(name) {
  assertKnown(name);
  const all = readAll();
  if (!all[name]) return;
  delete all[name];
  writeAll(all);
}

/** Server-side use only: the value must never reach a response, a log or a prompt. */
export function getSecret(name) {
  assertKnown(name);
  return readAll()[name]?.value ?? null;
}

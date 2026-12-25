// "Update now" in Settings (Fedora only). The app itself has no rights to change its own code: it can only leave an empty request
// file in data/. A systemd path unit written by install.sh sees that file and runs update.sh as root. Nothing in the file is
// read, so the only thing that can be asked for is "install the newest version of the branch this folder follows".
// update.sh reports in STATUS_FILE, in a folder only root can write: line 1 = state (running | done | failed), line 2 = message.
import { existsSync } from 'node:fs';
import { readFile, stat, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { dataDir } from './db.js';

const REQUEST_FILE = path.join(dataDir, 'update-request');
const UNIT_FILE = process.env.UPDATE_UNIT_FILE || '/etc/systemd/system/mels-workshop-update.path';
const STATUS_FILE = process.env.UPDATE_STATUS_FILE || '/run/mels-workshop-update/status';
const PICKUP_MS = 60 * 1000; // systemd normally reacts at once
const GIVE_UP_MS = 25 * 60 * 1000; // longer than the time limit in install.sh

const mtime = (file) => stat(file).then((s) => s.mtimeMs, () => 0);

/** { available, state: idle | waiting | running | done | failed, message, at } */
async function status() {
  if (!existsSync(UNIT_FILE)) return { available: false, state: 'idle', message: '', at: null };
  const [asked, changed] = await Promise.all([mtime(REQUEST_FILE), mtime(STATUS_FILE)]);
  const at = (ms) => (ms ? new Date(ms).toISOString() : null);
  if (asked) {
    return Date.now() - asked < PICKUP_MS
      ? { available: true, state: 'waiting', message: '', at: at(asked) }
      : { available: true, state: 'failed', message: 'The updater on the laptop did not start. Run "sudo bash install.sh" there; it repairs the setup.', at: at(asked) };
  }
  const [state = '', message = ''] = (await readFile(STATUS_FILE, 'utf8').catch(() => '')).split('\n');
  if (!['running', 'done', 'failed'].includes(state)) return { available: true, state: 'idle', message: '', at: null };
  if (state === 'running' && Date.now() - changed > GIVE_UP_MS) {
    return { available: true, state: 'failed', message: 'The update stopped halfway. Try again.', at: at(changed) };
  }
  return { available: true, state, message, at: at(changed) };
}

export function registerUpdateRoutes(route, { HttpError }, version) {
  route('GET', '/api/admin/update', async () => ({ version, ...(await status()) }));
  route('POST', '/api/admin/update', async () => {
    const s = await status();
    if (!s.available) throw new HttpError(409, 'The update button is not set up on this computer. Run the updater there instead.');
    if (s.state === 'waiting' || s.state === 'running') throw new HttpError(409, 'An update is already running.');
    await writeFile(REQUEST_FILE, '');
    return [202, { version, ...(await status()) }];
  });
}

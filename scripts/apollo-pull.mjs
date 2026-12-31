// Copies the laptop's data and logs to this computer through the read-only account (see docs/laptop-access.md).
//   node scripts/apollo-pull.mjs [--days 14] [--raw] [--photos]
// Everything lands in ~/apollo-data/<time>/, outside the repository. Never commit it.
import { spawnSync } from 'node:child_process';
import { closeSync, mkdirSync, openSync, rmSync } from 'node:fs';
import { homedir } from 'node:os';
import path from 'node:path';

const args = process.argv.slice(2);
const days = args.includes('--days') ? Number(args[args.indexOf('--days') + 1]) : 14;
if (!Number.isInteger(days) || days < 1 || days > 999) throw new Error('--days takes a number from 1 to 999');

const dir = path.join(homedir(), 'apollo-data', new Date().toISOString().slice(0, 19).replace(/:/g, '-'));
mkdirSync(dir, { recursive: true });
// Windows' own tar: Git's tar reads "C:\..." as a remote computer.
const tarBin = process.platform === 'win32' ? path.join(process.env.SystemRoot, 'System32', 'tar.exe') : 'tar';

function fetch(request, file) {
  const fd = openSync(path.join(dir, file), 'w');
  const r = spawnSync('ssh', ['apollo-reader', request], { stdio: ['ignore', fd, 'inherit'] });
  closeSync(fd);
  if (r.status !== 0) throw new Error(`The laptop did not answer "${request}".`);
}
function unpack(file) {
  const r = spawnSync(tarBin, ['-xf', file], { cwd: dir, stdio: 'inherit' });
  if (r.status !== 0) throw new Error(`${file} arrived damaged or empty. Check "ssh apollo-reader status".`);
  rmSync(path.join(dir, file));
}

fetch('status', 'status.txt');
fetch(`logs ${days}`, 'logs.txt');
fetch(args.includes('--raw') ? 'data raw' : 'data', 'data.tar.gz');
unpack('data.tar.gz');
if (args.includes('--photos')) {
  fetch('photos', 'photos.tar');
  unpack('photos.tar');
}
console.log(dir);

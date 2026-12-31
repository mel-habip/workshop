// Is the running app whole? The updater (scripts/fedora-common.sh) runs this after a restart and goes back to the
// previous version if not. An answering server is not enough: one broken screen file would leave the phone with a
// blank page and no "Update now" button to fix it with. So this fetches every file the app loads, checks that the
// scripts parse and that everything they import exists, and reads the main data. It changes nothing.
// Run: node --experimental-vm-modules scripts/health-check.mjs http://127.0.0.1:8787
// Exit code: 0 whole, 3 broken (the reason is printed), anything else: the check itself could not run.
import vm from 'node:vm';

const base = new URL(process.argv[2] || 'http://127.0.0.1:8787');
if (!vm.SourceTextModule) {
  console.log('Not checked: node needs --experimental-vm-modules.');
  process.exit(2);
}

async function get(path) {
  const res = await fetch(new URL(path, base), { signal: AbortSignal.timeout(15000) });
  const body = await res.text();
  if (!res.ok) throw new Error(`${path} answered ${res.status}`);
  if (!body) throw new Error(`${path} is empty`);
  return body;
}

const context = vm.createContext({});
const modules = new Map(); // path -> promise of the parsed module
const roots = new Set();
const resolve = (spec, from) => new URL(spec, new URL(from, base)).pathname;

function load(path) {
  if (!modules.has(path)) {
    modules.set(path, get(path).then((code) => {
      // Screens loaded later with import('...') are checked too.
      for (const [, spec] of code.matchAll(/\bimport\(\s*'([^']+)'\s*\)/g)) roots.add(resolve(spec, path));
      try {
        return new vm.SourceTextModule(code, { identifier: path, context });
      } catch (err) {
        throw new Error(`${path}: ${err.message}`);
      }
    }));
  }
  return modules.get(path);
}

try {
  const page = await get('/');
  for (const [, path] of page.matchAll(/<link\b[^>]*\bhref="(\/[^"]+)"/g)) await get(path);
  for (const [, path] of page.matchAll(/<script\b[^>]*\bsrc="(\/[^"]+)"/g)) roots.add(path);
  if (!roots.size) throw new Error('the start page loads no script');

  // Loading a module adds to the set while it is being walked; the loop reaches those too. Nothing is run.
  for (const root of roots) {
    const module = await load(root);
    if (module.status !== 'unlinked') continue;
    await module.link((spec, from) => load(resolve(spec, from.identifier)))
      .catch((err) => { throw new Error(`${root}: ${err.message}`); });
  }
  new vm.Script(await get('/sw.js'), { filename: '/sw.js' });

  const today = new Date().toISOString().slice(0, 10);
  for (const path of [
    '/api/status', '/api/settings', '/api/admin/update', '/api/admin/overview', `/api/food?date=${today}`, '/api/food/recent',
    '/api/food/favorites', `/api/food/history?end=${today}&days=7`, `/api/gym/overview?today=${today}`, '/api/exercises',
    '/api/workouts', '/api/routines', '/api/bodyweight', `/api/fasts?today=${today}&tz=0`, `/api/assistant?today=${today}`,
    '/api/notify', `/api/fun/state?today=${today}`, '/api/trading/summary',
  ]) await get(path);
} catch (err) {
  console.log(`The app is not whole: ${err.message}${err.cause ? ` (${err.cause.message})` : ''}`);
  process.exit(3);
}
console.log('The app is whole.');
process.exit(0);

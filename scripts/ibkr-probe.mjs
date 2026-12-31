// Asks the Interactive Brokers gateway on this computer for a few Toronto prices and says in plain words what works and what does not.
// Run on the laptop, after scripts/ibkr-setup.sh:   node scripts/ibkr-probe.mjs SHOP.TO RY.TO XIU.TO   (add --port 7497 for another port)
// Reads prices only, saves nothing, and may run while the app is running (it uses its own connection number).
import { IbkrClient, DEFAULT_PORT, explain } from '../server/trading/ibkr.js';

const args = process.argv.slice(2);
let port = Number(process.env.IBKR_PORT) || DEFAULT_PORT;
const at = args.indexOf('--port');
if (at >= 0) port = Number(args.splice(at, 2)[1]);
const symbols = args.length ? args.map((s) => s.toUpperCase()) : ['SHOP.TO', 'RY.TO', 'XIU.TO'];
if (!Number.isInteger(port) || port < 1 || port > 65535 || symbols.some((s) => !/^[A-Z][A-Z-]*\.TO$/.test(s))) {
  console.log('Usage: node scripts/ibkr-probe.mjs [--port 4002] SHOP.TO RY.TO XIU.TO   (Toronto symbols, ending in .TO)');
  process.exit(2);
}

const seen = new Map(); // code -> { message, symbols }
const client = new IbkrClient({
  port,
  clientId: 18,
  onNotice: ({ code, message, symbol }) => {
    const e = seen.get(code) ?? { message, symbols: new Set() };
    if (symbol) e.symbols.add(symbol);
    seen.set(code, e);
  },
});
const time = (unix) => new Date(unix * 1000).toLocaleString('en-CA', { timeZone: 'America/New_York', hour12: false });
const num = (n) => (n === null ? 'nothing' : n);
const results = { live: 0, delayed: 0, none: 0, untimed: 0, history: 0 };

console.log(`Asking the gateway at 127.0.0.1:${port} ...`);
try {
  await client.connect();
  const clock = await client.time();
  console.log(`Connected with a paper login. Protocol version ${client.serverVersion}. The gateway's clock: ${time(clock)} Toronto time (${Math.abs(clock - Date.now() / 1000).toFixed(0)} s off this computer's).`);
} catch (err) {
  console.log(`\nNo connection: ${err.message}`);
  console.log('Things to look at, in this order:');
  console.log('  sudo systemctl status mels-ibkr            is the gateway running?');
  console.log('  sudo journalctl -u mels-ibkr -n 60         what did it say while logging in?');
  for (const [code, e] of seen) console.log(`  IBKR code ${code}: ${e.message}`);
  process.exit(1);
}

for (const symbol of symbols) {
  console.log(`\n${symbol}`);
  try {
    const c = await client.contract(symbol);
    console.log(`  Found:   ${c.name || c.symbol} (${c.localSymbol}, ${c.primaryExch}, ${c.currency}, number ${c.conId})`);
  } catch (err) {
    results.none++;
    console.log(`  Found:   no. ${err.message}`);
    continue;
  }
  try {
    const q = await client.quote(symbol);
    results[q.type]++;
    if (!q.last_at) results.untimed++;
    console.log(`  Price:   ${q.last} CAD, ${q.type === 'live' ? 'LIVE' : 'DELAYED'}${q.frozen ? ' (last one of a closed market)' : ''}; buyers ${num(q.bid)}, sellers ${num(q.ask)}, close before ${num(q.close)}, open ${num(q.open)}`);
    console.log(`  Time:    ${q.last_at ? `${time(q.last_at)} Toronto time, ${((Date.now() / 1000 - q.last_at) / 60).toFixed(1)} minutes ago` : 'IBKR sent no time with it'}`);
  } catch (err) {
    results.none++;
    console.log(`  Price:   none. ${err.message}`);
  }
  try {
    const bars = await client.history(symbol, '1 M');
    if (bars.length) results.history++;
    console.log(`  History: ${bars.length ? bars.slice(-3).map((b) => `${b.date} closed at ${b.close}`).join(', ') : 'empty'}`);
  } catch (err) {
    console.log(`  History: none. ${err.message}`);
  }
}
client.close();

console.log('\nEverything the gateway reported:');
if (!seen.size) console.log('  nothing');
for (const [code, e] of [...seen].sort((a, b) => a[0] - b[0])) {
  console.log(`  ${code}${e.symbols.size ? ` (${[...e.symbols].join(', ')})` : ''}: ${explain(code, [...e.symbols][0], e.message)}\n      IBKR's words: ${e.message}`);
}

console.log('\nWhat this means:');
if (results.live) console.log('  Live Toronto prices work. The Canadian pot will trade like the US one.');
else if (results.delayed) console.log('  Delayed Toronto prices work. The Canadian pot will use them: an order fills at the price from when it was placed.');
else {
  console.log('  There are no Toronto prices over this connection, so the Canadian pot stays on end-of-day prices.');
  if (seen.has(10197)) console.log('  Reason: the same user is logged in somewhere else. Log out there and try again.');
  else if ([354, 10089, 10186].some((c) => seen.has(c))) console.log('  Reason: IBKR gives this login no Toronto prices, not even delayed ones. A TSX subscription, shared with the paper account, would be needed.');
  else console.log('  Try again while the Toronto market is open (9:30 to 16:00): outside those hours there may simply be nothing to send.');
}
if (results.untimed) console.log('  Some prices came without a time. The app then counts them as 20 minutes old.');
if (results.live + results.delayed && !results.history) console.log('  Price history does not work; the app keeps using the end-of-day source for that.');
process.exit(results.live + results.delayed ? 0 : 1);

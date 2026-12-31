// The only command the workshop-reader account can run over SSH (forced in its authorized_keys).
// It passes one of a few fixed words to the export service and copies the answer back. It reads no files itself.
import net from 'node:net';

const request = (process.env.SSH_ORIGINAL_COMMAND || 'status').trim();
if (!/^(status|data|data raw|photos|logs|logs [0-9]{1,3}|playbook)$/.test(request)) {
  process.stderr.write('Not allowed. This account only understands: status, data, data raw, photos, logs [days], playbook\n');
  process.exit(2);
}
// 'playbook' is the one request that carries text in: a new playbook for the paper trading bot, at most 20 KB on stdin.
const MAX_IN = 20_000;
const socket = net.connect({ path: '/run/workshop-read.sock', allowHalfOpen: true }, () => {
  if (request !== 'playbook') return socket.end(`${request}\n`);
  socket.write('playbook\n');
  let sent = 0;
  process.stdin.on('data', (chunk) => {
    sent += chunk.length;
    if (sent > MAX_IN) { process.stderr.write('That playbook is too long.\n'); process.exit(2); }
    socket.write(chunk);
  });
  process.stdin.on('end', () => socket.end());
});
socket.pipe(process.stdout);
socket.on('error', (e) => {
  process.stderr.write(`Could not reach the export service: ${e.message}\n`);
  process.exit(1);
});

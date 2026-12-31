// The only command the workshop-reader account can run over SSH (forced in its authorized_keys).
// It passes one of a few fixed words to the export service and copies the answer back. It reads no files itself.
import net from 'node:net';

const request = (process.env.SSH_ORIGINAL_COMMAND || 'status').trim();
if (!/^(status|data|data raw|photos|logs|logs [0-9]{1,3})$/.test(request)) {
  process.stderr.write('Not allowed. This account only understands: status, data, data raw, photos, logs [days]\n');
  process.exit(2);
}
const socket = net.connect({ path: '/run/workshop-read.sock', allowHalfOpen: true }, () => socket.end(`${request}\n`));
socket.pipe(process.stdout);
socket.on('error', (e) => {
  process.stderr.write(`Could not reach the export service: ${e.message}\n`);
  process.exit(1);
});

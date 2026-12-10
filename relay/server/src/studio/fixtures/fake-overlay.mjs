// A stand-in for CTD Overlay in the supervisor's tests: serves GET /healthz on SKP_PORT and writes
// JSON log lines like Overlay's. FAKE_MODE: "serve" (default) keeps running; "crash" exits 1 after
// FAKE_AFTER_MS; "config" exits 78 (a configuration error) at once; "stubborn" ignores SIGTERM.
import http from 'node:http';

const mode = process.env.FAKE_MODE || 'serve';
const log = (level, msg, context) => process.stdout.write(`${JSON.stringify({ ts: new Date().toISOString(), level, msg, component: 'fake', ...(context ? { context } : {}) })}\n`);

if (mode === 'config') {
  process.stderr.write('skp: configuration error: a test\n');
  process.exit(78);
}

const env = Object.fromEntries(Object.entries(process.env).filter(([k]) => k.startsWith('SKP_') || k.startsWith('FAKE_') || k === 'RELAY_SECRET'));
log('info', 'starting', { env });
process.stdout.write('not json at all\n');
process.stderr.write('a line on stderr\n');

const server = http.createServer((req, res) => {
  res.writeHead(req.url === '/healthz' ? 200 : 404, { 'content-type': 'text/plain' });
  res.end(req.url === '/healthz' ? 'ok' : 'no');
});
server.listen(Number(process.env.SKP_PORT), '127.0.0.1', () => log('warn', 'listening', { port: server.address().port }));

if (mode === 'crash') setTimeout(() => process.exit(1), Number(process.env.FAKE_AFTER_MS || 0));
if (mode === 'stubborn') {
  process.on('SIGTERM', () => log('info', 'ignoring SIGTERM'));
} else {
  process.on('SIGTERM', () => {
    log('info', 'stopping');
    server.close();
    process.exit(0);
  });
}

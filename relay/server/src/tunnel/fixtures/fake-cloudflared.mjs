// A stand-in for cloudflared in tests (supervisor.test.ts): no network. It behaves according to a
// `mode` inside the tunnel token it gets in TUNNEL_TOKEN (base64 JSON, like a real token), so the
// test also checks the token arrives through the environment. It prints JSON lines like
// `cloudflared --output json`, including lines that contain the token, to check redaction.

const raw = process.env.TUNNEL_TOKEN ?? '';
let token = {};
try {
  token = JSON.parse(Buffer.from(raw, 'base64').toString('utf8'));
} catch {
  // not a token
}
const mode = token.mode ?? 'ok';
const port = token.port ?? 8090;
const out = (o) => process.stderr.write(`${JSON.stringify({ time: new Date().toISOString(), ...o })}\n`);

// What the supervisor passed: argv and which variables it let through (names only).
out({ level: 'debug', message: `fake argv ${JSON.stringify(process.argv.slice(2))}` });
out({ level: 'debug', message: `fake env ${JSON.stringify(Object.keys(process.env).sort())}` });
out({ level: 'info', message: 'Version 2026.11.2 (Checksum 0000)' });
out({ level: 'info', message: `Settings: map[no-autoupdate:true output:json token:${raw}]` });
out({ level: 'error', message: `something echoed the token ${raw} and its secret ${token.s ?? ''}` });

const stayAlive = () => {
  const t = setInterval(() => {}, 1000);
  process.on('SIGTERM', () => {
    clearInterval(t);
    out({ level: 'info', connIndex: 0, ip: '198.51.100.1', message: 'Unregistered tunnel connection' });
    process.exit(0);
  });
};

switch (mode) {
  case 'ok':
  case 'wrong-port': {
    out({ level: 'info', connIndex: 0, location: 'ams05', ip: '198.51.100.1', protocol: 'quic', message: 'Registered tunnel connection' });
    out({ level: 'info', connIndex: 1, location: 'fra08', ip: '198.51.100.2', protocol: 'quic', message: 'Registered tunnel connection' });
    out({ level: 'info', connIndex: 2, location: 'ams05', ip: '198.51.100.3', protocol: 'quic', message: 'Registered tunnel connection' });
    const service = mode === 'ok' ? `http://localhost:${port}` : 'https://localhost:8443';
    const config = { ingress: [{ hostname: 'relay.example.com', originRequest: {}, service }, { service: 'http_status:404' }], 'warp-routing': { enabled: false } };
    out({ level: 'info', version: 3, config: JSON.stringify(config), message: 'Updated to new configuration' });
    out({ level: 'error', connIndex: 2, error: 'timeout: no recent network activity', message: 'Connection terminated' });
    stayAlive();
    break;
  }
  case 'crash':
    out({ level: 'error', connIndex: 0, error: 'boom', message: 'Serve tunnel error' });
    process.exit(3);
    break;
  case 'unauthorized':
    out({ level: 'error', connIndex: 0, error: 'Unauthorized: Invalid tunnel secret', message: 'Register tunnel error from server side' });
    stayAlive();
    break;
  case 'offline':
    out({ level: 'error', event: 0, error: 'lookup _v2-origintunneld._tcp.argotunnel.com: no such host', message: 'edge discovery: error looking up Cloudflare edge IPs: the DNS query failed' });
    stayAlive();
    break;
  default:
    process.stderr.write('Provided Tunnel token is not valid.\nSee \'cloudflared tunnel run --help\'.\n');
    process.exit(1);
}

// The tunnel supervisor with a fake cloudflared (fixtures/fake-cloudflared.mjs, a real child process,
// no network): arguments and environment (the token never on the command line), status from the
// log (connecting → connected with edge locations, Cloudflare's routes, a wrong service port, a bad
// or refused token, no network), redaction in every log line and status, restart with backoff, stop.

import { spawn as nodeSpawn } from 'node:child_process';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterEach, describe, expect, it } from 'vitest';
import type { TunnelStatus } from '../../../shared/tunnel.js';
import type { SpawnFn } from '../media/process-utils.js';
import { captureLogger } from '../media/test-helpers.js';
import { parseCloudflaredLine, ingressRules } from './cloudflared-log.js';
import {
  cloudflaredArgs,
  cloudflaredEnv,
  createTunnelSupervisor,
  redactTunnelText,
  serviceReachesPort,
  tokenSecrets,
  type TunnelSupervisor,
} from './supervisor.js';

const FAKE = path.join(path.dirname(fileURLToPath(import.meta.url)), 'fixtures', 'fake-cloudflared.mjs');
const SECRET = 'c2VjcmV0LXNlY3JldC1zZWNyZXQtc2VjcmV0LTAxMjM0';

/** A token shaped like Cloudflare's (base64 JSON: account, tunnel id, secret), with the fake's mode. */
function token(mode: string, extra: Record<string, unknown> = {}): string {
  return Buffer.from(JSON.stringify({ a: '0123456789abcdef0123456789abcdef', t: '00000000-0000-4000-8000-000000000001', s: SECRET, mode, ...extra })).toString('base64');
}

const spawned: { command: string; args: readonly string[]; env: NodeJS.ProcessEnv | undefined }[] = [];
/** Runs the fake with Node instead of the cloudflared binary (same args and env). */
const fakeSpawn: SpawnFn = (command, args, options) => {
  spawned.push({ command, args, env: options.env });
  return nodeSpawn(process.execPath, [FAKE, ...args], options);
};

let sup: TunnelSupervisor | null = null;
afterEach(async () => {
  await sup?.stop();
  sup = null;
  spawned.length = 0;
});

async function until(check: () => boolean, ms = 10_000): Promise<void> {
  const end = Date.now() + ms;
  while (!check()) {
    if (Date.now() > end) throw new Error('timed out');
    await new Promise((r) => setTimeout(r, 20));
  }
}

function make(opts: { restartMinMs?: number; env?: NodeJS.ProcessEnv; binaryExists?: (bin: string) => Promise<boolean> } = {}) {
  const cap = captureLogger();
  sup = createTunnelSupervisor(
    { log: cap.log, bin: '/opt/ctd/tools/cloudflared', originPort: 8090 },
    {
      spawn: fakeSpawn,
      env: opts.env ?? { PATH: '/usr/bin', HOME: '/home/ctd', MASTER_KEY: 'k'.repeat(64), TUNNEL_URL: 'http://localhost:1' },
      binaryExists: opts.binaryExists ?? (async () => true),
      restartMinMs: opts.restartMinMs ?? 50,
      restartMaxMs: 200,
      stopGraceMs: 2_000,
    },
  );
  return { sup, logs: cap.text };
}

function expectNoSecret(text: string, tok: string): void {
  expect(text).not.toContain(tok);
  expect(text).not.toContain(SECRET);
}

describe('cloudflared arguments and environment', () => {
  it('runs the remotely managed tunnel with JSON logs, no auto-update, loopback metrics; the token is not an argument', () => {
    expect(cloudflaredArgs()).toEqual(['tunnel', '--no-autoupdate', '--output', 'json', '--loglevel', 'info', '--metrics', '127.0.0.1:0', 'run']);
    expect(cloudflaredArgs().join(' ')).not.toMatch(/token/i);
  });

  it("passes the token in TUNNEL_TOKEN and only a few system variables, never Relay's own", () => {
    const env = cloudflaredEnv({ PATH: '/usr/bin', HOME: '/h', HTTPS_PROXY: 'http://proxy.example.com:3128', MASTER_KEY: 'x', TUNNEL_URL: 'y', DATA_DIR: '/data' }, 'tok');
    expect(env).toEqual({ PATH: '/usr/bin', HOME: '/h', HTTPS_PROXY: 'http://proxy.example.com:3128', TUNNEL_TOKEN: 'tok' });
  });

  it('redacts the token, its secret and token-shaped values', () => {
    const tok = token('ok');
    const secrets = tokenSecrets(tok);
    expect(secrets).toEqual([tok, SECRET]);
    const line = `cloudflared tunnel run --token ${tok} TUNNEL_TOKEN=${tok} Settings: map[token:${tok}] secret ${SECRET} other eyJhIjoiMDEyMzQ1Njc4OWFiY2RlZjAxMjM0NTY3ODlhYmNkZWYi`;
    const out = redactTunnelText(line, secrets);
    expectNoSecret(out, tok);
    expect(out).not.toContain('eyJhIjoi');
    expect(out).toContain('--token [redacted]');
  });

  it('knows which services are Relay’s tunnel port', () => {
    expect(serviceReachesPort('http://localhost:8090', 8090)).toBe(true);
    expect(serviceReachesPort('http://127.0.0.1:8090', 8090)).toBe(true);
    expect(serviceReachesPort('http://[::1]:8090/', 8090)).toBe(true);
    expect(serviceReachesPort('https://localhost:8443', 8090)).toBe(false);
    expect(serviceReachesPort('http://localhost:8080', 8090)).toBe(false);
    expect(serviceReachesPort('http://192.168.1.20:8090', 8090)).toBe(false);
    expect(serviceReachesPort('http_status:404', 8090)).toBe(false);
  });
});

describe("cloudflared's log", () => {
  it('reads connections, configuration, version and problems', () => {
    expect(parseCloudflaredLine('{"level":"info","connIndex":1,"location":"fra08","message":"Registered tunnel connection"}')?.event).toEqual({
      kind: 'connected',
      index: 1,
      location: 'fra08',
    });
    expect(parseCloudflaredLine('{"level":"info","connIndex":1,"message":"Unregistered tunnel connection"}')?.event).toEqual({ kind: 'disconnected', index: 1 });
    expect(parseCloudflaredLine('{"level":"error","connIndex":3,"error":"x","message":"Connection terminated"}')?.event).toEqual({ kind: 'disconnected', index: 3 });
    expect(parseCloudflaredLine('{"level":"info","message":"Version 2026.11.2 (Checksum abc)"}')?.event).toEqual({ kind: 'version', version: '2026.11.2' });
    expect(parseCloudflaredLine('Provided Tunnel token is not valid.')?.event).toEqual({ kind: 'bad-token' });
    expect(parseCloudflaredLine('{"level":"error","error":"Unauthorized: Invalid tunnel secret","message":"Register tunnel error from server side"}')?.event).toEqual({
      kind: 'unauthorized',
    });
    expect(parseCloudflaredLine('{"level":"error","error":"no such host","message":"edge discovery: error looking up Cloudflare edge IPs: the DNS query failed"}')?.event?.kind).toBe(
      'unreachable',
    );
    expect(parseCloudflaredLine('not json at all')?.event).toBeNull();
    expect(parseCloudflaredLine('{"level":"info"')?.event).toBeNull();
    expect(parseCloudflaredLine('')).toBeNull();
  });

  it('reads the public hostnames of the remote configuration, ignoring the catch-all and junk', () => {
    const config = JSON.stringify({
      ingress: [
        { hostname: 'Relay.Example.com', service: 'http://localhost:8090' },
        { hostname: 'obs.example.com', service: 'https://localhost:8443', originRequest: { noTLSVerify: true } },
        { service: 'http_status:404' },
        { hostname: 42, service: 'x' },
      ],
    });
    expect(ingressRules(config)).toEqual([
      { hostname: 'relay.example.com', service: 'http://localhost:8090' },
      { hostname: 'obs.example.com', service: 'https://localhost:8443' },
    ]);
    expect(ingressRules('{nope')).toEqual([]);
    expect(ingressRules('{"ingress":"x"}')).toEqual([]);
  });
});

describe('tunnel supervisor (fake cloudflared)', () => {
  it('is off without a token and starts nothing', async () => {
    const { sup: s } = make();
    await s.apply(null);
    expect(s.status()).toMatchObject({ state: 'off', connections: 0, originUrl: 'http://localhost:8090' });
    expect(spawned).toHaveLength(0);
  });

  it('starts cloudflared with the token in its environment only, reports connected with edge locations and the routes', async () => {
    const tok = token('ok');
    const { sup: s, logs } = make();
    await s.apply(tok);
    await until(() => s.status().state === 'connected' && s.status().routes.length > 0 && s.status().connections === 2);
    const st: TunnelStatus = s.status();
    expect(st).toMatchObject({ state: 'connected', connections: 2, locations: ['ams05', 'fra08'], version: '2026.11.2', message: null });
    expect(st.routes).toEqual([{ hostname: 'relay.example.com', service: 'http://localhost:8090', reachesRelay: true }]);

    expect(spawned).toHaveLength(1);
    expect(spawned[0]!.command).toBe('/opt/ctd/tools/cloudflared');
    expect(spawned[0]!.args).toEqual(cloudflaredArgs());
    expect(spawned[0]!.args.join(' ')).not.toContain(tok);
    expect(spawned[0]!.env?.TUNNEL_TOKEN).toBe(tok);
    expect(spawned[0]!.env?.MASTER_KEY).toBeUndefined();
    expect(spawned[0]!.env?.TUNNEL_URL).toBeUndefined();
    // The fake printed its argv and the env names it got.
    expect(logs()).toContain('fake env [\\"HOME\\",\\"PATH\\",\\"TUNNEL_TOKEN\\"]');
    // The fake echoed the token and its secret in several lines: none reaches the log or the status.
    expect(logs()).toContain('something echoed the token [redacted]');
    expectNoSecret(logs(), tok);
    expectNoSecret(JSON.stringify(s.status()), tok);

    // Applying the same token again doesn't restart it.
    await s.apply(tok);
    expect(spawned).toHaveLength(1);

    await s.stop();
    expect(s.running()).toBe(false);
    expect(s.status()).toMatchObject({ state: 'off', connections: 0 });
  });

  it('says so when the public hostname points somewhere else than the tunnel port', async () => {
    const { sup: s } = make();
    await s.apply(token('wrong-port'));
    await until(() => s.status().routes.length > 0);
    expect(s.status().state).toBe('connected');
    expect(s.status().routes[0]).toMatchObject({ hostname: 'relay.example.com', reachesRelay: false });
    expect(s.status().message).toContain("Change that public hostname's service to http://localhost:8090");
  });

  it('a refused token is an error in plain words; the process keeps trying (cloudflared retries itself)', async () => {
    const tok = token('unauthorized');
    const { sup: s, logs } = make();
    await s.apply(tok);
    await until(() => s.status().state === 'error');
    expect(s.status().message).toMatch(/Cloudflare refused the tunnel token/);
    expect(s.running()).toBe(true);
    expectNoSecret(logs(), tok);
  });

  it('no network: still connecting, with the reason', async () => {
    const { sup: s } = make();
    await s.apply(token('offline'));
    await until(() => (s.status().message ?? '').startsWith("Can't reach Cloudflare"));
    expect(s.status().state).toBe('connecting');
  });

  it('an invalid token stops it for good (until a new token is saved)', async () => {
    const { sup: s } = make({ restartMinMs: 10 });
    await s.apply(token('bad'));
    await until(() => s.status().state === 'error' && !s.running());
    await new Promise((r) => setTimeout(r, 150));
    expect(spawned).toHaveLength(1);
    expect(s.status().message).toMatch(/doesn't accept this tunnel token/);
    // A new token starts it again.
    await s.apply(token('ok'));
    await until(() => s.status().state === 'connected');
    expect(spawned).toHaveLength(2);
  });

  it('restarts with backoff when cloudflared exits', async () => {
    const tok = token('crash');
    const { sup: s, logs } = make({ restartMinMs: 300 });
    await s.apply(tok);
    await until(() => s.status().state === 'error');
    expect(s.status().message).toMatch(/cloudflared stopped \(exit code 3\); restarting in 1 s/);
    await until(() => spawned.length >= 2);
    expect(logs()).toContain('cloudflared exited; restarting');
    expectNoSecret(logs(), tok);
    await s.stop();
    const n = spawned.length;
    await new Promise((r) => setTimeout(r, 300));
    expect(spawned.length).toBe(n); // stop() cancels the pending restart
  });

  it('a new token restarts it; removing the token stops it', async () => {
    const { sup: s } = make();
    await s.apply(token('ok'));
    await until(() => s.status().state === 'connected');
    await s.apply(token('ok', { port: 9999 }));
    await until(() => s.status().state === 'connected' && s.status().routes.length > 0);
    expect(spawned).toHaveLength(2);
    expect(s.status().routes[0]).toMatchObject({ service: 'http://localhost:9999', reachesRelay: false });
    await s.apply(null);
    expect(s.running()).toBe(false);
    expect(s.status().state).toBe('off');
  });

  it('cloudflared missing: an error saying how to install it, nothing spawned', async () => {
    const { sup: s } = make({ binaryExists: async () => false });
    await s.apply(token('ok'));
    expect(s.status()).toMatchObject({ state: 'error' });
    expect(s.status().message).toMatch(/cloudflared was not found .*setup-tools/);
    expect(spawned).toHaveLength(0);
  });
});

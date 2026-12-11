// Settings → Remote access (Relay Pro §5): the tunnel token is stored encrypted, write-only (never
// returned, logged or audited), TUNNEL_TOKEN wins; nothing runs or listens without a token (default
// behaviour unchanged); the public address every outside link uses (QR connect, approve links) is
// the setting, else the tunnel's hostname, else the old PUBLIC_HOST / public IP rule.

import crypto from 'node:crypto';
import http from 'node:http';
import net from 'node:net';
import cookie from '@fastify/cookie';
import Fastify, { type FastifyInstance } from 'fastify';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { CSRF_HEADER, SESSION_COOKIE, type AppSettings, type ConnectOfferResponse } from '../../../shared/api.js';
import type { RemoteAccessResponse, TunnelRoute, TunnelStatus } from '../../../shared/tunnel.js';
import type { Role } from '../../../shared/types.js';
import { createLanHandler } from '../api/lan.js';
import { createTestApi, type TestApi } from '../api/test-helpers.js';
import type { AppConfig } from '../config.js';
import { openDatabase, type Db } from '../db/database.js';
import { createRepos } from '../db/repos.js';
import authPlugin from '../http/auth-plugin.js';
import { captureLogger } from '../media/test-helpers.js';
import { createSecretBox } from '../security/secretbox.js';
import type { AppServices, LanHandler, Repos } from '../services.js';
import { createTunnelListener, type TunnelListener } from './listener.js';
import { mediaHostname, publicBaseUrlFn, resolvePublicAddress, tunnelHostnameFrom } from './public-url.js';
import { bindRemoteAccess, parseTunnelToken, RemoteAccess, TUNNEL_SECRET_KEY, TUNNEL_SECRET_SCOPE } from './remote-access.js';
import remoteAccessRoutes from './routes.js';
import type { TunnelSupervisor } from './supervisor.js';
import { markTunnelRequest, tunnelTrustPlugin } from './trust.js';

const SECRET = 'c2VjcmV0LXNlY3JldC1zZWNyZXQtc2VjcmV0LTAxMjM0';
const TOKEN = Buffer.from(JSON.stringify({ a: '0123456789abcdef0123456789abcdef', t: '00000000-0000-4000-8000-000000000001', s: SECRET })).toString('base64');
const OTHER = Buffer.from(JSON.stringify({ a: 'fedcba9876543210fedcba9876543210', t: '00000000-0000-4000-8000-000000000002', s: 'b3RoZXItc2VjcmV0LW90aGVyLXNlY3JldC0wMTIzNDU2' })).toString('base64');

/** An in-memory supervisor: records what it was asked to run; Cloudflare's routes set by the test. */
function fakeSupervisor() {
  const calls: (string | null)[] = [];
  let token: string | null = null;
  let routes: TunnelRoute[] = [];
  const sup: TunnelSupervisor & { calls: typeof calls; setRoutes(r: TunnelRoute[]): void } = {
    calls,
    setRoutes(r) {
      routes = r;
    },
    async apply(t) {
      calls.push(t);
      token = t;
    },
    async stop() {
      token = null;
    },
    status(): TunnelStatus {
      return {
        state: token ? 'connected' : 'off',
        connections: token ? 2 : 0,
        locations: token ? ['ams05', 'fra08'] : [],
        message: null,
        routes: token ? routes : [],
        originUrl: 'http://localhost:8090',
        version: null,
        since: new Date(0).toISOString(),
      };
    },
    running: () => token !== null,
  };
  return sup;
}

function fakeListeners() {
  const opened: number[] = [];
  let open = 0;
  const make = (): TunnelListener => ({
    async listen() {
      open++;
      opened.push(open);
      return 8090;
    },
    async close() {
      open--;
    },
  });
  return { make, opened, isOpen: () => open > 0 };
}

interface Rig {
  app: FastifyInstance;
  db: Db;
  repos: Repos;
  remote: RemoteAccess;
  sup: ReturnType<typeof fakeSupervisor>;
  listeners: ReturnType<typeof fakeListeners>;
  logs: () => string;
  services: AppServices;
}

async function rig(opts: { envToken?: string | null; storedToken?: string; tlsMode?: AppConfig['tlsMode'] } = {}): Promise<Rig> {
  const db = openDatabase(':memory:');
  const repos = createRepos(db, createSecretBox(crypto.randomBytes(32)));
  const cap = captureLogger();
  const sup = fakeSupervisor();
  const listeners = fakeListeners();
  const remote = new RemoteAccess(
    { log: cap.log, secrets: repos.secrets.scoped(TUNNEL_SECRET_SCOPE), envToken: opts.envToken ?? null, port: 8090, bin: 'cloudflared' },
    { supervisor: sup, listener: listeners.make },
  );
  const config = { tlsMode: opts.tlsMode ?? 'auto', webPort: 8443, httpPort: 8080, publicPort: 443, publicHost: null, publicIp: null, version: '9.9.9' } as unknown as AppConfig;
  const appSettings = (): AppSettings => ({ publicBaseUrl: '', ingestHost: '', disconnectGraceSec: 15, ...repos.settings.get<Partial<AppSettings>>('app', {}) });
  const services = {
    config,
    log: cap.log,
    repos,
    tls: { mode: config.tlsMode, status: () => ({ publicIp: '203.0.113.7', fingerprint256: null }) },
    appSettings,
    publicBaseUrl: publicBaseUrlFn({ setting: () => appSettings().publicBaseUrl, tunnelHostname: () => remote.tunnelHostname(), config, publicIp: () => '203.0.113.7' }),
  } as unknown as AppServices;
  bindRemoteAccess(services, remote);
  if (opts.storedToken) await repos.secrets.scoped(TUNNEL_SECRET_SCOPE).set(TUNNEL_SECRET_KEY, opts.storedToken);
  await remote.start({ request: () => {}, upgrade: () => {} });
  const app = Fastify();
  await app.register(cookie);
  await app.register(tunnelTrustPlugin);
  await app.register(authPlugin, { services });
  await app.register(remoteAccessRoutes, { services });
  await app.ready();
  const made: Rig = { app, db, repos, remote, sup, listeners, logs: cap.text, services };
  rigs.push(made);
  return made;
}

let users = 0;
function login(r: Rig, role: Role = 'admin') {
  const user = r.repos.users.create({ username: `${role}${++users}`, passwordHash: 'x', role });
  const { record, token } = r.repos.authSessions.create(user.id, { ip: null, userAgent: null });
  return { cookie: `${SESSION_COOKIE}=${token}`, csrf: record.csrfToken };
}

function call(r: Rig, method: 'GET' | 'PUT' | 'DELETE', url: string, payload?: object, role: Role = 'admin') {
  const s = login(r, role);
  return r.app.inject({ method, url, headers: { cookie: s.cookie, [CSRF_HEADER]: s.csrf }, ...(payload ? { payload } : {}) });
}

function rawSecretRows(db: Db): string {
  return JSON.stringify(db.prepare('SELECT scope, key, value FROM secrets').all());
}

const rigs: Rig[] = [];
let r: Rig;
afterEach(async () => {
  for (const done of rigs.splice(0)) {
    await done.app.close();
    await done.remote.stop();
    done.db.close();
  }
});

describe('tunnel token', () => {
  it('accepts the token or the whole command from the dashboard; refuses anything else', () => {
    expect(parseTunnelToken(TOKEN)).toBe(TOKEN);
    expect(parseTunnelToken(`  sudo cloudflared service install ${TOKEN}\n`)).toBe(TOKEN);
    expect(parseTunnelToken(`cloudflared tunnel run --token ${TOKEN}`)).toBe(TOKEN);
    expect(() => parseTunnelToken('')).toThrow(/Paste the tunnel token/);
    expect(() => parseTunnelToken('hunter2 hunter2')).toThrow(/doesn't look like a tunnel token/);
    expect(() => parseTunnelToken(Buffer.from('{"a":"x"}').toString('base64'))).toThrow(/Cloudflare tunnel token/);
    expect(() => parseTunnelToken('x'.repeat(5000))).toThrow(/longer than any tunnel token/);
  });
});

describe('Settings → Remote access', () => {
  beforeEach(async () => {
    r = await rig();
  });

  it('with no token: nothing listens, nothing runs, the public address is the old one', async () => {
    expect(r.listeners.opened).toEqual([]);
    expect(r.sup.calls.every((c) => c === null)).toBe(true);
    expect(r.remote.wantsTunnel()).toBe(false);
    const res = await call(r, 'GET', '/api/remote-access');
    expect(res.statusCode).toBe(200);
    expect(res.headers['cache-control']).toBe('no-store');
    expect(res.json<RemoteAccessResponse>()).toMatchObject({
      tokenSet: false,
      tokenSource: null,
      publicAddress: '',
      effectivePublicAddress: 'https://203.0.113.7',
      effectiveSource: 'ip',
      letsEncryptSkipped: false,
      status: { state: 'off' },
    });
  });

  it('saving a token: stored encrypted, never returned, logged or audited; the tunnel starts', async () => {
    const res = await call(r, 'PUT', '/api/remote-access/token', { token: `cloudflared service install ${TOKEN}` });
    expect(res.statusCode, res.body).toBe(200);
    expect(res.body).not.toContain(TOKEN);
    expect(res.body).not.toContain(SECRET);
    expect(res.json<RemoteAccessResponse>()).toMatchObject({ tokenSet: true, tokenSource: 'settings', letsEncryptSkipped: true, status: { state: 'connected' } });

    // Encrypted at rest: the row exists, its value is ciphertext.
    expect(await r.repos.secrets.scoped(TUNNEL_SECRET_SCOPE).get(TUNNEL_SECRET_KEY)).toBe(TOKEN);
    const rows = rawSecretRows(r.db);
    expect(rows).toContain(`"scope":"${TUNNEL_SECRET_SCOPE}"`);
    expect(rows).not.toContain(TOKEN);
    expect(rows).not.toContain(SECRET);

    expect(r.sup.calls.at(-1)).toBe(TOKEN);
    expect(r.listeners.isOpen()).toBe(true);
    const get = await call(r, 'GET', '/api/remote-access');
    expect(get.body).not.toContain(TOKEN);
    const audit = JSON.stringify(r.repos.audit.list({ limit: 20 }));
    expect(audit).toContain('remote_access.token.set');
    expect(audit).not.toContain(TOKEN);
    expect(r.logs()).not.toContain(TOKEN);

    // Replace, then remove: the tunnel stops and the listener closes.
    expect((await call(r, 'PUT', '/api/remote-access/token', { token: OTHER })).statusCode).toBe(200);
    expect(r.sup.calls.at(-1)).toBe(OTHER);
    expect(JSON.stringify(r.repos.audit.list({ limit: 20 }))).toContain('remote_access.token.replace');
    const del = await call(r, 'DELETE', '/api/remote-access/token');
    expect(del.json<RemoteAccessResponse>()).toMatchObject({ tokenSet: false, status: { state: 'off' } });
    expect(await r.repos.secrets.scoped(TUNNEL_SECRET_SCOPE).get(TUNNEL_SECRET_KEY)).toBeNull();
    expect(r.sup.calls.at(-1)).toBeNull();
    expect(r.listeners.isOpen()).toBe(false);
  });

  it('a bad token is refused and nothing is stored', async () => {
    const res = await call(r, 'PUT', '/api/remote-access/token', { token: 'not a token' });
    expect(res.statusCode).toBe(400);
    expect(res.json()).toMatchObject({ code: 'invalid' });
    expect(rawSecretRows(r.db)).not.toContain(`"scope":"${TUNNEL_SECRET_SCOPE}"`);
    expect((await call(r, 'PUT', '/api/remote-access/token', { nope: 1 })).statusCode).toBe(400);
  });

  it('is admin only', async () => {
    expect((await call(r, 'GET', '/api/remote-access', undefined, 'operator')).statusCode).toBe(403);
    expect((await call(r, 'PUT', '/api/remote-access/token', { token: TOKEN }, 'operator')).statusCode).toBe(403);
    expect((await r.app.inject({ method: 'GET', url: '/api/remote-access' })).statusCode).toBe(401);
  });

  it("the public address: the tunnel's hostname by itself, the setting over it", async () => {
    await call(r, 'PUT', '/api/remote-access/token', { token: TOKEN });
    // Before Cloudflare sent its configuration: the old rule.
    expect(r.services.publicBaseUrl()).toBe('https://203.0.113.7');
    r.sup.setRoutes([
      { hostname: '*.example.com', service: 'http://localhost:8090', reachesRelay: true },
      { hostname: 'obs.example.com', service: 'https://localhost:8443', reachesRelay: false },
      { hostname: 'relay.example.com', service: 'http://localhost:8090', reachesRelay: true },
    ]);
    expect(r.services.publicBaseUrl()).toBe('https://relay.example.com');
    expect((await call(r, 'GET', '/api/remote-access')).json<RemoteAccessResponse>()).toMatchObject({
      effectivePublicAddress: 'https://relay.example.com',
      effectiveSource: 'tunnel',
    });

    const put = await call(r, 'PUT', '/api/remote-access', { publicAddress: 'https://stream.example.com/' });
    expect(put.json<RemoteAccessResponse>()).toMatchObject({ publicAddress: 'https://stream.example.com', effectivePublicAddress: 'https://stream.example.com', effectiveSource: 'setting' });
    expect(r.repos.settings.get<Partial<AppSettings>>('app', {}).publicBaseUrl).toBe('https://stream.example.com');
    expect((await call(r, 'PUT', '/api/remote-access', { publicAddress: 'ftp://x' })).statusCode).toBe(400);
    await call(r, 'PUT', '/api/remote-access', { publicAddress: '' });
    expect(r.services.publicBaseUrl()).toBe('https://relay.example.com');

    // Without a token the tunnel's hostname no longer counts.
    await call(r, 'DELETE', '/api/remote-access/token');
    expect(r.services.publicBaseUrl()).toBe('https://203.0.113.7');
  });
});

describe('TUNNEL_TOKEN', () => {
  it('wins over the saved token; the web UI cannot change or remove it', async () => {
    // A token saved earlier in Settings is ignored while TUNNEL_TOKEN is set.
    r = await rig({ envToken: OTHER, storedToken: TOKEN });
    expect(r.sup.calls.at(-1)).toBe(OTHER);
    expect(r.listeners.isOpen()).toBe(true);
    const get = (await call(r, 'GET', '/api/remote-access')).json<RemoteAccessResponse>();
    expect(get).toMatchObject({ tokenSet: true, tokenSource: 'env' });
    expect(JSON.stringify(get)).not.toContain(OTHER);
    const put = await call(r, 'PUT', '/api/remote-access/token', { token: TOKEN });
    expect(put.statusCode).toBe(409);
    expect(put.json()).toMatchObject({ code: 'env_managed' });
    expect((await call(r, 'DELETE', '/api/remote-access/token')).statusCode).toBe(409);
    expect(r.sup.calls.at(-1)).toBe(OTHER);
  });

  it('TLS_MODE other than auto: Let’s Encrypt is not said to be skipped', async () => {
    r = await rig({ envToken: OTHER, tlsMode: 'letsencrypt' });
    expect((await call(r, 'GET', '/api/remote-access')).json<RemoteAccessResponse>().letsEncryptSkipped).toBe(false);
  });
});

describe('public address rules', () => {
  const config = { tlsMode: 'auto', webPort: 8443, publicHost: null, publicPort: 443 } as const;

  it('without a setting or a tunnel: exactly the rule from before (PUBLIC_HOST, public IP, PUBLIC_PORT, TLS_MODE=off)', () => {
    expect(resolvePublicAddress({ setting: '', tunnelHostname: null, config, publicIp: '203.0.113.7' })).toEqual({ url: 'https://203.0.113.7', source: 'ip' });
    expect(resolvePublicAddress({ setting: '', tunnelHostname: null, config: { ...config, publicPort: 30443 }, publicIp: '2001:db8::7' }).url).toBe('https://[2001:db8::7]:30443');
    expect(resolvePublicAddress({ setting: '', tunnelHostname: null, config: { ...config, publicHost: 'stream.example.com' }, publicIp: '203.0.113.7' }).url).toBe('https://stream.example.com');
    expect(resolvePublicAddress({ setting: '', tunnelHostname: null, config, publicIp: null }).url).toBe('https://localhost');
    expect(resolvePublicAddress({ setting: '', tunnelHostname: null, config: { ...config, tlsMode: 'off' }, publicIp: '203.0.113.7' }).url).toBe('http://localhost:8443');
  });

  it('the setting first, then the tunnel', () => {
    expect(resolvePublicAddress({ setting: 'https://stream.example.com/', tunnelHostname: 'relay.example.com', config, publicIp: '203.0.113.7' })).toEqual({
      url: 'https://stream.example.com',
      source: 'setting',
    });
    expect(resolvePublicAddress({ setting: '', tunnelHostname: 'relay.example.com', config: { ...config, tlsMode: 'off' }, publicIp: null })).toEqual({
      url: 'https://relay.example.com',
      source: 'tunnel',
    });
  });

  it("the tunnel's hostname: one reaching Relay first, never a wildcard", () => {
    expect(tunnelHostnameFrom([])).toBeNull();
    expect(tunnelHostnameFrom([{ hostname: '*.example.com', service: 'http://localhost:8090', reachesRelay: true }])).toBeNull();
    expect(
      tunnelHostnameFrom([
        { hostname: 'obs.example.com', service: 'https://localhost:8443', reachesRelay: false },
        { hostname: 'relay.example.com', service: 'http://localhost:8090', reachesRelay: true },
      ]),
    ).toBe('relay.example.com');
    expect(tunnelHostnameFrom([{ hostname: 'obs.example.com', service: 'https://localhost:8443', reachesRelay: false }])).toBe('obs.example.com');
  });

  it('RTMP/SRT hosts never come from the tunnel: LAN_HTTP_HOST, else the public IP', () => {
    const raw = new http.IncomingMessage(new net.Socket());
    expect(mediaHostname({ raw, hostname: 'nas.local' }, '203.0.113.7', {})).toBe('nas.local');
    markTunnelRequest(raw);
    expect(mediaHostname({ raw, hostname: 'relay.example.com' }, '203.0.113.7', {})).toBe('203.0.113.7');
    expect(mediaHostname({ raw, hostname: 'relay.example.com' }, '203.0.113.7', { LAN_HTTP_HOST: '192.168.1.20' })).toBe('192.168.1.20');
    expect(mediaHostname({ raw, hostname: 'relay.example.com' }, null, {})).toBe('localhost');
  });
});

// ---------------------------------------------------------------------------
// The links apps get: QR connect (docs/API.md §11) and pairing approve links, through the tunnel
// ---------------------------------------------------------------------------

describe('outside links use the public address', () => {
  let t: TestApi;
  let tunnel: TunnelListener;
  let port: number;

  beforeEach(async () => {
    t = await createTestApi();
    const sup = fakeSupervisor();
    sup.setRoutes([{ hostname: 'relay.example.com', service: 'http://localhost:8090', reachesRelay: true }]);
    const remote = new RemoteAccess(
      { log: captureLogger().log, secrets: t.repos.secrets.scoped(TUNNEL_SECRET_SCOPE), envToken: TOKEN, port: 8090, bin: 'cloudflared' },
      { supervisor: sup, listener: () => ({ listen: async () => 8090, close: async () => {} }) },
    );
    await remote.start({ request: () => {}, upgrade: () => {} });
    // As main.ts builds services.publicBaseUrl.
    (t.services as { publicBaseUrl: () => string }).publicBaseUrl = publicBaseUrlFn({
      setting: () => t.services.appSettings().publicBaseUrl,
      tunnelHostname: () => remote.tunnelHostname(),
      config: t.services.config,
      publicIp: () => '203.0.113.7',
    });
    const handler: LanHandler = createLanHandler(t.app);
    tunnel = createTunnelListener({ port: 0, handler: () => handler, log: captureLogger().log });
    port = await tunnel.listen();
  });
  afterEach(async () => {
    await tunnel.close();
    await t.close();
  });

  it("the phone's QR code carries the tunnel's address", async () => {
    const user = t.repos.users.create({ username: 'owner', passwordHash: 'x', role: 'admin' });
    const { record, token } = t.repos.authSessions.create(user.id, { ip: null, userAgent: null });
    const res = await t.app.inject({
      method: 'POST',
      url: '/api/connect-offers',
      headers: { host: '192.168.1.20:30443', cookie: `${SESSION_COOKIE}=${token}`, [CSRF_HEADER]: record.csrfToken },
      payload: { profileId: null },
    });
    const offer = res.json<ConnectOfferResponse>();
    expect(offer.apiUrl).toBe('https://relay.example.com/api/v1');
    expect(new URL(offer.uri.replace(/^ctdrelay:/, 'https:')).searchParams.get('api')).toBe('https://relay.example.com/api/v1');
    expect(offer.lanApiUrl).toBe('http://192.168.1.20:30080/api/v1');
  });

  it("the OBS server address an app reads through the tunnel is never the tunnel's hostname (RTMP doesn't go through it)", async () => {
    const token = t.token(['ingest:read']);
    const viaTunnel = await new Promise<string>((resolve, reject) => {
      const req = http.request(
        { host: '127.0.0.1', port, path: '/api/v1/profiles/default/ingest', headers: { host: 'relay.example.com', authorization: `Bearer ${token}`, 'cf-connecting-ip': '198.51.100.44' } },
        (out) => {
          let text = '';
          out.setEncoding('utf8');
          out.on('data', (c: string) => (text += c));
          out.on('end', () => resolve(text));
        },
      );
      req.on('error', reject);
      req.end();
    });
    expect(JSON.parse(viaTunnel).serverUrl).not.toContain('relay.example.com');
    // The same request straight to Relay (a public host it was reached at) keeps using that host.
    const direct = await t.app.inject({ method: 'GET', url: '/api/v1/profiles/default/ingest', headers: { host: 'relay.example.com', authorization: `Bearer ${token}` } });
    expect(direct.json<{ serverUrl: string }>().serverUrl).toContain('rtmp://relay.example.com:');
  });

  it('an app pairing through the tunnel: approve link on the public address, its address is the visitor’s, not LAN', async () => {
    const payload = JSON.stringify({ appName: 'CTD OBS', kind: 'ctd-obs', scopes: ['status:read'] });
    const res = await new Promise<{ status: number; body: string }>((resolve, reject) => {
      const req = http.request(
        { host: '127.0.0.1', port, path: '/api/v1/pairing', method: 'POST', headers: { 'content-type': 'application/json', host: 'relay.example.com', 'cf-connecting-ip': '198.51.100.44' } },
        (out) => {
          let text = '';
          out.setEncoding('utf8');
          out.on('data', (c: string) => (text += c));
          out.on('end', () => resolve({ status: out.statusCode ?? 0, body: text }));
        },
      );
      req.on('error', reject);
      req.end(payload);
    });
    expect(res.status, res.body).toBe(201);
    const body = JSON.parse(res.body) as { approveUrl: string };
    expect(body.approveUrl.startsWith('https://relay.example.com/settings?tab=api&pair=')).toBe(true);
    expect(t.pairings.list()[0]).toMatchObject({ ip: '198.51.100.44' });
  });
});

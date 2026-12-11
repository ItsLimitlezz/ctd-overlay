// End to end: Relay's app (buildApp) with the real CTD Overlay as its supervised child, reached
// through Relay's port: the admin UI at /studio/, one sign-in (Relay Pro §2: Relay's sign-in asked
// for, then Overlay takes the Relay user, the first admin its owner, with no setup code of its own),
// /o/ at the root, Relay's /healthz reporting it, a killed Overlay restarted by itself, and the 502
// once it is stopped. Takes a few seconds (Overlay starts twice).
// SKIP_STUDIO_E2E=1 skips it; so does an Overlay that isn't beside Relay (../overlay).

import crypto from 'node:crypto';
import fs from 'node:fs';
import http from 'node:http';
import type { AddressInfo } from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { Writable } from 'node:stream';
import type { FastifyInstance } from 'fastify';
import pino from 'pino';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { silentLog } from '../api/test-helpers.js';
import type { AppConfig } from '../config.js';
import { openDatabase } from '../db/database.js';
import { createRepos } from '../db/repos.js';
import { EventBus } from '../events.js';
import { buildApp } from '../http/app.js';
import { createOrchestratorRegistry } from '../orchestrator/registry.js';
import { createPlatformRegistry } from '../platforms/registry.js';
import { createSecretBox } from '../security/secretbox.js';
import type { AppServices, Repos } from '../services.js';
import { SESSION_COOKIE } from '../../../shared/api.js';
import { createLanHandler } from '../api/lan.js';
import { createTunnelListener } from '../tunnel/listener.js';
import { bindStudio, createStudio, type Studio } from './index.js';
import { freePort, waitFor } from './test-helpers.js';

const OVERLAY_DIR = path.resolve(process.cwd(), '..', 'overlay');

/** A request with its path and Host exactly as written (fetch resolves dot segments and sets Host itself). */
function raw(port: number, p: string, opts: { method?: string; headers?: http.OutgoingHttpHeaders; body?: string } = {}): Promise<{ status: number; headers: http.IncomingHttpHeaders; body: string }> {
  return new Promise((resolve, reject) => {
    const req = http.request({ host: '127.0.0.1', port, path: p, method: opts.method ?? 'GET', headers: opts.headers }, (res) => {
      let body = '';
      res.on('data', (d) => {
        body += d;
      });
      res.on('end', () => resolve({ status: res.statusCode ?? 0, headers: res.headers, body }));
    });
    req.on('error', reject);
    req.end(opts.body);
  });
}
const skip = process.env.SKIP_STUDIO_E2E === '1' || !fs.existsSync(path.join(OVERLAY_DIR, 'src', 'main.js'));

describe.skipIf(skip)('Studio end to end: Relay with the real Overlay', () => {
  let app: FastifyInstance;
  let studio: Studio;
  let url: string;
  let dataDir: string;
  let repos: Repos;
  const logLines: string[] = [];
  /** A Relay session cookie for a new user with this role. */
  const signIn = (username: string, role: 'admin' | 'operator'): string => {
    const user = repos.users.create({ username, passwordHash: 'x', role });
    return `${SESSION_COOKIE}=${repos.authSessions.create(user.id, { ip: null, userAgent: null }).token}`;
  };

  beforeAll(async () => {
    dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'relay-studio-e2e-'));
    const port = await freePort();
    const sink = new Writable({
      write(chunk, _enc, done) {
        logLines.push(...String(chunk).split('\n').filter(Boolean));
        done();
      },
    });
    const secretBox = createSecretBox(crypto.randomBytes(32));
    repos = createRepos(openDatabase(':memory:'), secretBox);
    studio = createStudio({
      config: { dataDir, ffmpegBin: 'ffmpeg', logLevel: 'info' },
      log: pino({ level: 'info' }, sink),
      users: () => repos.users.list(),
      env: { PATH: process.env.PATH, HOME: process.env.HOME, OVERLAY_DIR, OVERLAY_PORT: String(port), SKP_STORE: 'json' },
      supervisor: { readyIntervalMs: 100, backoff: { initialMs: 200, maxMs: 1000, resetAfterMs: 60_000 } },
    });

    const config = { tlsMode: 'off', version: '1.2.3', webPort: 8443, httpPort: 8080, trustProxy: false, rtmpPort: 1935, dataDir } as AppConfig;
    const services = {
      config,
      log: silentLog,
      bus: new EventBus(),
      repos,
      secretBox,
      tls: { mode: 'off', status: () => ({ fingerprint256: null }) },
      chat: { recent: () => [], overlayToken: vi.fn(async () => 'T'.repeat(43)), rotateOverlayToken: vi.fn(), profileForOverlayToken: vi.fn(async () => null), attach: vi.fn() },
      platforms: createPlatformRegistry(),
      media: { feeds: () => [], ingestKeys: async () => ({}), appName: 'live' },
      apps: { list: () => [], get: () => null },
      pairings: { list: () => [] },
      browser: {},
      pushes: {},
      appSettings: () => ({ publicBaseUrl: '', ingestHost: '', disconnectGraceSec: 15 }),
      publicBaseUrl: () => 'http://localhost:8443',
    } as unknown as AppServices;
    services.orchestrators = createOrchestratorRegistry(services);
    bindStudio(services, studio);
    app = await buildApp(services, null);
    await app.listen({ host: '127.0.0.1', port: 0 });
    url = `http://127.0.0.1:${(app.server.address() as AddressInfo).port}`;
    studio.start();
    await waitFor(() => studio.status().state === 'running', 30_000, 'Overlay to run');
  }, 60_000);

  afterAll(async () => {
    await studio?.stop();
    await app?.close();
    if (dataDir) fs.rmSync(dataDir, { recursive: true, force: true });
  });

  it('asks for Relay\'s sign-in, then serves the admin UI and Overlay\'s API as the Relay user, the first admin the owner', async () => {
    // Signed out of Relay: a page load goes to Relay's sign-in, an API call gets Relay's 401.
    const page = await fetch(`${url}/studio/`, { redirect: 'manual', headers: { accept: 'text/html' } });
    expect(page.status).toBe(302);
    expect(page.headers.get('location')).toBe('/login?next=%2Fstudio%2F');
    const signedOut = await fetch(`${url}/studio/api/v1/system/health`);
    expect(signedOut.status).toBe(401);
    expect(await signedOut.json()).toEqual({ error: 'Not logged in', code: 'unauthenticated' });
    // Overlay announced no setup code of its own (managed mode): Relay's is the only one.
    expect(logLines.some((l) => /setup code/i.test(l))).toBe(false);

    const owner = signIn('Juan', 'admin');
    const index = await fetch(`${url}/studio/`, { headers: { cookie: owner } });
    expect(index.status).toBe(200);
    const html = await index.text();
    expect(html).toContain('<title>CTD Overlay</title>');
    expect(html).toContain('src="ui/app.js"');
    // Overlay's own admin headers, not Relay's.
    expect(index.headers.get('content-security-policy')).toContain("frame-src 'self'");
    const appJs = await fetch(`${url}/studio/ui/app.js`, { headers: { cookie: owner } });
    expect(appJs.status).toBe(200);
    expect(appJs.headers.get('content-type')).toMatch(/^text\/javascript/);

    // No second sign-in: Overlay takes the Relay user, the one who set Relay Pro up as its owner.
    const session = await fetch(`${url}/studio/api/v1/auth/session`, { headers: { cookie: owner } });
    expect(session.status).toBe(200);
    const me = (await session.json()) as { via: string; role: string; managed: boolean; csrf: string; user: { username: string } };
    expect(me).toMatchObject({ via: 'relay', role: 'owner', managed: true, user: { username: 'juan' } });
    expect((await fetch(`${url}/studio/api/v1/system/health`, { headers: { cookie: owner } })).status).toBe(200);
    expect(await (await fetch(`${url}/studio/api/v1/setup`, { headers: { cookie: owner } })).json()).toEqual({ needed: false });

    // Another admin is an admin, an operator an operator.
    const admin = await (await fetch(`${url}/studio/api/v1/auth/session`, { headers: { cookie: signIn('sam', 'admin') } })).json();
    expect(admin).toMatchObject({ via: 'relay', role: 'admin' });
    const operator = await (await fetch(`${url}/studio/api/v1/auth/session`, { headers: { cookie: signIn('alex', 'operator') } })).json();
    expect(operator).toMatchObject({ via: 'relay', role: 'operator' });

    // A change needs Overlay's CSRF header (derived from the Relay session).
    const prefs = (headers: Record<string, string>) => fetch(`${url}/studio/api/v1/auth/preferences`, { method: 'PUT', headers: { cookie: owner, origin: url, 'content-type': 'application/json', ...headers }, body: JSON.stringify({ theme: 'dark' }) });
    expect((await prefs({})).status).toBe(403);
    expect((await prefs({ 'x-skp-csrf': me.csrf })).status).toBe(200);
    // A cross-site page can't use the session through Relay: Overlay refuses its Origin.
    expect((await prefs({ 'x-skp-csrf': me.csrf, origin: 'https://evil.example' })).status).toBe(403);

    // A client's own identity header never gets through: an operator claiming to be someone else
    // is still the operator, and nobody signed in gets nothing.
    const opCookie = signIn('lee', 'operator');
    const forged = await fetch(`${url}/studio/api/v1/auth/session`, { headers: { cookie: opCookie, 'x-relaypro-identity': 'v1.e30.AAAA' } });
    expect(await forged.json()).toMatchObject({ role: 'operator', user: { username: 'lee' } });
    expect((await fetch(`${url}/studio/api/v1/users`, { headers: { 'x-relaypro-identity': 'v1.e30.AAAA' } })).status).toBe(401);

    // The secret Overlay checks with: Relay's file, 0600.
    expect(fs.statSync(studio.identity.file).mode & 0o777).toBe(0o600);
  });

  it('through the Cloudflare tunnel: the Studio saves; an Overlay token from the internet meets Overlay\'s LAN-only rule; a made-up one reaches no sign-in', async () => {
    const tunnel = createTunnelListener({ port: 0, handler: () => createLanHandler(app), log: pino({ level: 'silent' }) });
    const tport = await tunnel.listen();
    try {
      const host = 'relay.example.com'; // the tunnel's hostname: cloudflared passes it on, over plain HTTP
      const cookie = signIn('tess', 'admin');
      const viaTunnel = (method: string, p: string, headers: http.OutgoingHttpHeaders = {}, body?: string) => raw(tport, p, { method, headers: { host, ...headers }, body });
      const session = await viaTunnel('GET', '/studio/api/v1/auth/session', { cookie });
      expect(session.status, session.body).toBe(200);
      const { csrf } = JSON.parse(session.body) as { csrf: string };
      // The browser is on https://relay.example.com: its Origin is Relay's own there, so a change saves.
      const saved = await viaTunnel('PUT', '/studio/api/v1/auth/preferences', { cookie, origin: `https://${host}`, 'x-skp-csrf': csrf, 'content-type': 'application/json' }, JSON.stringify({ theme: 'light' }));
      expect(saved.status, saved.body).toBe(200);
      // Another site's page still can't.
      const evil = await viaTunnel('PUT', '/studio/api/v1/auth/preferences', { cookie, origin: 'https://evil.example', 'x-skp-csrf': csrf, 'content-type': 'application/json' }, JSON.stringify({ theme: 'dark' }));
      expect(evil.status).toBe(403);

      // An Overlay token works from the LAN, but a tunnel visitor is the internet to Overlay: with
      // no Cloudflare header (Relay's stand-in address) or a reserved one, Overlay's 403.
      const made = await raw(Number(new URL(url).port), '/studio/api/v1/tokens', { method: 'POST', headers: { cookie, 'x-skp-csrf': csrf, origin: url, 'content-type': 'application/json' }, body: JSON.stringify({ name: 'Stream Deck', scopes: ['overlays:read'] }) });
      expect(made.status, made.body).toBe(201);
      const bearer = { authorization: `Bearer ${(JSON.parse(made.body) as { token: string }).token}` };
      expect((await fetch(`${url}/studio/api/v1/overlays`, { headers: bearer })).status).toBe(200);
      for (const cf of [{}, { 'cf-connecting-ip': '240.0.0.1' }, { 'cf-connecting-ip': '0.0.0.0' }, { 'cf-connecting-ip': '198.51.100.7' }]) {
        const res = await viaTunnel('GET', '/studio/api/v1/overlays', { ...bearer, ...cf });
        expect(res.status, JSON.stringify(cf)).toBe(403);
        expect(res.body).toMatch(/local network only/);
      }
      // A made-up token gets nowhere near Overlay's sign-in or setup.
      for (const p of ['/studio/api/v1/auth/login', '/studio/api/v1/setup']) {
        const res = await viaTunnel('POST', p, { authorization: 'Bearer skp_pat_made-up', 'content-type': 'application/json' }, JSON.stringify({ username: 'juan', password: 'x'.repeat(16) }));
        expect(res.status, p).toBe(401);
        expect(JSON.parse(res.body), p).toEqual({ error: 'Not logged in', code: 'unauthenticated' });
      }
    } finally {
      await tunnel.close();
    }
  });

  it('the admin UI keeps its security headers on a path that only looks like an overlay page\'s, on Overlay\'s port and through Relay', async () => {
    const cookie = signIn('ivy', 'operator');
    const relayPort = Number(new URL(url).port);
    for (const [port, p, headers] of [
      [studio.config.port, '/o/%2e%2e/', {}],
      [studio.config.port, '/sdk/%2E%2E/', {}],
      [relayPort, '/studio/o/%2e%2e/', { cookie }],
    ] as const) {
      const res = await raw(port, p, { headers });
      expect(res.status, p).toBe(200);
      expect(res.body, p).toContain('<title>CTD Overlay</title>');
      expect(res.headers['content-security-policy'], p).toContain("frame-ancestors 'none'");
    }
  });

  it('serves /o/ at the root, and Relay\'s /healthz says the Studio runs', async () => {
    // Overlay's own answer for an overlay page without its key (it never says which exist).
    const page = await fetch(`${url}/o/nothing-here`);
    expect(page.status).toBe(401);
    expect(page.headers.get('access-control-allow-origin')).toBe('*');
    expect(page.headers.get('content-type')).toMatch(/problem\+json/);
    expect(await (await fetch(`${url}/healthz`)).json()).toEqual({ ok: true, version: '1.2.3', studio: 'running' });
  });

  it('a killed Overlay is restarted by itself; once stopped, Relay answers 502', async () => {
    const { pid } = studio.status();
    process.kill(pid!, 'SIGKILL');
    await waitFor(() => studio.status().restarts === 1 && studio.status().state === 'running', 30_000, 'Overlay to run again');
    expect(studio.status().pid).not.toBe(pid);
    expect(studio.status().lastExit).toMatchObject({ signal: 'SIGKILL' });
    expect((await fetch(`${url}/studio/`, { headers: { cookie: signIn('kim', 'operator') } })).status).toBe(200);

    await studio.stop();
    expect(studio.status().state).toBe('stopped');
    const down = await fetch(`${url}/studio/api/v1/system/health`, { headers: { cookie: signIn('lou', 'operator') } });
    expect(down.status).toBe(502);
    expect(await down.json()).toMatchObject({ code: 'studio_unavailable', studio: { state: 'stopped' } });
    // Relay itself carries on.
    expect((await fetch(`${url}/healthz`)).status).toBe(200);
  });
});

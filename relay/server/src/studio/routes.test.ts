// The Studio proxy on a Fastify app with Relay's helmet, against a stand-in Overlay: /studio/…
// with the prefix stripped, /o/ /sdk/ /media/ as they are, the headers Overlay gets (client
// forwarding and identity headers stripped, Host and Origin its own, Relay's session cookie
// dropped), Overlay's own answer headers, bodies over Relay's body limit, Server-Sent Events as
// they come, a closed client closing the upstream request, and the JSON errors when Overlay is
// down (502) or the Studio is off (503). Relay Pro §2: /studio/ needs a Relay sign-in (a page load
// goes to Relay's sign-in, an API call gets 401, Overlay's own tokens pass), the signed identity
// header Overlay gets, a client's own x-relaypro-* never reaching it, and an event stream ended once
// its Relay session is.

import crypto from 'node:crypto';
import fs from 'node:fs';
import http from 'node:http';
import type { AddressInfo } from 'node:net';
import os from 'node:os';
import path from 'node:path';
import helmet from '@fastify/helmet';
import Fastify, { type FastifyInstance } from 'fastify';
import { afterAll, afterEach, beforeAll, describe, expect, it } from 'vitest';
import { silentLog } from '../api/test-helpers.js';
import type { User } from '../../../shared/types.js';
import type { AppServices, AuthSessionRecord } from '../services.js';
import { createStudioIdentity, IDENTITY_HEADER, type IdentityClaims } from './identity.js';
import { bindStudio, type Studio } from './index.js';
import { markTunnelRequest } from '../tunnel/trust.js';
import { connectionMayDrop, isRelayOrigin, upstreamHeaders, withoutRelayCookie } from './proxy.js';
import studioRoutes, { carriesOverlayToken, normalizedTarget, setStudioStreamRecheckMs, tokenMayReach } from './routes.js';
import type { StudioStatus } from './supervisor.js';
import { freePort, waitFor } from './test-helpers.js';

interface Seen {
  method: string;
  url: string;
  headers: http.IncomingHttpHeaders;
  bytes: number;
}

let upstream: http.Server;
let upstreamPort: number;
const seen: Seen[] = [];
let sseClosed = false;
let releaseSse: (() => void) | null = null;

beforeAll(async () => {
  upstream = http.createServer((req, res) => {
    if (req.url === '/api/v1/events') {
      res.writeHead(200, { 'content-type': 'text/event-stream', 'cache-control': 'no-store' });
      res.write('event: hello\ndata: one\n\n');
      req.on('close', () => {
        sseClosed = true;
      });
      releaseSse = () => {
        res.write('event: hello\ndata: two\n\n');
        res.end();
      };
      return;
    }
    let bytes = 0;
    req.on('data', (c: Buffer) => {
      bytes += c.length;
    });
    req.on('end', () => {
      seen.push({ method: req.method ?? '', url: req.url ?? '', headers: req.headers, bytes });
      res.writeHead(req.url?.startsWith('/missing') ? 404 : 200, {
        'content-type': 'application/json',
        'content-security-policy': "sandbox allow-scripts; default-src 'self'",
        'access-control-allow-origin': '*',
        'set-cookie': ['skp_session=abc; HttpOnly; Path=/', 'other=1; Path=/'],
      });
      res.end(JSON.stringify({ url: req.url, bytes }));
    });
  });
  await new Promise<void>((resolve) => upstream.listen(0, '127.0.0.1', resolve));
  upstreamPort = (upstream.address() as AddressInfo).port;
});

afterAll(async () => {
  upstream.closeAllConnections();
  await new Promise((r) => upstream.close(r));
});

afterEach(() => {
  seen.length = 0;
});

const secretDir = fs.mkdtempSync(path.join(os.tmpdir(), 'relay-studio-identity-'));
afterAll(() => fs.rmSync(secretDir, { recursive: true, force: true }));

const OWNER: User = { id: 'u-owner', username: 'Juan', role: 'admin', totpEnabled: false, createdAt: '2026-01-01T00:00:00.000Z', lastLoginAt: null };
const ADMIN: User = { id: 'u-admin', username: 'sam', role: 'admin', totpEnabled: false, createdAt: '2026-02-01T00:00:00.000Z', lastLoginAt: null };
const OPERATOR: User = { id: 'u-op', username: 'alex', role: 'operator', totpEnabled: false, createdAt: '2025-12-01T00:00:00.000Z', lastLoginAt: null };
const USERS = [OPERATOR, OWNER, ADMIN];
const sessionOf = (user: User): AuthSessionRecord => ({ id: `hash-of-${user.id}`, userId: user.id, csrfToken: 'relay-csrf', createdAt: '', lastSeenAt: '', expiresAt: '', ip: null, userAgent: null });

/** The claims of a signed header, after checking its MAC with the secret in `file`. */
function verified(header: unknown, file: string): IdentityClaims {
  const [v, payload, mac] = String(header).split('.');
  expect(v).toBe('v1');
  const secret = Buffer.from(fs.readFileSync(file, 'utf8').trim(), 'hex');
  const want = crypto.createHmac('sha256', secret).update(`v1.${payload}`).digest('base64url');
  expect(mac).toBe(want);
  return JSON.parse(Buffer.from(payload!, 'base64url').toString('utf8')) as IdentityClaims;
}

const running: StudioStatus = { state: 'running', pid: 1234, port: 0, restarts: 0, lastExit: null, problem: null, since: new Date().toISOString() };

interface RelayOptions {
  enabled?: boolean;
  port?: number;
  status?: StudioStatus;
  bind?: boolean;
  /** Who is signed in to Relay (null: nobody); the stand-in for Relay's auth plugin. Default: the owner. */
  user?: User | null;
  /** Whether the Relay session is still there (sessionRevalidator). */
  alive?: () => boolean;
}

async function relay(opts: RelayOptions = {}): Promise<{ app: FastifyInstance; url: string; secretFile: string }> {
  const user = opts.user === undefined ? OWNER : opts.user;
  const alive = opts.alive ?? (() => true);
  const repos = {
    authSessions: { peek: () => (alive() && user ? sessionOf(user) : null), touch: () => null },
    users: { get: (id: string) => USERS.find((u) => u.id === id) ?? null, list: () => USERS },
  };
  const services = { log: silentLog, repos } as unknown as AppServices;
  const secretFile = path.join(secretDir, `${crypto.randomUUID()}.key`);
  if (opts.bind !== false) {
    const identity = createStudioIdentity({ file: secretFile, users: () => USERS });
    identity.ensure();
    const studio: Studio = {
      config: { enabled: opts.enabled ?? true, problem: null, overlayDir: '/x', entry: '/x/src/main.js', port: opts.port ?? upstreamPort, dataDir: '/d/overlay', configDir: '/d/overlay-config' },
      identity,
      start: () => {},
      stop: async () => {},
      status: () => opts.status ?? running,
      addChildEnv: () => {},
    };
    bindStudio(services, studio);
  }
  const app = Fastify({ bodyLimit: 1024 * 1024 });
  await app.register(helmet, { contentSecurityPolicy: { directives: { defaultSrc: ["'self'"], frameAncestors: ["'none'"] } } });
  app.decorateRequest('user', null);
  app.decorateRequest('authSession', null);
  app.addHook('onRequest', async (req) => {
    // The stand-in for Relay's tunnel listener (tunnel/listener.ts), which marks what it accepts.
    if (req.headers['x-test-tunnel'] === '1') markTunnelRequest(req.raw);
    if (user) {
      (req as unknown as { cookies: Record<string, string> }).cookies = { ctd_session: 'relay-session' };
      req.user = user;
      req.authSession = sessionOf(user);
    }
  });
  app.get('/api/own', async () => ({ relay: true }));
  await app.register(studioRoutes, { services });
  await app.listen({ host: '127.0.0.1', port: 0 });
  return { app, url: `http://127.0.0.1:${(app.server.address() as AddressInfo).port}`, secretFile };
}

function raw(base: string, path: string, opts: { method?: string; headers?: http.OutgoingHttpHeaders; body?: string } = {}): Promise<{ status: number; headers: http.IncomingHttpHeaders; body: string }> {
  const u = new URL(base);
  return new Promise((resolve, reject) => {
    const req = http.request({ host: u.hostname, port: u.port, path, method: opts.method ?? 'GET', headers: opts.headers }, (res) => {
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

describe('studio proxy', () => {
  let app: FastifyInstance;
  let url: string;
  let secretFile: string;
  beforeAll(async () => {
    ({ app, url, secretFile } = await relay());
  });
  afterAll(async () => {
    await app.close();
  });

  it('serves Overlay under /studio/ with the prefix stripped, and /studio redirects to /studio/', async () => {
    const res = await fetch(`${url}/studio/api/v1/system/health?x=1`);
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ url: '/api/v1/system/health?x=1', bytes: 0 });
    expect(seen[0]!.headers['x-forwarded-prefix']).toBe('/studio');

    expect((await fetch(`${url}/studio/`)).status).toBe(200);
    expect(seen[1]!.url).toBe('/');

    const bare = await fetch(`${url}/studio?a=b`, { redirect: 'manual' });
    expect(bare.status).toBe(308);
    expect(bare.headers.get('location')).toBe('/studio/?a=b');

    // Relay's own routes are its own.
    expect(await (await fetch(`${url}/api/own`)).json()).toEqual({ relay: true });
  });

  it('serves /o/, /sdk/ and /media/ at the same paths, with no prefix', async () => {
    const long = `/o/diag/t/b1/${'assets/'.repeat(40)}font.woff2`; // longer than Fastify's 100-character params
    for (const p of ['/o/diag?key=k', '/o/diag/t/b1/index.js', '/sdk/sk.js', '/media/f1/logo%20one.png', long, `/studio/${'x'.repeat(300)}`]) {
      if (p.startsWith('/studio/')) {
        expect((await fetch(`${url}${p}`)).status, 'a long /studio/ path').toBe(200);
        continue;
      }
      const res = await fetch(`${url}${p}`);
      expect(res.status, p).toBe(200);
      expect(((await res.json()) as { url: string }).url).toBe(p);
      expect(seen.at(-1)!.headers['x-forwarded-prefix'], p).toBeUndefined();
    }
  });

  it('resolves dot segments, and refuses a path that leaves the prefix', async () => {
    expect((await raw(url, '/studio/ui/../api/v1/x')).body).toContain('"url":"/api/v1/x"');
    for (const p of ['/o/../api/own', '/studio/../api/own', '/media/%2e%2e/api/own', '/sdk/..']) {
      const res = await raw(url, p);
      expect(res.status, p).toBe(404);
      expect(JSON.parse(res.body), p).toEqual({ error: 'Not found', code: 'not_found' });
    }
    expect(seen).toHaveLength(1);
  });

  it('strips forwarding, x-relaypro-* and x-skp-* headers (but Overlay\'s own csrf and filename), sets Host, Origin and X-Forwarded-*', async () => {
    const res = await raw(url, '/studio/api/v1/media', {
      method: 'POST',
      headers: {
        origin: url,
        cookie: 'ctd_session=relay-secret; skp_session=overlay; theme=dark',
        'x-forwarded-for': '198.51.100.66',
        'x-forwarded-host': 'evil.example',
        'x-forwarded-prefix': '/elsewhere',
        forwarded: 'for=198.51.100.66',
        'x-real-ip': '198.51.100.66',
        'x-relaypro-identity': 'admin',
        'x-skp-identity': 'owner',
        'x-skp-csrf': 'csrf-token',
        'x-skp-filename': 'logo.png',
        'x-custom': 'kept',
        'content-type': 'application/json',
        'content-length': 2,
        connection: 'keep-alive, x-custom',
      },
      body: '{}',
    });
    expect(res.status).toBe(200);
    const h = seen.at(-1)!.headers;
    expect(h.host).toBe(`127.0.0.1:${upstreamPort}`);
    expect(h.origin).toBe(`http://127.0.0.1:${upstreamPort}`);
    expect(h.cookie).toBe('skp_session=overlay; theme=dark');
    expect(h['x-forwarded-for']).toBe('127.0.0.1');
    expect(h['x-forwarded-proto']).toBe('http');
    expect(h['x-forwarded-host']).toBe(new URL(url).host);
    expect(h['x-forwarded-prefix']).toBe('/studio');
    expect(h.forwarded).toBeUndefined();
    expect(h['x-real-ip']).toBeUndefined();
    // The client's x-relaypro-identity never reaches Overlay: only the one Relay signed, for this request.
    expect(h['x-relaypro-identity']).not.toBe('admin');
    expect(verified(h['x-relaypro-identity'], secretFile)).toMatchObject({ uid: OWNER.id, m: 'POST', p: '/api/v1/media' });
    expect(h['x-skp-identity']).toBeUndefined();
    expect(h['x-skp-csrf']).toBe('csrf-token');
    expect(h['x-skp-filename']).toBe('logo.png');
    expect(h['x-custom'], 'named in Connection: hop-by-hop').toBeUndefined();
  });

  it('through the Cloudflare tunnel the client\'s scheme is https: Origin matched as https, X-Forwarded-Proto https', async () => {
    // cloudflared speaks plain HTTP to Relay's tunnel listener, while the browser is on https://.
    const host = new URL(url).host;
    await raw(url, '/studio/api/v1/x', { method: 'POST', headers: { 'x-test-tunnel': '1', origin: `https://${host}`, 'content-type': 'application/json' }, body: '{}' });
    let h = seen.at(-1)!.headers;
    expect(h.origin).toBe(`http://127.0.0.1:${upstreamPort}`);
    expect(h['x-forwarded-proto']).toBe('https');
    // The tunnel's plain-http Origin is not Relay's own there (a page on http:// isn't the Studio's).
    await raw(url, '/studio/api/v1/x', { method: 'POST', headers: { 'x-test-tunnel': '1', origin: `http://${host}`, 'content-type': 'application/json' }, body: '{}' });
    h = seen.at(-1)!.headers;
    expect(h.origin).toBe(`http://${host}`);
    expect(h['x-forwarded-proto']).toBe('https');
    // Off the tunnel, as before.
    await raw(url, '/studio/api/v1/x', { method: 'POST', headers: { origin: `https://${host}`, 'content-type': 'application/json' }, body: '{}' });
    expect(seen.at(-1)!.headers.origin).toBe(`https://${host}`);
    expect(seen.at(-1)!.headers['x-forwarded-proto']).toBe('http');
  });

  it('a Connection header never strips end-to-end headers (the cookie, the CSRF token, the body\'s type)', async () => {
    await raw(url, '/studio/api/v1/x', {
      method: 'POST',
      headers: { cookie: 'skp_session=overlay', 'x-skp-csrf': 'csrf-token', 'content-type': 'application/json', 'if-match': '"3"', 'x-custom': 'dropped', connection: 'keep-alive, cookie, x-skp-csrf, content-type, if-match, origin, host, x-custom' },
      body: '{}',
    });
    const h = seen.at(-1)!.headers;
    expect(h.cookie).toBe('skp_session=overlay');
    expect(h['x-skp-csrf']).toBe('csrf-token');
    expect(h['content-type']).toBe('application/json');
    expect(h['if-match']).toBe('"3"');
    expect(h['x-custom']).toBeUndefined();
  });

  it('leaves a cross-site Origin as it was, for Overlay to refuse', async () => {
    await fetch(`${url}/studio/api/v1/x`, { method: 'POST', headers: { origin: 'https://evil.example', 'content-type': 'application/json' }, body: '{}' });
    expect(seen.at(-1)!.headers.origin).toBe('https://evil.example');
  });

  it('answers with Overlay\'s own headers, not Relay\'s helmet ones', async () => {
    const res = await raw(url, '/o/diag');
    expect(res.headers['content-security-policy']).toBe("sandbox allow-scripts; default-src 'self'");
    expect(res.headers['access-control-allow-origin']).toBe('*');
    expect(res.headers['set-cookie']).toEqual(['skp_session=abc; HttpOnly; Path=/', 'other=1; Path=/']);
    expect(res.headers['cross-origin-resource-policy']).toBeUndefined();
    expect(res.headers['x-frame-options']).toBeUndefined();
    // Relay's own pages keep them.
    const own = await raw(url, '/api/own');
    expect(own.headers['x-frame-options']).toBeDefined();
    expect(own.headers['content-security-policy']).toContain("frame-ancestors 'none'");
  });

  it('streams a body over Relay\'s body limit through, unparsed (an upload)', async () => {
    const body = Buffer.alloc(3 * 1024 * 1024, 7);
    const res = await fetch(`${url}/studio/api/v1/media?name=big.bin`, { method: 'POST', headers: { 'content-type': 'application/octet-stream' }, body });
    expect(res.status).toBe(200);
    expect(((await res.json()) as { bytes: number }).bytes).toBe(body.length);
    const chunked = await fetch(`${url}/studio/api/v1/media?name=stream.bin`, {
      method: 'POST',
      headers: { 'content-type': 'application/octet-stream' },
      body: new ReadableStream({
        start(c) {
          c.enqueue(new Uint8Array(1000));
          c.enqueue(new Uint8Array(500));
          c.close();
        },
      }),
      duplex: 'half',
    } as RequestInit);
    expect(((await chunked.json()) as { bytes: number }).bytes).toBe(1500);
  });

  it('passes Server-Sent Events as they come, and a closed client closes the upstream request', async () => {
    sseClosed = false;
    releaseSse = null;
    const ctrl = new AbortController();
    const res = await fetch(`${url}/studio/api/v1/events`, { signal: ctrl.signal });
    expect(res.headers.get('content-type')).toBe('text/event-stream');
    const reader = res.body!.getReader();
    const first = await reader.read();
    expect(new TextDecoder().decode(first.value)).toBe('event: hello\ndata: one\n\n');
    expect(releaseSse, 'the upstream stream is still open').not.toBeNull();
    ctrl.abort();
    await waitFor(() => sseClosed, 5000, 'the upstream request to close');

    // And to its end, when Overlay ends it.
    const again = await fetch(`${url}/studio/api/v1/events`);
    await waitFor(() => releaseSse !== null, 5000, 'the stream');
    releaseSse!();
    expect(await again.text()).toBe('event: hello\ndata: one\n\nevent: hello\ndata: two\n\n');
  });

  it('passes Overlay\'s status codes through', async () => {
    expect((await fetch(`${url}/studio/missing`)).status).toBe(404);
    expect((await fetch(`${url}/studio/api/v1/x`, { method: 'DELETE' })).status).toBe(200);
    expect(seen.at(-1)!.method).toBe('DELETE');
    const head = await fetch(`${url}/o/diag`, { method: 'HEAD' });
    expect(head.status).toBe(200);
  });
});

describe('studio proxy: one sign-in (Relay Pro §2)', () => {
  it('signed out: a page load goes to Relay\'s sign-in, an API call gets 401, nothing reaches Overlay', async () => {
    const { app, url } = await relay({ user: null });
    try {
      const page = await fetch(`${url}/studio/settings?tab=account`, { redirect: 'manual', headers: { accept: 'text/html,application/xhtml+xml' } });
      expect(page.status).toBe(302);
      expect(page.headers.get('location')).toBe('/login?next=%2Fstudio%2Fsettings%3Ftab%3Daccount');
      const nav = await fetch(`${url}/studio/`, { redirect: 'manual', headers: { 'sec-fetch-dest': 'document' } });
      expect(nav.status).toBe(302);
      const api = await fetch(`${url}/studio/api/v1/auth/session`);
      expect(api.status).toBe(401);
      expect(await api.json()).toEqual({ error: 'Not logged in', code: 'unauthenticated' });
      const script = await fetch(`${url}/studio/ui/app.js`, { headers: { 'sec-fetch-dest': 'script', accept: 'text/html' } });
      expect(script.status).toBe(401);
      // A forged identity header changes nothing.
      const forged = await fetch(`${url}/studio/api/v1/users`, { method: 'POST', headers: { [IDENTITY_HEADER]: 'v1.e30.AAAA', 'content-type': 'application/json' }, body: '{}' });
      expect(forged.status).toBe(401);
      expect(seen).toHaveLength(0);
    } finally {
      await app.close();
    }
  });

  it('signed out: overlay pages, the SDK and media stay as they are (their URLs carry their own keys)', async () => {
    const { app, url } = await relay({ user: null });
    try {
      for (const p of ['/o/diag?key=k', '/sdk/sk.js', '/media/f1/logo.png']) {
        expect((await fetch(`${url}${p}`)).status, p).toBe(200);
        expect(seen.at(-1)!.headers[IDENTITY_HEADER], p).toBeUndefined();
      }
    } finally {
      await app.close();
    }
  });

  it('Overlay\'s own API tokens keep working on /studio/api/ (Overlay checks them), without an identity', async () => {
    const { app, url } = await relay({ user: null });
    try {
      const res = await fetch(`${url}/studio/api/v1/overlays`, { headers: { authorization: 'Bearer skp_pat_0123456789abcdef' } });
      expect(res.status).toBe(200);
      const h = seen.at(-1)!.headers;
      expect(h.authorization).toBe('Bearer skp_pat_0123456789abcdef');
      expect(h[IDENTITY_HEADER]).toBeUndefined();
      // Not the command line's local token, not a page, not something else.
      expect((await fetch(`${url}/studio/api/v1/overlays`, { headers: { authorization: 'Bearer skp_cli_abc' } })).status).toBe(401);
      expect((await fetch(`${url}/studio/ui/app.js`, { headers: { authorization: 'Bearer skp_pat_abc' } })).status).toBe(401);
      expect((await fetch(`${url}/studio/api/v1/overlays`, { headers: { authorization: 'Basic skp_pat_abc' } })).status).toBe(401);
    } finally {
      await app.close();
    }
    expect(carriesOverlayToken({ headers: { authorization: 'Bearer skp_pat_x' } }, '/api/v1/x')).toBe(true);
  });

  it('a token alone never reaches Overlay\'s setup, sign-in, session or account routes: they need a Relay sign-in', async () => {
    const { app, url } = await relay({ user: null });
    try {
      const token = { authorization: 'Bearer skp_pat_made-up', 'content-type': 'application/json' };
      for (const [method, p] of [
        ['POST', '/studio/api/v1/auth/login'],
        ['POST', '/studio/api/v1/setup'],
        ['GET', '/studio/api/v1/setup'],
        ['GET', '/studio/api/v1/auth/session'],
        ['POST', '/studio/api/v1/auth/logout'],
        ['POST', '/studio/api/v1/auth/password'],
        ['GET', '/studio/api/v1/openapi.json'],
        // Spelled the way Overlay's router decodes it, or with its dot segments.
        ['POST', '/studio/api/v1/%61uth/login'],
        ['POST', '/studio/api/v1/%73etup?x=1'],
        ['POST', '/studio/api/v1/overlays/../auth/login'],
      ] as const) {
        const res = await raw(url, p, { method, headers: token, body: method === 'POST' ? '{}' : undefined });
        expect(res.status, `${method} ${p}`).toBe(401);
        expect(JSON.parse(res.body), p).toEqual({ error: 'Not logged in', code: 'unauthenticated' });
      }
      // A connection-header trick can't take Authorization off after the check: Overlay gets it.
      const res = await raw(url, '/studio/api/v1/overlays', { headers: { authorization: 'Bearer skp_pat_made-up', cookie: 'skp_session=overlay', connection: 'authorization' } });
      expect(res.status).toBe(200);
      expect(seen).toHaveLength(1);
      expect(seen[0]!.headers.authorization).toBe('Bearer skp_pat_made-up');
    } finally {
      await app.close();
    }
    expect(tokenMayReach('/api/v1/overlays?x=1')).toBe(true);
    expect(tokenMayReach('/api/v1/tokens')).toBe(true);
    expect(tokenMayReach('/api/v1/authors')).toBe(true);
    for (const p of ['/api/v1/auth', '/api/v1/auth/totp/enroll', '/api/v1/setup?x', '/api/v1/a%75th/login', '/api/v1/%zz', '/ui/x', '/']) expect(tokenMayReach(p), p).toBe(false);
    expect(carriesOverlayToken({ headers: { authorization: 'Bearer skp_pat_x' } }, '/ui/x')).toBe(false);
  });

  it('signs who is asking: Relay user id, name, role, owner (the earliest admin), the session, the request', async () => {
    const cases: [User, Partial<IdentityClaims>][] = [
      [OWNER, { uid: OWNER.id, name: 'Juan', role: 'admin', owner: true }],
      [ADMIN, { uid: ADMIN.id, name: 'sam', role: 'admin', owner: false }],
      // The operator is older than every admin: never the owner.
      [OPERATOR, { uid: OPERATOR.id, name: 'alex', role: 'operator', owner: false }],
    ];
    for (const [user, want] of cases) {
      const { app, url, secretFile } = await relay({ user });
      try {
        const before = Date.now();
        await fetch(`${url}/studio/api/v1/shows?limit=5`, { method: 'PATCH', headers: { 'content-type': 'application/json' }, body: '{}' });
        const claims = verified(seen.at(-1)!.headers[IDENTITY_HEADER], secretFile);
        expect(claims).toMatchObject({ v: 1, ...want, m: 'PATCH', p: '/api/v1/shows?limit=5' });
        expect(claims.iat).toBeGreaterThanOrEqual(before);
        expect(claims.exp - claims.iat).toBe(30_000);
        expect(claims.jti).toMatch(/^[A-Za-z0-9_-]{22}$/);
        expect(claims.sid).toMatch(/^[A-Za-z0-9_-]{32}$/);
        expect(claims.sid).not.toContain(sessionOf(user).id);
      } finally {
        await app.close();
      }
    }
    // Each request its own header (a new jti), never one reused.
    const { app, url, secretFile } = await relay();
    try {
      await fetch(`${url}/studio/api/v1/x`);
      await fetch(`${url}/studio/api/v1/x`);
      const [a, b] = seen.slice(-2).map((r) => verified(r.headers[IDENTITY_HEADER], secretFile));
      expect(a!.jti).not.toBe(b!.jti);
      expect(fs.statSync(secretFile).mode & 0o777).toBe(0o600);
    } finally {
      await app.close();
    }
  });

  it('ends an open event stream once its Relay session has ended', async () => {
    let alive = true;
    setStudioStreamRecheckMs(50);
    const { app, url } = await relay({ alive: () => alive });
    setStudioStreamRecheckMs(30_000);
    try {
      sseClosed = false;
      const res = await fetch(`${url}/studio/api/v1/events`);
      const reader = res.body!.getReader();
      await reader.read();
      await new Promise((r) => setTimeout(r, 150));
      expect(sseClosed, 'still open while signed in').toBe(false);
      alive = false;
      await waitFor(() => sseClosed, 5000, 'the upstream stream to close');
      await expect(reader.read()).rejects.toThrow();
    } finally {
      await app.close();
    }
  });
});

describe('studio proxy: Overlay down, Studio off, none bound', () => {
  it('502 with a clear JSON error while Overlay can\'t be reached', async () => {
    const { app, url } = await relay({ port: await freePort(), status: { ...running, state: 'restarting', restarts: 3, pid: null } });
    try {
      for (const p of ['/studio/', '/studio/api/v1/system/health', '/o/diag?key=k']) {
        const res = await fetch(`${url}${p}`);
        expect(res.status, p).toBe(502);
        expect(res.headers.get('content-type')).toMatch(/^application\/json/);
        const body = (await res.json()) as { error: string };
        expect(body).toMatchObject({ code: 'studio_unavailable', studio: { state: 'restarting', restarts: 3 } });
        expect(body.error).toMatch(/can't be reached right now \(restarting\)\. Streaming is not affected/);
      }
      // A body sent to it is read and dropped: the connection stays usable.
      const post = await fetch(`${url}/studio/api/v1/media`, { method: 'POST', body: Buffer.alloc(200_000) });
      expect(post.status).toBe(502);
    } finally {
      await app.close();
    }
  });

  it('503 when the Studio is turned off', async () => {
    const { app, url } = await relay({ enabled: false });
    try {
      const res = await fetch(`${url}/studio/`);
      expect(res.status).toBe(503);
      expect(await res.json()).toEqual({ error: 'The Studio (CTD Overlay) is turned off on this server (STUDIO=off).', code: 'studio_disabled' });
      expect(seen).toHaveLength(0);
    } finally {
      await app.close();
    }
  });

  it('registers nothing when no Studio is bound', async () => {
    const { app, url } = await relay({ bind: false });
    try {
      expect((await fetch(`${url}/studio/`)).status).toBe(404);
      expect((await fetch(`${url}/o/x`)).status).toBe(404);
      expect(seen).toHaveLength(0);
    } finally {
      await app.close();
    }
  });
});

describe('proxy helpers', () => {
  it('withoutRelayCookie drops only Relay\'s session cookie', () => {
    expect(withoutRelayCookie('ctd_session=a')).toBeUndefined();
    expect(withoutRelayCookie('a=1; ctd_session=x;b=2')).toBe('a=1; b=2');
    expect(withoutRelayCookie(undefined)).toBeUndefined();
  });

  it('upstreamHeaders adds studioRequestHeaders last', () => {
    const h = upstreamHeaders({ headers: { 'x-relaypro-identity': 'forged' }, ip: '192.0.2.5', host: 'overlay.example.com', protocol: 'https' }, { host: '127.0.0.1', port: 4848 }, null, { 'X-Relaypro-Identity': 'signed' });
    expect(h).toEqual({ host: '127.0.0.1:4848', 'x-forwarded-for': '192.0.2.5', 'x-forwarded-proto': 'https', 'x-forwarded-host': 'overlay.example.com', 'x-relaypro-identity': 'signed' });
  });

  it('isRelayOrigin: scheme and host, with or without the default port', () => {
    expect(isRelayOrigin('https://relay.example.com', 'https', 'relay.example.com')).toBe(true);
    expect(isRelayOrigin('https://relay.example.com:443', 'https', 'relay.example.com')).toBe(true);
    expect(isRelayOrigin('https://relay.example.com', 'https', 'relay.example.com:443')).toBe(true);
    expect(isRelayOrigin('https://RELAY.example.com', 'https', 'relay.example.com')).toBe(true);
    expect(isRelayOrigin('http://relay.example.com', 'https', 'relay.example.com')).toBe(false);
    expect(isRelayOrigin('https://relay.example.com:8443', 'https', 'relay.example.com')).toBe(false);
    expect(isRelayOrigin('https://relay.example.com.evil.example', 'https', 'relay.example.com')).toBe(false);
    expect(isRelayOrigin('null', 'https', 'relay.example.com')).toBe(false);
    expect(isRelayOrigin('not a url', 'https', 'relay.example.com')).toBe(false);
  });

  it('connectionMayDrop: custom headers yes, end-to-end ones never', () => {
    expect(connectionMayDrop('x-custom')).toBe(true);
    for (const h of ['authorization', 'cookie', 'host', 'origin', 'content-type', 'content-length', 'if-match', 'x-skp-csrf', 'x-skp-filename', 'x-forwarded-for', 'x-relaypro-identity']) expect(connectionMayDrop(h), h).toBe(false);
  });

  it('normalizedTarget resolves dot segments and refuses what isn\'t a path', () => {
    expect(normalizedTarget('/studio/a/../b?x=1')).toEqual({ path: '/studio/b', search: '?x=1' });
    expect(normalizedTarget('//evil.example/x')).toBeNull();
    expect(normalizedTarget('http://x/')).toBeNull();
  });
});

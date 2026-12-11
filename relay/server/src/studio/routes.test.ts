// The Studio proxy on a Fastify app with Relay's helmet, against a stand-in Overlay: /studio/…
// with the prefix stripped, /o/ /sdk/ /media/ as they are, the headers Overlay gets (client
// forwarding and identity headers stripped, Host and Origin its own, Relay's session cookie
// dropped), Overlay's own answer headers, bodies over Relay's body limit, Server-Sent Events as
// they come, a closed client closing the upstream request, and the JSON errors when Overlay is
// down (502) or the Studio is off (503).

import http from 'node:http';
import type { AddressInfo } from 'node:net';
import helmet from '@fastify/helmet';
import Fastify, { type FastifyInstance } from 'fastify';
import { afterAll, afterEach, beforeAll, describe, expect, it } from 'vitest';
import { silentLog } from '../api/test-helpers.js';
import type { AppServices } from '../services.js';
import { bindStudio, type Studio } from './index.js';
import { upstreamHeaders, withoutRelayCookie } from './proxy.js';
import studioRoutes, { normalizedTarget } from './routes.js';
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

const running: StudioStatus = { state: 'running', pid: 1234, port: 0, restarts: 0, lastExit: null, problem: null, since: new Date().toISOString() };

async function relay(opts: { enabled?: boolean; port?: number; status?: StudioStatus; bind?: boolean } = {}): Promise<{ app: FastifyInstance; url: string }> {
  const services = { log: silentLog } as unknown as AppServices;
  if (opts.bind !== false) {
    const studio: Studio = {
      config: { enabled: opts.enabled ?? true, problem: null, overlayDir: '/x', entry: '/x/src/main.js', port: opts.port ?? upstreamPort, dataDir: '/d/overlay', configDir: '/d/overlay-config' },
      start: () => {},
      stop: async () => {},
      status: () => opts.status ?? running,
      addChildEnv: () => {},
    };
    bindStudio(services, studio);
  }
  const app = Fastify({ bodyLimit: 1024 * 1024 });
  await app.register(helmet, { contentSecurityPolicy: { directives: { defaultSrc: ["'self'"], frameAncestors: ["'none'"] } } });
  app.get('/api/own', async () => ({ relay: true }));
  await app.register(studioRoutes, { services });
  await app.listen({ host: '127.0.0.1', port: 0 });
  return { app, url: `http://127.0.0.1:${(app.server.address() as AddressInfo).port}` };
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
  beforeAll(async () => {
    ({ app, url } = await relay());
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
    expect(h['x-relaypro-identity']).toBeUndefined();
    expect(h['x-skp-identity']).toBeUndefined();
    expect(h['x-skp-csrf']).toBe('csrf-token');
    expect(h['x-skp-filename']).toBe('logo.png');
    expect(h['x-custom'], 'named in Connection: hop-by-hop').toBeUndefined();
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

describe('studio proxy: Overlay down, Studio off, none bound', () => {
  it('502 with a clear JSON error while Overlay can\'t be reached', async () => {
    const { app, url } = await relay({ port: await freePort(), status: { ...running, state: 'restarting', restarts: 3, pid: null } });
    try {
      for (const p of ['/studio/', '/studio/api/v1/system/health', '/o/diag?key=k']) {
        console.log('DBG get', p);
        const res = await fetch(`${url}${p}`);
        expect(res.status, p).toBe(502);
        expect(res.headers.get('content-type')).toMatch(/^application\/json/);
        const body = (await res.json()) as { error: string };
        expect(body).toMatchObject({ code: 'studio_unavailable', studio: { state: 'restarting', restarts: 3 } });
        expect(body.error).toMatch(/can't be reached right now \(restarting\)\. Streaming is not affected/);
      }
      // A body sent to it is read and dropped: the connection stays usable.
      console.log('DBG post');
      const post = await fetch(`${url}/studio/api/v1/media`, { method: 'POST', body: Buffer.alloc(200_000) });
      expect(post.status).toBe(502);
      console.log('DBG posted');
    } finally {
      await app.close();
      console.log('DBG closed');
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

  it('normalizedTarget resolves dot segments and refuses what isn\'t a path', () => {
    expect(normalizedTarget('/studio/a/../b?x=1')).toEqual({ path: '/studio/b', search: '?x=1' });
    expect(normalizedTarget('//evil.example/x')).toBeNull();
    expect(normalizedTarget('http://x/')).toBeNull();
  });
});

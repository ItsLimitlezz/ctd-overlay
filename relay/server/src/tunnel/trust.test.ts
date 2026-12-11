// Tunnel traffic is the internet for every trust decision (Relay Pro §5, docs/SECURITY.md → Remote
// access): requests on the dedicated tunnel listener are never LAN or loopback, their client IP is
// Cloudflare's header (and never a local address), Cloudflare headers anywhere else only lower trust,
// and the TLS module's LAN plain-HTTP handoff refuses them.

import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import type { AddressInfo } from 'node:net';
import { Socket } from 'node:net';
import Fastify, { type FastifyInstance } from 'fastify';
import websocket from '@fastify/websocket';
import pino from 'pino';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import WebSocket from 'ws';
import { createLanHandler } from '../api/lan.js';
import { createHttpListener, lanClientPolicy, type HttpListener } from '../tls/http-listener.js';
import { createTunnelListener, type TunnelListener } from './listener.js';
import {
  isLocalPeer,
  isLoopbackPeer,
  isTunnelRequest,
  lastMisroutedTunnelRequest,
  markTunnelRequest,
  peerKind,
  resetMisroutedTunnelRequest,
  tunnelClientIp,
  tunnelTrustPlugin,
  UNKNOWN_TUNNEL_CLIENT,
} from './trust.js';
import { hasCloudflareHeaders } from './cloudflare-headers.js';

const silent = pino({ level: 'silent' });
/** Overlay's address rules (overlay/src/net.js), beside Relay in Relay Pro's repository. */
const OVERLAY_NET = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../../../overlay/src/net.js');

function fakeReq(remoteAddress: string | undefined, headers: http.IncomingHttpHeaders = {}): http.IncomingMessage {
  const socket = new Socket();
  Object.defineProperty(socket, 'remoteAddress', { value: remoteAddress });
  const req = new http.IncomingMessage(socket);
  req.headers = headers;
  return req;
}

const defaultLan = lanClientPolicy({});

describe('trust decisions', () => {
  beforeEach(() => resetMisroutedTunnelRequest());

  it('a request from the tunnel listener is never local, whatever its peer or headers', () => {
    for (const peer of ['127.0.0.1', '::1', '::ffff:127.0.0.1', '192.168.1.20']) {
      const req = fakeReq(peer, { 'cf-connecting-ip': '192.168.1.30' });
      markTunnelRequest(req);
      expect(isTunnelRequest(req)).toBe(true);
      expect(peerKind(req, defaultLan)).toBe('tunnel');
      expect(isLocalPeer(req, defaultLan)).toBe(false);
      expect(isLoopbackPeer(req)).toBe(false);
    }
    // Even when the operator calls everything LAN.
    const everything = lanClientPolicy({ LAN_HTTP_CIDRS: '0.0.0.0/0,::/0' });
    const req = fakeReq('127.0.0.1');
    markTunnelRequest(req);
    expect(isLocalPeer(req, everything)).toBe(false);
  });

  it('without the mark: loopback, LAN and internet peers as before', () => {
    expect(peerKind(fakeReq('127.0.0.1'), defaultLan)).toBe('loopback');
    expect(peerKind(fakeReq('::1'), defaultLan)).toBe('loopback');
    expect(peerKind(fakeReq('192.168.1.20'), defaultLan)).toBe('lan');
    expect(peerKind(fakeReq('203.0.113.7'), defaultLan)).toBe('internet');
    expect(peerKind(fakeReq(undefined), defaultLan)).toBe('internet');
    expect(isLocalPeer(fakeReq('10.0.0.5'), defaultLan)).toBe(true);
    expect(isLoopbackPeer(fakeReq('127.0.0.1'))).toBe(true);
  });

  it("Cloudflare's headers on any other port only lower trust (and a loopback one is noted as a misrouted tunnel)", () => {
    for (const headers of [{ 'cf-connecting-ip': '198.51.100.4' }, { 'cf-ray': '8d1a-AMS' }, { 'cdn-loop': 'cloudflare; loops=1' }, { 'cf-visitor': '{"scheme":"https"}' }]) {
      expect(hasCloudflareHeaders(headers)).toBe(true);
      expect(peerKind(fakeReq('192.168.1.20', headers), defaultLan)).toBe('internet');
    }
    expect(lastMisroutedTunnelRequest()).toBeNull();
    expect(peerKind(fakeReq('127.0.0.1', { 'cf-ray': '8d1a-AMS' }), defaultLan)).toBe('internet');
    expect(isLoopbackPeer(fakeReq('127.0.0.1', { 'cf-ray': '8d1a-AMS' }))).toBe(false);
    expect(lastMisroutedTunnelRequest()).not.toBeNull();
    expect(hasCloudflareHeaders({ 'cdn-loop': 'fastly' })).toBe(false);
    expect(hasCloudflareHeaders({})).toBe(false);
  });

  it("the tunnel client's IP: Cf-Connecting-Ip, else the last X-Forwarded-For hop; never a local address", () => {
    expect(tunnelClientIp({ headers: { 'cf-connecting-ip': '203.0.113.9', 'x-forwarded-for': '198.51.100.1' } })).toBe('203.0.113.9');
    expect(tunnelClientIp({ headers: { 'x-forwarded-for': '10.0.0.1, 198.51.100.1' } })).toBe('198.51.100.1');
    expect(tunnelClientIp({ headers: { 'cf-connecting-ip': '2001:db8::1' } })).toBe('2001:db8::1');
    expect(tunnelClientIp({ headers: { 'cf-connecting-ip': '::ffff:203.0.113.9' } })).toBe('203.0.113.9');
    for (const local of ['127.0.0.1', '::1', '192.168.1.5', '10.1.2.3', '172.16.0.9', '100.64.0.1', 'fd00::1', 'fe80::1', '169.254.1.1', '::ffff:192.168.1.5']) {
      expect(tunnelClientIp({ headers: { 'cf-connecting-ip': local, 'x-forwarded-for': local } })).toBe(UNKNOWN_TUNNEL_CLIENT);
    }
    expect(tunnelClientIp({ headers: { 'cf-connecting-ip': 'not-an-ip' } })).toBe(UNKNOWN_TUNNEL_CLIENT);
    expect(tunnelClientIp({ headers: {} })).toBe(UNKNOWN_TUNNEL_CLIENT);
    // Nor an address the operator's LAN list (LAN_HTTP_CIDRS) would call LAN.
    const custom = lanClientPolicy({ LAN_HTTP_CIDRS: '198.51.100.0/24' });
    expect(tunnelClientIp({ headers: { 'cf-connecting-ip': '198.51.100.4' } }, (ip) => custom.isLanClient(ip))).toBe(UNKNOWN_TUNNEL_CLIENT);
    expect(defaultLan.isLanClient(UNKNOWN_TUNNEL_CLIENT)).toBe(false);
  });

  // The joint with Overlay (Relay Pro §2/§5): the Studio proxy passes the tunnel client's address on
  // in X-Forwarded-For, and Overlay's LAN-only rules (lan mode, setup, break-glass) read it.
  it.skipIf(!fs.existsSync(OVERLAY_NET))('what it passes on is never a LAN client to Overlay: the stand-in, reserved ranges, NAT64', async () => {
    const { isLanClient } = (await import(pathToFileURL(OVERLAY_NET).href)) as { isLanClient: (ip: string) => boolean };
    expect(UNKNOWN_TUNNEL_CLIENT).toBe('192.0.2.1');
    expect(isLanClient(UNKNOWN_TUNNEL_CLIENT)).toBe(false);
    for (const cf of ['0.0.0.0', '0.1.2.3', '240.0.0.1', '255.255.255.255', '198.18.0.1', '192.0.0.8', '224.0.0.1', '64:ff9b::a00:1', '::', '203.0.113.9', '2001:db8::1', 'not-an-ip']) {
      const ip = tunnelClientIp({ headers: { 'cf-connecting-ip': cf } });
      expect(isLanClient(ip), `${cf} → ${ip}`).toBe(false);
    }
    expect(isLanClient('192.168.1.5')).toBe(true); // Overlay's own LAN, for contrast
  });
});

// ---------------------------------------------------------------------------
// End to end: the real tunnel listener in front of a Fastify app
// ---------------------------------------------------------------------------

describe('tunnel listener → Fastify', () => {
  let app: FastifyInstance;
  let tunnel: TunnelListener;
  let tunnelPort: number;
  let appPort: number;
  let httpListener: HttpListener | null = null;

  beforeEach(async () => {
    resetMisroutedTunnelRequest();
    app = Fastify();
    await app.register(tunnelTrustPlugin);
    await app.register(websocket);
    app.get('/who', async (req) => ({ ip: req.ip, kind: peerKind(req.raw, defaultLan), local: isLocalPeer(req.raw, defaultLan), host: req.hostname }));
    app.get('/ws', { websocket: true }, (socket, req) => {
      socket.send(JSON.stringify({ ip: req.ip, kind: peerKind(req.raw, defaultLan) }));
    });
    await app.listen({ host: '127.0.0.1', port: 0 });
    appPort = (app.server.address() as AddressInfo).port;
    tunnel = createTunnelListener({ port: 0, handler: () => createLanHandler(app), log: silent });
    tunnelPort = await tunnel.listen();
  });
  afterEach(async () => {
    await tunnel.close();
    await httpListener?.close();
    httpListener = null;
    await app.close();
  });

  function get(port: number, path: string, headers: Record<string, string> = {}): Promise<{ status: number; body: string; headers: http.IncomingHttpHeaders }> {
    return new Promise((resolve, reject) => {
      const req = http.request({ host: '127.0.0.1', port, path, headers }, (res) => {
        let body = '';
        res.setEncoding('utf8');
        res.on('data', (c: string) => (body += c));
        res.on('end', () => resolve({ status: res.statusCode ?? 0, body, headers: res.headers }));
      });
      req.on('error', reject);
      req.end();
    });
  }

  it('listens on loopback only', async () => {
    expect((await get(tunnelPort, '/who')).status).toBe(200);
    const external = Object.values(os.networkInterfaces())
      .flat()
      .find((a) => a && a.family === 'IPv4' && !a.internal)?.address;
    if (!external) return; // no other interface here: nothing more to check
    const err = await new Promise<NodeJS.ErrnoException | null>((resolve) => {
      const req = http.request({ host: external, port: tunnelPort, path: '/who', timeout: 2000 }, () => resolve(null));
      req.on('error', (e: NodeJS.ErrnoException) => resolve(e));
      req.on('timeout', () => req.destroy(Object.assign(new Error('timeout'), { code: 'ETIMEDOUT' })));
      req.end();
    });
    expect(err?.code).toMatch(/ECONNREFUSED|ETIMEDOUT|EHOSTUNREACH/);
  });

  it('answers 503 until the app is there', async () => {
    const t = createTunnelListener({ port: 0, handler: () => null, log: silent });
    const port = await t.listen();
    expect((await get(port, '/who')).status).toBe(503);
    await t.close();
  });

  it('a tunnel request is the internet, with the visitor’s IP from Cf-Connecting-Ip', async () => {
    const res = await get(tunnelPort, '/who', { host: 'relay.example.com', 'cf-connecting-ip': '203.0.113.9', 'cf-ray': '8d1a-AMS' });
    expect(JSON.parse(res.body)).toEqual({ ip: '203.0.113.9', kind: 'tunnel', local: false, host: 'relay.example.com' });
  });

  it('a tunnel request claiming a LAN address still is not local, and gets no LAN address', async () => {
    const res = await get(tunnelPort, '/who', { 'cf-connecting-ip': '192.168.1.30', 'x-forwarded-for': '127.0.0.1' });
    expect(JSON.parse(res.body)).toMatchObject({ ip: UNKNOWN_TUNNEL_CLIENT, kind: 'tunnel', local: false });
  });

  it('the same app on its own port: loopback stays loopback; forged Cloudflare headers only demote it', async () => {
    expect(JSON.parse((await get(appPort, '/who')).body)).toMatchObject({ ip: '127.0.0.1', kind: 'loopback', local: true });
    const forged = JSON.parse((await get(appPort, '/who', { 'cf-connecting-ip': '203.0.113.9' })).body);
    // The header is not believed off the tunnel listener (ip stays the peer), and the peer is no longer local.
    expect(forged).toMatchObject({ ip: '127.0.0.1', kind: 'internet', local: false });
    expect(lastMisroutedTunnelRequest()).not.toBeNull();
  });

  it('WebSocket upgrades through the tunnel are tunnel requests too', async () => {
    const ws = new WebSocket(`ws://127.0.0.1:${tunnelPort}/ws`, { headers: { 'cf-connecting-ip': '198.51.100.23' } });
    const msg = await new Promise<string>((resolve, reject) => {
      ws.once('message', (d: Buffer) => resolve(d.toString()));
      ws.once('error', reject);
    });
    ws.close();
    expect(JSON.parse(msg)).toEqual({ ip: '198.51.100.23', kind: 'tunnel' });
  });

  it("the TLS module's LAN plain-HTTP handoff refuses requests with Cloudflare headers, even from loopback", async () => {
    const handed: string[] = [];
    httpListener = createHttpListener({
      port: 0,
      host: '127.0.0.1',
      publicPort: 443,
      challenges: new Map(),
      log: silent,
      lanHandler: () => ({
        request: (req, res) => {
          handed.push(req.url ?? '');
          res.end('lan');
        },
        upgrade: (_req, socket) => socket.destroy(),
      }),
    });
    const port = await httpListener.listen();
    const plain = await get(port, '/api/v1/status', { host: 'nas.local' });
    expect(plain.body).toBe('lan');
    const viaCloudflare = await get(port, '/api/v1/status', { host: 'relay.example.com', 'cf-ray': '8d1a-AMS', 'cf-connecting-ip': '203.0.113.9' });
    expect(viaCloudflare.status).toBe(301);
    expect(viaCloudflare.headers.location).toBe('https://relay.example.com/api/v1/status');
    expect(handed).toEqual(['/api/v1/status']);
  });
});

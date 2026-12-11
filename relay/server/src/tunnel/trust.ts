// Who a request comes from, with the tunnel in mind (docs/SECURITY.md → Remote access).
//
// cloudflared runs inside Relay's container and connects to Relay over loopback, so every request
// from the internet that comes through the tunnel has 127.0.0.1 as its TCP peer. Loopback proves
// nothing here (like over SRT, AGENTS.md). Relay therefore gives cloudflared a listener of its own
// (listener.ts, 127.0.0.1:TUNNEL_PORT) and marks every request accepted there:
//
// - a marked request is "internet" for every trust decision: never LAN, never loopback;
// - its client IP is Cloudflare's `Cf-Connecting-Ip` (else the last `X-Forwarded-For` hop), read
//   ONLY on that listener, and never a LAN or loopback address: rate limits, login lockouts and the
//   audit log see the real visitor, and no address-based LAN rule can match it;
// - a request on any other port that carries Cloudflare's headers is never local either (only ever
//   a downgrade: forged headers can't win anything), and is noted so Settings can say the tunnel
//   points at the wrong port.
//
// Code that grants anything to "local" callers must ask `peerKind` / `isLocalPeer` /
// `isLoopbackPeer`, never `req.socket.remoteAddress` or `req.ip` on its own.

import type { IncomingMessage } from 'node:http';
import type { FastifyPluginAsync, FastifyRequest } from 'fastify';
import fp from 'fastify-plugin';
import { classifyIp, canonicalIp } from '../tls/public-ip.js';
import { lanClientPolicy, type LanClientPolicy } from '../tls/http-listener.js';
import { hasCloudflareHeaders } from './cloudflare-headers.js';

export { hasCloudflareHeaders } from './cloudflare-headers.js';

const tunnelRequests = new WeakSet<IncomingMessage>();

/** The tunnel listener marks each request it accepts (before Fastify sees it). */
export function markTunnelRequest(req: IncomingMessage): void {
  tunnelRequests.add(req);
}

/** Whether this request came in on Relay's tunnel listener (i.e. from the internet through cloudflared). */
export function isTunnelRequest(req: IncomingMessage | null | undefined): boolean {
  return !!req && tunnelRequests.has(req);
}

/** Address classes that never stand for a tunnel visitor. */
const LOCAL_CLASSES = new Set(['private', 'loopback', 'cgnat', 'ula', 'link-local']);

/**
 * Stand-in client address when Cloudflare's header is missing or unusable: 192.0.2.1 (TEST-NET-1,
 * RFC 5737), which is nobody's LAN, here or in Overlay (overlay/src/net.js isLanClient: only RFC
 * 1918, loopback, link-local, CGNAT and ULA are). Not 0.0.0.0, which Overlay's private-address
 * check counts as this machine; docs/relay-pro/SIGN-IN.md.
 */
export const UNKNOWN_TUNNEL_CLIENT = '192.0.2.1';

let defaultPolicy: LanClientPolicy | null = null;
function policy(): LanClientPolicy {
  defaultPolicy ??= lanClientPolicy(process.env);
  return defaultPolicy;
}

function header(req: IncomingMessage, name: string): string | null {
  const v = req.headers[name];
  const s = Array.isArray(v) ? v[v.length - 1] : v;
  return typeof s === 'string' && s.length > 0 && s.length <= 512 ? s : null;
}

/**
 * The visitor's address for a request from the tunnel listener: `Cf-Connecting-Ip`, else the last
 * hop of `X-Forwarded-For` (the one Cloudflare appended). Never a LAN, loopback or link-local
 * address, nor one the LAN policy (LAN_HTTP_CIDRS) would call local: those become
 * UNKNOWN_TUNNEL_CLIENT, so no address-based LAN rule can ever match tunnel traffic.
 */
export function tunnelClientIp(req: Pick<IncomingMessage, 'headers'>, isLan: (ip: string) => boolean = (ip) => policy().isLanClient(ip)): string {
  const candidates: string[] = [];
  const cf = header(req as IncomingMessage, 'cf-connecting-ip');
  if (cf) candidates.push(cf.trim());
  const xff = header(req as IncomingMessage, 'x-forwarded-for');
  if (xff) {
    const last = xff.split(',').map((s) => s.trim()).filter(Boolean).at(-1);
    if (last) candidates.push(last);
  }
  for (const c of candidates) {
    const canonical = canonicalIp(c);
    if (!canonical) continue;
    if (LOCAL_CLASSES.has(classifyIp(canonical.ip))) continue;
    if (isLan(canonical.ip)) continue;
    return canonical.ip;
  }
  return UNKNOWN_TUNNEL_CLIENT;
}

export type PeerKind = 'tunnel' | 'loopback' | 'lan' | 'internet';

let misroutedAt: number | null = null;

/** When a request carrying Cloudflare's headers last reached Relay from loopback on a port other than the tunnel's. */
export function lastMisroutedTunnelRequest(): number | null {
  return misroutedAt;
}

/** Tests. */
export function resetMisroutedTunnelRequest(): void {
  misroutedAt = null;
}

/**
 * Where a request comes from, for trust decisions:
 * - 'tunnel': Relay's tunnel listener (the internet, through cloudflared);
 * - 'loopback' / 'lan': the TCP peer is loopback / a LAN address (LAN_HTTP / LAN_HTTP_CIDRS) and the
 *   request carries no Cloudflare header;
 * - 'internet': everything else.
 */
export function peerKind(req: IncomingMessage, lan: Pick<LanClientPolicy, 'isLanClient'> = policy()): PeerKind {
  if (isTunnelRequest(req)) return 'tunnel';
  const remote = req.socket?.remoteAddress;
  const canonical = remote ? canonicalIp(remote.replace(/%.*$/, '')) : null;
  if (!canonical) return 'internet';
  const loopback = classifyIp(canonical.ip) === 'loopback';
  if (hasCloudflareHeaders(req.headers)) {
    if (loopback) misroutedAt = Date.now();
    return 'internet';
  }
  if (loopback) return 'loopback';
  return lan.isLanClient(canonical.ip) ? 'lan' : 'internet';
}

/** A LAN or loopback peer that did not come through the tunnel (or claim to). */
export function isLocalPeer(req: IncomingMessage, lan?: Pick<LanClientPolicy, 'isLanClient'>): boolean {
  const kind = peerKind(req, lan);
  return kind === 'loopback' || kind === 'lan';
}

/** A loopback peer that did not come through the tunnel (or claim to). */
export function isLoopbackPeer(req: IncomingMessage): boolean {
  return peerKind(req) === 'loopback';
}

/** Fastify side: a request from the tunnel listener gets the visitor's address as `req.ip`. */
export function applyTunnelClientIp(req: FastifyRequest, isLan?: (ip: string) => boolean): void {
  if (!isTunnelRequest(req.raw)) return;
  const ip = tunnelClientIp(req.raw, isLan);
  // `ip` is a getter on Fastify's Request prototype (the socket's address, 127.0.0.1 here): an own
  // property on this request shadows it for everything after this hook (rate limits, login lockout,
  // audit, pairing).
  Object.defineProperty(req, 'ip', { value: ip, configurable: true, enumerable: true, writable: false });
  Object.defineProperty(req, 'ips', { value: [ip], configurable: true, enumerable: true, writable: false });
}

/**
 * Register before every route and before the auth plugin: tunnel requests get the visitor's
 * address; requests with Cloudflare headers from loopback on another port are noted (misrouted).
 */
const plugin: FastifyPluginAsync = async (app) => {
  app.addHook('onRequest', async (req) => {
    if (isTunnelRequest(req.raw)) applyTunnelClientIp(req);
    else if (hasCloudflareHeaders(req.headers)) peerKind(req.raw);
  });
};

export const tunnelTrustPlugin = fp(plugin, { name: 'ctd-tunnel-trust', fastify: '5.x' });

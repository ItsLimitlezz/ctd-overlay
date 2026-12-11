// The Studio proxy: requests on Relay's port forwarded to Overlay over loopback, as raw HTTP (no
// body parsing, no buffering), so uploads stream through and Server-Sent Events arrive as sent.
//
// What Overlay gets: the request as the client sent it, minus hop-by-hop headers, any
// X-Forwarded-*/Forwarded from the client, every x-relaypro-* and every x-skp-* except the two
// Overlay's own clients send (x-skp-csrf, x-skp-filename), and Relay's session cookie (Relay's,
// not Overlay's business). Plus: Host set to Overlay's own address (Overlay answers only to its
// own names); Origin set to Overlay's own when it was Relay's own (same-origin), else left as it
// was so Overlay refuses it; X-Forwarded-For/-Proto/-Host as Relay saw the client (Overlay trusts
// them from loopback: SKP_TRUST_PROXY); X-Forwarded-Prefix for /studio; then
// studioRequestHeaders() (identity.ts): Relay's signed identity header on /studio/ (Relay Pro §2).
// What the client gets: Overlay's answer as it is, with its own security headers instead of Relay's.

import http, { type IncomingHttpHeaders, type OutgoingHttpHeaders } from 'node:http';
import type { FastifyReply, FastifyRequest } from 'fastify';
import type { Logger } from 'pino';
import { SESSION_COOKIE } from '../../../shared/api.js';
import { studioRequestHeaders, type StudioIdentity } from './identity.js';
import type { StudioStatus } from './supervisor.js';

/** x-skp-* headers that Overlay's own clients send (its admin UI, the skp CLI); every other is stripped. */
export const CLIENT_SKP_HEADERS: ReadonlySet<string> = new Set(['x-skp-csrf', 'x-skp-filename']);

const HOP_BY_HOP = new Set(['connection', 'keep-alive', 'proxy-connection', 'proxy-authenticate', 'proxy-authorization', 'te', 'trailer', 'transfer-encoding', 'upgrade']);
const FORWARDING = new Set(['forwarded', 'x-real-ip', 'via']);

function stripped(name: string): boolean {
  if (HOP_BY_HOP.has(name) || FORWARDING.has(name) || name.startsWith('x-forwarded-')) return true;
  if (name.startsWith('x-relaypro-')) return true;
  return name.startsWith('x-skp-') && !CLIENT_SKP_HEADERS.has(name);
}

/** The Cookie header without Relay's session cookie; undefined when nothing is left. */
export function withoutRelayCookie(cookie: string | string[] | undefined): string | undefined {
  if (cookie === undefined) return undefined;
  const pairs = (Array.isArray(cookie) ? cookie.join('; ') : cookie)
    .split(';')
    .map((p) => p.trim())
    .filter((p) => p && p.split('=')[0]!.trim() !== SESSION_COOKIE);
  return pairs.length ? pairs.join('; ') : undefined;
}

export interface UpstreamTarget {
  host: string;
  port: number;
}

/** The headers Overlay gets for this request (see the top of this file). */
export function upstreamHeaders(
  req: Pick<FastifyRequest, 'headers' | 'ip' | 'host' | 'protocol'>,
  target: UpstreamTarget,
  prefix: string | null,
  extra: Record<string, string> = {},
): OutgoingHttpHeaders {
  const incoming: IncomingHttpHeaders = req.headers;
  // Headers the client's Connection header names are hop-by-hop too.
  const named = new Set(
    String(incoming.connection ?? '')
      .split(',')
      .map((s) => s.trim().toLowerCase())
      .filter(Boolean),
  );
  const out: OutgoingHttpHeaders = {};
  for (const [name, value] of Object.entries(incoming)) {
    if (value === undefined || stripped(name) || named.has(name) || name === 'host' || name === 'cookie' || name === 'origin') continue;
    out[name] = value;
  }
  const own = `${target.host}:${target.port}`;
  out.host = own;
  const cookie = withoutRelayCookie(incoming.cookie);
  if (cookie) out.cookie = cookie;
  const origin = incoming.origin;
  if (typeof origin === 'string') out.origin = origin === `${req.protocol}://${req.host}` ? `http://${own}` : origin;
  out['x-forwarded-for'] = req.ip;
  out['x-forwarded-proto'] = req.protocol;
  out['x-forwarded-host'] = req.host;
  if (prefix) out['x-forwarded-prefix'] = prefix;
  for (const [name, value] of Object.entries(extra)) out[name.toLowerCase()] = value;
  return out;
}

/**
 * An answer that goes out before the request's body has all arrived closes the connection: the
 * rest of the body is dropped, and Node would otherwise keep the connection busy (and Relay's
 * shutdown waiting on it).
 */
function closeIfUnread(res: http.ServerResponse): OutgoingHttpHeaders {
  return res.req && !res.req.complete ? { connection: 'close' } : {};
}

/** A JSON error the way Relay answers ({ error, code }), written on the raw response. */
function sendRaw(res: http.ServerResponse, status: number, body: Record<string, unknown>, headers: OutgoingHttpHeaders = {}): void {
  if (res.headersSent) {
    res.destroy();
    return;
  }
  for (const name of res.getHeaderNames()) res.removeHeader(name);
  const text = JSON.stringify(body);
  res.writeHead(status, { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store', 'x-content-type-options': 'nosniff', 'content-length': Buffer.byteLength(text), ...closeIfUnread(res), ...headers });
  res.end(text);
}

export interface StudioProxyOptions {
  target: UpstreamTarget;
  /** The supervisor's status, for the error when Overlay can't be reached; null when the Studio is off. */
  status: () => StudioStatus | null;
  log: Pick<Logger, 'warn' | 'debug'>;
  /** Relay Pro §2: signs who is asking on /studio/ (identity.ts); null adds nothing. */
  identity?: StudioIdentity | null;
  /** How often an open event stream re-checks that its sender is still signed in (ms). */
  recheckMs?: number;
}

export interface ForwardOptions {
  /** For an event stream: false once the person who opened it is no longer signed in (logout, expiry, removed); the stream then ends. */
  stillAllowed?: () => boolean;
}

export interface StudioProxy {
  /** Forward this request to Overlay at `path` (with its query). `prefix`: the path Relay serves it under (/studio), or null. */
  forward(req: FastifyRequest, reply: FastifyReply, path: string, prefix: string | null, opts?: ForwardOptions): void;
  /** Answer without forwarding (redirects, refusals). */
  answer(reply: FastifyReply, status: number, body: Record<string, unknown> | null, headers?: OutgoingHttpHeaders): void;
  close(): void;
}

export function createStudioProxy(opts: StudioProxyOptions): StudioProxy {
  const agent = new http.Agent({ keepAlive: true, maxSockets: 256 });

  const unavailable = (res: http.ServerResponse): void => {
    const status = opts.status();
    if (!status) {
      sendRaw(res, 503, { error: 'The Studio (CTD Overlay) is turned off on this server (STUDIO=off).', code: 'studio_disabled' });
      return;
    }
    const state = status.state === 'running' ? 'not answering' : status.state;
    sendRaw(res, 502, {
      error: `The Studio (CTD Overlay) can't be reached right now (${state}). Streaming is not affected; it restarts by itself, so try again shortly.`,
      code: 'studio_unavailable',
      studio: { state: status.state, restarts: status.restarts },
    });
  };

  return {
    answer(reply, status, body, headers = {}) {
      reply.hijack();
      const res = reply.raw;
      if (body) sendRaw(res, status, body, headers);
      else {
        for (const name of res.getHeaderNames()) res.removeHeader(name);
        res.writeHead(status, { 'cache-control': 'no-store', 'content-length': 0, ...closeIfUnread(res), ...headers });
        res.end();
      }
    },

    forward(req, reply, path, prefix, fwd = {}) {
      reply.hijack();
      const res = reply.raw;
      if (!opts.status()) {
        req.raw.resume();
        unavailable(res);
        return;
      }
      let headers: OutgoingHttpHeaders;
      try {
        headers = upstreamHeaders(req, opts.target, prefix, studioRequestHeaders(opts.identity ?? null, req, path, prefix));
      } catch (err) {
        opts.log.warn({ error: err instanceof Error ? err.message : String(err) }, 'studio proxy: could not build the request');
        req.raw.resume();
        sendRaw(res, 500, { error: 'Internal error', code: 'studio_proxy' });
        return;
      }
      const upstream = http.request({ host: opts.target.host, port: opts.target.port, method: req.method, path, headers, agent });
      let answered = false;
      upstream.on('response', (up) => {
        answered = true;
        // Overlay's answer as it is: its own security headers (CSP, CORS for overlay pages), not
        // the ones Relay's helmet put on the raw response for Relay's own pages.
        for (const name of res.getHeaderNames()) res.removeHeader(name);
        const out: OutgoingHttpHeaders = {};
        for (const [name, value] of Object.entries(up.headers)) {
          if (value !== undefined && !HOP_BY_HOP.has(name)) out[name] = value;
        }
        res.writeHead(up.statusCode ?? 502, up.statusMessage, { ...out, ...closeIfUnread(res) });
        // Server-Sent Events: headers now, each event as it comes.
        if (String(up.headers['content-type'] ?? '').startsWith('text/event-stream')) {
          res.socket?.setNoDelay(true);
          res.flushHeaders();
          // Overlay checked the identity once, when the stream opened: Relay ends it when the
          // person signs out of Relay (or is removed), as Overlay does for its own sessions.
          const still = fwd.stillAllowed;
          if (still) {
            const timer = setInterval(() => {
              if (!still()) {
                clearInterval(timer);
                upstream.destroy();
                res.destroy();
              }
            }, opts.recheckMs ?? 30_000);
            timer.unref();
            res.on('close', () => clearInterval(timer));
          }
        }
        up.on('error', () => res.destroy());
        up.pipe(res);
      });
      upstream.on('error', (err) => {
        if (answered || res.headersSent) {
          res.destroy();
          return;
        }
        opts.log.debug({ error: err.message }, 'studio proxy: Overlay not reachable');
        // Read and drop the rest of the body, so the answer arrives and the connection stays usable.
        req.raw.unpipe(upstream);
        req.raw.resume();
        unavailable(res);
      });
      // The client went away (a closed tab ends its event stream): end the upstream request too.
      res.on('close', () => {
        if (!res.writableFinished) upstream.destroy();
      });
      req.raw.on('error', () => upstream.destroy());
      req.raw.pipe(upstream);
    },

    close() {
      agent.destroy();
    },
  };
}

// The tunnel's own listener: plain HTTP on 127.0.0.1:TUNNEL_PORT (default 8090), for cloudflared
// only. Everything it accepts is marked as tunnel traffic (trust.ts: the internet, never LAN or
// loopback) and handed to the Fastify app like the LAN handoff does (api/lan.ts), WebSocket
// upgrades included. The public hostname in Cloudflare points at http://localhost:TUNNEL_PORT.

import http from 'node:http';
import type { Duplex } from 'node:stream';
import type { Logger } from 'pino';
import type { LanHandler } from '../services.js';
import { markTunnelRequest } from './trust.js';

export interface TunnelListener {
  /** Resolves with the bound port. */
  listen(): Promise<number>;
  close(): Promise<void>;
}

export function createTunnelListener(opts: {
  port: number;
  /** Always loopback in production; only tests change it (never to a non-loopback address). */
  host?: '127.0.0.1' | '::1';
  /** The Fastify app (read per request, so it can be set after listen()). */
  handler: () => LanHandler | null;
  log: Pick<Logger, 'error' | 'warn'>;
}): TunnelListener {
  const unavailable = (res: http.ServerResponse) => {
    res.writeHead(503, { 'content-type': 'text/plain; charset=utf-8', 'cache-control': 'no-store', 'retry-after': '5' });
    res.end('CTD Relay is starting');
  };
  const server = http.createServer(
    // Like the app's own server; cloudflared keeps connections open (keep-alive pool).
    { requestTimeout: 0, headersTimeout: 30_000, keepAliveTimeout: 65_000, maxHeaderSize: 16 * 1024 },
    (req, res) => {
      markTunnelRequest(req);
      const handler = opts.handler();
      if (!handler) return unavailable(res);
      try {
        handler.request(req, res);
      } catch (err) {
        opts.log.error({ err }, 'tunnel request handoff failed');
        if (!res.headersSent) res.writeHead(500, { 'content-type': 'text/plain; charset=utf-8' });
        res.end('Internal error');
      }
    },
  );
  server.on('upgrade', (req: http.IncomingMessage, socket: Duplex, head: Buffer) => {
    markTunnelRequest(req);
    socket.on('error', () => socket.destroy());
    const handler = opts.handler();
    if (!handler) {
      socket.end('HTTP/1.1 503 Service Unavailable\r\nConnection: close\r\nContent-Length: 0\r\n\r\n');
      return;
    }
    try {
      handler.upgrade(req, socket, head);
    } catch (err) {
      opts.log.error({ err }, 'tunnel upgrade handoff failed');
      socket.destroy();
    }
  });
  server.on('clientError', (_err, socket) => {
    if (socket.writable) socket.end('HTTP/1.1 400 Bad Request\r\nConnection: close\r\n\r\n');
    else socket.destroy();
  });

  let listening = false;
  return {
    listen() {
      return new Promise<number>((resolve, reject) => {
        const onError = (err: Error) => reject(err);
        server.once('error', onError);
        server.listen({ port: opts.port, host: opts.host ?? '127.0.0.1' }, () => {
          server.off('error', onError);
          server.on('error', (err) => opts.log.error({ err }, 'tunnel listener error'));
          listening = true;
          const addr = server.address();
          resolve(typeof addr === 'object' && addr ? addr.port : opts.port);
        });
      });
    },
    close() {
      if (!listening) return Promise.resolve();
      listening = false;
      return new Promise<void>((resolve) => {
        server.close(() => resolve());
        server.closeAllConnections();
      });
    },
  };
}

// Headers Cloudflare adds to every request it proxies (and cloudflared passes on). No imports, so the
// TLS module's HTTP listener can use it without an import cycle.
//
// They prove nothing on their own: anyone on the LAN can send them. They are only ever used to
// LOWER trust: a request carrying them is never treated as a LAN or loopback client, even when its
// TCP peer is local (a tunnel pointed at the wrong port, or someone pretending). The client IP is
// read from them only on Relay's dedicated tunnel listener (trust.ts).

import type { IncomingHttpHeaders } from 'node:http';

/** Cloudflare's per-request headers. */
export const CLOUDFLARE_HEADERS = ['cf-connecting-ip', 'cf-ray', 'cf-visitor', 'cf-ipcountry', 'cf-connecting-ipv6'] as const;

/** Whether the request says it came through Cloudflare (any of its headers, or `CDN-Loop: cloudflare`). */
export function hasCloudflareHeaders(headers: IncomingHttpHeaders): boolean {
  for (const h of CLOUDFLARE_HEADERS) if (headers[h] !== undefined) return true;
  const loop = headers['cdn-loop'];
  const value = Array.isArray(loop) ? loop.join(',') : (loop ?? '');
  return /(^|[\s,;])cloudflare\b/i.test(value);
}

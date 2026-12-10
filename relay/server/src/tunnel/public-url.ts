// The one place Relay decides its address as seen from outside (services.publicBaseUrl()): the
// phone's QR code (docs/API.md §11) and so the OBS socket relay (§12), OAuth redirect URIs, the chat
// overlay link, pairing approve links, and what Relay Pro hands Overlay as its public address.
//
//   1. the "Public address" setting (app.publicBaseUrl), when set;
//   2. with a tunnel token: the tunnel's public hostname, as Cloudflare's configuration names it
//      (https://<hostname>; one pointing at Relay's tunnel port first);
//   3. as before the tunnel existed: PUBLIC_HOST, else the public IP, on PUBLIC_PORT
//      (http://localhost:<WEB_PORT> with TLS_MODE=off).

import type { FastifyRequest } from 'fastify';
import type { TunnelRoute } from '../../../shared/tunnel.js';
import type { AppConfig } from '../config.js';
import { isTunnelRequest } from './trust.js';

export type PublicAddressSource = 'setting' | 'tunnel' | 'host' | 'ip' | 'local';

export interface PublicAddress {
  url: string;
  source: PublicAddressSource;
}

export interface PublicAddressInput {
  /** The "Public address" setting ('' = automatic). */
  setting: string;
  /** The tunnel's public hostname, when a tunnel token is set and Cloudflare named one. */
  tunnelHostname: string | null;
  config: Pick<AppConfig, 'tlsMode' | 'webPort' | 'publicHost' | 'publicPort'>;
  /** The public IP (discovered or PUBLIC_IP). */
  publicIp: string | null;
}

function hostForUrl(host: string): string {
  return host.includes(':') && !host.startsWith('[') ? `[${host}]` : host;
}

const HOSTNAME_RE = /^(?=.{1,253}$)[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?(?:\.[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?)+$/;

/** The hostname to use from the tunnel's routes: one reaching Relay first; never a wildcard. */
export function tunnelHostnameFrom(routes: readonly TunnelRoute[]): string | null {
  const usable = routes.filter((r) => HOSTNAME_RE.test(r.hostname));
  return (usable.find((r) => r.reachesRelay) ?? usable[0])?.hostname ?? null;
}

export function resolvePublicAddress(input: PublicAddressInput): PublicAddress {
  const setting = input.setting.trim();
  if (setting) return { url: setting.replace(/\/+$/, ''), source: 'setting' };
  if (input.tunnelHostname) return { url: `https://${input.tunnelHostname}`, source: 'tunnel' };
  const { config } = input;
  if (config.tlsMode === 'off') return { url: `http://localhost:${config.webPort}`, source: 'local' };
  const port = config.publicPort === 443 ? '' : `:${config.publicPort}`;
  if (config.publicHost) return { url: `https://${hostForUrl(config.publicHost)}${port}`, source: 'host' };
  if (input.publicIp) return { url: `https://${hostForUrl(input.publicIp)}${port}`, source: 'ip' };
  return { url: `https://localhost${port}`, source: 'local' };
}

/**
 * The host for RTMP/SRT addresses shown to a request (OBS server URL, guest feed and pull links).
 * Normally the host the request used. Not through the tunnel: Cloudflare carries HTTP and
 * WebSockets only, so the tunnel's hostname can't take RTMP or SRT. Then: LAN_HTTP_HOST (the NAS
 * address), else the public IP, else localhost. The "Ingest host" setting still wins over all of
 * these where the caller applies it.
 */
/** services.publicBaseUrl(), as main.ts builds it (and tests). Read on every call: settings and the tunnel change at runtime. */
export function publicBaseUrlFn(deps: {
  setting: () => string;
  tunnelHostname: () => string | null;
  config: PublicAddressInput['config'] & { publicIp?: string | null };
  publicIp: () => string | null | undefined;
}): () => string {
  return () =>
    resolvePublicAddress({
      setting: deps.setting(),
      tunnelHostname: deps.tunnelHostname(),
      config: deps.config,
      publicIp: deps.publicIp() ?? deps.config.publicIp ?? null,
    }).url;
}

export function mediaHostname(
  req: Pick<FastifyRequest, 'raw' | 'hostname'>,
  publicIp: string | null | (() => string | null),
  env: NodeJS.ProcessEnv = process.env,
): string {
  if (!isTunnelRequest(req.raw)) return req.hostname;
  const ip = typeof publicIp === 'function' ? publicIp() : publicIp;
  return env.LAN_HTTP_HOST?.trim() || ip || 'localhost';
}

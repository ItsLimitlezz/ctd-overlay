// Relay Pro: the names and addresses Overlay builds overlay URLs for (SKP_HOSTS), when the operator
// set none. Overlay shares its overlays with CTD OBS (the hub app's `resources`) at the first LAN
// address in SKP_HOSTS (overlay/src/app.js localBase); without one it shares nothing and its
// connection warns "set SKP_HOSTS". The old CTD Overlay app had SKP_HOSTS in its environment, which
// `relay-pro import` can't see, so Relay gives Overlay what it knows itself (docs/relay-pro/STUDIO.md).

import fs from 'node:fs';
import path from 'node:path';
import { isLocalHostName } from '../api/access.js';
import { classifyIp, normalizeIp } from '../tls/public-ip.js';
import type { StudioChildEnv } from './config.js';

export interface StudioHostSources {
  /** Settings → OBS ingest host (the address OBS streams to), as stored. */
  ingestHost: string;
  /** LAN_HTTP_HOST: the address LAN apps reach this server at (e.g. the NAS's), when set. */
  lanHttpHost?: string | null | undefined;
  /** Relay's public base URL (the "Public address" setting, the tunnel's hostname, PUBLIC_HOST …). */
  publicBaseUrl: string;
  /** This machine's non-internal IPv4 addresses (tls/public-ip.ts localIPv4Addresses). */
  localAddresses: string[];
  /** In a container its own addresses are not the LAN's: they are left out (as api/access.ts does). */
  inContainer: boolean;
}

/** Overlay's accepted form (overlay/src/config.js parseHosts), without a port: Overlay adds its own. */
const HOST_RE = /^(\[[0-9a-f:.]+\]|[a-z0-9.-]+)$/;

/** A host from a setting ("192.168.1.20", "nas.lan:1935", "https://relay.example.com/x") in Overlay's form, or null. */
export function overlayHost(value: string | null | undefined): string | null {
  let raw = (value ?? '').trim();
  if (!raw) return null;
  if (/^[a-z][a-z0-9+.-]*:\/\//i.test(raw)) {
    try {
      raw = new URL(raw).hostname;
    } catch {
      return null;
    }
  } else {
    raw = raw.replace(/\/.*$/, '');
    // host:port (not a bare IPv6 address, which has more than one colon)
    if (/^\[.*\](:\d+)?$/.test(raw)) raw = raw.replace(/^\[(.*)\](:\d+)?$/, '$1');
    else if ((raw.match(/:/g) ?? []).length === 1) raw = raw.replace(/:\d*$/, '');
  }
  raw = raw.replace(/^\[(.*)\]$/, '$1').toLowerCase().replace(/\.$/, '');
  const ip = normalizeIp(raw);
  if (ip) {
    if (['loopback', 'invalid', 'link-local'].includes(classifyIp(ip)) || ip === '0.0.0.0' || ip === '::') return null;
    const host = ip.includes(':') ? `[${ip}]` : ip;
    return HOST_RE.test(host) ? host : null;
  }
  if (raw === 'localhost' || raw.endsWith('.localhost')) return null;
  return HOST_RE.test(raw) && !raw.startsWith('.') && !raw.startsWith('-') ? raw : null;
}

/** Whether OBS on the LAN reaches `host` (a private address or a LAN-only name): those go first. */
function onLan(host: string): boolean {
  const ip = normalizeIp(host);
  if (ip) return ['private', 'cgnat', 'ula'].includes(classifyIp(ip));
  return isLocalHostName(host);
}

/**
 * SKP_HOSTS from what Relay knows: the OBS ingest host setting, LAN_HTTP_HOST, this machine's LAN
 * addresses (outside a container), the public base URL's host. LAN addresses and LAN-only names
 * first (Overlay shares its overlays at the first one), each once.
 */
export function defaultStudioHosts(src: StudioHostSources): string[] {
  const candidates = [
    src.ingestHost,
    src.lanHttpHost ?? '',
    ...(src.inContainer ? [] : src.localAddresses.filter((a) => classifyIp(a) === 'private')),
    src.publicBaseUrl,
  ];
  const hosts = [...new Set(candidates.map(overlayHost).filter((h): h is string => h !== null))];
  return [...hosts.filter(onLan), ...hosts.filter((h) => !onLan(h))];
}

/** Whether Overlay's config.json (in its config directory) names hosts itself. */
function configNamesHosts(configDir: string): boolean {
  try {
    const json = JSON.parse(fs.readFileSync(path.join(configDir, 'config.json'), 'utf8')) as { hosts?: unknown };
    const hosts = json?.hosts;
    return Array.isArray(hosts) ? hosts.length > 0 : typeof hosts === 'string' && hosts.trim() !== '';
  } catch {
    return false;
  }
}

/**
 * The Studio child's SKP_HOSTS default, read at every start: nothing when the operator set
 * SKP_HOSTS (Relay's environment) or `hosts` in Overlay's config.json; else defaultStudioHosts().
 */
export function studioHostsEnv(opts: {
  env: NodeJS.ProcessEnv;
  configDir: string;
  sources: () => StudioHostSources;
  /** Told the value when it is used and changed since the last start. */
  onDefault?: (hosts: string[]) => void;
}): StudioChildEnv {
  let last = '';
  return () => {
    if ((opts.env.SKP_HOSTS ?? '').trim() !== '' || configNamesHosts(opts.configDir)) return {};
    let hosts: string[] = [];
    try {
      hosts = defaultStudioHosts(opts.sources());
    } catch {
      return {};
    }
    if (hosts.length === 0) return {};
    const value = hosts.join(',');
    if (value !== last) {
      last = value;
      opts.onDefault?.(hosts);
    }
    return { SKP_HOSTS: value };
  };
}

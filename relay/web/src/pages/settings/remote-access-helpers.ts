// Settings → Remote access (Relay Pro §5): labels and checks, kept apart from the component so they
// can be tested without a DOM.

import type { RemoteAccessResponse, TunnelState } from '@shared/tunnel';
import type { Tone } from '../../components/utils';

export const REMOTE_ACCESS_DOCS_URL = 'https://github.com/ItsLimitlezz/ctd-overlay/blob/relay-pro/docs/relay-pro/REMOTE-ACCESS.md';

export const TUNNEL_STATE: Record<TunnelState, { label: string; tone: Tone }> = {
  off: { label: 'Off', tone: 'neutral' },
  connecting: { label: 'Connecting', tone: 'info' },
  connected: { label: 'Connected', tone: 'success' },
  error: { label: 'Needs attention', tone: 'danger' },
};

/** "Connected through 2 Cloudflare locations (ams05, fra08)", or null when not connected. */
export function connectionSummary(r: Pick<RemoteAccessResponse, 'status'>): string | null {
  const { state, connections, locations } = r.status;
  if (state !== 'connected') return null;
  const where = locations.length > 0 ? ` (${locations.join(', ')})` : '';
  const n = locations.length || connections;
  return `Connected through ${n} Cloudflare location${n === 1 ? '' : 's'}${where}, ${connections} connection${connections === 1 ? '' : 's'}.`;
}

export const SOURCE_LABEL: Record<RemoteAccessResponse['effectiveSource'], string> = {
  setting: 'the Public address setting',
  tunnel: "the tunnel's public hostname in Cloudflare",
  host: 'PUBLIC_HOST',
  ip: 'the detected public IP',
  local: 'this computer only (no public address known)',
};

/** Error for a typed public address, or null when it is fine ('' = automatic). */
export function validatePublicAddress(value: string): string | null {
  const v = value.trim();
  if (!v) return null;
  let u: URL;
  try {
    u = new URL(v);
  } catch {
    return 'Use a full address starting with https://, e.g. https://relay.example.com';
  }
  if (u.protocol !== 'https:' && u.protocol !== 'http:') return 'Use a full address starting with https://, e.g. https://relay.example.com';
  if (u.username || u.password || u.search || u.hash) return 'Use just the address, without a login, query string or #fragment.';
  return null;
}

/** Quick check before sending (the server checks for real): a token, or the command that holds one. */
export function looksLikeTunnelToken(value: string): boolean {
  return /eyJ[A-Za-z0-9+/_-]{20,}/.test(value.trim());
}

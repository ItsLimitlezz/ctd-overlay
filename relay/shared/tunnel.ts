// Remote access without port forwarding (Relay Pro, docs/relay-pro/REMOTE-ACCESS.md): Relay runs
// `cloudflared` itself and Cloudflare carries the web UI, the API and its WebSockets to Relay over
// an outbound connection. Shared by the server (server/src/tunnel/) and Settings → Remote access.

/** Default loopback port cloudflared delivers the tunnel's requests to (env TUNNEL_PORT). */
export const DEFAULT_TUNNEL_PORT = 8090;

/** cloudflared release Relay ships (Dockerfile, scripts/setup-tools.mjs). Apache-2.0. */
export const CLOUDFLARED_VERSION = '2026.11.2';

/** Longest tunnel token accepted (Cloudflare's are a few hundred characters of base64). */
export const TUNNEL_TOKEN_MAX = 4096;

export type TunnelState = 'off' | 'connecting' | 'connected' | 'error';

/** Where the tunnel token comes from: the TUNNEL_TOKEN environment variable wins over Settings. */
export type TunnelTokenSource = 'env' | 'settings' | null;

/** A public hostname of the tunnel, as configured in the Cloudflare dashboard (read from cloudflared's log). */
export interface TunnelRoute {
  hostname: string;
  /** Where Cloudflare sends it, e.g. "http://localhost:8090". */
  service: string;
  /** Whether that is Relay's tunnel port (anything else bypasses Relay's tunnel trust rules). */
  reachesRelay: boolean;
}

export interface TunnelStatus {
  state: TunnelState;
  /** Connections to Cloudflare's edge (cloudflared keeps up to 4). */
  connections: number;
  /** Cloudflare locations of those connections (e.g. "ams05"), each once. */
  locations: string[];
  /** Plain words: what is happening or what is wrong (never contains the token). */
  message: string | null;
  /** The public hostnames Cloudflare routes to this tunnel (empty until cloudflared has its configuration). */
  routes: TunnelRoute[];
  /** What to set as the service of the public hostname in Cloudflare, e.g. "http://localhost:8090". */
  originUrl: string;
  /** cloudflared's version, once it has started. */
  version: string | null;
  /** When the state last changed (ISO). */
  since: string;
}

/** GET /api/remote-access [admin] */
export interface RemoteAccessResponse {
  status: TunnelStatus;
  /** Whether a token is set (never the token itself). */
  tokenSet: boolean;
  /** 'env' means TUNNEL_TOKEN is set: the token can't be changed from the web UI. */
  tokenSource: TunnelTokenSource;
  /** The "Public address" setting (Settings → General calls it the public base URL). Empty = automatic. */
  publicAddress: string;
  /** The address Relay actually uses for outside links right now (QR code, OAuth, overlay links). */
  effectivePublicAddress: string;
  /** Where that address comes from. */
  effectiveSource: 'setting' | 'tunnel' | 'host' | 'ip' | 'local';
  /** TLS_MODE=auto skips Let's Encrypt while a tunnel token is set (no port 80/443 forward needed). */
  letsEncryptSkipped: boolean;
}

/** PUT /api/remote-access/token [admin] — set or replace the token (write-only). */
export interface PutTunnelTokenRequest {
  token: string;
}

/** PUT /api/remote-access [admin] — the public address ('' = automatic). */
export interface PutRemoteAccessRequest {
  publicAddress: string;
}

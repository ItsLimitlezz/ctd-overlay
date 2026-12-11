// Remote access (Settings → Remote access): the tunnel token, the tunnel listener and the
// cloudflared supervisor, together.
//
// The token comes from TUNNEL_TOKEN (wins; the web UI then can't change it) or from Settings, where
// it is stored encrypted (secrets scope 'tunnel', key 'token'), write-only: no route returns it and
// no log line contains it. Without a token nothing runs and nothing listens: Relay behaves exactly
// as before the tunnel existed.

import type { Logger } from 'pino';
import { TUNNEL_TOKEN_MAX, type TunnelStatus, type TunnelTokenSource } from '../../../shared/tunnel.js';
import type { LanHandler, ScopedSecrets } from '../services.js';
import { createTunnelListener, type TunnelListener } from './listener.js';
import { tunnelHostnameFrom } from './public-url.js';
import { createTunnelSupervisor, type TunnelSupervisor } from './supervisor.js';
import { lastMisroutedTunnelRequest } from './trust.js';

/** Encrypted secrets scope and key of the tunnel token set in Settings. */
export const TUNNEL_SECRET_SCOPE = 'tunnel';
export const TUNNEL_SECRET_KEY = 'token';

export class TunnelTokenError extends Error {
  constructor(
    message: string,
    readonly code: 'invalid' | 'env_managed',
  ) {
    super(message);
    this.name = 'TunnelTokenError';
  }
}

const TOKEN_IN_TEXT_RE = /eyJ[A-Za-z0-9+/_-]{20,}={0,2}/g;

/**
 * The token from what someone pasted: the token itself, or the whole command the Cloudflare
 * dashboard shows (`cloudflared service install eyJ…`, `cloudflared tunnel run --token eyJ…`).
 * Checked to be a Cloudflare tunnel token (base64 JSON with the account, tunnel id and secret).
 */
export function parseTunnelToken(input: string): string {
  const text = input.trim();
  if (!text) throw new TunnelTokenError('Paste the tunnel token from the Cloudflare dashboard.', 'invalid');
  if (text.length > TUNNEL_TOKEN_MAX) throw new TunnelTokenError(`That is longer than any tunnel token (${TUNNEL_TOKEN_MAX} characters at most).`, 'invalid');
  const found = text.match(TOKEN_IN_TEXT_RE);
  const candidate = found?.length ? found[found.length - 1]! : text;
  if (!/^[A-Za-z0-9+/_-]+={0,2}$/.test(candidate)) {
    throw new TunnelTokenError("That doesn't look like a tunnel token: it is a long code starting with eyJ, on the tunnel's page in the Cloudflare dashboard.", 'invalid');
  }
  let decoded: unknown;
  try {
    decoded = JSON.parse(Buffer.from(candidate, candidate.includes('-') || candidate.includes('_') ? 'base64url' : 'base64').toString('utf8'));
  } catch {
    decoded = null;
  }
  const d = decoded as { a?: unknown; t?: unknown; s?: unknown } | null;
  if (!d || typeof d.a !== 'string' || typeof d.t !== 'string' || typeof d.s !== 'string' || !d.a || !d.t || !d.s) {
    throw new TunnelTokenError("That doesn't look like a Cloudflare tunnel token. Copy it again from the tunnel's page in the Cloudflare dashboard (the code after --token, starting with eyJ).", 'invalid');
  }
  return candidate;
}

export interface RemoteAccessOptions {
  log: Logger;
  secrets: ScopedSecrets;
  /** TUNNEL_TOKEN (wins over Settings), or null. */
  envToken: string | null;
  /** TUNNEL_PORT: the loopback port cloudflared delivers to. */
  port: number;
  /** cloudflared binary. */
  bin: string;
}

export interface RemoteAccessDeps {
  supervisor?: TunnelSupervisor;
  listener?: (handler: () => LanHandler | null) => TunnelListener;
}

export class RemoteAccess {
  private readonly log: Logger;
  private readonly secrets: ScopedSecrets;
  private readonly envToken: string | null;
  readonly port: number;
  private readonly supervisor: TunnelSupervisor;
  private readonly makeListener: (handler: () => LanHandler | null) => TunnelListener;

  private settingsToken: string | null = null;
  private loaded = false;
  private handler: LanHandler | null = null;
  private started = false;
  private listener: TunnelListener | null = null;
  private listenerError: string | null = null;
  private stopped = false;

  constructor(opts: RemoteAccessOptions, deps: RemoteAccessDeps = {}) {
    this.log = opts.log;
    this.secrets = opts.secrets;
    this.envToken = opts.envToken?.trim() ? opts.envToken.trim() : null;
    this.port = opts.port;
    this.supervisor = deps.supervisor ?? createTunnelSupervisor({ log: opts.log, bin: opts.bin, originPort: opts.port });
    this.makeListener =
      deps.listener ?? ((handler) => createTunnelListener({ port: this.port, handler, log: this.log }));
  }

  /** Read the stored token (before TLS starts, so TLS_MODE=auto knows whether to skip Let's Encrypt). */
  async load(): Promise<void> {
    if (this.loaded) return;
    try {
      this.settingsToken = (await this.secrets.get(TUNNEL_SECRET_KEY)) || null;
    } catch (err) {
      this.log.error({ err: err instanceof Error ? err.message : String(err) }, 'tunnel: could not read the stored tunnel token');
      this.settingsToken = null;
    }
    this.loaded = true;
    if (this.envToken && this.settingsToken) this.log.info('tunnel: TUNNEL_TOKEN is set, so it is used instead of the token saved in Settings');
  }

  /** Start serving the tunnel (after the app listens): the listener, then cloudflared. */
  async start(handler: LanHandler): Promise<void> {
    await this.load();
    this.handler = handler;
    this.started = true;
    await this.sync();
  }

  async stop(): Promise<void> {
    this.stopped = true;
    await this.supervisor.stop();
    await this.closeListener();
  }

  /** The token in force (env first), or null. Never sent to a client or a log. */
  private token(): string | null {
    return this.envToken ?? this.settingsToken;
  }

  tokenSource(): TunnelTokenSource {
    if (this.envToken) return 'env';
    return this.settingsToken ? 'settings' : null;
  }

  /** A tunnel token is configured (whether or not it is connected right now). */
  wantsTunnel(): boolean {
    return this.token() !== null;
  }

  /** The tunnel's public hostname from Cloudflare's configuration, while a token is set. */
  tunnelHostname(): string | null {
    if (!this.wantsTunnel()) return null;
    return tunnelHostnameFrom(this.supervisor.status().routes);
  }

  async setToken(input: string): Promise<void> {
    if (this.envToken) throw new TunnelTokenError('The tunnel token comes from the TUNNEL_TOKEN environment variable; change it there and restart Relay.', 'env_managed');
    const token = parseTunnelToken(input);
    await this.secrets.set(TUNNEL_SECRET_KEY, token);
    this.settingsToken = token;
    await this.sync();
  }

  async clearToken(): Promise<void> {
    if (this.envToken) throw new TunnelTokenError('The tunnel token comes from the TUNNEL_TOKEN environment variable; remove it there and restart Relay.', 'env_managed');
    await this.secrets.delete(TUNNEL_SECRET_KEY);
    this.settingsToken = null;
    await this.sync();
  }

  status(): TunnelStatus {
    const s = this.supervisor.status();
    if (!this.wantsTunnel()) return s;
    if (this.listenerError) return { ...s, state: 'error', message: this.listenerError };
    const misrouted = lastMisroutedTunnelRequest();
    if (s.state === 'connected' && s.message === null && misrouted !== null && Date.now() - misrouted < 10 * 60_000) {
      return {
        ...s,
        message: `Some requests from Cloudflare reach Relay on another port than the tunnel's. Point every public hostname of this tunnel at ${s.originUrl}; until then those visitors share one address for login protection.`,
      };
    }
    return s;
  }

  private async sync(): Promise<void> {
    if (!this.started || this.stopped) return;
    const token = this.token();
    if (token) {
      await this.openListener();
      await this.supervisor.apply(token);
    } else {
      await this.supervisor.apply(null);
      await this.closeListener();
    }
  }

  private async openListener(): Promise<void> {
    if (this.listener) return;
    const listener = this.makeListener(() => this.handler);
    try {
      await listener.listen();
      this.listener = listener;
      this.listenerError = null;
      this.log.info(`tunnel: listening for cloudflared on http://127.0.0.1:${this.port}`);
    } catch (err) {
      const code = (err as NodeJS.ErrnoException).code ?? (err instanceof Error ? err.message : String(err));
      this.listenerError = `Relay can't open its tunnel port ${this.port} on this machine (${code}). Free it or set TUNNEL_PORT to another port, then restart Relay.`;
      this.log.error({ port: this.port, code }, 'tunnel: could not open the tunnel listener');
    }
  }

  private async closeListener(): Promise<void> {
    const listener = this.listener;
    this.listener = null;
    this.listenerError = null;
    await listener?.close();
  }
}

const bound = new WeakMap<object, RemoteAccess>();

/** main.ts (and tests) hand the services their remote access. */
export function bindRemoteAccess(services: object, remote: RemoteAccess): void {
  bound.set(services, remote);
}

export function remoteAccessOf(services: object): RemoteAccess | null {
  return bound.get(services) ?? null;
}

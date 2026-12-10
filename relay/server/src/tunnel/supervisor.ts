// Tunnel supervisor: runs Cloudflare's `cloudflared` so Relay is reachable from the internet with
// nothing forwarded on the router (docs/relay-pro/REMOTE-ACCESS.md).
//
//   cloudflared tunnel --no-autoupdate --output json --loglevel info --metrics 127.0.0.1:0 run
//
// with the tunnel token in the child's environment (TUNNEL_TOKEN, which cloudflared reads for
// `--token`), never on the command line, so it can't be read from the process list. The child gets
// a minimal environment, not Relay's (MASTER_KEY and friends stay out). The tunnel is "remotely
// managed": its public hostnames and where they go are set in the Cloudflare dashboard, and
// cloudflared logs that configuration, which is how Relay learns its public address and checks
// that it points at Relay's tunnel port.
//
// Restarts with backoff when cloudflared exits; never restarts on a token cloudflared calls
// invalid (nothing would change until someone pastes a new one). Every line is redacted (the token
// and its secret) before it reaches Relay's log or the status.

import type { ChildProcess } from 'node:child_process';
import { constants as fsConstants } from 'node:fs';
import fs from 'node:fs/promises';
import type { Logger } from 'pino';
import type { TunnelRoute, TunnelState, TunnelStatus } from '../../../shared/tunnel.js';
import { defaultSpawn, onLines, terminate, type SpawnFn } from '../media/process-utils.js';
import { parseCloudflaredLine, type CloudflaredEvent, type IngressRule } from './cloudflared-log.js';

const RESTART_MIN_MS = 2_000;
const RESTART_MAX_MS = 5 * 60_000;
/** A run this long resets the backoff. */
const HEALTHY_AFTER_MS = 60_000;
/** The same warning line is logged at most once a minute (cloudflared repeats itself while offline). */
const REPEAT_LOG_MS = 60_000;

/** cloudflared's arguments. The token is NOT here: it goes in the environment (cloudflaredEnv). */
export function cloudflaredArgs(): string[] {
  return ['tunnel', '--no-autoupdate', '--output', 'json', '--loglevel', 'info', '--metrics', '127.0.0.1:0', 'run'];
}

/** Variables passed through to cloudflared (system paths, proxies, CA bundles); nothing of Relay's own. */
const PASS_ENV = [
  'PATH',
  'HOME',
  'USERPROFILE',
  'SystemRoot',
  'SYSTEMROOT',
  'TEMP',
  'TMP',
  'TZ',
  'LANG',
  'HTTPS_PROXY',
  'https_proxy',
  'HTTP_PROXY',
  'http_proxy',
  'NO_PROXY',
  'no_proxy',
  'SSL_CERT_FILE',
  'SSL_CERT_DIR',
];

/** The child's environment: a short allow-list from Relay's, plus the token. */
export function cloudflaredEnv(base: NodeJS.ProcessEnv, token: string): NodeJS.ProcessEnv {
  const env: NodeJS.ProcessEnv = {};
  for (const key of PASS_ENV) if (base[key] !== undefined) env[key] = base[key];
  env.TUNNEL_TOKEN = token;
  return env;
}

/** Strings that must never be logged for this token: the token itself and the secret inside it. */
export function tokenSecrets(token: string): string[] {
  const out = new Set<string>();
  const t = token.trim();
  if (t.length >= 8) out.add(t);
  try {
    const decoded = JSON.parse(Buffer.from(t, 'base64').toString('utf8')) as { s?: unknown };
    if (typeof decoded.s === 'string' && decoded.s.length >= 8) out.add(decoded.s);
  } catch {
    // not a Cloudflare token: only the text itself
  }
  return [...out];
}

/** A line with every token secret replaced, and token-ish flags/settings masked whatever they hold. */
export function redactTunnelText(text: string, secrets: readonly string[]): string {
  let out = text;
  for (const s of secrets) out = out.split(s).join('[redacted]');
  return out
    .replace(/(--token(?:-file)?[=\s]+)\S+/gi, '$1[redacted]')
    .replace(/(TUNNEL_TOKEN=)\S+/g, '$1[redacted]')
    .replace(/(\btoken:)[^\s\]]+/gi, '$1[redacted]')
    .replace(/eyJ[A-Za-z0-9+/_=-]{40,}/g, '[redacted]');
}

/** Whether an ingress service is Relay's tunnel listener (http://localhost:<port> or 127.0.0.1 / [::1]). */
export function serviceReachesPort(service: string, port: number): boolean {
  let u: URL;
  try {
    u = new URL(service);
  } catch {
    return false;
  }
  if (u.protocol !== 'http:') return false;
  const host = u.hostname.replace(/^\[|\]$/g, '');
  const p = u.port ? Number(u.port) : 80;
  return (host === 'localhost' || host === '127.0.0.1' || host === '::1') && p === port;
}

export interface TunnelSupervisorOptions {
  log: Logger;
  /** cloudflared path (or a bare name on PATH). */
  bin: string;
  /** Relay's loopback tunnel port (the service a public hostname should point at). */
  originPort: number;
}

export interface TunnelSupervisorDeps {
  spawn?: SpawnFn;
  now?: () => number;
  /** Relay's environment, from which a few system variables are passed on (default process.env). */
  env?: NodeJS.ProcessEnv;
  binaryExists?: (bin: string) => Promise<boolean>;
  restartMinMs?: number;
  restartMaxMs?: number;
  /** How long cloudflared gets to close its connections on stop before SIGKILL. */
  stopGraceMs?: number;
}

export interface TunnelSupervisor {
  /** Run with this token (restarts when it changes), or stop with null. Never throws. */
  apply(token: string | null): Promise<void>;
  stop(): Promise<void>;
  status(): TunnelStatus;
  /** A cloudflared process is running right now (tests). */
  running(): boolean;
}

async function defaultBinaryExists(bin: string): Promise<boolean> {
  if (!bin.includes('/') && !bin.includes('\\')) return true; // PATH lookup: spawn reports ENOENT
  try {
    await fs.access(bin, process.platform === 'win32' ? fsConstants.F_OK : fsConstants.X_OK);
    return true;
  } catch {
    return false;
  }
}

function seconds(ms: number): string {
  const s = Math.max(1, Math.round(ms / 1000));
  return s >= 120 ? `${Math.round(s / 60)} min` : `${s} s`;
}

export function createTunnelSupervisor(opts: TunnelSupervisorOptions, deps: TunnelSupervisorDeps = {}): TunnelSupervisor {
  const { log, bin, originPort } = opts;
  const spawn = deps.spawn ?? defaultSpawn;
  const now = deps.now ?? Date.now;
  const baseEnv = deps.env ?? process.env;
  const binaryExists = deps.binaryExists ?? defaultBinaryExists;
  const restartMin = deps.restartMinMs ?? RESTART_MIN_MS;
  const restartMax = deps.restartMaxMs ?? RESTART_MAX_MS;
  const stopGrace = deps.stopGraceMs ?? 5_000;
  const originUrl = `http://localhost:${originPort}`;
  const notFound = `cloudflared was not found at ${bin}. Run \`npm run setup-tools\` (the Docker image has it), or set CLOUDFLARED_BIN.`;

  let token: string | null = null;
  let secrets: string[] = [];
  let proc: ChildProcess | null = null;
  let startedAt = 0;
  let attempt = 0;
  let restartTimer: NodeJS.Timeout | null = null;
  let generation = 0;

  // What cloudflared told us (reset on each start).
  const connections = new Map<number, string | null>();
  let rules: IngressRule[] = [];
  let version: string | null = null;
  let problem: { kind: 'bad-token' | 'unauthorized' | 'unreachable' | 'error' | 'missing' | 'exited'; text: string } | null = null;
  let state: TunnelState = 'off';
  let since = now();
  const lastLogged = new Map<string, number>();

  const redact = (text: string) => redactTunnelText(text, secrets);

  function routes(): TunnelRoute[] {
    return rules.map((r) => ({ hostname: r.hostname, service: r.service, reachesRelay: serviceReachesPort(r.service, originPort) }));
  }

  function setState(next: TunnelState): void {
    if (next === state) return;
    state = next;
    since = now();
  }

  function recompute(): void {
    if (!token) return setState('off');
    if (proc && connections.size > 0) return setState('connected');
    if (problem && (problem.kind === 'bad-token' || problem.kind === 'unauthorized' || problem.kind === 'missing' || problem.kind === 'exited')) return setState('error');
    setState('connecting');
  }

  function message(): string | null {
    if (state === 'off') return 'Remote access is off: no tunnel token is set.';
    if (state === 'connected') {
      const wrong = routes().filter((r) => !r.reachesRelay);
      if (wrong.length > 0) {
        const r = wrong[0]!;
        return `Connected, but Cloudflare sends ${r.hostname} to ${r.service}. Change that public hostname's service to ${originUrl} in the Cloudflare dashboard.`;
      }
      if (rules.length === 0) return `Connected. Add a public hostname to the tunnel in the Cloudflare dashboard, with the service ${originUrl}.`;
      return null;
    }
    return problem?.text ?? (state === 'connecting' ? 'Connecting to Cloudflare…' : null);
  }

  function onEvent(e: CloudflaredEvent): void {
    switch (e.kind) {
      case 'version':
        version = e.version;
        break;
      case 'connected':
        connections.set(e.index, e.location);
        problem = null;
        break;
      case 'disconnected':
        connections.delete(e.index);
        break;
      case 'config': {
        rules = e.rules;
        const names = rules.map((r) => `${r.hostname} → ${r.service}`);
        log.info({ routes: names }, 'tunnel: Cloudflare configuration received');
        break;
      }
      case 'bad-token':
        problem = { kind: 'bad-token', text: "Cloudflare doesn't accept this tunnel token. Copy it again from the tunnel's page in the Cloudflare dashboard and paste it in Settings → Remote access." };
        break;
      case 'unauthorized':
        if (connections.size === 0) {
          problem = { kind: 'unauthorized', text: 'Cloudflare refused the tunnel token (the tunnel may have been deleted, or its token rotated). Paste the current token from the Cloudflare dashboard.' };
        }
        break;
      case 'unreachable':
        if (connections.size === 0) problem = { kind: 'unreachable', text: `Can't reach Cloudflare yet (${redact(e.detail).slice(0, 200)}). Relay keeps trying; check this server's internet connection and DNS.` };
        break;
      case 'error':
        if (connections.size === 0 && problem?.kind !== 'unauthorized') problem = { kind: 'error', text: `Cloudflare connection problem: ${redact(e.detail).slice(0, 200)}. Relay keeps trying.` };
        break;
    }
    recompute();
  }

  function onLine(raw: string): void {
    const parsed = parseCloudflaredLine(raw);
    if (!parsed) return;
    const text = redact(parsed.text).slice(0, 2000);
    if (parsed.event) onEvent(parsed.event);
    if (parsed.event?.kind === 'connected' || parsed.event?.kind === 'disconnected') {
      log.info({ connections: connections.size }, `cloudflared: ${text}`);
    } else if (parsed.level === 'warn' || parsed.level === 'error') {
      const t = now();
      const last = lastLogged.get(text);
      if (last === undefined || t - last >= REPEAT_LOG_MS) {
        lastLogged.set(text, t);
        if (lastLogged.size > 200) lastLogged.clear();
        log.warn(`cloudflared: ${text}`);
      }
    } else {
      log.debug(`cloudflared: ${text}`);
    }
  }

  function killOnExit(): void {
    try {
      proc?.kill();
    } catch {
      // ignore
    }
  }

  function spawnProcess(gen: number): void {
    if (!token || gen !== generation) return;
    connections.clear();
    rules = [];
    let child: ChildProcess;
    try {
      child = spawn(bin, cloudflaredArgs(), { stdio: ['ignore', 'pipe', 'pipe'], windowsHide: true, env: cloudflaredEnv(baseEnv, token) });
    } catch (err) {
      problem = { kind: 'missing', text: notFound };
      log.error({ err: redact(err instanceof Error ? err.message : String(err)) }, 'tunnel: could not start cloudflared');
      recompute();
      return;
    }
    proc = child;
    startedAt = now();
    onLines(child.stdout, onLine);
    onLines(child.stderr, onLine);
    let ended = false;
    const onEnd = (code: number | null, signal: NodeJS.Signals | null, spawnError?: NodeJS.ErrnoException) => {
      if (ended) return;
      ended = true;
      if (proc !== child) return;
      proc = null;
      connections.clear();
      if (!token || gen !== generation) return recompute();
      if (spawnError && (spawnError.code === 'ENOENT' || spawnError.code === 'EACCES')) {
        problem = { kind: 'missing', text: notFound };
        log.error(notFound);
        return recompute(); // nothing to retry until it is installed
      }
      if (problem?.kind === 'bad-token') {
        log.error('tunnel: cloudflared says the tunnel token is not valid; not restarting until a new token is saved');
        return recompute();
      }
      if (now() - startedAt >= HEALTHY_AFTER_MS) attempt = 0;
      const delay = Math.min(restartMax, restartMin * 2 ** attempt);
      attempt++;
      const why = problem && problem.kind !== 'exited' ? ` ${problem.text}` : '';
      problem = { kind: 'exited', text: `cloudflared stopped (${signal ?? `exit code ${code}`}); restarting in ${seconds(delay)}.${why}` };
      log.warn({ code, signal, attempt }, `tunnel: cloudflared exited; restarting in ${seconds(delay)}`);
      recompute();
      restartTimer = setTimeout(() => {
        restartTimer = null;
        if (token && !proc && gen === generation) spawnProcess(gen);
      }, delay);
      restartTimer.unref?.();
    };
    child.on('error', (err: NodeJS.ErrnoException) => {
      if (child.pid === undefined) onEnd(null, null, err);
      else log.warn({ err: redact(err.message) }, 'tunnel: cloudflared process error');
    });
    // 'close' (not 'exit'): its last lines (e.g. "token is not valid") are read before deciding to restart.
    child.on('close', (code, signal) => onEnd(code, signal));
    if (problem?.kind === 'exited') problem = null; // a fresh start: "connecting" until it says otherwise
    if (child.pid !== undefined) log.info({ pid: child.pid, origin: originUrl }, 'tunnel: cloudflared started');
    recompute();
  }

  async function stopProcess(): Promise<void> {
    generation++;
    if (restartTimer) clearTimeout(restartTimer);
    restartTimer = null;
    const child = proc;
    proc = null;
    connections.clear();
    if (child) await terminate(child, stopGrace);
  }

  return {
    async apply(next) {
      const wanted = next?.trim() ? next.trim() : null;
      // Same token, already running or waiting to restart: nothing to do. (Saving the same token again
      // after a "not installed" or "invalid token" error does retry.)
      if (wanted !== null && wanted === token && (proc || restartTimer)) return;
      if (wanted === null && token === null) return recompute();
      await stopProcess();
      token = wanted;
      secrets = wanted ? tokenSecrets(wanted) : [];
      problem = null;
      attempt = 0;
      version = null;
      rules = [];
      if (!wanted) {
        process.off('exit', killOnExit);
        recompute();
        log.info('tunnel: remote access off');
        return;
      }
      process.off('exit', killOnExit);
      process.once('exit', killOnExit);
      if (!(await binaryExists(bin).catch(() => false))) {
        problem = { kind: 'missing', text: notFound };
        log.warn(notFound);
        recompute();
        return;
      }
      setState('connecting');
      spawnProcess(generation);
    },

    async stop() {
      await stopProcess();
      process.off('exit', killOnExit);
      token = null;
      secrets = [];
      problem = null;
      recompute();
    },

    status() {
      return {
        state,
        connections: proc ? connections.size : 0,
        locations: [...new Set([...connections.values()].filter((l): l is string => !!l))].sort(),
        message: message(),
        routes: routes(),
        originUrl,
        version,
        since: new Date(since).toISOString(),
      };
    },

    running() {
      return proc !== null;
    },
  };
}

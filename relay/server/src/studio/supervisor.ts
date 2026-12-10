// The Studio supervisor: CTD Overlay as a child process of Relay, the way Relay runs MediaMTX and
// FFmpeg. Started once Relay listens; restarted with backoff when it exits (1 s, doubling to 30 s,
// back to 1 s once it stayed up a minute); its JSON log lines go to Relay's log; stopped with
// SIGTERM, then SIGKILL after 10 s, when Relay shuts down. Nothing here ever throws into Relay:
// Overlay failing (or missing) is a state on Relay's status, and streaming never waits on it.

import { spawn as nodeSpawn, type ChildProcess, type SpawnOptions } from 'node:child_process';
import http from 'node:http';
import readline from 'node:readline';
import type { Readable } from 'node:stream';
import type { Logger } from 'pino';

export type StudioState = 'starting' | 'running' | 'restarting' | 'stopped' | 'disabled';

export interface StudioExit {
  code: number | null;
  signal: string | null;
  at: string;
  /** How long that run lasted. */
  uptimeMs: number;
}

export interface StudioStatus {
  state: StudioState;
  pid: number | null;
  port: number;
  /** Restarts since Relay started (not counting the first start). */
  restarts: number;
  lastExit: StudioExit | null;
  /** Why it is stopped or disabled when that isn't by choice; null otherwise. */
  problem: string | null;
  /** When the state last changed (ISO 8601). */
  since: string;
}

export interface StudioBackoff {
  initialMs: number;
  maxMs: number;
  /** A run at least this long resets the delay to initialMs. */
  resetAfterMs: number;
}

export const DEFAULT_BACKOFF: StudioBackoff = { initialMs: 1000, maxMs: 30_000, resetAfterMs: 60_000 };
export const DEFAULT_STOP_TIMEOUT_MS = 10_000;
/** Overlay's exit code for a configuration error (EX_CONFIG): restarting can't fix it. */
export const EXIT_CONFIG = 78;

export interface StudioSupervisorOptions {
  enabled: boolean;
  /** Why it is disabled when it should run (shown on the status). */
  problem?: string | null;
  command: string;
  args: string[];
  cwd?: string;
  /** The child's environment, read at every start. */
  env: () => NodeJS.ProcessEnv;
  port: number;
  log: Pick<Logger, 'info' | 'warn' | 'error' | 'debug'>;
  /** Runs before every start (directories); a throw is that start failing. */
  prepare?: () => void;
  /** True once the child serves (default: GET http://127.0.0.1:<port>/healthz answers 200). */
  ready?: () => Promise<boolean>;
  readyIntervalMs?: number;
  backoff?: Partial<StudioBackoff>;
  stopTimeoutMs?: number;
  now?: () => number;
  /** Tests: a stand-in for child_process.spawn. */
  spawn?: (command: string, args: string[], options: SpawnOptions) => ChildProcess;
}

export interface StudioSupervisor {
  start(): void;
  /** Stop it (and its restarts); resolves once the child has exited. */
  stop(): Promise<void>;
  status(): StudioStatus;
}

/** GET /healthz on Overlay's port over loopback: 200 is up. Never rejects. */
export function probeHealth(port: number, timeoutMs = 2000): Promise<boolean> {
  return new Promise((resolve) => {
    const req = http.get({ host: '127.0.0.1', port, path: '/healthz', timeout: timeoutMs, agent: false }, (res) => {
      res.resume();
      resolve(res.statusCode === 200);
    });
    req.on('timeout', () => req.destroy());
    req.on('error', () => resolve(false));
  });
}

type LogFn = (obj: object, msg: string) => void;

/**
 * One line of the child's output into Relay's log. Overlay writes JSON lines ({ ts, level, msg,
 * component, context }, already redacted); anything else (a Node crash's stack) is logged as text,
 * stderr as a warning.
 */
export function forwardLogLine(log: StudioSupervisorOptions['log'], line: string, stream: 'stdout' | 'stderr'): void {
  const text = line.length > 8192 ? `${line.slice(0, 8192)}…` : line;
  if (!text.trim()) return;
  let entry: unknown;
  try {
    entry = text.trimStart().startsWith('{') ? JSON.parse(text) : undefined;
  } catch {
    entry = undefined;
  }
  if (entry && typeof entry === 'object' && typeof (entry as { msg?: unknown }).msg === 'string') {
    const { level, msg, component, context } = entry as { level?: unknown; msg: string; component?: unknown; context?: unknown };
    const at: LogFn = (level === 'error' ? log.error : level === 'warn' ? log.warn : level === 'debug' ? log.debug : log.info).bind(log) as LogFn;
    at({ ...(typeof component === 'string' ? { component } : {}), ...(context !== undefined ? { context } : {}) }, msg);
    return;
  }
  const at: LogFn = (stream === 'stderr' ? log.warn : log.info).bind(log) as LogFn;
  at({ stream }, text);
}

export function createStudioSupervisor(opts: StudioSupervisorOptions): StudioSupervisor {
  const backoff = { ...DEFAULT_BACKOFF, ...opts.backoff };
  const stopTimeoutMs = opts.stopTimeoutMs ?? DEFAULT_STOP_TIMEOUT_MS;
  const readyIntervalMs = opts.readyIntervalMs ?? 500;
  const now = opts.now ?? Date.now;
  const spawn = opts.spawn ?? nodeSpawn;
  const ready = opts.ready ?? (() => probeHealth(opts.port));
  const { log } = opts;

  let state: StudioState = opts.enabled ? 'stopped' : 'disabled';
  let since = new Date(now()).toISOString();
  let problem: string | null = opts.problem ?? null;
  let child: ChildProcess | null = null;
  let startedAt = 0;
  let restarts = 0;
  let attempt = 0; // consecutive quick exits: the next delay is initialMs * 2^attempt
  let lastExit: StudioExit | null = null;
  let restartTimer: NodeJS.Timeout | null = null;
  let readyTimer: NodeJS.Timeout | null = null;
  let stopping = false;
  let exited: Promise<void> = Promise.resolve();

  const setState = (next: StudioState): void => {
    if (next === state) return;
    state = next;
    since = new Date(now()).toISOString();
  };

  // Relay exiting without its shutdown (a crash, the forced exit): don't leave Overlay holding its port.
  const onParentExit = (): void => {
    try {
      child?.kill('SIGTERM');
    } catch {
      // already gone
    }
  };

  const follow = (stream: Readable | null, name: 'stdout' | 'stderr'): void => {
    if (!stream) return;
    const lines = readline.createInterface({ input: stream, crlfDelay: Infinity });
    lines.on('line', (line) => {
      try {
        forwardLogLine(log, line, name);
      } catch {
        // logging must never take Relay down
      }
    });
    lines.on('error', () => {});
  };

  const pollReady = (proc: ChildProcess): void => {
    readyTimer = setTimeout(() => {
      readyTimer = null;
      if (child !== proc || state !== 'starting') return;
      void ready().then(
        (ok) => {
          if (child !== proc || state !== 'starting') return;
          if (ok) {
            setState('running');
            log.info({ pid: proc.pid, port: opts.port }, 'Studio (CTD Overlay) is running');
          } else pollReady(proc);
        },
        () => pollReady(proc),
      );
    }, readyIntervalMs);
    readyTimer.unref();
  };

  const scheduleRestart = (): void => {
    const delay = Math.min(backoff.initialMs * 2 ** attempt, backoff.maxMs);
    attempt++;
    setState('restarting');
    log.warn({ inMs: delay, restarts: restarts + 1 }, 'Studio (CTD Overlay) restarts');
    restartTimer = setTimeout(() => {
      restartTimer = null;
      if (stopping) return;
      restarts++;
      launch();
    }, delay);
    restartTimer.unref();
  };

  function launch(): void {
    setState('starting');
    problem = null;
    let proc: ChildProcess;
    try {
      opts.prepare?.();
      proc = spawn(opts.command, opts.args, { cwd: opts.cwd, env: opts.env(), stdio: ['ignore', 'pipe', 'pipe'], windowsHide: true });
    } catch (err) {
      problem = `could not start: ${err instanceof Error ? err.message : String(err)}`;
      log.error({ error: problem }, 'Studio (CTD Overlay) could not start');
      lastExit = { code: null, signal: null, at: new Date(now()).toISOString(), uptimeMs: 0 };
      scheduleRestart();
      return;
    }
    child = proc;
    startedAt = now();
    let done = false;
    let resolveExited: () => void = () => {};
    exited = new Promise<void>((resolve) => {
      resolveExited = resolve;
    });
    follow(proc.stdout, 'stdout');
    follow(proc.stderr, 'stderr');

    const finish = (code: number | null, signal: string | null, error?: Error): void => {
      if (done) return;
      done = true;
      if (readyTimer) clearTimeout(readyTimer);
      readyTimer = null;
      const uptimeMs = now() - startedAt;
      lastExit = { code, signal, at: new Date(now()).toISOString(), uptimeMs };
      if (child === proc) child = null;
      resolveExited();
      if (stopping) {
        setState('stopped');
        log.info({ code, signal }, 'Studio (CTD Overlay) stopped');
        return;
      }
      if (error) problem = `could not start: ${error.message}`;
      if (code === EXIT_CONFIG) {
        // Its configuration is wrong (it said why in the log): a restart would fail the same way.
        problem = 'configuration error (see the log); fix the SKP_* settings and restart Relay';
        setState('stopped');
        log.error({ code }, 'Studio (CTD Overlay) stopped: configuration error');
        return;
      }
      if (uptimeMs >= backoff.resetAfterMs) attempt = 0;
      log.warn({ code, signal, uptimeMs, ...(error ? { error: error.message } : {}) }, 'Studio (CTD Overlay) exited');
      scheduleRestart();
    };
    proc.on('exit', (code, signal) => finish(code, signal));
    // A spawn that failed (ENOENT, EACCES) has no exit event.
    proc.on('error', (err) => {
      if (proc.pid === undefined) finish(null, null, err);
      else log.warn({ error: err.message }, 'Studio (CTD Overlay) process error');
    });
    log.info({ pid: proc.pid, port: opts.port }, 'Studio (CTD Overlay) starting');
    pollReady(proc);
  }

  return {
    start() {
      if (!opts.enabled) {
        if (problem) log.warn({ problem }, 'Studio (CTD Overlay) is off');
        else log.info('Studio (CTD Overlay) is off (STUDIO=off)');
        return;
      }
      if (child || restartTimer || stopping) return;
      process.on('exit', onParentExit);
      launch();
    },

    async stop() {
      if (!opts.enabled) return;
      stopping = true;
      process.off('exit', onParentExit);
      if (restartTimer) clearTimeout(restartTimer);
      restartTimer = null;
      const proc = child;
      if (!proc) {
        setState('stopped');
        return;
      }
      const wait = exited;
      try {
        proc.kill('SIGTERM');
      } catch {
        // already gone
      }
      const kill = setTimeout(() => {
        log.warn({ pid: proc.pid }, 'Studio (CTD Overlay) did not stop in time; killing it');
        try {
          proc.kill('SIGKILL');
        } catch {
          // already gone
        }
      }, stopTimeoutMs);
      kill.unref();
      await wait;
      clearTimeout(kill);
    },

    status() {
      return { state, pid: child?.pid ?? null, port: opts.port, restarts, lastExit, problem, since };
    },
  };
}

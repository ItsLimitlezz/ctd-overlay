// The Studio supervisor with a stand-in child (fixtures/fake-overlay.mjs): it starts and is
// running once /healthz answers, its log lines reach Relay's log, a crash restarts it with backoff
// (doubling, capped, reset after a long run), a configuration error stops it, a missing program
// doesn't take Relay down, and stop() ends it (SIGTERM, then SIGKILL). STUDIO=off starts nothing.

import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterEach, describe, expect, it } from 'vitest';
import { silentLog } from '../api/test-helpers.js';
import { createStudio } from './index.js';
import { createStudioSupervisor, forwardLogLine, type StudioSupervisor, type StudioSupervisorOptions } from './supervisor.js';
import { freePort, waitFor } from './test-helpers.js';

const FAKE = fileURLToPath(new URL('./fixtures/fake-overlay.mjs', import.meta.url));

interface Line {
  level: string;
  obj: Record<string, unknown>;
  msg: string;
}

function captureLog(): { log: StudioSupervisorOptions['log']; lines: Line[] } {
  const lines: Line[] = [];
  const at = (level: string) => (obj: unknown, msg?: string) => {
    lines.push(typeof obj === 'string' ? { level, obj: {}, msg: obj } : { level, obj: obj as Record<string, unknown>, msg: msg ?? '' });
  };
  return { log: { info: at('info'), warn: at('warn'), error: at('error'), debug: at('debug') } as unknown as StudioSupervisorOptions['log'], lines };
}

const alive = (pid: number): boolean => {
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
};

const running: StudioSupervisor[] = [];
afterEach(async () => {
  await Promise.all(running.splice(0).map((s) => s.stop()));
});

async function supervise(mode: string, opts: Partial<StudioSupervisorOptions> = {}, env: Record<string, string> = {}) {
  const { log, lines } = captureLog();
  const port = await freePort();
  const sup = createStudioSupervisor({
    enabled: true,
    command: process.execPath,
    args: [FAKE],
    env: () => ({ PATH: process.env.PATH, SKP_PORT: String(port), FAKE_MODE: mode, ...env }),
    port,
    log,
    readyIntervalMs: 20,
    backoff: { initialMs: 50, maxMs: 200, resetAfterMs: 60_000 },
    ...opts,
  });
  running.push(sup);
  return { sup, lines, port };
}

describe('studio supervisor', () => {
  it('starts the child, is running once /healthz answers, forwards its log lines, and stops it with SIGTERM', async () => {
    const { sup, lines, port } = await supervise('serve');
    expect(sup.status()).toMatchObject({ state: 'stopped', pid: null, restarts: 0 });
    sup.start();
    expect(sup.status().state).toBe('starting');
    await waitFor(() => sup.status().state === 'running', 10_000, 'running');
    const { pid } = sup.status();
    expect(pid).toBeGreaterThan(0);
    expect(sup.status()).toMatchObject({ port, restarts: 0, lastExit: null, problem: null });

    // Overlay's JSON lines at their level, with component and context; other lines as text.
    await waitFor(() => lines.some((l) => l.msg === 'listening'), 5000, 'the listening line');
    expect(lines.find((l) => l.msg === 'listening')).toMatchObject({ level: 'warn', obj: { component: 'fake', context: { port } } });
    expect(lines.find((l) => l.msg === 'not json at all')).toMatchObject({ level: 'info', obj: { stream: 'stdout' } });
    expect(lines.find((l) => l.msg === 'a line on stderr')).toMatchObject({ level: 'warn', obj: { stream: 'stderr' } });

    await sup.stop();
    expect(sup.status()).toMatchObject({ state: 'stopped', pid: null });
    expect(sup.status().lastExit).toMatchObject({ code: 0, signal: null });
    expect(alive(pid!)).toBe(false);
    expect(lines.some((l) => l.msg === 'stopping')).toBe(true);
  });

  it('restarts a crashing child with backoff: doubling from the first delay, capped', async () => {
    const { sup, lines } = await supervise('crash', {}, { FAKE_AFTER_MS: '0' });
    sup.start();
    await waitFor(() => sup.status().restarts >= 4, 10_000, 'four restarts');
    const delays = lines.filter((l) => l.msg === 'Studio (CTD Overlay) restarts').map((l) => l.obj.inMs);
    expect(delays.slice(0, 4)).toEqual([50, 100, 200, 200]);
    expect(sup.status().lastExit).toMatchObject({ code: 1 });
    expect(['starting', 'restarting', 'running']).toContain(sup.status().state);
    await sup.stop();
    expect(sup.status().state).toBe('stopped');
    const after = sup.status().restarts;
    await new Promise((r) => setTimeout(r, 300));
    expect(sup.status().restarts).toBe(after);
  });

  it('starts again from the first delay after a run longer than resetAfterMs', async () => {
    const { sup, lines } = await supervise('crash', { backoff: { initialMs: 50, maxMs: 1000, resetAfterMs: 400 } }, { FAKE_AFTER_MS: '500' });
    sup.start();
    await waitFor(() => lines.filter((l) => l.msg === 'Studio (CTD Overlay) restarts').length >= 2, 10_000, 'two restarts');
    const delays = lines.filter((l) => l.msg === 'Studio (CTD Overlay) restarts').map((l) => l.obj.inMs);
    expect(delays.slice(0, 2)).toEqual([50, 50]);
  });

  it('kills a child that ignores SIGTERM once stopTimeoutMs has passed', async () => {
    const { sup, lines } = await supervise('stubborn', { stopTimeoutMs: 300 });
    sup.start();
    await waitFor(() => sup.status().state === 'running', 10_000, 'running');
    const { pid } = sup.status();
    const t0 = Date.now();
    await sup.stop();
    expect(Date.now() - t0).toBeGreaterThanOrEqual(250);
    expect(sup.status()).toMatchObject({ state: 'stopped', lastExit: { signal: 'SIGKILL' } });
    expect(alive(pid!)).toBe(false);
    expect(lines.some((l) => l.msg === 'ignoring SIGTERM')).toBe(true);
  });

  it('stops for good on a configuration error (exit 78): a restart would fail the same way', async () => {
    const { sup } = await supervise('config');
    sup.start();
    await waitFor(() => sup.status().state === 'stopped', 10_000, 'stopped');
    expect(sup.status()).toMatchObject({ restarts: 0, lastExit: { code: 78 } });
    expect(sup.status().problem).toMatch(/configuration error/);
  });

  it('a program that cannot start is a state, retried with backoff, never a throw', async () => {
    const { sup } = await supervise('serve', { command: path.join(os.tmpdir(), 'no-such-node-binary-here') });
    expect(() => sup.start()).not.toThrow();
    await waitFor(() => sup.status().restarts >= 1, 5000, 'a retry');
    expect(sup.status().problem).toMatch(/could not start/);
    await sup.stop();
    expect(sup.status().state).toBe('stopped');
  });

  it('disabled: start() spawns nothing, the state says disabled', async () => {
    let spawned = 0;
    const { sup } = await supervise('serve', {
      enabled: false,
      spawn: (() => {
        spawned++;
        throw new Error('no');
      }) as unknown as StudioSupervisorOptions['spawn'],
    });
    sup.start();
    await sup.stop();
    expect(spawned).toBe(0);
    expect(sup.status()).toMatchObject({ state: 'disabled', pid: null });
  });
});

describe('createStudio', () => {
  const dirs: string[] = [];
  afterEach(() => {
    for (const d of dirs.splice(0)) fs.rmSync(d, { recursive: true, force: true });
  });
  const tmp = (): string => {
    const d = fs.mkdtempSync(path.join(os.tmpdir(), 'relay-studio-'));
    dirs.push(d);
    return d;
  };

  it('STUDIO=off: disabled, nothing started, no directories made', async () => {
    const dataDir = tmp();
    const studio = createStudio({ config: { dataDir, ffmpegBin: 'ffmpeg', logLevel: 'info' }, log: silentLog, env: { STUDIO: 'off' } });
    studio.start();
    expect(studio.status().state).toBe('disabled');
    await studio.stop();
    expect(fs.existsSync(path.join(dataDir, 'overlay'))).toBe(false);
  });

  it('runs Overlay from OVERLAY_DIR with Relay\'s Node, its directories made 0700, the child env set', async () => {
    const dataDir = tmp();
    const overlayDir = tmp();
    fs.mkdirSync(path.join(overlayDir, 'src'));
    fs.copyFileSync(FAKE, path.join(overlayDir, 'src', 'main.js'));
    fs.writeFileSync(path.join(overlayDir, 'package.json'), '{"type":"module"}');
    const port = await freePort();
    const { log, lines } = captureLog();
    const studio = createStudio({
      config: { dataDir, ffmpegBin: '/opt/ctd/tools/ffmpeg', logLevel: 'info' },
      log: log as never,
      env: { PATH: process.env.PATH, OVERLAY_DIR: overlayDir, OVERLAY_PORT: String(port), RELAY_SECRET: 'not-for-overlay', SKP_HOSTS: '192.0.2.20' },
      childEnv: [() => ({ SKP_RELAY_INTERNAL_URL: 'http://127.0.0.1:8443' })],
      supervisor: { readyIntervalMs: 20 },
    });
    studio.start();
    await waitFor(() => studio.status().state === 'running', 10_000, 'running');
    expect(studio.status().port).toBe(port);
    for (const dir of ['overlay', 'overlay-config']) {
      const stat = fs.statSync(path.join(dataDir, dir));
      expect(stat.isDirectory()).toBe(true);
      if (process.platform !== 'win32') expect(stat.mode & 0o777).toBe(0o700);
    }
    await waitFor(() => lines.some((l) => l.msg === 'starting' && l.obj.component === 'fake'), 5000, 'the env line');
    const env = (lines.find((l) => l.msg === 'starting' && l.obj.component === 'fake')!.obj.context as { env: Record<string, string> }).env;
    expect(env).toMatchObject({
      SKP_DATA_DIR: path.join(dataDir, 'overlay'),
      SKP_CONFIG_DIR: path.join(dataDir, 'overlay-config'),
      SKP_PORT: String(port),
      SKP_EXPOSURE: 'lan',
      SKP_HOST: '0.0.0.0',
      SKP_BASE_PATH: '/studio',
      SKP_TRUST_PROXY: '127.0.0.1,::1',
      SKP_FFMPEG: '/opt/ctd/tools/ffmpeg',
      SKP_HOSTS: '192.0.2.20',
      SKP_RELAY_INTERNAL_URL: 'http://127.0.0.1:8443',
      // Relay Pro §2: managed mode, the identity secret's file (made 0600 before the start).
      SKP_RELAY_IDENTITY_FILE: path.join(dataDir, 'overlay-config', 'relay-identity.key'),
    });
    expect(studio.identity.file).toBe(env.SKP_RELAY_IDENTITY_FILE);
    if (process.platform !== 'win32') expect(fs.statSync(env.SKP_RELAY_IDENTITY_FILE!).mode & 0o777).toBe(0o600);
    expect(env.RELAY_SECRET).toBeUndefined();
    await studio.stop();
    expect(studio.status().state).toBe('stopped');
  });
});

describe('forwardLogLine', () => {
  it('maps Overlay\'s levels and keeps text lines as text', () => {
    const { log, lines } = captureLog();
    forwardLogLine(log, JSON.stringify({ level: 'error', msg: 'boom', component: 'http', context: { a: 1 } }), 'stdout');
    forwardLogLine(log, JSON.stringify({ level: 'debug', msg: 'quiet' }), 'stdout');
    forwardLogLine(log, '{ not json', 'stderr');
    forwardLogLine(log, '   ', 'stdout');
    forwardLogLine(log, 'x'.repeat(10_000), 'stdout');
    expect(lines.map((l) => [l.level, l.msg.slice(0, 10)])).toEqual([
      ['error', 'boom'],
      ['debug', 'quiet'],
      ['warn', '{ not json'],
      ['info', 'xxxxxxxxxx'],
    ]);
    expect(lines[0]!.obj).toEqual({ component: 'http', context: { a: 1 } });
    expect(lines[3]!.msg.length).toBe(8193);
  });
});

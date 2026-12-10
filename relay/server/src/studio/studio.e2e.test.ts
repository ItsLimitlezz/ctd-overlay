// End to end: Relay's app (buildApp) with the real CTD Overlay as its supervised child, reached
// through Relay's port: the admin UI at /studio/, Overlay's API (signed out, then the owner made
// through Relay), /o/ at the root, Relay's /healthz reporting it, a killed Overlay restarted by
// itself, and the 502 once it is stopped. Takes a few seconds (Overlay starts twice).
// SKIP_STUDIO_E2E=1 skips it; so does an Overlay that isn't beside Relay (../overlay).

import crypto from 'node:crypto';
import fs from 'node:fs';
import type { AddressInfo } from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { Writable } from 'node:stream';
import type { FastifyInstance } from 'fastify';
import pino from 'pino';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { silentLog } from '../api/test-helpers.js';
import type { AppConfig } from '../config.js';
import { openDatabase } from '../db/database.js';
import { createRepos } from '../db/repos.js';
import { EventBus } from '../events.js';
import { buildApp } from '../http/app.js';
import { createOrchestratorRegistry } from '../orchestrator/registry.js';
import { createPlatformRegistry } from '../platforms/registry.js';
import { createSecretBox } from '../security/secretbox.js';
import type { AppServices } from '../services.js';
import { bindStudio, createStudio, type Studio } from './index.js';
import { freePort, waitFor } from './test-helpers.js';

const OVERLAY_DIR = path.resolve(process.cwd(), '..', 'overlay');
const skip = process.env.SKIP_STUDIO_E2E === '1' || !fs.existsSync(path.join(OVERLAY_DIR, 'src', 'main.js'));

describe.skipIf(skip)('Studio end to end: Relay with the real Overlay', () => {
  let app: FastifyInstance;
  let studio: Studio;
  let url: string;
  let dataDir: string;
  const logLines: string[] = [];

  beforeAll(async () => {
    dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'relay-studio-e2e-'));
    const port = await freePort();
    const sink = new Writable({
      write(chunk, _enc, done) {
        logLines.push(...String(chunk).split('\n').filter(Boolean));
        done();
      },
    });
    studio = createStudio({
      config: { dataDir, ffmpegBin: 'ffmpeg', logLevel: 'info' },
      log: pino({ level: 'info' }, sink),
      env: { PATH: process.env.PATH, HOME: process.env.HOME, OVERLAY_DIR, OVERLAY_PORT: String(port), SKP_STORE: 'json' },
      supervisor: { readyIntervalMs: 100, backoff: { initialMs: 200, maxMs: 1000, resetAfterMs: 60_000 } },
    });

    const secretBox = createSecretBox(crypto.randomBytes(32));
    const repos = createRepos(openDatabase(':memory:'), secretBox);
    const config = { tlsMode: 'off', version: '1.2.3', webPort: 8443, httpPort: 8080, trustProxy: false, rtmpPort: 1935, dataDir } as AppConfig;
    const services = {
      config,
      log: silentLog,
      bus: new EventBus(),
      repos,
      secretBox,
      tls: { mode: 'off', status: () => ({ fingerprint256: null }) },
      chat: { recent: () => [], overlayToken: vi.fn(async () => 'T'.repeat(43)), rotateOverlayToken: vi.fn(), profileForOverlayToken: vi.fn(async () => null), attach: vi.fn() },
      platforms: createPlatformRegistry(),
      media: { feeds: () => [], ingestKeys: async () => ({}), appName: 'live' },
      apps: { list: () => [], get: () => null },
      pairings: { list: () => [] },
      browser: {},
      pushes: {},
      appSettings: () => ({ publicBaseUrl: '', ingestHost: '', disconnectGraceSec: 15 }),
      publicBaseUrl: () => 'http://localhost:8443',
    } as unknown as AppServices;
    services.orchestrators = createOrchestratorRegistry(services);
    bindStudio(services, studio);
    app = await buildApp(services, null);
    await app.listen({ host: '127.0.0.1', port: 0 });
    url = `http://127.0.0.1:${(app.server.address() as AddressInfo).port}`;
    studio.start();
    await waitFor(() => studio.status().state === 'running', 30_000, 'Overlay to run');
  }, 60_000);

  afterAll(async () => {
    await studio?.stop();
    await app?.close();
    if (dataDir) fs.rmSync(dataDir, { recursive: true, force: true });
  });

  it('serves the admin UI and Overlay\'s API through Relay\'s port; the owner is made through Relay', async () => {
    const index = await fetch(`${url}/studio/`);
    expect(index.status).toBe(200);
    const html = await index.text();
    expect(html).toContain('<title>CTD Overlay</title>');
    expect(html).toContain('src="ui/app.js"');
    // Overlay's own admin headers, not Relay's.
    expect(index.headers.get('content-security-policy')).toContain("frame-src 'self'");
    const appJs = await fetch(`${url}/studio/ui/app.js`);
    expect(appJs.status).toBe(200);
    expect(appJs.headers.get('content-type')).toMatch(/^text\/javascript/);

    // Overlay's API answers (signed out: Overlay's own 401).
    const signedOut = await fetch(`${url}/studio/api/v1/system/health`);
    expect(signedOut.status).toBe(401);
    expect(signedOut.headers.get('content-type')).toMatch(/problem\+json/);

    // The owner, with the setup code Overlay printed (into Relay's log).
    const line = logLines.find((l) => l.includes('setup code'));
    const code = /setup code: (\S+)/.exec(line ?? '')?.[1];
    expect(code, 'the setup code in Relay\'s log').toBeTruthy();
    const made = await fetch(`${url}/studio/api/v1/setup`, { method: 'POST', headers: { origin: url, 'content-type': 'application/json' }, body: JSON.stringify({ code, username: 'juan', password: 'correct horse battery staple' }) });
    expect(made.status).toBe(201);
    const cookie = made.headers.get('set-cookie')!.split(';')[0]!;
    const health = await fetch(`${url}/studio/api/v1/system/health`, { headers: { cookie } });
    expect(health.status).toBe(200);
    expect(await health.json()).toMatchObject({ status: 'ok' });

    // A cross-site page can't use the session through Relay: Overlay refuses its Origin.
    const csrf = await fetch(`${url}/studio/api/v1/system/settings`, { method: 'PUT', headers: { cookie, origin: 'https://evil.example', 'content-type': 'application/json' }, body: '{}' });
    expect(csrf.status).toBe(403);
  });

  it('serves /o/ at the root, and Relay\'s /healthz says the Studio runs', async () => {
    // Overlay's own answer for an overlay page without its key (it never says which exist).
    const page = await fetch(`${url}/o/nothing-here`);
    expect(page.status).toBe(401);
    expect(page.headers.get('access-control-allow-origin')).toBe('*');
    expect(page.headers.get('content-type')).toMatch(/problem\+json/);
    expect(await (await fetch(`${url}/healthz`)).json()).toEqual({ ok: true, version: '1.2.3', studio: 'running' });
  });

  it('a killed Overlay is restarted by itself; once stopped, Relay answers 502', async () => {
    const { pid } = studio.status();
    process.kill(pid!, 'SIGKILL');
    await waitFor(() => studio.status().restarts === 1 && studio.status().state === 'running', 30_000, 'Overlay to run again');
    expect(studio.status().pid).not.toBe(pid);
    expect(studio.status().lastExit).toMatchObject({ signal: 'SIGKILL' });
    expect((await fetch(`${url}/studio/`)).status).toBe(200);

    await studio.stop();
    expect(studio.status().state).toBe('stopped');
    const down = await fetch(`${url}/studio/api/v1/system/health`);
    expect(down.status).toBe(502);
    expect(await down.json()).toMatchObject({ code: 'studio_unavailable', studio: { state: 'stopped' } });
    // Relay itself carries on.
    expect((await fetch(`${url}/healthz`)).status).toBe(200);
  });
});

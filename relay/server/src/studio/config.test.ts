// The Studio's settings: STUDIO, OVERLAY_DIR, OVERLAY_PORT, and the child's environment.

import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { loadStudioConfig, studioChildEnv } from './config.js';

const dirs: string[] = [];
afterEach(() => {
  for (const d of dirs.splice(0)) fs.rmSync(d, { recursive: true, force: true });
});
function overlayTree(): string {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'relay-studio-cfg-'));
  dirs.push(root);
  fs.mkdirSync(path.join(root, 'overlay', 'src'), { recursive: true });
  fs.writeFileSync(path.join(root, 'overlay', 'src', 'main.js'), '');
  fs.mkdirSync(path.join(root, 'relay'));
  return root;
}

describe('loadStudioConfig', () => {
  const app = { dataDir: '/data' };

  it('on by default: Overlay beside Relay (../overlay from relay/, ./overlay in the image), port 4848, its dirs under DATA_DIR', () => {
    const root = overlayTree();
    const dev = loadStudioConfig({}, app, path.join(root, 'relay'));
    expect(dev).toEqual({
      enabled: true,
      problem: null,
      overlayDir: path.join(root, 'overlay'),
      entry: path.join(root, 'overlay', 'src', 'main.js'),
      port: 4848,
      dataDir: path.join('/data', 'overlay'),
      configDir: path.join('/data', 'overlay-config'),
    });
    expect(loadStudioConfig({}, app, root).overlayDir).toBe(path.join(root, 'overlay'));
    expect(loadStudioConfig({ OVERLAY_DIR: path.join(root, 'overlay'), OVERLAY_PORT: '4900' }, app, '/').port).toBe(4900);
  });

  it('STUDIO=off (or false, 0, no) turns it off without a problem', () => {
    for (const v of ['off', 'OFF', 'false', '0', 'no']) expect(loadStudioConfig({ STUDIO: v }, app)).toMatchObject({ enabled: false, problem: null });
  });

  it('a bad setting or a missing Overlay turns it off with the reason, never a throw', () => {
    const root = overlayTree();
    expect(loadStudioConfig({ STUDIO: 'maybe' }, app).problem).toMatch(/STUDIO must be on or off/);
    for (const port of ['0', '70000', 'abc', '48.5']) {
      expect(loadStudioConfig({ OVERLAY_PORT: port }, app, path.join(root, 'relay')).problem).toMatch(/OVERLAY_PORT must be a port/);
    }
    const missing = loadStudioConfig({ OVERLAY_DIR: path.join(root, 'nowhere') }, app);
    expect(missing).toMatchObject({ enabled: false, overlayDir: null });
    expect(missing.problem).toMatch(/CTD Overlay was not found/);
  });
});

describe('studioChildEnv', () => {
  const studio = { dataDir: '/data/overlay', configDir: '/data/overlay-config', port: 4848 };
  const app = { ffmpegBin: '/opt/ctd/tools/ffmpeg', logLevel: 'debug' as const };

  it('only what Node needs and the operator\'s SKP_* settings, never Relay\'s other variables', () => {
    const env = studioChildEnv(studio, app, { PATH: '/usr/bin', HOME: '/home/ctd', TZ: 'America/Toronto', TUNNEL_TOKEN: 'secret', MASTER_KEY: 'secret', SKP_HOSTS: '192.0.2.20', SKP_EMPTY: '' });
    expect(env).toEqual({
      PATH: '/usr/bin',
      HOME: '/home/ctd',
      TZ: 'America/Toronto',
      SKP_EXPOSURE: 'lan',
      SKP_HOST: '0.0.0.0',
      SKP_FFMPEG: '/opt/ctd/tools/ffmpeg',
      SKP_LOG_LEVEL: 'debug',
      SKP_HOSTS: '192.0.2.20',
      SKP_DATA_DIR: '/data/overlay',
      SKP_CONFIG_DIR: '/data/overlay-config',
      SKP_PORT: '4848',
      SKP_BASE_PATH: '/studio',
      SKP_TRUST_PROXY: '127.0.0.1,::1',
    });
  });

  it('the operator can change the defaults, never the directories, the port, the base path or loopback trust', () => {
    const env = studioChildEnv(studio, app, {
      SKP_EXPOSURE: 'public',
      SKP_FFMPEG: '/usr/bin/ffmpeg',
      SKP_DATA_DIR: '/elsewhere',
      SKP_PORT: '1',
      SKP_BASE_PATH: '/x',
      SKP_TRUST_PROXY: '192.0.2.30, 127.0.0.1',
    }, [() => ({ SKP_RELAY_INTERNAL_URL: 'http://127.0.0.1:8443', SKP_RELAY_INTERNAL_TOKEN_FILE: '/data/overlay-config/relay.token', GONE: undefined }), () => ({ SKP_PORT: '2' })]);
    expect(env).toMatchObject({
      SKP_EXPOSURE: 'public',
      SKP_FFMPEG: '/usr/bin/ffmpeg',
      SKP_DATA_DIR: '/data/overlay',
      SKP_PORT: '4848',
      SKP_BASE_PATH: '/studio',
      SKP_TRUST_PROXY: '192.0.2.30,127.0.0.1,::1',
      SKP_RELAY_INTERNAL_URL: 'http://127.0.0.1:8443',
      SKP_RELAY_INTERNAL_TOKEN_FILE: '/data/overlay-config/relay.token',
    });
    expect('GONE' in env).toBe(false);
  });
});

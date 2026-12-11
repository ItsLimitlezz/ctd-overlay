// Relay Pro §3, both halves at once: the real Relay /api/v1 (test services) behind the internal
// link, and the real CTD Overlay (overlay/src) started with internalLinkEnv(). Overlay makes its
// built-in CTD Relay connection by itself (no pairing), registers its overlays in Relay's hub
// (what CTD OBS reads), and an OBS webhook call reaches Overlay's bus as obs.recording /
// obs.streaming, exactly as the plugin's events do.

import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { DEFAULT_PROFILE_ID } from '../../../shared/types.js';
import { obsWebhooksFor } from '../api/obs-webhook.js';
import { createTestApi, silentLog, type TestApi } from '../api/test-helpers.js';
import { studioChildEnv } from './config.js';
import { studioHostsEnv } from './hosts.js';
import { internalLinkEnv, startInternalLink } from './internal-link.js';

const OVERLAY = path.resolve(import.meta.dirname, '../../../../overlay');
const hasOverlay = fs.existsSync(path.join(OVERLAY, 'src', 'app.js'));

/* Overlay is plain JavaScript without type declarations: loaded by URL, used loosely. */
type Loose = any;
const load = (rel: string): Promise<Loose> => import(pathToFileURL(path.join(OVERLAY, rel)).href);

async function until(fn: () => boolean, ms: number, what: string): Promise<void> {
  const end = Date.now() + ms;
  while (!fn()) {
    if (Date.now() > end) throw new Error(`timed out waiting for ${what}`);
    await new Promise((r) => setTimeout(r, 50));
  }
}

let t: TestApi;
let root: string;
let link: Awaited<ReturnType<typeof startInternalLink>> | null = null;
let platform: Loose = null;

beforeEach(async () => {
  t = await createTestApi();
  root = fs.mkdtempSync(path.join(os.tmpdir(), 'ctd-relay-pro-'));
});
afterEach(async () => {
  await platform?.stop();
  platform = null;
  await link?.close();
  link = null;
  await t.close();
  fs.rmSync(root, { recursive: true, force: true });
});

describe.skipIf(!hasOverlay)('one connection for CTD OBS and the phone (Relay + Overlay)', () => {
  it('Overlay links itself, shares its overlays in the hub, and sees the OBS webhook\'s recording and streaming', { timeout: 60_000 }, async () => {
    link = await startInternalLink({ repos: t.repos, config: { dataDir: path.join(root, 'relay') }, log: silentLog }, t.app, { port: 0 });

    const { loadConfig } = await load('src/config.js');
    const { startPlatform } = await load('src/app.js');
    const { createLogger } = await load('src/log.js');
    const config = loadConfig({
      argv: ['--port', '0'],
      env: {
        SKP_DATA_DIR: path.join(root, 'overlay', 'data'),
        SKP_CONFIG_DIR: path.join(root, 'overlay', 'config'),
        // How Relay Pro runs it (section 1): reachable by OBS at an address it shares.
        SKP_EXPOSURE: 'lan',
        SKP_HOST: '127.0.0.1',
        SKP_HOSTS: '192.168.1.50:4850',
        ...internalLinkEnv(),
      },
    });
    platform = await startPlatform(config, { log: createLogger({ level: 'error', write: () => {} }), templateDirs: [path.join(OVERLAY, 'test', 'fixtures', 'templates')] });

    // The built-in connection, connected with the token Relay wrote: no pairing.
    const builtIn = () => (platform.connectors.list() as Loose[]).find((c) => c.builtIn === true);
    await until(() => ['connected', 'degraded'].includes(builtIn()?.health?.status), 15_000, 'the built-in connection');
    const c = builtIn();
    expect(c).toMatchObject({ name: 'CTD Relay (built in)', connector: 'ctd-multistream' });
    expect(t.pairings.list()).toEqual([]);

    // Its overlays reach Relay's hub, where CTD OBS reads them.
    platform.overlays.create({ slug: 'chat', template: { id: 'dev.skp.testbed', version: '1.0.0' }, settings: {}, connections: [`${c.id}/${DEFAULT_PROFILE_ID}`] });
    await until(() => (t.services.apps.get('ctd-overlay')?.resources.length ?? 0) > 0, 15_000, 'registered in the hub');
    const app = t.services.apps.get('ctd-overlay')!;
    expect(app.resources[0]).toMatchObject({ type: 'overlay', profileId: DEFAULT_PROFILE_ID });
    expect(app.tokenId).toBe(t.repos.apiTokens.list().find((x) => x.name === 'Relay Pro Studio (built in)')?.id);

    // An OBS script calls the webhook: Overlay's bus has it as the profile's OBS state.
    const { record } = await obsWebhooksFor(t.services).create(DEFAULT_PROFILE_ID, 'admin');
    const call = (body: object) =>
      t.app.inject({ method: 'POST', url: `/api/v1/hooks/obs/${record.secret}`, headers: { 'content-type': 'application/json' }, payload: JSON.stringify(body) });
    const feed = () => ((platform.connectors.get(c.id).feeds as Loose[] | undefined)?.find((f) => f.profile === DEFAULT_PROFILE_ID)?.state ?? {}) as Record<string, unknown>;
    expect((await call({ recording: true })).statusCode).toBe(202);
    await until(() => feed()['obs.recording'] === true, 10_000, 'obs.recording on Overlay\'s bus');
    expect((await call({ streaming: true, scene: 'Live' })).statusCode).toBe(202);
    await until(() => feed()['obs.streaming'] === true && feed()['obs.scene'] === 'Live', 10_000, 'obs.streaming and the scene');
    expect((await call({ recording: false })).statusCode).toBe(202);
    await until(() => feed()['obs.recording'] === false, 10_000, 'recording stopped');
  });

  it('without SKP_HOSTS (an imported Overlay), Relay\'s default gives the hub app its overlays\' resources', { timeout: 60_000 }, async () => {
    link = await startInternalLink({ repos: t.repos, config: { dataDir: path.join(root, 'relay') }, log: silentLog }, t.app, { port: 0 });

    // The child's environment exactly as the Studio builds it (studio/config.ts + main.ts), with no
    // SKP_HOSTS from the operator: Relay knows its LAN address.
    const studio = { dataDir: path.join(root, 'overlay', 'data'), configDir: path.join(root, 'overlay', 'config'), port: 4848 };
    const parentEnv = { SKP_HOST: '127.0.0.1' };
    const hosts = studioHostsEnv({ env: parentEnv, configDir: studio.configDir, sources: () => ({ ingestHost: '', publicBaseUrl: 'https://relay.example.com', localAddresses: ['192.168.1.50'], inContainer: false }) });
    const env = studioChildEnv(studio, { ffmpegBin: 'ffmpeg', logLevel: 'error' }, parentEnv, [hosts, () => ({ ...internalLinkEnv() })]);
    expect(env.SKP_HOSTS).toBe('192.168.1.50,relay.example.com');

    const { loadConfig } = await load('src/config.js');
    const { startPlatform } = await load('src/app.js');
    const { createLogger } = await load('src/log.js');
    const config = loadConfig({ argv: ['--port', '0'], env });
    platform = await startPlatform(config, { log: createLogger({ level: 'error', write: () => {} }), templateDirs: [path.join(OVERLAY, 'test', 'fixtures', 'templates')] });

    const builtIn = () => (platform.connectors.list() as Loose[]).find((c) => c.builtIn === true);
    await until(() => ['connected', 'degraded'].includes(builtIn()?.health?.status), 15_000, 'the built-in connection');
    platform.overlays.create({ slug: 'chat', template: { id: 'dev.skp.testbed', version: '1.0.0' }, settings: {}, connections: 'all' });
    await until(() => (t.services.apps.get('ctd-overlay')?.resources.length ?? 0) > 0, 15_000, 'resources in the hub');
    const app = t.services.apps.get('ctd-overlay')!;
    expect(app.resources[0]).toMatchObject({ type: 'overlay' });
    expect(JSON.stringify(app.resources[0])).toContain('http://192.168.1.50:');
    expect(JSON.stringify(builtIn())).not.toContain('set SKP_HOSTS');
  });
});

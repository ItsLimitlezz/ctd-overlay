// SRT encryption (docs/SRT.md → Encryption): the passphrase's storage, the default on new and
// upgraded installs, on/off and regenerate, MediaMTX's config and runtime reload, and every SRT
// address carrying the passphrase (URL-encoded) only while it is on.

import crypto from 'node:crypto';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import pino from 'pino';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import {
  isValidSrtPassphrase,
  maskSrtUrl,
  SRT_PASSPHRASE_LENGTH,
  srtPassphraseParam,
  srtPublishUrlFromStreamKey,
  srtStatusOn,
  srtUrl,
} from '../../../shared/srt.js';
import { maskSrtlaSecret, srtlaEndpoint, srtlaEndpointFromStreamKey, srtlaStatusOn } from '../../../shared/srtla.js';
import { guestIngestInfo } from '../api/guest-feeds.js';
import { buildApiIngest } from '../api/profiles.js';
import type { AppConfig } from '../config.js';
import { openDatabase, type Db } from '../db/database.js';
import { createRepos } from '../db/repos.js';
import { EventBus } from '../events.js';
import { ingestInfoFor } from '../http/routes/ingest.js';
import { createSecretBox } from '../security/secretbox.js';
import type { AppServices, Repos, SettingsRepo } from '../services.js';
import { createMediaServer } from './mediamtx.js';
import { PullLinks, type PullTarget } from './pull-links.js';
import { redactSecretsInText } from './redact.js';
import {
  bindSrtEncryption,
  generateSrtPassphrase,
  SRT_ENCRYPTION_SETTING,
  SRT_PASSPHRASE_SECRET,
  SRT_SECRET_SCOPE,
  SrtEncryption,
  SrtFeedsLiveError,
  srtPassphraseOf,
  type SrtPassphraseTarget,
} from './srt-encryption.js';
import { captureLogger, fakeSpawn, flush, memorySecrets } from './test-helpers.js';

const LAND = 'LandscapeKey_0123456789ab';
const GUEST = 'GuestIngestKey_0123456789';
const SLOT = 'q7m2x9k4tb';
/** Characters a hand-made passphrase may have that must be URL-encoded in a query. */
const ODD = 'pa&ss=wo+rd/1%2?#';
const ODD_ENCODED = 'pa%26ss%3Dwo%2Brd%2F1%252%3F%23';

function memorySettings(): SettingsRepo & { data: Map<string, unknown> } {
  const data = new Map<string, unknown>();
  return {
    data,
    get: <T>(k: string, fallback: T) => (data.has(k) ? (structuredClone(data.get(k)) as T) : fallback),
    set: (k, v) => void data.set(k, structuredClone(v)),
    delete: (k) => void data.delete(k),
  };
}

function realRepos(): { db: Db; repos: Repos } {
  const db = openDatabase(':memory:');
  return { db, repos: createRepos(db, createSecretBox(crypto.randomBytes(32))) };
}

/** Every row of every table, as text: what someone with the database file could read. */
function dumpDatabase(db: Db): string {
  const tables = db.prepare("SELECT name FROM sqlite_master WHERE type = 'table'").all() as { name: string }[];
  return tables.map((t) => JSON.stringify(db.prepare(`SELECT * FROM "${t.name}"`).all())).join('\n');
}

function recordingTarget(opts: { live?: number } = {}) {
  const applied: (string | null)[] = [];
  const target: SrtPassphraseTarget = {
    async assertCanApply(force) {
      if (!force && (opts.live ?? 0) > 0) throw new SrtFeedsLiveError(opts.live!);
    },
    async apply(p) {
      applied.push(p);
    },
  };
  return { target, applied };
}

describe('the passphrase', () => {
  it('is 32 base64url characters, inside SRT’s 10–79, different every time', () => {
    const a = generateSrtPassphrase();
    const b = generateSrtPassphrase();
    expect(a).toMatch(/^[A-Za-z0-9_-]{32}$/);
    expect(a).toHaveLength(SRT_PASSPHRASE_LENGTH);
    expect(isValidSrtPassphrase(a)).toBe(true);
    expect(a).not.toBe(b);
  });

  it('isValidSrtPassphrase follows SRT’s limits', () => {
    expect(isValidSrtPassphrase('x'.repeat(10))).toBe(true);
    expect(isValidSrtPassphrase('x'.repeat(79))).toBe(true);
    expect(isValidSrtPassphrase('x'.repeat(9))).toBe(false);
    expect(isValidSrtPassphrase('x'.repeat(80))).toBe(false);
    expect(isValidSrtPassphrase('has space 0123')).toBe(false);
    expect(isValidSrtPassphrase(null)).toBe(false);
  });
});

describe('SrtEncryption: storage and defaults', () => {
  it('a new install: on, a generated passphrase, no notice to update senders', async () => {
    const secrets = memorySecrets();
    const settings = memorySettings();
    const enc = new SrtEncryption({ secrets, settings, log: pino({ level: 'silent' }), existingInstall: async () => false });
    await enc.load();
    expect(enc.status()).toEqual({ enabled: true, upgradeNotice: false, changedAt: null });
    const p = enc.passphrase()!;
    expect(isValidSrtPassphrase(p)).toBe(true);
    expect(secrets.data.get(SRT_PASSPHRASE_SECRET)).toBe(p);
    // The setting holds on/off and the notice, never the passphrase.
    expect(JSON.stringify(settings.data.get(SRT_ENCRYPTION_SETTING))).not.toContain(p);
  });

  it('an existing install getting it on upgrade: on, and Settings says every SRT sender and pull link must be updated, until dismissed', async () => {
    const secrets = memorySecrets();
    const settings = memorySettings();
    const enc = new SrtEncryption({ secrets, settings, log: pino({ level: 'silent' }), existingInstall: async () => true });
    await enc.load();
    expect(enc.status()).toMatchObject({ enabled: true, upgradeNotice: true });
    expect(enc.passphrase()).not.toBeNull();
    await enc.dismissNotice();
    expect(enc.status().upgradeNotice).toBe(false);
    // The next start reads what is stored: same passphrase, no notice, not asked again.
    let asked = 0;
    const again = new SrtEncryption({
      secrets,
      settings,
      log: pino({ level: 'silent' }),
      existingInstall: async () => {
        asked++;
        return true;
      },
    });
    await again.load();
    expect(again.passphrase()).toBe(enc.passphrase());
    expect(again.status()).toMatchObject({ enabled: true, upgradeNotice: false });
    expect(asked).toBe(0);
  });

  it('a lost passphrase (on): a new one, and the notice comes back', async () => {
    const secrets = memorySecrets();
    const settings = memorySettings();
    settings.set(SRT_ENCRYPTION_SETTING, { enabled: true, upgradeNotice: false, changedAt: null });
    const enc = new SrtEncryption({ secrets, settings, log: pino({ level: 'silent' }), existingInstall: async () => false });
    await enc.load();
    expect(isValidSrtPassphrase(enc.passphrase())).toBe(true);
    expect(enc.status().upgradeNotice).toBe(true);
  });

  it('in the real database the passphrase is encrypted: no table holds it in plain text', async () => {
    const { db, repos } = realRepos();
    const enc = new SrtEncryption({ secrets: repos.secrets.scoped(SRT_SECRET_SCOPE), settings: repos.settings, log: pino({ level: 'silent' }), existingInstall: async () => false });
    await enc.load();
    const p = enc.passphrase()!;
    expect(await repos.secrets.scoped(SRT_SECRET_SCOPE).get(SRT_PASSPHRASE_SECRET)).toBe(p);
    await enc.regenerate();
    const next = enc.passphrase()!;
    const dump = dumpDatabase(db);
    expect(dump).toContain(SRT_SECRET_SCOPE); // the row is there…
    expect(dump).not.toContain(p); // …but neither passphrase is readable
    expect(dump).not.toContain(next);
  });

  it('never logs the passphrase (load, regenerate, off, on)', async () => {
    const cap = captureLogger();
    const secrets = memorySecrets();
    const enc = new SrtEncryption({ secrets, settings: memorySettings(), log: cap.log, existingInstall: async () => true });
    await enc.load();
    const first = enc.passphrase()!;
    await enc.regenerate();
    await enc.setEnabled(false);
    await enc.setEnabled(true);
    await flush();
    const text = cap.text();
    expect(text).toContain('SRT encryption');
    expect(text).not.toContain(first);
    expect(text).not.toContain(enc.passphrase()!);
  });

  it('the log redactor hides a passphrase echoed in an SRT URL or a query', () => {
    expect(redactSecretsInText(`ERR srt://203.0.113.7:8890?streamid=publish:live/landscape:key=${LAND}&passphrase=Secret0123456789`)).not.toContain('Secret0123456789');
    expect(redactSecretsInText('query passphrase=Secret0123456789&x=1')).toBe('query passphrase=[redacted]&x=1');
  });
});

describe('SrtEncryption: on/off and regenerate', () => {
  const make = async (live = 0) => {
    const enc = new SrtEncryption({ secrets: memorySecrets(), settings: memorySettings(), log: pino({ level: 'silent' }), existingInstall: async () => true }, { now: () => new Date('2026-12-11T10:00:00Z') });
    const t = recordingTarget({ live });
    enc.attach(t.target);
    await enc.load();
    return { enc, ...t };
  };

  it('regenerate: a new passphrase in force at once; the notice is answered', async () => {
    const { enc, applied } = await make();
    const old = enc.passphrase()!;
    await enc.regenerate();
    const next = enc.passphrase()!;
    expect(next).not.toBe(old);
    expect(isValidSrtPassphrase(next)).toBe(true);
    expect(applied).toEqual([next]);
    expect(enc.status()).toEqual({ enabled: true, upgradeNotice: false, changedAt: '2026-12-11T10:00:00.000Z' });
  });

  it('off: no passphrase in force (kept for later), MediaMTX gets null; on again: the same one', async () => {
    const { enc, applied } = await make();
    const p = enc.passphrase()!;
    expect(await enc.setEnabled(false)).toBe(true);
    expect(enc.passphrase()).toBeNull();
    expect(enc.storedPassphrase()).toBe(p);
    expect(await enc.setEnabled(false)).toBe(false); // nothing to do
    expect(await enc.setEnabled(true)).toBe(true);
    expect(enc.passphrase()).toBe(p);
    expect(applied).toEqual([null, p]);
  });

  it('regenerate while off: stored, nothing applied (MediaMTX has no passphrase)', async () => {
    const { enc, applied } = await make();
    await enc.setEnabled(false);
    await enc.regenerate();
    expect(applied).toEqual([null]);
    expect(enc.passphrase()).toBeNull();
  });

  it('refused while feeds are coming in (nothing changes), applied with force', async () => {
    const { enc, applied } = await make(2);
    const p = enc.passphrase()!;
    await expect(enc.regenerate()).rejects.toBeInstanceOf(SrtFeedsLiveError);
    await expect(enc.setEnabled(false)).rejects.toThrow(/2 feeds are coming in/);
    expect(enc.passphrase()).toBe(p);
    expect(enc.status().enabled).toBe(true);
    expect(applied).toEqual([]);
    await enc.setEnabled(false, true);
    expect(applied).toEqual([null]);
  });
});

describe('every SRT address carries the passphrase (URL-encoded) only while it is on', () => {
  it('srtUrl / srtPublishUrlFromStreamKey: OBS’s srt://host:8890?streamid=…&passphrase=… format', () => {
    expect(srtUrl('relay.example.com', 8890, 'publish', 'live/landscape', LAND, undefined, 'Abc_def-0123456789')).toBe(
      `srt://relay.example.com:8890?streamid=publish:live/landscape:key=${LAND}&latency=500000&passphrase=Abc_def-0123456789`,
    );
    expect(srtPublishUrlFromStreamKey('relay.example.com', 8890, 'live', `landscape?key=${LAND}`, undefined, ODD)).toBe(
      `srt://relay.example.com:8890?streamid=publish:live/landscape:key=${LAND}&latency=500000&passphrase=${ODD_ENCODED}`,
    );
    // It decodes back to the passphrase, and the streamid is untouched.
    const url = new URL(srtUrl('relay.example.com', 8890, 'read', 'guest/x', 'K', 150, ODD));
    expect(url.searchParams.get('passphrase')).toBe(ODD);
    expect(url.searchParams.get('latency')).toBe('150000');
    // Off (null) or empty: no passphrase at all.
    expect(srtUrl('h', 1, 'read', 'live/landscape', 'K')).not.toContain('passphrase');
    expect(srtUrl('h', 1, 'read', 'live/landscape', 'K', undefined, null)).not.toContain('passphrase');
    expect(srtPassphraseParam('')).toBe('');
  });

  it('masking hides the passphrase as well as the key', () => {
    const url = srtUrl('h', 1, 'read', 'live/landscape', 'SECRETKEY', undefined, 'SecretPass0123');
    expect(maskSrtUrl(url)).not.toContain('SECRETKEY');
    expect(maskSrtUrl(url)).not.toContain('SecretPass0123');
    expect(maskSrtUrl(url)).toContain('latency=500000');
    expect(maskSrtlaSecret(srtlaEndpoint('h', 5000, 'live/landscape', 'SECRETKEY', 'SecretPass0123').url)).not.toContain('SecretPass0123');
  });

  it('SRTLA: Moblin’s URL carries it, BELABOX/Moblin get it as its own field', () => {
    const e = srtlaEndpointFromStreamKey('relay.example.com', 5000, 'live', `landscape?key=${LAND}`, ODD)!;
    expect(e.url).toBe(`srtla://relay.example.com:5000?streamid=publish:live/landscape:key=${LAND}&passphrase=${ODD_ENCODED}`);
    expect(e.passphrase).toBe(ODD);
    expect(e.streamId).toBe(`publish:live/landscape:key=${LAND}`); // the streamid itself never holds it
    const off = srtlaEndpoint('relay.example.com', 5000, 'live/landscape', LAND, null);
    expect(off.passphrase).toBeNull();
    expect(off.url).not.toContain('passphrase');
  });

  it('guest ingest details', () => {
    const on = guestIngestInfo('relay.example.com', 1935, 'default', SLOT, GUEST, srtStatusOn(8890, true), srtlaStatusOn(5000), 'Pass_0123456789');
    expect(on.srtUrl).toBe(`srt://relay.example.com:8890?streamid=publish:guest/${SLOT}:key=${GUEST}&latency=500000&passphrase=Pass_0123456789`);
    expect(on.srtla?.passphrase).toBe('Pass_0123456789');
    expect(on.srtla?.url).toContain('&passphrase=Pass_0123456789');
    expect(on.fullUrl).not.toContain('passphrase'); // RTMP has none
    const off = guestIngestInfo('relay.example.com', 1935, 'default', SLOT, GUEST, srtStatusOn(8890), srtlaStatusOn(5000), null);
    expect(off.srtUrl).not.toContain('passphrase');
    expect(off.srtla?.passphrase).toBeNull();
  });

  it('SRT pull links', async () => {
    const pull = new PullLinks({ secrets: { scoped: () => memorySecrets() }, log: pino({ level: 'silent' }), maxReaders: 2, guestProfileOf: () => null, slugOf: () => null, profileOfSlug: (s) => (s === null ? 'default' : null) });
    await pull.load();
    const target: PullTarget = { kind: 'feed', profileId: 'default', feed: 'landscape' };
    await pull.setEnabled(target, true);
    const key = pull.readKey('live/landscape')!;
    const on = pull.info(target, 'relay.example.com', 1935, srtStatusOn(8890, true), ODD);
    expect(on.srtUrl).toBe(`srt://relay.example.com:8890?streamid=read:live/landscape:key=${key}&latency=500000&passphrase=${ODD_ENCODED}`);
    expect(on.url).not.toContain('passphrase');
    expect(pull.info(target, 'relay.example.com', 1935, srtStatusOn(8890), null).srtUrl).not.toContain('passphrase');
  });

  describe('OBS setup (/api/ingest) and the API (/api/v1/profiles/{id}/ingest, the CTD OBS dock)', () => {
    const servicesWith = async (enabled: boolean | null) => {
      const media = {
        appName: 'live',
        streamKeyField: async (_p: string, feed: string) => `${feed}?key=${feed === 'landscape' ? LAND : 'VerticalKey_0123456789abc'}`,
        srtStatus: () => srtStatusOn(8890, enabled === true),
        srtlaStatus: () => srtlaStatusOn(5000),
      };
      const services = {
        config: { rtmpPort: 1935 },
        media,
        appSettings: () => ({ publicBaseUrl: '', ingestHost: 'relay.example.com', disconnectGraceSec: 15 }),
      } as unknown as AppServices;
      let pass: string | null = null;
      if (enabled !== null) {
        const enc = new SrtEncryption({ secrets: memorySecrets(), settings: memorySettings(), log: pino({ level: 'silent' }), existingInstall: async () => false }, { generate: () => ODD });
        await enc.load();
        if (!enabled) await enc.setEnabled(false);
        bindSrtEncryption(services, enc);
        pass = enc.storedPassphrase();
      }
      return { services, pass };
    };

    it('on: every SRT and SRTLA address carries it; the status says encrypted, never the passphrase', async () => {
      const { services } = await servicesWith(true);
      expect(srtPassphraseOf(services)).toBe(ODD);
      for (const info of [await ingestInfoFor(services, 'default', '192.0.2.10'), await buildApiIngest(services, 'default', '192.0.2.10')]) {
        for (const f of info.feeds) {
          expect(f.srtUrl).toMatch(new RegExp(`^srt://relay\\.example\\.com:8890\\?streamid=publish:live/${f.feed}:key=[^&]+&latency=500000&passphrase=${ODD_ENCODED.replace(/[%+?#]/g, '\\$&')}$`));
          expect(f.srtla?.passphrase).toBe(ODD);
          expect(f.srtla?.url).toContain(`&passphrase=${ODD_ENCODED}`);
          expect(f.fullUrl).not.toContain('passphrase');
        }
        expect(info.srt?.encrypted).toBe(true);
        expect(JSON.stringify(info.srt)).not.toContain(ODD_ENCODED);
        expect(JSON.stringify(info.srt)).not.toContain('pa&ss');
      }
    });

    it('off (or no encryption on this server): no passphrase anywhere', async () => {
      for (const state of [false, null] as const) {
        const { services } = await servicesWith(state);
        expect(srtPassphraseOf(services)).toBeNull();
        const info = await buildApiIngest(services, 'default', '192.0.2.10');
        expect(JSON.stringify(info)).not.toContain('passphrase=');
        expect(info.feeds.every((f) => f.srtla?.passphrase === null)).toBe(true);
      }
    });
  });
});

describe('media server: MediaMTX gets the passphrase, and changes apply without a restart', () => {
  let tmp: string;
  beforeEach(async () => {
    tmp = await fs.mkdtemp(path.join(os.tmpdir(), 'ctd-srt-enc-'));
  });
  afterEach(async () => {
    await fs.rm(tmp, { recursive: true, force: true });
  });

  const start = async (opts: { live?: boolean; patchFails?: boolean; srtPort?: number; existing?: boolean } = {}) => {
    const bin = path.join(tmp, 'bin', 'mediamtx');
    await fs.mkdir(path.dirname(bin), { recursive: true });
    await fs.writeFile(bin, '');
    await fs.chmod(bin, 0o755);
    const config = { dataDir: tmp, rtmpPort: 1935, srtPort: opts.srtPort ?? 8890, mediamtxApiPort: 9997, mediamtxBin: bin, srtlaPort: 0 } as AppConfig;
    const { repos } = realRepos();
    if (opts.existing) await repos.secrets.scoped('ingest').set('internalReader', 'ReaderPass_0123456789abcd');
    const cap = captureLogger();
    const srtEncryption = new SrtEncryption({
      secrets: repos.secrets.scoped(SRT_SECRET_SCOPE),
      settings: repos.settings,
      log: cap.log,
      existingInstall: async () => (await repos.secrets.scoped('ingest').get('internalReader')) !== null,
    });
    const patches: { method: string; url: string; body: unknown }[] = [];
    const fetchImpl = (async (url: string, init?: RequestInit) => {
      if (init?.method === 'PATCH') {
        patches.push({ method: init.method, url: String(url), body: JSON.parse(String(init.body)) });
        return new Response('', { status: opts.patchFails ? 500 : 200 });
      }
      const items = opts.live ? [{ name: 'live/landscape', ready: true, online: true, source: { id: 'c1', type: 'rtmpConn' } }] : [];
      return new Response(JSON.stringify({ items }));
    }) as unknown as typeof fetch;
    const sp = fakeSpawn();
    const media = createMediaServer(
      { config, bus: new EventBus(), log: cap.log, repos, srtEncryption },
      { spawn: sp.spawn, fetch: fetchImpl, readyTimeoutMs: 0, pollIntervalMs: 10_000, udpPortFree: async () => true, probe: null },
    );
    await media.start();
    const yml = () => fs.readFile(path.join(tmp, 'mediamtx', 'mediamtx.yml'), 'utf8');
    return { media, srtEncryption, patches, sp, yml, cap, repos, configPath: path.join(tmp, 'mediamtx', 'mediamtx.yml') };
  };

  it('starts MediaMTX with the passphrase in pathDefaults (file 0600); the status says encrypted', async () => {
    const r = await start();
    const p = r.srtEncryption.passphrase()!;
    const yml = await r.yml();
    expect(yml).toContain(`  srtPublishPassphrase: "${p}"`);
    expect(yml).toContain(`  srtReadPassphrase: "${p}"`);
    if (process.platform !== 'win32') expect((await fs.stat(r.configPath)).mode & 0o777).toBe(0o600);
    expect(r.media.srtStatus!()).toMatchObject({ enabled: true, encrypted: true });
    await r.media.stop();
    await flush();
    expect(r.cap.text()).not.toContain(p);
  });

  it('an existing install upgrading: encryption on at start, with the notice', async () => {
    const r = await start({ existing: true });
    expect(r.srtEncryption.status()).toMatchObject({ enabled: true, upgradeNotice: true });
    expect(await r.yml()).toContain('srtPublishPassphrase');
    await r.media.stop();
  });

  it('off: no passphrase keys, MediaMTX reloaded at runtime with empty ones (no restart); regenerate: the new one', async () => {
    const r = await start();
    await r.srtEncryption.setEnabled(false);
    expect(await r.yml()).not.toContain('Passphrase');
    expect(r.patches).toEqual([{ method: 'PATCH', url: 'http://127.0.0.1:9997/v3/config/pathdefaults/patch', body: { srtPublishPassphrase: '', srtReadPassphrase: '' } }]);
    expect(r.media.srtStatus!().encrypted).toBe(false);
    await r.srtEncryption.setEnabled(true);
    await r.srtEncryption.regenerate();
    const next = r.srtEncryption.passphrase()!;
    expect(r.patches.at(-1)!.body).toEqual({ srtPublishPassphrase: next, srtReadPassphrase: next });
    expect(await r.yml()).toContain(`srtPublishPassphrase: "${next}"`);
    expect(r.sp.calls).toHaveLength(1); // never restarted
    await r.media.stop();
    await flush();
    expect(r.cap.text()).not.toContain(next);
  });

  it('a feed is coming in: refused (409 feeds_live), nothing changes; forced: applied', async () => {
    const r = await start({ live: true });
    const p = r.srtEncryption.passphrase()!;
    await expect(r.srtEncryption.regenerate()).rejects.toMatchObject({ statusCode: 409, code: 'feeds_live' });
    expect(r.srtEncryption.passphrase()).toBe(p);
    expect(r.patches).toEqual([]);
    await r.srtEncryption.regenerate(true);
    expect(r.patches).toHaveLength(1);
    await r.media.stop();
  });

  it('the runtime reload fails: MediaMTX restarts with the rewritten config', async () => {
    const r = await start({ patchFails: true });
    await r.srtEncryption.setEnabled(false);
    await flush(20);
    expect(r.sp.calls.length).toBe(2);
    expect(await r.yml()).not.toContain('Passphrase');
    await r.media.stop();
  });

  it('SRT off on this server: the passphrase stays out of the config', async () => {
    const r = await start({ srtPort: 0 });
    expect(await r.yml()).not.toContain('Passphrase');
    expect(r.media.srtStatus!()).toMatchObject({ enabled: false, encrypted: false });
    await r.srtEncryption.regenerate();
    expect(r.patches).toEqual([]);
    await r.media.stop();
  });
});

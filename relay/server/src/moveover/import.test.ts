// Relay Pro §6: `relay-pro import`. The old data directories are made by each half's own code (Relay's
// repos and migrations, Overlay's openData), imported, and the result opened again the same way,
// then run: Relay's internal link and the real Overlay started on it (the built-in link wins, an
// overlay URL with its key still answers).

import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { pathToFileURL } from 'node:url';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { createTestApi, silentLog, type TestApi } from '../api/test-helpers.js';
import { MIGRATIONS, openDatabase } from '../db/database.js';
import { createRepos } from '../db/repos.js';
import { importCommand } from '../import.js';
import { hashPassword, verifyPassword } from '../security/passwords.js';
import { createSecretBox, loadMasterKey } from '../security/secretbox.js';
import { internalLinkEnv, startInternalLink, INTERNAL_TOKEN_NAME } from '../studio/internal-link.js';
import { hashTree } from './files.js';
import { ImportError, runImport } from './index.js';

const OVERLAY = path.resolve(import.meta.dirname, '../../../../overlay');
const hasOverlay = fs.existsSync(path.join(OVERLAY, 'src', 'app.js'));
const TEMPLATES = path.join(OVERLAY, 'test', 'fixtures', 'templates');

/* Overlay is plain JavaScript without type declarations: loaded by URL, used loosely. */
type Loose = any;
const load = (rel: string): Promise<Loose> => import(pathToFileURL(path.join(OVERLAY, rel)).href);
const quietOverlayLog = async (): Promise<Loose> => (await load('src/log.js')).createLogger({ level: 'error', write: () => {} });

const PASSWORD = 'correct horse battery staple';

interface OldRelay {
  dir: string;
  pairingSecret: string;
  obsSecret: string;
  accountId: string;
  destinationId: string;
}

/** Regular CTD Relay's /data, made by Relay's own code; one regular Overlay paired with it, and another Overlay elsewhere. */
async function makeOldRelay(dir: string): Promise<OldRelay> {
  fs.mkdirSync(dir, { recursive: true });
  const key = loadMasterKey({ masterKey: null, dataDir: dir });
  const db = openDatabase(path.join(dir, 'app.db'));
  const repos = createRepos(db, createSecretBox(key));
  repos.users.create({ username: 'juan', passwordHash: await hashPassword(PASSWORD), role: 'admin' });
  const account = repos.accounts.create({ profileId: 'default', platform: 'twitch', label: 'Main Twitch', options: {} });
  await repos.secrets.scoped(`account:${account.id}`).set('accessToken', 'test-access-token-1');
  const dest = repos.destinations.create({ profileId: 'default', platform: 'custom', accountId: null, name: 'Backup RTMP', feed: 'landscape', enabled: true, options: {}, ingestUrl: 'rtmp://192.0.2.20/live' });
  await repos.secrets.scoped(`destination:${dest.id}`).set('streamKey', 'test-stream-key-1');
  repos.profiles.create({ name: 'Miami', color: null });
  const obs = repos.apiTokens.create({ name: 'CTD OBS plugin', scopes: ['status:read'], createdBy: 'juan' });
  const pairing = repos.apiTokens.create({ name: 'CTD Overlay', scopes: ['status:read', 'chat:read', 'apps:read', 'apps:write'], createdBy: 'juan', profileId: null });
  repos.connectedApps.upsert({ id: 'ctd-overlay', name: 'CTD Overlay', kind: 'ctd-overlay', version: '0.25.0', baseUrl: 'http://192.0.2.10:4848', capabilities: [], resources: [], tokenId: pairing.token.id, profileId: null });
  const other = repos.apiTokens.create({ name: 'CTD Overlay (studio PC)', scopes: ['status:read', 'apps:write'], createdBy: 'juan', profileId: null });
  repos.connectedApps.upsert({ id: 'ctd-overlay-studio', name: 'CTD Overlay', kind: 'ctd-overlay', version: '0.25.0', baseUrl: null, capabilities: [], resources: [], tokenId: other.token.id, profileId: null });
  db.close();
  fs.mkdirSync(path.join(dir, 'tls'), { mode: 0o700 });
  fs.writeFileSync(path.join(dir, 'tls', 'self-signed.key'), 'test key material\n', { mode: 0o600 });
  fs.writeFileSync(path.join(dir, 'tls', 'self-signed.crt'), 'test certificate\n', { mode: 0o644 });
  fs.mkdirSync(path.join(dir, 'blobs', 'ab'), { recursive: true });
  fs.writeFileSync(path.join(dir, 'blobs', 'ab', 'ab'.padEnd(64, '0')), 'a stored file');
  fs.mkdirSync(path.join(dir, 'blobs', 'tmp'));
  fs.writeFileSync(path.join(dir, 'blobs', 'tmp', 'half.part'), 'unfinished');
  return { dir, pairingSecret: pairing.secret, obsSecret: obs.secret, accountId: account.id, destinationId: dest.id };
}

interface OldOverlay {
  data: string;
  config: string;
  chatKey: string;
  pairedId: string;
  secondId: string;
}

/** Regular CTD Overlay's /data and /config, made by Overlay's own code: two overlays, a paired Relay connection and a second one. */
async function makeOldOverlay(root: string, pairingSecret: string): Promise<OldOverlay> {
  const data = path.join(root, 'data');
  const config = path.join(root, 'config');
  const { loadConfig } = await load('src/config.js');
  const { openData } = await load('src/app.js');
  const cfg = loadConfig({ argv: [], env: { SKP_DATA_DIR: data, SKP_CONFIG_DIR: config } });
  const d = openData(cfg, { log: await quietOverlayLog(), templateDirs: [TEMPLATES] });
  try {
    const paired = d.connectors.create({ connector: 'ctd-multistream', name: 'Relay', enabled: true, config: { baseUrl: 'http://192.0.2.10:8080/api/v1' }, secrets: { token: pairingSecret } }, { who: { label: 'juan' } });
    const second = d.connectors.create(
      { connector: 'ctd-multistream', name: 'Relay (old box)', enabled: true, config: { baseUrl: 'http://192.0.2.11:8080/api/v1', profile: 'default' }, secrets: { token: `ctd_pat_${'x'.repeat(43)}` } },
      { who: { label: 'juan' } },
    );
    d.overlays.create({ slug: 'chat', template: { id: 'dev.skp.testbed', version: '1.0.0' }, settings: {}, connections: 'all' });
    d.overlays.create({ slug: 'takeover', template: { id: 'dev.skp.testbed', version: '1.0.0' }, settings: {}, connections: [`${paired.id}/default`] });
    return { data, config, chatKey: d.overlays.key('chat'), pairedId: paired.id, secondId: second.id };
  } finally {
    d.close();
  }
}

let root: string;
beforeEach(() => {
  root = fs.mkdtempSync(path.join(os.tmpdir(), 'relay-pro-import-'));
});
afterEach(() => {
  fs.rmSync(root, { recursive: true, force: true });
});

const mode = (p: string) => fs.statSync(p).mode & 0o777;
const quiet = { out: () => {} };

/** Every file under `root` (SQLite's -wal and -shm included): its hash, size, mode and modification time. */
function statTree(root: string): Record<string, string> {
  const hashes = hashTree(root);
  const out: Record<string, string> = {};
  for (const [rel, hash] of Object.entries(hashes)) {
    const st = fs.statSync(path.join(root, ...rel.split('/')));
    out[rel] = `${hash} ${st.size} ${(st.mode & 0o777).toString(8)} ${st.mtimeMs}`;
  }
  return out;
}

/**
 * Leaves `file` as a Relay 0.2.120 leaves it when stopped (it never closed app.db) or killed: a write
 * only in its -wal, with the -shm beside it. The files are taken while the connection is open, and
 * put back after it closed (closing would have checkpointed and removed them).
 */
function leaveWal(file: string, sql: string): void {
  const db = new DatabaseSync(file);
  db.exec('PRAGMA journal_mode = WAL; PRAGMA wal_autocheckpoint = 0');
  db.exec(sql);
  const kept = ['', '-wal', '-shm'].map((s) => [s, fs.readFileSync(file + s)] as const);
  db.close();
  for (const [s, bytes] of kept) fs.writeFileSync(file + s, bytes);
}

describe.skipIf(!hasOverlay)('relay-pro import', () => {
  it('a dry run says what it would copy, with sizes and counts, and changes nothing', async () => {
    const relay = await makeOldRelay(path.join(root, 'old-relay'));
    const overlay = await makeOldOverlay(path.join(root, 'old-overlay'), relay.pairingSecret);
    const before = [hashTree(relay.dir), hashTree(overlay.data), hashTree(overlay.config)];
    const target = path.join(root, 'new');

    const r = await runImport({ dataDir: target, relay: relay.dir, overlay: overlay.data, overlayConfig: overlay.config, dryRun: true, env: {}, overlayDir: OVERLAY, ...quiet });
    expect(r.dryRun).toBe(true);
    expect(fs.existsSync(target)).toBe(false);
    expect([hashTree(relay.dir), hashTree(overlay.data), hashTree(overlay.config)]).toEqual(before);

    const text = r.lines.join('\n');
    expect(text).toContain('DRY RUN');
    expect(text).toMatch(/users 1, profiles 2, destinations 1, platform accounts 1, API tokens 3, secrets \(keys, tokens, cookies\) \d+, connected apps 2/);
    expect(text).toMatch(/master\.key: copied \(0600\); it decrypts (\d+) of \1 secrets/);
    expect(text).toContain('app.db');
    expect(text).toContain('(SQLite database: copied with VACUUM INTO)');
    expect(text).toMatch(/tls\/ {2}2 files, /);
    expect(text).toContain('left out: blobs/tmp (unfinished uploads)');
    expect(text).toMatch(/overlays 2/);
    expect(text).toMatch(/connections 2/);
    expect(text).toContain('it decrypts 2 of 2 overlay keys');
    expect(text).toContain(`"Relay" (${overlay.pairedId}) becomes the built-in CTD Relay connection`);
    expect(text).toContain(`"Relay (old box)" (${overlay.secondId}) is turned off`);
    expect(text).toContain('API token "CTD Overlay"');
    expect(text).toContain('hub app "ctd-overlay" it registered is removed');
    expect(text).toContain('hub app "ctd-overlay-studio" (CTD Overlay) is left');
    expect(text).toMatch(/Total: \d+ files, /);
    // No secret value ever reaches the report.
    for (const secret of [relay.pairingSecret, relay.obsSecret, overlay.chatKey, 'test-stream-key-1', 'test-access-token-1']) expect(text).not.toContain(secret);

    // The command line says the same, and exits 0.
    const lines: string[] = [];
    const code = await importCommand(['--dry-run', '--relay', relay.dir, '--overlay', overlay.data, '--overlay-config', overlay.config, '--data-dir', target], { OVERLAY_DIR: OVERLAY }, (l) => lines.push(l));
    expect(code).toBe(0);
    expect(lines.join('\n')).toContain('Dry run: nothing was changed.');
    expect(fs.existsSync(target)).toBe(false);
  });

  it('imports both halves: the old directories are untouched, the keys come along and every secret still decrypts', { timeout: 30_000 }, async () => {
    const relay = await makeOldRelay(path.join(root, 'old-relay'));
    const overlay = await makeOldOverlay(path.join(root, 'old-overlay'), relay.pairingSecret);
    const before = [hashTree(relay.dir), hashTree(overlay.data), hashTree(overlay.config)];
    const target = path.join(root, 'new');

    const r = await runImport({ dataDir: target, relay: relay.dir, overlay: overlay.data, overlayConfig: overlay.config, env: {}, overlayDir: OVERLAY, ...quiet });
    expect([hashTree(relay.dir), hashTree(overlay.data), hashTree(overlay.config)]).toEqual(before);
    expect(r.backup).toBeNull();

    // The layout, and the modes each half uses.
    expect(fs.readdirSync(target).sort()).toEqual(['app.db', 'blobs', 'master.key', 'overlay', 'overlay-config', 'tls']);
    expect(mode(path.join(target, 'master.key'))).toBe(0o600);
    expect(mode(path.join(target, 'tls', 'self-signed.key'))).toBe(0o600);
    expect(mode(path.join(target, 'overlay'))).toBe(0o700);
    expect(mode(path.join(target, 'overlay-config'))).toBe(0o700);
    expect(mode(path.join(target, 'overlay-config', 'master.key'))).toBe(0o600);
    expect(fs.existsSync(path.join(target, 'blobs', 'tmp'))).toBe(false);
    expect(fs.readFileSync(path.join(target, 'master.key'))).toEqual(fs.readFileSync(path.join(relay.dir, 'master.key')));
    expect(fs.existsSync(path.join(target, 'overlay', 'skp.lock'))).toBe(false);

    // Relay's database, opened as Relay Pro opens it: users, profiles, the keys decrypt.
    const db = openDatabase(path.join(target, 'app.db'));
    try {
      const repos = createRepos(db, createSecretBox(loadMasterKey({ masterKey: null, dataDir: target })));
      const juan = repos.users.getByUsername('juan')!;
      expect(await verifyPassword(PASSWORD, juan.passwordHash)).toBe(true);
      expect(repos.profiles.list().map((p) => p.name).sort()).toEqual(['Main', 'Miami']);
      expect(await repos.secrets.scoped(`account:${relay.accountId}`).get('accessToken')).toBe('test-access-token-1');
      expect(await repos.secrets.scoped(`destination:${relay.destinationId}`).get('streamKey')).toBe('test-stream-key-1');
      expect(repos.apiTokens.verify(relay.obsSecret)?.name).toBe('CTD OBS plugin');
      // The old link: regular Overlay's pairing revoked and its app gone; another Overlay's left.
      expect(repos.apiTokens.verify(relay.pairingSecret)).toBeNull();
      expect(repos.connectedApps.list().map((a) => a.id)).toEqual(['ctd-overlay-studio']);
      expect(repos.audit.list({ limit: 10 }).find((e) => e.action === 'api_token.revoke')).toMatchObject({ username: 'relay-pro import' });
    } finally {
      db.close();
    }

    // Overlay's store: the paired connection is the built-in one now, the other is off, overlays keep their keys.
    const { openStore } = await load('src/store/index.js');
    const { createSecrets, loadMasterKey: overlayKey } = await load('src/secrets.js');
    const store = openStore({ dataDir: path.join(target, 'overlay'), backend: 'sqlite', log: await quietOverlayLog() });
    try {
      const paired = store.get('connections', overlay.pairedId).data;
      expect(paired).toMatchObject({ source: 'relay-pro', name: 'Relay', enabled: true, secretFields: [] });
      expect(paired.secrets).toBeUndefined();
      expect(store.get('connections', overlay.secondId).data.enabled).toBe(false);
      const secrets = createSecrets(overlayKey({ configDir: path.join(target, 'overlay-config') }, { create: false }));
      const chat = store.list('overlays', { limit: 10 }).find((d: Loose) => d.data.slug === 'chat');
      expect(secrets.decrypt(chat.data.key, chat.id)).toBe(overlay.chatKey);
    } finally {
      store.close();
    }
  });

  it('refuses a data directory that holds data; --force keeps a timestamped backup of it', { timeout: 30_000 }, async () => {
    const relay = await makeOldRelay(path.join(root, 'old-relay'));
    const target = path.join(root, 'new');
    fs.mkdirSync(path.join(target, 'lost+found'), { recursive: true });
    fs.writeFileSync(path.join(target, 'app.db'), 'what Relay Pro had');
    fs.writeFileSync(path.join(target, 'notes.txt'), 'mine');

    await expect(runImport({ dataDir: target, relay: relay.dir, env: {}, ...quiet })).rejects.toThrow(/already holds data \(app\.db, notes\.txt\).*--force/);
    expect(fs.readFileSync(path.join(target, 'app.db'), 'utf8')).toBe('what Relay Pro had');
    expect(fs.readdirSync(target).sort()).toEqual(['app.db', 'lost+found', 'notes.txt']);

    // The command line: refused, exit 1, nothing changed.
    const lines: string[] = [];
    expect(await importCommand(['--relay', relay.dir], { DATA_DIR: target }, (l) => lines.push(l))).toBe(1);
    expect(lines.join('\n')).toMatch(/^Refused: .*already holds data/m);

    const r = await runImport({ dataDir: target, relay: relay.dir, force: true, env: {}, now: () => new Date('2026-12-10T21:30:00.000Z'), ...quiet });
    expect(r.backup).toBe(path.join(target, 'pre-import-2026-12-10T21-30-00Z'));
    expect(fs.readFileSync(path.join(r.backup!, 'app.db'), 'utf8')).toBe('what Relay Pro had');
    expect(fs.readFileSync(path.join(r.backup!, 'notes.txt'), 'utf8')).toBe('mine');
    expect(mode(r.backup!)).toBe(0o700);
    expect(fs.readdirSync(target).sort()).toEqual(['app.db', 'blobs', 'lost+found', 'master.key', 'pre-import-2026-12-10T21-30-00Z', 'tls']);
    const db = new DatabaseSync(path.join(target, 'app.db'), { readOnly: true });
    expect(db.prepare('SELECT COUNT(*) AS n FROM users').get()).toEqual({ n: 1 });
    db.close();
  });

  it('refuses a Relay or Overlay whose schema is newer than this build knows', { timeout: 30_000 }, async () => {
    const relay = await makeOldRelay(path.join(root, 'old-relay'));
    const db = new DatabaseSync(path.join(relay.dir, 'app.db'));
    db.exec(`PRAGMA user_version = ${MIGRATIONS.length + 1}`);
    db.close();
    await expect(runImport({ dataDir: path.join(root, 'new'), relay: relay.dir, dryRun: true, env: {}, ...quiet })).rejects.toThrow(
      new RegExp(`newer than this Relay Pro knows: its schema is at version ${MIGRATIONS.length + 1}, this build knows up to ${MIGRATIONS.length}`),
    );

    const overlay = await makeOldOverlay(path.join(root, 'old-overlay'), 'ctd_pat_' + 'y'.repeat(43));
    const { openStore } = await load('src/store/index.js');
    const { migrations } = await load('src/store/migrations.js');
    const store = openStore({ dataDir: overlay.data, backend: 'sqlite', log: await quietOverlayLog() });
    store.transaction((tx: Loose) => tx.setMeta('schemaVersion', migrations.length + 1));
    store.close();
    await expect(runImport({ dataDir: path.join(root, 'new'), overlay: overlay.data, overlayConfig: overlay.config, env: {}, overlayDir: OVERLAY, ...quiet })).rejects.toThrow(
      new RegExp(`schema version ${migrations.length + 1}; this Relay Pro's Overlay knows up to ${migrations.length}`),
    );
    expect(fs.existsSync(path.join(root, 'new'))).toBe(false);
  });

  it('a -wal left by a stopped Relay (0.2.120 and older): replayed in a copy; the dry run and the import change nothing in the old directories', { timeout: 30_000 }, async () => {
    const relay = await makeOldRelay(path.join(root, 'old-relay'));
    const overlay = await makeOldOverlay(path.join(root, 'old-overlay'), relay.pairingSecret);
    const dbFile = path.join(relay.dir, 'app.db');
    leaveWal(dbFile, "INSERT INTO settings (key, value) VALUES ('test.in-wal', '\"only in the WAL\"')");
    expect(fs.statSync(`${dbFile}-wal`).size).toBeGreaterThan(0);
    expect(fs.existsSync(`${dbFile}-shm`)).toBe(true);
    const dirs = [relay.dir, overlay.data, overlay.config];
    const before = dirs.map(statTree);
    const target = path.join(root, 'new');

    // The dry run: says what it found, reads the replayed copy (the counts), writes nothing anywhere.
    const dry = await runImport({ dataDir: target, relay: relay.dir, overlay: overlay.data, overlayConfig: overlay.config, dryRun: true, env: {}, overlayDir: OVERLAY, ...quiet });
    expect(dirs.map(statTree)).toEqual(before);
    expect(fs.existsSync(target)).toBe(false);
    const text = dry.lines.join('\n');
    expect(text).toContain('app.db: a -wal is beside it, left by an app that is stopped');
    expect(text).toContain('the old directory isn\'t touched');
    expect(text).toMatch(/users 1, profiles 2/);

    // The import: the same, and the copy holds what was only in the WAL.
    await runImport({ dataDir: target, relay: relay.dir, overlay: overlay.data, overlayConfig: overlay.config, env: {}, overlayDir: OVERLAY, ...quiet });
    expect(dirs.map(statTree)).toEqual(before);
    expect(fs.readdirSync(target).sort()).toEqual(['app.db', 'blobs', 'master.key', 'overlay', 'overlay-config', 'tls']);
    const copy = new DatabaseSync(path.join(target, 'app.db'), { readOnly: true });
    try {
      expect(copy.prepare("SELECT value FROM settings WHERE key = 'test.in-wal'").get()).toEqual({ value: '"only in the WAL"' });
      expect(copy.prepare('PRAGMA quick_check').get()).toEqual({ quick_check: 'ok' });
    } finally {
      copy.close();
    }
  });

  it('--live reads a running app\'s database through SQLite\'s locking; a wrong or missing key is refused', { timeout: 30_000 }, async () => {
    const relay = await makeOldRelay(path.join(root, 'old-relay'));
    const target = path.join(root, 'new');
    // Relay still running: its database open, with writes in the WAL.
    const running = new DatabaseSync(path.join(relay.dir, 'app.db'));
    running.exec("PRAGMA journal_mode = WAL; INSERT INTO settings (key, value) VALUES ('test.running', '1')");
    try {
      await runImport({ dataDir: target, relay: relay.dir, live: true, env: {}, ...quiet });
      const copy = new DatabaseSync(path.join(target, 'app.db'), { readOnly: true });
      expect(copy.prepare("SELECT value FROM settings WHERE key = 'test.running'").get()).toEqual({ value: '1' });
      copy.close();
    } finally {
      running.close();
    }

    // Another key: refused. No key: refused (the secrets would be lost).
    await expect(runImport({ dataDir: path.join(root, 'other'), relay: relay.dir, env: { MASTER_KEY: 'a'.repeat(64) }, ...quiet })).rejects.toThrow(/decrypts none of the/);
    fs.renameSync(path.join(relay.dir, 'master.key'), path.join(root, 'kept.key'));
    await expect(runImport({ dataDir: path.join(root, 'other'), relay: relay.dir, env: {}, ...quiet })).rejects.toThrow(ImportError);
    await expect(runImport({ dataDir: path.join(root, 'other'), relay: relay.dir, env: {}, ...quiet })).rejects.toThrow(/no master\.key in/);
    // The key from MASTER_KEY instead: accepted, and said.
    const hex = fs.readFileSync(path.join(root, 'kept.key')).toString('hex');
    const r = await runImport({ dataDir: path.join(root, 'other'), relay: relay.dir, env: { MASTER_KEY: hex }, ...quiet });
    expect(r.lines.join('\n')).toContain('keep the same MASTER_KEY set on Relay Pro');
  });

  it('then Relay Pro runs on it: the built-in link wins, and an overlay URL with its key still answers', { timeout: 60_000 }, async () => {
    const relay = await makeOldRelay(path.join(root, 'old-relay'));
    const overlay = await makeOldOverlay(path.join(root, 'old-overlay'), relay.pairingSecret);
    const target = path.join(root, 'new');
    await runImport({ dataDir: target, relay: relay.dir, overlay: overlay.data, overlayConfig: overlay.config, env: {}, overlayDir: OVERLAY, ...quiet });

    // Relay, on the imported database and key (migrations run as at any start).
    const db = openDatabase(path.join(target, 'app.db'));
    let t: TestApi | null = null;
    let link: Awaited<ReturnType<typeof startInternalLink>> | null = null;
    let platform: Loose = null;
    try {
      t = await createTestApi({ database: { db, secretBox: createSecretBox(loadMasterKey({ masterKey: null, dataDir: target })) } });
      link = await startInternalLink({ repos: t.repos, config: { dataDir: target }, log: silentLog }, t.app, { port: 0 });

      // Overlay, as the Studio starts it (studio/config.ts): its data and key under DATA_DIR.
      const { loadConfig } = await load('src/config.js');
      const { startPlatform } = await load('src/app.js');
      const config = loadConfig({
        argv: ['--port', '0'],
        env: { SKP_DATA_DIR: path.join(target, 'overlay'), SKP_CONFIG_DIR: path.join(target, 'overlay-config'), SKP_EXPOSURE: 'lan', SKP_HOST: '127.0.0.1', SKP_HOSTS: '192.0.2.50:4850', ...internalLinkEnv() },
      });
      platform = await startPlatform(config, { log: await quietOverlayLog(), templateDirs: [TEMPLATES] });

      // One link: the old paired connection, now built in, connected with Relay Pro's token.
      const relayConnections = () => (platform.connectors.list() as Loose[]).filter((c) => c.connector === 'ctd-multistream');
      const builtIn = () => relayConnections().find((c) => c.builtIn === true);
      const until = async (fn: () => boolean, what: string) => {
        const end = Date.now() + 20_000;
        while (!fn()) {
          if (Date.now() > end) throw new Error(`timed out waiting for ${what}`);
          await new Promise((r) => setTimeout(r, 50));
        }
      };
      await until(() => ['connected', 'degraded'].includes(builtIn()?.health?.status), 'the built-in connection');
      expect(builtIn()).toMatchObject({ id: overlay.pairedId, name: 'Relay' });
      expect(relayConnections().filter((c) => c.enabled !== false).map((c) => c.id)).toEqual([overlay.pairedId]);

      // Relay's hub: "ctd-overlay" is the built-in token's.
      await until(() => (t!.services.apps.get('ctd-overlay')?.resources.length ?? 0) > 0, 'the overlays in the hub');
      const builtinToken = t.repos.apiTokens.list().find((x) => x.name === INTERNAL_TOKEN_NAME);
      expect(t.services.apps.get('ctd-overlay')?.tokenId).toBe(builtinToken?.id);

      // The overlay URL OBS has: the same slug and key answer.
      const page = await fetch(`${platform.url}/o/chat?key=${encodeURIComponent(overlay.chatKey)}`);
      expect(page.status).toBe(200);
      const wrong = await fetch(`${platform.url}/o/chat?key=skp_ovl_${'A'.repeat(32)}`);
      expect(wrong.status).toBe(401);
    } finally {
      await platform?.stop();
      await link?.close();
      if (t) await t.close();
      else db.close();
    }
  });
});

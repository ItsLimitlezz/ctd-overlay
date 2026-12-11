// Relay Pro §6, Overlay's half: regular CTD Overlay's /data and /config read without changing them,
// checked with Overlay's own code (its migrations and secrets modules, from OVERLAY_DIR), and (in
// the new data directory only) its old paired CTD Relay connection made the built-in one.

import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { ImportError, walkTree, type SourceDbs, type Tree } from './files.js';

/* Overlay is plain JavaScript without type declarations: loaded by URL, used loosely. */
type Loose = any;

export interface OverlayModules {
  /** Overlay's store migrations (its schema versions). */
  migrations: unknown[];
  createSecrets: (opts: { key: Buffer; ring?: Map<string, Buffer> }) => { decrypt(text: string, aad: string): string };
  keyId: (key: Buffer) => string;
  openStore: (opts: { dataDir: string; backend: 'sqlite' | 'json'; log: unknown }) => Loose;
}

/** Overlay's code: OVERLAY_DIR, else ./overlay or ../overlay (as the Studio finds it). */
export function findOverlayDir(env: NodeJS.ProcessEnv, cwd = process.cwd()): string | null {
  const explicit = env.OVERLAY_DIR?.trim();
  const candidates = explicit ? [path.resolve(cwd, explicit)] : [path.resolve(cwd, 'overlay'), path.resolve(cwd, '..', 'overlay')];
  return candidates.find((dir) => fs.existsSync(path.join(dir, 'src', 'store', 'migrations.js'))) ?? null;
}

export async function loadOverlayModules(overlayDir: string): Promise<OverlayModules> {
  const load = (rel: string): Promise<Loose> => import(pathToFileURL(path.join(overlayDir, rel)).href);
  const [{ migrations }, secrets, store] = await Promise.all([load('src/store/migrations.js'), load('src/secrets.js'), load('src/store/index.js')]);
  return { migrations, createSecrets: secrets.createSecrets, keyId: secrets.keyId, openStore: store.openStore };
}

export const BUILTIN_SOURCE = 'relay-pro'; // overlay/src/connectors/builtin-relay.js
export const RELAY_CONNECTOR = 'ctd-multistream';
const KEY_FILE = 'master.key';
const KEY_TEXT = /^[A-Za-z0-9+/]{43}=$/;
const LOCK_FRESH_MS = 3 * 60_000; // overlay/src/lock.js: a lock refreshed this recently is held

export interface RelayConnection {
  id: string;
  name: string;
  enabled: boolean;
  builtIn: boolean;
  /** Follows every profile (no Profile setting). */
  everyProfile: boolean;
  createdAt: string;
  /** SHA-256 hex of its CTD Relay token (what Relay stores), when it could be decrypted. */
  tokenHash: string | null;
}

export interface OverlaySource {
  dataDir: string;
  configDir: string;
  dataTree: Tree;
  configTree: Tree;
  backend: 'sqlite' | 'json';
  storeFile: string;
  schema: { found: number; known: number };
  /** Documents per collection. */
  collections: [string, number][];
  keyFrom: 'SKP_MASTER_KEY' | 'master.key' | 'masterKeyFile' | null;
  /** config.json's masterKeyFile, found in the config directory: written as master.key in the new one. */
  relocateKey: Buffer | null;
  overlayKeys: { total: number; decrypted: number };
  connections: RelayConnection[];
  /** config.json as found (null: none), and the changes the new copy gets. */
  configJson: Record<string, unknown> | null;
  configChanges: { key: string; to: unknown; why: string }[];
  notes: string[];
}

function readJson(file: string): Record<string, unknown> | null {
  if (!fs.existsSync(file)) return null;
  try {
    const v = JSON.parse(fs.readFileSync(file, 'utf8')) as unknown;
    if (v && typeof v === 'object' && !Array.isArray(v)) return v as Record<string, unknown>;
  } catch {
    /* below */
  }
  throw new ImportError(`${file} isn't a JSON object: Overlay itself would refuse it. Fix it first.`);
}

function parseKeyText(text: string, where: string): Buffer {
  const t = text.trim();
  const key = KEY_TEXT.test(t) ? Buffer.from(t, 'base64') : null;
  if (!key || key.length !== 32) throw new ImportError(`${where} isn't an Overlay master key (32 bytes in base64).`);
  return key;
}

/** Reads every document of a collection from the store, read-only. */
type DocReader = { version: number; counts: [string, number][]; docs(collection: string): { id: string; data: Record<string, unknown> }[]; close(): void };

function readSqliteStore(file: string, sources: SourceDbs): DocReader {
  const db = sources.open(file);
  try {
    const has = (t: string) => db.prepare("SELECT 1 AS x FROM sqlite_master WHERE type = 'table' AND name = ?").get(t) !== undefined;
    if (!has('docs') || !has('meta')) throw new ImportError(`${file} isn't CTD Overlay's store (no docs/meta tables).`);
    const version = Number((db.prepare("SELECT value FROM meta WHERE key = 'schemaVersion'").get() as { value?: unknown } | undefined)?.value ?? 0);
    const counts = (db.prepare('SELECT collection, COUNT(*) AS n FROM docs GROUP BY collection ORDER BY collection').all() as { collection: string; n: number }[]).map(
      (r) => [String(r.collection), Number(r.n)] as [string, number],
    );
    return {
      version,
      counts,
      docs: (collection) =>
        (db.prepare('SELECT id, data FROM docs WHERE collection = ? ORDER BY id').all(collection) as { id: string; data: string }[]).map((r) => ({
          id: String(r.id),
          data: JSON.parse(String(r.data)) as Record<string, unknown>,
        })),
      close: () => db.close(),
    };
  } catch (err) {
    db.close();
    throw err;
  }
}

function readJsonStore(file: string): DocReader {
  let raw: Loose;
  try {
    raw = JSON.parse(fs.readFileSync(file, 'utf8'));
  } catch {
    throw new ImportError(`${file} can't be read as CTD Overlay's JSON store.`);
  }
  if (!raw || raw.format !== 'skp-store' || typeof raw.collections !== 'object' || typeof raw.meta !== 'object') throw new ImportError(`${file} isn't CTD Overlay's JSON store.`);
  const collections = raw.collections as Record<string, Record<string, { data: Record<string, unknown> }>>;
  return {
    version: Number(raw.meta.schemaVersion ?? 0),
    counts: Object.entries(collections)
      .map(([name, docs]) => [name, Object.keys(docs).length] as [string, number])
      .sort((a, b) => (a[0] < b[0] ? -1 : 1)),
    docs: (collection) => Object.entries(collections[collection] ?? {}).map(([id, d]) => ({ id, data: d.data })),
    close: () => {},
  };
}

/** Reads regular Overlay's data and config directories (nothing in them is changed). */
export function inspectOverlay(dataDir: string, configDir: string, mods: OverlayModules, opts: { sources: SourceDbs; env: NodeJS.ProcessEnv; now: Date }): OverlaySource {
  const notes: string[] = [];
  const configJson = readJson(path.join(configDir, 'config.json'));
  const configChanges: OverlaySource['configChanges'] = [];

  // Which store it uses: config.json's "store", else the file that is there (sqlite is the default).
  const hasDb = fs.existsSync(path.join(dataDir, 'skp.db'));
  const hasJson = fs.existsSync(path.join(dataDir, 'skp.json'));
  const fromConfig = configJson?.store;
  const envStore = opts.env.SKP_STORE?.trim();
  const backend: 'sqlite' | 'json' = fromConfig === 'json' || fromConfig === 'sqlite' ? fromConfig : envStore === 'json' && hasJson ? 'json' : hasDb ? 'sqlite' : hasJson ? 'json' : 'sqlite';
  const storeFile = path.join(dataDir, backend === 'json' ? 'skp.json' : 'skp.db');
  if (!fs.existsSync(storeFile)) {
    throw new ImportError(`There is no ${path.basename(storeFile)} in ${dataDir}: --overlay is CTD Overlay's data directory (its /data, where skp.db is), --overlay-config its /config.`);
  }
  if (backend === 'json' && fromConfig !== 'json') configChanges.push({ key: 'store', to: 'json', why: 'it used the JSON store; Relay Pro would otherwise start an empty SQLite one' });

  // Its lock: a fresh one is a running Overlay (overlay/src/lock.js).
  const lock = path.join(dataDir, 'skp.lock');
  if (fs.existsSync(lock)) {
    const age = opts.now.getTime() - fs.statSync(lock).mtimeMs;
    if (age < LOCK_FRESH_MS && !opts.sources.live) {
      throw new ImportError(`CTD Overlay looks like it is running (${lock} was refreshed ${Math.max(0, Math.round(age / 1000))} s ago). Stop the old app and run this again (or add --live if nothing runs).`);
    }
  }

  const dataTree = walkTree(dataDir, (rel) => {
    const top = !rel.includes('/');
    if (top && (rel === 'skp.lock' || rel.startsWith('skp.lock.') || rel.startsWith('.skp-link-'))) return 'Overlay\'s lock (the running app\'s own)';
    return null;
  });
  const configTree = walkTree(configDir);

  const reader = backend === 'json' ? readJsonStore(storeFile) : readSqliteStore(storeFile, opts.sources);
  try {
    const known = mods.migrations.length;
    if (reader.version > known) {
      throw new ImportError(
        `CTD Overlay's store (${storeFile}) is at schema version ${reader.version}; this Relay Pro's Overlay knows up to ${known}. Use a Relay Pro whose Overlay is as new as that Overlay, or newer.`,
      );
    }

    // The master key, as Overlay reads it (overlay/src/secrets.js): SKP_MASTER_KEY, else
    // masterKeyFile, else master.key in the config directory; older keys beside it decrypt too.
    let key: Buffer | null = null;
    let keyFrom: OverlaySource['keyFrom'] = null;
    let keyDir = configDir;
    let keyBase = KEY_FILE;
    let relocateKey: Buffer | null = null;
    const envKey = opts.env.SKP_MASTER_KEY?.trim();
    const keyFileSetting = typeof configJson?.masterKeyFile === 'string' ? configJson.masterKeyFile : null;
    if (envKey) {
      key = parseKeyText(envKey, 'SKP_MASTER_KEY');
      keyFrom = 'SKP_MASTER_KEY';
      notes.push('Overlay\'s master key comes from SKP_MASTER_KEY: set the same SKP_MASTER_KEY on Relay Pro (Relay passes SKP_* on to Overlay).');
    } else if (keyFileSetting) {
      // The path is the old app's (often inside its container); look for it in the config directory.
      const asIs = path.resolve(configDir, keyFileSetting);
      const inConfig = path.join(configDir, path.basename(keyFileSetting));
      const file = fs.existsSync(inConfig) ? inConfig : fs.existsSync(asIs) ? asIs : null;
      if (!file) {
        throw new ImportError(
          `Overlay's config.json sets masterKeyFile "${keyFileSetting}", which isn't in ${configDir}. Copy that key file into the config directory you pass (--overlay-config) and run this again.`,
        );
      }
      key = parseKeyText(fs.readFileSync(file, 'utf8'), file);
      keyFrom = 'masterKeyFile';
      keyDir = path.dirname(file);
      keyBase = path.basename(file);
      relocateKey = key;
      configChanges.push({ key: 'masterKeyFile', to: undefined, why: `its key is written as overlay-config/${KEY_FILE}, where Overlay looks by default` });
    } else {
      const file = path.join(configDir, KEY_FILE);
      const next = `${file}.next`; // a rotation that stopped part way: Overlay finishes it at start
      const found = fs.existsSync(file) ? file : fs.existsSync(next) ? next : null;
      if (found) {
        key = parseKeyText(fs.readFileSync(found, 'utf8'), found);
        keyFrom = 'master.key';
      }
    }
    const ring = new Map<string, Buffer>();
    if (key) ring.set(mods.keyId(key), key);
    let names: string[] = [];
    try {
      names = fs.readdirSync(keyDir);
    } catch {
      /* none */
    }
    for (const name of names) {
      if (name !== `${keyBase}.next` && !(name.startsWith(`${keyBase}.`) && name.endsWith('.retired'))) continue;
      try {
        const k = parseKeyText(fs.readFileSync(path.join(keyDir, name), 'utf8'), name);
        if (!ring.has(mods.keyId(k))) ring.set(mods.keyId(k), k);
      } catch {
        /* an unreadable old key decrypts nothing */
      }
    }
    const secrets = key ? mods.createSecrets({ key, ring }) : null;
    const decrypts = (text: unknown, aad: string): string | null => {
      if (!secrets || typeof text !== 'string') return null;
      try {
        return secrets.decrypt(text, aad);
      } catch {
        return null;
      }
    };

    // Overlay keys: what OBS's URLs carry. They must decrypt, or every URL would break.
    const overlays = reader.docs('overlays');
    const withKey = overlays.filter((d) => typeof d.data.key === 'string');
    const decrypted = withKey.filter((d) => decrypts(d.data.key, d.id) !== null).length;
    if (withKey.length > 0 && !key) {
      throw new ImportError(
        `There is no Overlay master key in ${configDir}, and ${withKey.length} overlay keys (the ones in OBS's URLs) need it. If that Overlay got its key from SKP_MASTER_KEY, run this with the same SKP_MASTER_KEY set.`,
      );
    }
    if (withKey.length > 0 && decrypted === 0) {
      throw new ImportError(`Overlay's master key decrypts none of its ${withKey.length} overlay keys: it is not the key ${storeFile} was made with.`);
    }
    if (decrypted < withKey.length) notes.push(`${withKey.length - decrypted} of ${withKey.length} overlay keys don't decrypt (they didn't before either); those overlays need a new key.`);

    // Its CTD Relay connections: the old paired one(s), and a built-in one (an Overlay from Relay Pro).
    const connections: RelayConnection[] = reader
      .docs('connections')
      .filter((d) => d.data.connector === RELAY_CONNECTOR)
      .map((d) => {
        const config = (d.data.config ?? {}) as Record<string, unknown>;
        const plain = decrypts(d.data.secrets, `connection:${d.id}`);
        let token: unknown;
        try {
          token = plain ? (JSON.parse(plain) as Record<string, unknown>).token : undefined;
        } catch {
          token = undefined;
        }
        return {
          id: d.id,
          name: String(d.data.name ?? d.id),
          enabled: d.data.enabled !== false,
          builtIn: d.data.source === BUILTIN_SOURCE,
          everyProfile: !config.profile,
          createdAt: String(d.data.createdAt ?? ''),
          tokenHash: typeof token === 'string' && token ? crypto.createHash('sha256').update(token, 'utf8').digest('hex') : null,
        };
      });

    // Overlay's own TLS: Relay Pro serves HTTPS itself and reaches Overlay over plain loopback HTTP.
    for (const k of ['tlsCert', 'tlsKey']) {
      if (configJson && configJson[k] !== undefined) configChanges.push({ key: k, to: undefined, why: 'Relay Pro serves HTTPS itself; its proxy reaches Overlay over plain HTTP on loopback' });
    }

    return {
      dataDir,
      configDir,
      dataTree,
      configTree,
      backend,
      storeFile,
      schema: { found: reader.version, known },
      collections: reader.counts,
      keyFrom,
      relocateKey,
      overlayKeys: { total: withKey.length, decrypted },
      connections,
      configJson,
      configChanges,
      notes,
    };
  } finally {
    reader.close();
  }
}

export interface OverlayLinkPlan {
  /** The old paired connection that becomes the built-in one (keeps its id, name and bindings). */
  adopt: RelayConnection | null;
  /** Turned off. */
  disable: RelayConnection[];
  /** A built-in connection is already there (an Overlay from Relay Pro). */
  builtIn: RelayConnection | null;
}

/**
 * Which old CTD Relay connection becomes the built-in one: an enabled one whose token the imported
 * Relay issued, following every profile, the oldest first. Every other enabled one is turned off.
 */
export function planOverlayLinks(connections: RelayConnection[], relayHashes: Set<string>): OverlayLinkPlan {
  const builtIn = connections.find((c) => c.builtIn) ?? null;
  const old = connections.filter((c) => !c.builtIn && c.enabled);
  const score = (c: RelayConnection) => (c.tokenHash && relayHashes.has(c.tokenHash) ? 2 : 0) + (c.everyProfile ? 1 : 0);
  const ranked = [...old].sort((a, b) => score(b) - score(a) || (a.createdAt < b.createdAt ? -1 : a.createdAt > b.createdAt ? 1 : 0));
  const adopt = builtIn ? null : (ranked[0] ?? null);
  return { adopt, disable: ranked.filter((c) => c !== adopt), builtIn };
}

const silentLog = { info() {}, warn() {}, error() {}, debug() {}, child: () => silentLog };

/**
 * In the NEW overlay/ only, with Overlay's own store code: the adopted connection is marked built in
 * (source "relay-pro"), its old address details and token dropped (Overlay's builtin-relay.js sets
 * the loopback address and Relay Pro's token at its first start); its saved cursor and account
 * tokens go. The others are turned off.
 */
export function applyOverlayLinks(dataDir: string, backend: 'sqlite' | 'json', plan: OverlayLinkPlan, mods: OverlayModules, now: Date): void {
  if (!plan.adopt && plan.disable.length === 0) return;
  const store = mods.openStore({ dataDir, backend, log: silentLog });
  try {
    const at = now.toISOString();
    const who = 'Relay Pro import';
    store.transaction((tx: Loose) => {
      if (plan.adopt) {
        const doc = tx.get('connections', plan.adopt.id);
        const data = { ...doc.data };
        const config = { ...(data.config ?? {}) };
        delete config.tlsFingerprint256;
        delete config.profile;
        delete data.secrets;
        data.secretFields = [];
        data.config = config;
        data.source = BUILTIN_SOURCE;
        data.updatedAt = at;
        data.updatedBy = who;
        tx.put('connections', doc.id, data, { ifRev: doc.rev });
        for (const c of ['connection_tokens', 'connection_state']) if (tx.get(c, doc.id)) tx.delete(c, doc.id);
      }
      for (const c of plan.disable) {
        const doc = tx.get('connections', c.id);
        tx.put('connections', doc.id, { ...doc.data, enabled: false, updatedAt: at, updatedBy: who }, { ifRev: doc.rev });
      }
    });
  } finally {
    store.close();
  }
}

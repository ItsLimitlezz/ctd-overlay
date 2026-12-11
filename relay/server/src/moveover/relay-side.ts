// Relay Pro §6, Relay's half: regular CTD Relay's /data read without changing it, checked, and
// (in the new data directory only) its old link to regular CTD Overlay retired.

import fs from 'node:fs';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { MIGRATIONS } from '../db/database.js';
import { GUEST_FEED_MIGRATIONS } from '../db/guest-feeds-repo.js';
import { ISSUE_HISTORY_MIGRATIONS } from '../db/issue-history-repo.js';
import { REPORT_MIGRATIONS } from '../reports/schema.js';
import { createSecretBox, loadMasterKey, MASTER_KEY_FILE, parseMasterKey } from '../security/secretbox.js';
import { ImportError, walkTree, type SourceDbs, type Tree } from './files.js';

export const RELAY_DB = 'app.db';
/** Where Overlay's halves live under Relay Pro's DATA_DIR (studio/config.ts). */
export const STUDIO_DIRS = ['overlay', 'overlay-config'] as const;
export const BACKUP_PREFIX = 'pre-import-';

type Row = Record<string, unknown>;

export interface SchemaTrack {
  name: string;
  /** In the old database. */
  found: number;
  /** What this build knows. */
  known: number;
}

export interface RelayToken {
  id: string;
  name: string;
  secretHash: string;
  profileId: string | null;
}

export interface RelayApp {
  id: string;
  name: string;
  kind: string;
  tokenId: string;
}

export interface RelaySource {
  dir: string;
  tree: Tree;
  schema: SchemaTrack[];
  /** Rows per table that matters (only tables that exist). */
  counts: [string, number][];
  /** Where the master key comes from; null: there is none, and nothing needs one. */
  keyFrom: 'master.key' | 'MASTER_KEY' | null;
  /** Never printed. */
  key: Buffer | null;
  secrets: { total: number; decrypted: number };
  tokens: RelayToken[];
  apps: RelayApp[];
  notes: string[];
}

const COUNTED: [string, string][] = [
  ['users', 'users'],
  ['profiles', 'profiles'],
  ['destinations', 'destinations'],
  ['accounts', 'platform accounts'],
  ['api_tokens', 'API tokens'],
  ['secrets', 'secrets (keys, tokens, cookies)'],
  ['connected_apps', 'connected apps'],
  ['show_profiles', 'show profiles'],
  ['blobs', 'stored files'],
  ['guest_feeds', 'guest feeds'],
  ['report_sessions', 'stream reports'],
];

function tableExists(db: DatabaseSync, name: string): boolean {
  return db.prepare("SELECT 1 AS x FROM sqlite_master WHERE type = 'table' AND name = ?").get(name) !== undefined;
}

function metaVersion(db: DatabaseSync, table: string): number {
  if (!tableExists(db, table)) return 0;
  const row = db.prepare(`SELECT value FROM ${table} WHERE key = 'schema'`).get() as Row | undefined;
  return Number(row?.value ?? 0);
}

/** The schema tracks of a Relay database (db/database.ts and the tables on their own track). */
export function relaySchema(db: DatabaseSync): SchemaTrack[] {
  const main = Number((db.prepare('PRAGMA user_version').get() as Row | undefined)?.user_version ?? 0);
  return [
    { name: 'schema', found: main, known: MIGRATIONS.length },
    { name: 'guest feeds', found: metaVersion(db, 'guest_feeds_meta'), known: GUEST_FEED_MIGRATIONS.length },
    { name: 'issue history', found: metaVersion(db, 'issue_history_meta'), known: ISSUE_HISTORY_MIGRATIONS.length },
    { name: 'reports', found: metaVersion(db, 'reports_meta'), known: REPORT_MIGRATIONS.length },
  ];
}

/**
 * Reads regular Relay's data directory (nothing in it is changed). `withStudio`: Overlay comes from
 * its own directories (--overlay), so an overlay/ or overlay-config/ here (an earlier Relay Pro) is
 * left out.
 */
export function inspectRelay(dir: string, opts: { sources: SourceDbs; env: NodeJS.ProcessEnv; overlayGiven: boolean }): RelaySource {
  const dbFile = path.join(dir, RELAY_DB);
  if (!fs.existsSync(dbFile)) throw new ImportError(`There is no ${RELAY_DB} in ${dir}: --relay is CTD Relay's data directory (its /data, where app.db and master.key are).`);
  const notes: string[] = [];
  const tree = walkTree(dir, (rel, isDir) => {
    if (rel === 'blobs/tmp' && isDir) return 'unfinished uploads';
    if (!rel.includes('/') && rel.startsWith(BACKUP_PREFIX) && isDir) return 'an earlier import\'s backup';
    if (opts.overlayGiven && (STUDIO_DIRS as readonly string[]).includes(rel)) return 'Overlay comes from --overlay and --overlay-config';
    return null;
  });

  const db = opts.sources.open(dbFile);
  try {
    const schema = relaySchema(db);
    for (const s of schema) {
      if (s.found > s.known) {
        throw new ImportError(
          `CTD Relay's database (${dbFile}) is newer than this Relay Pro knows: its ${s.name} is at version ${s.found}, this build knows up to ${s.known}. Use a Relay Pro as new as that Relay, or newer.`,
        );
      }
    }
    if (schema[0]!.found < 1) throw new ImportError(`${dbFile} has no CTD Relay tables: is this Relay's data directory?`);
    const counts: [string, number][] = [];
    for (const [table, label] of COUNTED) {
      if (!tableExists(db, table)) continue;
      counts.push([label, Number((db.prepare(`SELECT COUNT(*) AS n FROM ${table}`).get() as Row).n)]);
    }

    // The key, as Relay reads it: MASTER_KEY wins over the file (security/secretbox.ts).
    let key: Buffer | null = null;
    let keyFrom: RelaySource['keyFrom'] = null;
    const envKey = opts.env.MASTER_KEY?.trim();
    if (envKey) {
      key = parseMasterKey(envKey);
      keyFrom = 'MASTER_KEY';
      notes.push('Relay\'s master key comes from MASTER_KEY: keep the same MASTER_KEY set on Relay Pro (it is not written to disk).');
    } else if (fs.existsSync(path.join(dir, MASTER_KEY_FILE))) {
      key = loadMasterKey({ masterKey: null, dataDir: dir }); // the file is there: only read
      keyFrom = 'master.key';
    }
    const values = tableExists(db, 'secrets') ? (db.prepare('SELECT value FROM secrets').all() as Row[]).map((r) => String(r.value)) : [];
    let decrypted = 0;
    if (key) {
      const box = createSecretBox(key);
      for (const v of values) {
        try {
          box.decrypt(v);
          decrypted++;
        } catch {
          /* counted below */
        }
      }
    }
    if (values.length > 0 && !key) {
      throw new ImportError(
        `There is no ${MASTER_KEY_FILE} in ${dir}, and ${values.length} secrets in its database need it. If that Relay got its key from MASTER_KEY, run this with the same MASTER_KEY set.`,
      );
    }
    if (values.length > 0 && decrypted === 0) {
      throw new ImportError(`Relay's master key (${keyFrom === 'MASTER_KEY' ? 'MASTER_KEY' : MASTER_KEY_FILE}) decrypts none of the ${values.length} secrets in ${dbFile}: it is not the key that database was made with.`);
    }
    if (decrypted < values.length) notes.push(`${values.length - decrypted} of ${values.length} secrets in Relay's database don't decrypt (they didn't before either); copied as they are.`);

    const tokens: RelayToken[] = tableExists(db, 'api_tokens')
      ? (db.prepare('SELECT * FROM api_tokens').all() as Row[]).map((r) => ({
          id: String(r.id),
          name: String(r.name),
          secretHash: String(r.secret_hash),
          profileId: r.profile_id == null ? null : String(r.profile_id),
        }))
      : [];
    const apps: RelayApp[] = tableExists(db, 'connected_apps')
      ? (db.prepare('SELECT id, name, kind, token_id FROM connected_apps').all() as Row[]).map((r) => ({
          id: String(r.id),
          name: String(r.name),
          kind: String(r.kind),
          tokenId: String(r.token_id),
        }))
      : [];
    return { dir, tree, schema, counts, keyFrom, key, secrets: { total: values.length, decrypted }, tokens, apps, notes };
  } finally {
    db.close();
  }
}

/**
 * In the NEW app.db only: revokes regular Overlay's old pairing tokens (`tokenIds`) and removes the
 * hub apps they registered, so the built-in link ("Relay Pro Studio (built in)", studio/internal-link.ts)
 * is the only CTD Overlay Relay knows. Audited. Returns the apps removed.
 */
export function retireOldOverlayTokens(dbFile: string, tokens: RelayToken[], apps: RelayApp[], now: Date): RelayApp[] {
  if (tokens.length === 0) return [];
  const ids = new Set(tokens.map((t) => t.id));
  const removed = apps.filter((a) => ids.has(a.tokenId));
  const db = new DatabaseSync(dbFile);
  try {
    db.exec('BEGIN IMMEDIATE');
    try {
      const ts = now.toISOString();
      for (const app of removed) db.prepare('DELETE FROM connected_apps WHERE id = ?').run(app.id);
      for (const t of tokens) {
        db.prepare('DELETE FROM api_tokens WHERE id = ?').run(t.id);
        if (tableExists(db, 'audit')) {
          const appsOf = removed.filter((a) => a.tokenId === t.id).map((a) => a.id);
          db.prepare('INSERT INTO audit (ts, user_id, username, action, detail, ip) VALUES (?, NULL, ?, ?, ?, NULL)').run(
            ts,
            'relay-pro import',
            'api_token.revoke',
            `${t.name}: regular CTD Overlay's pairing, replaced by the built-in Studio link${appsOf.length ? ` (app ${appsOf.join(', ')} removed)` : ''}`,
          );
        }
      }
      db.exec('COMMIT');
    } catch (err) {
      if (db.isTransaction) db.exec('ROLLBACK');
      throw err;
    }
  } finally {
    db.close();
  }
  return removed;
}

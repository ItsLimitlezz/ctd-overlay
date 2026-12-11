// Relay Pro §6 (docs/PLAN.md, docs/relay-pro/MOVING-OVER.md): moving over from regular CTD Relay
// and CTD Overlay. `relay-pro import --relay <Relay's /data> --overlay <Overlay's /data>
// --overlay-config <Overlay's /config>` fills Relay Pro's DATA_DIR:
//
//   DATA_DIR/                  ← Relay's /data: app.db (VACUUM INTO), master.key, tls/, blobs/ …
//   DATA_DIR/overlay/          ← Overlay's /data: skp.db (VACUUM INTO), templates/, media/ …
//   DATA_DIR/overlay-config/   ← Overlay's /config: master.key, config.json …
//
// The old directories are only read (files.ts). Everything is first written to a staging directory
// inside DATA_DIR and checked there; only then is it moved into place (with --force, what DATA_DIR
// held first goes to DATA_DIR/pre-import-<time>/). A failure leaves DATA_DIR as it was.
//
// Two links to Relay become one: regular Overlay's paired CTD Relay connection becomes Overlay's
// built-in one (section 3; it keeps its id, name and the overlays bound to it), any other one is
// turned off, and in Relay the pairing token(s) it held are revoked and the hub apps they
// registered ("ctd-overlay") removed, so the built-in token registers "ctd-overlay" afresh.
// Schema migrations are not run here: Relay Pro runs them at its next start, as always.

import fs from 'node:fs';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { createSecretBox, MASTER_KEY_FILE } from '../security/secretbox.js';
import { chmodQuiet, copyTree, formatBytes, ImportError, isInside, SourceDbs, type Tree } from './files.js';
import { applyOverlayLinks, findOverlayDir, inspectOverlay, loadOverlayModules, planOverlayLinks, type OverlayLinkPlan, type OverlaySource } from './overlay-side.js';
import { BACKUP_PREFIX, inspectRelay, RELAY_DB, relaySchema, retireOldOverlayTokens, STUDIO_DIRS, type RelaySource, type RelayToken } from './relay-side.js';

export { ImportError } from './files.js';

export const STAGING_PREFIX = '.relay-pro-import-';
/** Entries of an otherwise empty DATA_DIR that don't count as data. */
const IGNORED = new Set(['lost+found']);

export interface ImportOptions {
  /** Relay Pro's DATA_DIR. */
  dataDir: string;
  relay?: string | undefined;
  overlay?: string | undefined;
  overlayConfig?: string | undefined;
  dryRun?: boolean;
  force?: boolean;
  /** The old apps may still be running: read their databases through SQLite's locking (files.ts). */
  live?: boolean;
  /** Every file, not only a summary per folder. */
  verbose?: boolean;
  env?: NodeJS.ProcessEnv;
  /** Overlay's code (its migrations and secrets modules); default: findOverlayDir(env). */
  overlayDir?: string | null;
  now?: () => Date;
  /** Each line of the report, as it is made. */
  out?: (line: string) => void;
}

export interface ImportResult {
  dryRun: boolean;
  lines: string[];
  /** --force: where what DATA_DIR held went. */
  backup: string | null;
  relay: RelaySource | null;
  overlay: OverlaySource | null;
  /** Relay tokens revoked and apps removed (the old Overlay link). */
  revoked: RelayToken[];
  removedApps: string[];
  overlayLinks: OverlayLinkPlan | null;
}

const files = (n: number): string => `${n} file${n === 1 ? '' : 's'}`;

function stamp(d: Date): string {
  return d.toISOString().replace(/\.\d+Z$/, 'Z').replace(/:/g, '-');
}

function dirOf(p: string | undefined, flag: string): string | undefined {
  if (p === undefined) return undefined;
  const abs = path.resolve(p);
  let st: fs.Stats;
  try {
    st = fs.statSync(abs);
  } catch {
    throw new ImportError(`${flag} ${abs} doesn't exist.`);
  }
  if (!st.isDirectory()) throw new ImportError(`${flag} ${abs} isn't a directory.`);
  return abs;
}

/** What DATA_DIR holds now (not counting lost+found and a failed run's staging directory). */
function targetEntries(dataDir: string, ownStaging: string): { data: string[]; stale: string[] } {
  if (!fs.existsSync(dataDir)) return { data: [], stale: [] };
  const names = fs.readdirSync(dataDir).sort();
  return {
    data: names.filter((n) => !IGNORED.has(n) && !n.startsWith(STAGING_PREFIX)),
    stale: names.filter((n) => n.startsWith(STAGING_PREFIX) && n !== ownStaging),
  };
}

/** What was found beside a database: a -wal (or hot journal) left by an app, and how it is read. */
function walLines(tree: Tree, live: boolean, indent: string): string[] {
  return tree.entries
    .filter((e) => e.kind === 'sqlite' && e.inUse)
    .map((e) =>
      live
        ? `${indent}${e.rel}: a -wal is beside it (--live: read through SQLite's own locking, as the running app's database).`
        : `${indent}${e.rel}: a -wal is beside it, left by an app that is stopped (CTD Relay 0.2.120 and older always leave one). It is copied with its -wal byte for byte into the import's own scratch directory and replayed and checked there; the old directory isn't touched.`,
    );
}

/** Lines per top-level entry of a tree: "app.db  148 KB (SQLite, VACUUM INTO)", "blobs/  3 files, 2.1 MB". */
function treeLines(tree: Tree, verbose: boolean, indent: string): string[] {
  const lines: string[] = [];
  const tops = new Map<string, { files: number; bytes: number; dir: boolean; sqlite: boolean }>();
  for (const e of tree.entries) {
    const top = e.rel.split('/')[0]!;
    const t = tops.get(top) ?? { files: 0, bytes: 0, dir: false, sqlite: false };
    if (e.rel === top) {
      t.dir = e.kind === 'dir';
      t.sqlite = e.kind === 'sqlite';
    }
    if (e.kind !== 'dir') {
      t.files++;
      t.bytes += e.size;
    }
    tops.set(top, t);
  }
  for (const [name, t] of tops) {
    if (t.dir) lines.push(`${indent}${name}/  ${files(t.files)}, ${formatBytes(t.bytes)}`);
    else lines.push(`${indent}${name}  ${formatBytes(t.bytes)}${t.sqlite ? ' (SQLite database: copied with VACUUM INTO)' : ''}`);
  }
  if (verbose) {
    for (const e of tree.entries) if (e.kind !== 'dir') lines.push(`${indent}  ${e.rel}  ${formatBytes(e.size)}${e.kind === 'sqlite' ? ' (SQLite)' : ''}`);
  }
  for (const s of tree.skipped) lines.push(`${indent}left out: ${s.rel} (${s.why})`);
  return lines;
}

function freeBytes(dir: string): number | null {
  let d = path.resolve(dir);
  while (!fs.existsSync(d)) {
    const up = path.dirname(d);
    if (up === d) return null;
    d = up;
  }
  try {
    const s = fs.statfsSync(d);
    return Number(s.bavail) * Number(s.bsize);
  } catch {
    return null;
  }
}

/** chown -R to DATA_DIR's owner when run as root (Relay Pro runs as 568:568, not root). */
function chownTree(root: string, uid: number, gid: number): void {
  const visit = (p: string): void => {
    fs.lchownSync(p, uid, gid);
    if (fs.lstatSync(p).isDirectory()) for (const n of fs.readdirSync(p)) visit(path.join(p, n));
  };
  visit(root);
}

export async function runImport(opts: ImportOptions): Promise<ImportResult> {
  const now = opts.now ?? (() => new Date());
  const lines: string[] = [];
  const say = (line = ''): void => {
    lines.push(line);
    opts.out?.(line);
  };
  const dryRun = opts.dryRun === true;
  const live = opts.live === true;
  const dataDir = path.resolve(opts.dataDir);
  const stagingName = `${STAGING_PREFIX}${stamp(now())}.partial`;
  const staging = path.join(dataDir, stagingName);
  const dataDirExisted = fs.existsSync(dataDir);
  // A database with a -wal beside it is replayed in a copy (files.ts): in the staging directory, or
  // for a dry run (which writes nothing into DATA_DIR) in a temporary directory. Removed afterwards.
  const sources = new SourceDbs({ live, ...(dryRun ? {} : { scratch: () => path.join(staging, '.wal-replay') }) });
  try {
    return await importWith({ ...opts, dataDir }, { say, lines, now, dryRun, live, dataDir, staging, stagingName, sources });
  } catch (err) {
    if (!dryRun) {
      fs.rmSync(staging, { recursive: true, force: true });
      if (!dataDirExisted) {
        try {
          fs.rmdirSync(dataDir); // made for the scratch directory only (never anything else: not recursive)
        } catch {
          /* not empty, or gone */
        }
      }
    }
    throw err;
  } finally {
    sources.dispose();
  }
}

interface ImportRun {
  say: (line?: string) => void;
  lines: string[];
  now: () => Date;
  dryRun: boolean;
  live: boolean;
  dataDir: string;
  staging: string;
  stagingName: string;
  sources: SourceDbs;
}

async function importWith(opts: ImportOptions, run: ImportRun): Promise<ImportResult> {
  const { say, lines, now, dryRun, live, dataDir, staging, stagingName, sources } = run;
  const env = opts.env ?? process.env;

  // ---- the arguments ----
  const relayDir = dirOf(opts.relay, '--relay');
  const overlayData = dirOf(opts.overlay, '--overlay');
  const overlayConfig = dirOf(opts.overlayConfig, '--overlay-config');
  if (!relayDir && !overlayData) throw new ImportError('Nothing to import: give --relay (CTD Relay\'s /data) and/or --overlay with --overlay-config (CTD Overlay\'s /data and /config).');
  if (Boolean(overlayData) !== Boolean(overlayConfig)) throw new ImportError('--overlay and --overlay-config go together: Overlay\'s data and its master key (in its config directory) move as a pair.');
  const given: [string, string][] = [
    ...(relayDir ? [['--relay', relayDir] as [string, string]] : []),
    ...(overlayData ? [['--overlay', overlayData] as [string, string]] : []),
    ...(overlayConfig ? [['--overlay-config', overlayConfig] as [string, string]] : []),
  ];
  for (const [flag, dir] of given) {
    if (isInside(dir, dataDir) || isInside(dataDir, dir)) throw new ImportError(`${flag} ${dir} and Relay Pro's data directory ${dataDir} overlap: the old data must stay apart from the new.`);
  }
  if (overlayData && overlayConfig && (isInside(overlayData, overlayConfig) || isInside(overlayConfig, overlayData))) {
    throw new ImportError('--overlay and --overlay-config overlap: they are Overlay\'s two separate directories (/data and /config).');
  }

  // ---- read and check the old directories (nothing is written) ----
  const relay = relayDir ? inspectRelay(relayDir, { sources, env, overlayGiven: Boolean(overlayData) }) : null;
  let overlay: OverlaySource | null = null;
  let mods: Awaited<ReturnType<typeof loadOverlayModules>> | null = null;
  if (overlayData && overlayConfig) {
    const codeDir = opts.overlayDir ?? findOverlayDir(env);
    if (!codeDir) throw new ImportError('CTD Overlay\'s code wasn\'t found to check its data with: set OVERLAY_DIR (the image sets /app/overlay; from the repository, run this from relay/).');
    mods = await loadOverlayModules(codeDir);
    overlay = inspectOverlay(overlayData, overlayConfig, mods, { sources, env, now: now() });
  }

  // Two links to Relay → one.
  const overlayLinks = overlay ? planOverlayLinks(overlay.connections, new Set((relay?.tokens ?? []).map((t) => t.secretHash))) : null;
  const ownHashes = new Set((overlay?.connections ?? []).filter((c) => !c.builtIn && c.tokenHash).map((c) => c.tokenHash!));
  const revoked = (relay?.tokens ?? []).filter((t) => ownHashes.has(t.secretHash));
  const revokedIds = new Set(revoked.map((t) => t.id));
  const removedApps = (relay?.apps ?? []).filter((a) => revokedIds.has(a.tokenId)).map((a) => a.id);

  // ---- the target ----
  const target = targetEntries(dataDir, stagingName);
  if (target.data.length > 0 && !opts.force) {
    const shown = target.data.slice(0, 6).join(', ') + (target.data.length > 6 ? ', …' : '');
    throw new ImportError(
      `Relay Pro's data directory ${dataDir} already holds data (${shown}). Import into an empty one, or add --force to move what is there into ${BACKUP_PREFIX}<time>/ inside it first.`,
    );
  }
  const totalBytes = (relay?.tree.bytes ?? 0) + (overlay ? overlay.dataTree.bytes + overlay.configTree.bytes : 0);
  const totalFiles = (relay?.tree.files ?? 0) + (overlay ? overlay.dataTree.files + overlay.configTree.files : 0);
  const free = freeBytes(dataDir);
  if (free !== null && free < totalBytes * 1.05 + 16 * 1024 * 1024) {
    throw new ImportError(`Not enough space for the import in ${dataDir}: it needs about ${formatBytes(totalBytes)}, ${formatBytes(free)} is free.`);
  }

  // ---- the report ----
  say(dryRun ? 'Relay Pro import: DRY RUN, nothing is changed.' : 'Relay Pro import');
  say(`Into Relay Pro's data directory: ${dataDir}`);
  if (relay) {
    say('');
    say(`From CTD Relay: ${relay.dir}  →  ${dataDir}`);
    say(`  ${RELAY_DB}: ${relay.schema.map((s) => `${s.name} ${s.found}/${s.known}`).join(', ')} (found/this build; older is migrated when Relay Pro starts)`);
    say(`    ${relay.counts.map(([label, n]) => `${label} ${n}`).join(', ')}`);
    if (relay.keyFrom === 'master.key') say(`  ${MASTER_KEY_FILE}: copied (0600); it decrypts ${relay.secrets.decrypted} of ${relay.secrets.total} secrets`);
    else if (relay.keyFrom === 'MASTER_KEY') say(`  master key: from MASTER_KEY (not copied); it decrypts ${relay.secrets.decrypted} of ${relay.secrets.total} secrets`);
    else say('  master key: none (no secrets yet); Relay Pro makes one');
    say(`  ${files(relay.tree.files)}, ${formatBytes(relay.tree.bytes)}:`);
    for (const l of treeLines(relay.tree, opts.verbose === true, '    ')) say(l);
    for (const l of walLines(relay.tree, live, '  ')) say(l);
  }
  if (overlay) {
    say('');
    say(`From CTD Overlay: ${overlay.dataDir}  →  ${path.join(dataDir, STUDIO_DIRS[0])}`);
    say(`  ${path.basename(overlay.storeFile)} (${overlay.backend} store): schema ${overlay.schema.found}/${overlay.schema.known} (found/this build)`);
    say(`    ${overlay.collections.map(([c, n]) => `${c} ${n}`).join(', ') || 'empty'}`);
    say(`  ${files(overlay.dataTree.files)}, ${formatBytes(overlay.dataTree.bytes)}:`);
    for (const l of treeLines(overlay.dataTree, opts.verbose === true, '    ')) say(l);
    for (const l of walLines(overlay.dataTree, live, '  ')) say(l);
    say(`From CTD Overlay's config: ${overlay.configDir}  →  ${path.join(dataDir, STUDIO_DIRS[1])}`);
    if (overlay.keyFrom === 'SKP_MASTER_KEY') say(`  master key: from SKP_MASTER_KEY (not copied); it decrypts ${overlay.overlayKeys.decrypted} of ${overlay.overlayKeys.total} overlay keys`);
    else if (overlay.keyFrom) say(`  master key: copied (0600); it decrypts ${overlay.overlayKeys.decrypted} of ${overlay.overlayKeys.total} overlay keys (the ones in OBS's URLs)`);
    else say('  master key: none (nothing encrypted yet); Overlay makes one');
    say(`  ${files(overlay.configTree.files)}, ${formatBytes(overlay.configTree.bytes)}:`);
    for (const l of treeLines(overlay.configTree, opts.verbose === true, '    ')) say(l);
    for (const l of walLines(overlay.configTree, live, '  ')) say(l);
    for (const c of overlay.configChanges) say(`  config.json: ${c.to === undefined ? `"${c.key}" removed` : `"${c.key}": ${JSON.stringify(c.to)}`} (${c.why})`);
  }
  say('');
  say('One link between Overlay and Relay (the built-in one, section 3):');
  if (overlayLinks?.builtIn) say(`  Overlay: "${overlayLinks.builtIn.name}" is already the built-in connection.`);
  if (overlayLinks?.adopt) say(`  Overlay: "${overlayLinks.adopt.name}" (${overlayLinks.adopt.id}) becomes the built-in CTD Relay connection; its overlays stay bound to it. Its address and token are Relay Pro's from its first start; it follows every profile.`);
  for (const c of overlayLinks?.disable ?? []) say(`  Overlay: "${c.name}" (${c.id}) is turned off (a second link to Relay).`);
  if (overlayLinks && !overlayLinks.adopt && !overlayLinks.builtIn) say('  Overlay: no CTD Relay connection; Relay Pro makes the built-in one at its first start.');
  for (const t of revoked) say(`  Relay: API token "${t.name}" (${t.id}), regular Overlay's pairing, is revoked.`);
  for (const id of removedApps) say(`  Relay: the hub app "${id}" it registered is removed; the built-in link registers "ctd-overlay" at its first start.`);
  const otherOverlayApps = (relay?.apps ?? []).filter((a) => a.kind === 'ctd-overlay' && !removedApps.includes(a.id));
  for (const a of otherOverlayApps) say(`  Relay: the hub app "${a.id}" (${a.name}) is left: it isn't this Overlay's (another Overlay, or one this import couldn't match). Remove it in Settings → API if it is gone.`);
  if (relay && !overlay) say('  Relay: no Overlay imported; its old CTD Overlay apps and tokens are left as they are.');
  const notes = [...(relay?.notes ?? []), ...(overlay?.notes ?? [])];
  if (notes.length) {
    say('');
    for (const n of notes) say(`Note: ${n}`);
  }
  say('');
  if (target.stale.length) say(`Left by an earlier run that stopped: ${target.stale.join(', ')} (${dryRun ? 'would be removed' : 'removed'}).`);
  const backupName = `${BACKUP_PREFIX}${stamp(now())}`;
  if (target.data.length > 0) say(`--force: what ${dataDir} holds (${target.data.join(', ')}) ${dryRun ? 'would move' : 'moves'} to ${path.join(dataDir, backupName)}/.`);
  say(`Total: ${files(totalFiles)}, ${formatBytes(totalBytes)}.`);

  const result: ImportResult = { dryRun, lines, backup: null, relay, overlay, revoked, removedApps, overlayLinks };
  if (dryRun) {
    say('Dry run: nothing was changed. Run it again without --dry-run to import.');
    return result;
  }

  // ---- write: staging first, checked, then moved into place ----
  fs.mkdirSync(dataDir, { recursive: true });
  for (const s of target.stale) fs.rmSync(path.join(dataDir, s), { recursive: true, force: true });
  fs.mkdirSync(staging, { recursive: true, mode: 0o700 }); // made already when a -wal was replayed in it
  try {
    if (relay) {
      copyTree(relay.tree, staging, sources);
      const key = path.join(staging, MASTER_KEY_FILE);
      if (fs.existsSync(key)) chmodQuiet(key, 0o600);
      const tls = path.join(staging, 'tls');
      if (fs.existsSync(tls)) for (const n of fs.readdirSync(tls)) if (n.endsWith('.key')) chmodQuiet(path.join(tls, n), 0o600);
      retireOldOverlayTokens(path.join(staging, RELAY_DB), revoked, relay.apps, now());
      checkRelayCopy(staging, relay);
    }
    if (overlay && mods && overlayLinks) {
      const data = path.join(staging, STUDIO_DIRS[0]);
      const config = path.join(staging, STUDIO_DIRS[1]);
      copyTree(overlay.dataTree, data, sources);
      copyTree(overlay.configTree, config, sources);
      if (overlay.relocateKey) {
        const keyFile = path.join(config, 'master.key');
        fs.rmSync(keyFile, { force: true });
        fs.writeFileSync(keyFile, `${overlay.relocateKey.toString('base64')}\n`, { mode: 0o600, flag: 'wx' });
      }
      if (overlay.configChanges.length) {
        const next: Record<string, unknown> = { ...(overlay.configJson ?? {}) };
        for (const c of overlay.configChanges) {
          if (c.to === undefined) delete next[c.key];
          else next[c.key] = c.to;
        }
        const file = path.join(config, 'config.json');
        fs.rmSync(file, { force: true });
        fs.writeFileSync(file, `${JSON.stringify(next, null, 2)}\n`, { mode: 0o600 });
      }
      // Overlay's directories and everything in its config directory: owner only (as Relay makes them).
      for (const d of [data, config]) chmodQuiet(d, 0o700);
      for (const n of fs.readdirSync(config)) if (fs.statSync(path.join(config, n)).isFile()) chmodQuiet(path.join(config, n), 0o600);
      applyOverlayLinks(data, overlay.backend, overlayLinks, mods, now());
    }
    sources.dispose(); // the replayed copies, before the staging directory is moved into place
    if (typeof process.getuid === 'function' && process.getuid() === 0) {
      const st = fs.statSync(dataDir);
      if (st.uid !== 0) chownTree(staging, st.uid, st.gid);
    }
    // Into place: what was there goes to the backup first (--force).
    if (target.data.length > 0) {
      const backup = path.join(dataDir, backupName);
      fs.mkdirSync(backup, { mode: 0o700 });
      for (const n of target.data) fs.renameSync(path.join(dataDir, n), path.join(backup, n));
      result.backup = backup;
    }
    for (const n of fs.readdirSync(staging)) fs.renameSync(path.join(staging, n), path.join(dataDir, n));
    fs.rmdirSync(staging);
  } catch (err) {
    fs.rmSync(staging, { recursive: true, force: true });
    throw err;
  }
  say('Imported. Start Relay Pro on this data directory; it migrates both halves\' data at its first start if they are older.');
  if (result.backup) say(`What was there before is in ${result.backup}.`);
  return result;
}

/** The copied app.db opens, has the schema it had, and Relay's key decrypts its secrets. */
function checkRelayCopy(staging: string, relay: RelaySource): void {
  const db = new DatabaseSync(path.join(staging, RELAY_DB)); // the copy: closing it tidies its -wal/-shm
  try {
    const found = relaySchema(db);
    if (found[0]!.found !== relay.schema[0]!.found) throw new ImportError(`The copy of ${RELAY_DB} has schema ${found[0]!.found}, not ${relay.schema[0]!.found}: the import stopped; nothing was changed.`);
    if (relay.key) {
      const box = createSecretBox(relay.key);
      const row = db.prepare('SELECT value FROM secrets LIMIT 1').get() as { value?: string } | undefined;
      if (row?.value && relay.secrets.decrypted === relay.secrets.total) box.decrypt(row.value);
    }
  } finally {
    db.close();
  }
}

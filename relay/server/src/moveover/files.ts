// Relay Pro §6, moving over: reading the old data directories without changing them, and copying
// them into the new one.
//
// - A SQLite database (any file that starts with SQLite's header, wherever it is) is copied with
//   VACUUM INTO, never byte for byte: the copy is one consistent snapshot. How the original is read
//   (SourceDbs):
//   - closed cleanly (no -wal or hot -journal beside it): opened `immutable`, so SQLite takes no
//     lock and makes no -wal/-shm file beside it: the old directory isn't touched at all;
//   - with a -wal (or hot -journal) left beside it by an app that is stopped (CTD Relay 0.2.120 and
//     older never closed app.db, so a cleanly stopped Relay leaves one): the database and its
//     -wal/-shm/-journal are copied byte for byte into a scratch directory of the import's own
//     (checked unchanged while they were copied), and that copy is opened normally: SQLite replays
//     the WAL there, PRAGMA quick_check checks it, and VACUUM INTO reads from it. The old directory
//     is still not touched;
//   - `live` (the old app may still be running): read-only through SQLite's own locking (SQLite may
//     then make or update the -shm shared-memory index beside it, as any reader does; the database
//     itself is never written).
// - Every other regular file is copied with its mode; directories are made as they come. Symbolic
//   links and special files are left out (and said).

import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { pathToFileURL } from 'node:url';

const SQLITE_HEADER = Buffer.from('SQLite format 3\0', 'latin1');
const SIDE_FILES = ['-wal', '-shm', '-journal'] as const;

export class ImportError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'ImportError';
  }
}

export function isSqliteFile(file: string): boolean {
  let fd: number | null = null;
  try {
    fd = fs.openSync(file, 'r');
    const buf = Buffer.alloc(SQLITE_HEADER.length);
    const n = fs.readSync(fd, buf, 0, buf.length, 0);
    return n === buf.length && buf.equals(SQLITE_HEADER);
  } catch {
    return false;
  } finally {
    if (fd !== null) fs.closeSync(fd);
  }
}

/** Whether SQLite has unfinished work beside `file`: a -wal with frames, or a hot rollback journal. */
export function hasOpenJournal(file: string): boolean {
  for (const suffix of ['-wal', '-journal']) {
    try {
      if (fs.statSync(file + suffix).size > 0) return true;
    } catch {
      /* not there */
    }
  }
  return false;
}

export interface SourceDbsOptions {
  /** The old app may still be running: read through SQLite's locking (see the top of this file). */
  live: boolean;
  /**
   * Where the scratch directory for replaying a leftover -wal goes (made only when one is found, and
   * removed by dispose()); default: a new directory under the system's temporary directory.
   */
  scratch?: () => string;
}

/** The old databases, read without changing anything beside them (see the top of this file). */
export class SourceDbs {
  readonly live: boolean;
  /** Databases found with a -wal (or hot journal) beside them, replayed in a copy (not live). */
  readonly replayed: string[] = [];
  private readonly scratchOf: () => string;
  private scratchDir: string | null = null;
  private readonly copies = new Map<string, string>();

  constructor(opts: SourceDbsOptions) {
    this.live = opts.live;
    this.scratchOf = opts.scratch ?? (() => fs.mkdtempSync(path.join(os.tmpdir(), 'relay-pro-import-')));
  }

  /** Opens `file` to read. */
  open(file: string): DatabaseSync {
    if (!hasOpenJournal(file)) {
      const url = pathToFileURL(file);
      url.searchParams.set('immutable', '1');
      return new DatabaseSync(url, { readOnly: true });
    }
    if (this.live) return new DatabaseSync(file, { readOnly: true, timeout: 10_000 });
    return new DatabaseSync(this.replayedCopy(file)); // the import's own copy, WAL replayed
  }

  /** Copies the database `src` to `dest` (which must not exist) as one consistent snapshot. */
  copy(src: string, dest: string): void {
    const db = this.open(src);
    try {
      db.prepare('VACUUM INTO ?').run(dest);
    } finally {
      db.close();
    }
  }

  /** Removes the scratch directory (the replayed copies). */
  dispose(): void {
    if (this.scratchDir) fs.rmSync(this.scratchDir, { recursive: true, force: true });
    this.scratchDir = null;
    this.copies.clear();
  }

  /**
   * `file` with its -wal/-shm/-journal copied byte for byte into the scratch directory, then opened
   * there once normally: SQLite replays the WAL (or rolls back the hot journal) in the copy and
   * PRAGMA quick_check checks it. Made once per file.
   */
  private replayedCopy(file: string): string {
    const done = this.copies.get(file);
    if (done) return done;
    if (!this.scratchDir) {
      this.scratchDir = this.scratchOf();
      fs.mkdirSync(this.scratchDir, { recursive: true, mode: 0o700 });
    }
    const dir = path.join(this.scratchDir, String(this.copies.size + 1));
    fs.mkdirSync(dir, { mode: 0o700 });
    const dest = path.join(dir, path.basename(file));
    const parts = ['', ...SIDE_FILES].filter((s) => fs.existsSync(file + s));
    const before = parts.map((s) => fileStamp(file + s));
    for (const s of parts) {
      fs.copyFileSync(file + s, dest + s);
      fs.chmodSync(dest + s, 0o600); // a read-only source's mode would stop SQLite replaying the copy
    }
    const after = parts.map((s) => fileStamp(file + s));
    if (before.join() !== after.join()) {
      throw new ImportError(
        `${file} changed while it was being copied: the app that owns it is still running. Stop the old app (TrueNAS: Apps → Stop) and run this again; if it can't be stopped, add --live (the database is then read through SQLite's own locking).`,
      );
    }
    const db = new DatabaseSync(dest, { timeout: 10_000 });
    try {
      const check = db.prepare('PRAGMA quick_check').all().map((r) => String(Object.values(r)[0]));
      if (check.length !== 1 || check[0] !== 'ok') {
        throw new ImportError(`${file} with the -wal beside it doesn't read as a sound database (SQLite's quick_check: ${check.slice(0, 3).join('; ')}). Nothing was changed; start the old app once and stop it again, then run this again.`);
      }
      db.exec('PRAGMA wal_checkpoint(TRUNCATE)');
    } finally {
      db.close();
    }
    this.copies.set(file, dest);
    this.replayed.push(file);
    return dest;
  }
}

/** Size and modification time, to tell whether a file changed while it was copied. */
function fileStamp(file: string): string {
  try {
    const st = fs.statSync(file);
    return `${st.size}:${st.mtimeMs}`;
  } catch {
    return 'gone';
  }
}

export interface TreeEntry {
  /** Path relative to the tree's root, with '/' separators. */
  rel: string;
  kind: 'dir' | 'file' | 'sqlite';
  size: number;
  mode: number;
  /** sqlite only: has a -wal / hot journal beside it (an app that is running, or was stopped without closing it). */
  inUse?: boolean;
}

export interface Tree {
  root: string;
  entries: TreeEntry[];
  /** What was left out, and why. */
  skipped: { rel: string; why: string }[];
  files: number;
  bytes: number;
}

/**
 * Everything under `root` that would be copied. `skip(rel, isDir)` returns a reason to leave
 * something out (e.g. a lock file), or null.
 */
export function walkTree(root: string, skip: (rel: string, isDir: boolean) => string | null = () => null): Tree {
  const tree: Tree = { root, entries: [], skipped: [], files: 0, bytes: 0 };
  const visit = (dirRel: string): void => {
    const abs = dirRel ? path.join(root, dirRel) : root;
    const names = fs.readdirSync(abs).sort();
    const nameSet = new Set(names);
    for (const name of names) {
      const rel = dirRel ? `${dirRel}/${name}` : name;
      const full = path.join(abs, name);
      const st = fs.lstatSync(full);
      if (st.isSymbolicLink()) {
        tree.skipped.push({ rel, why: 'a symbolic link (not followed)' });
        continue;
      }
      if (!st.isDirectory() && !st.isFile()) {
        tree.skipped.push({ rel, why: 'not a regular file' });
        continue;
      }
      const why = skip(rel, st.isDirectory());
      if (why) {
        tree.skipped.push({ rel, why });
        continue;
      }
      if (st.isDirectory()) {
        tree.entries.push({ rel, kind: 'dir', size: 0, mode: st.mode & 0o7777 });
        visit(rel);
        continue;
      }
      // SQLite's own files beside a database go with it (the copy is a snapshot of all of them).
      const side = SIDE_FILES.find((s) => name.endsWith(s));
      if (side && nameSet.has(name.slice(0, -side.length)) && isSqliteFile(path.join(abs, name.slice(0, -side.length)))) continue;
      if (isSqliteFile(full)) {
        tree.entries.push({ rel, kind: 'sqlite', size: st.size, mode: st.mode & 0o777, inUse: hasOpenJournal(full) });
      } else {
        tree.entries.push({ rel, kind: 'file', size: st.size, mode: st.mode & 0o777 });
      }
      tree.files++;
      tree.bytes += st.size;
    }
  };
  visit('');
  return tree;
}

/** Copies `tree` into `destRoot` (made if missing). Files are never overwritten. */
export function copyTree(tree: Tree, destRoot: string, sources: SourceDbs): void {
  fs.mkdirSync(destRoot, { recursive: true, mode: 0o700 });
  const dirs: [string, number][] = [];
  for (const e of tree.entries) {
    const src = path.join(tree.root, ...e.rel.split('/'));
    const dest = path.join(destRoot, ...e.rel.split('/'));
    if (e.kind === 'dir') {
      fs.mkdirSync(dest, { recursive: true, mode: 0o700 });
      dirs.push([dest, (e.mode & 0o777) | 0o700]);
    } else if (e.kind === 'sqlite') {
      sources.copy(src, dest);
      fs.chmodSync(dest, 0o600); // password and token hashes: owner only, as Relay Pro makes its databases
    } else {
      fs.copyFileSync(src, dest, fs.constants.COPYFILE_EXCL);
      fs.chmodSync(dest, e.mode || 0o600);
    }
  }
  // Directory modes last (deepest first), so a read-only source directory never stops the copy.
  for (const [dir, mode] of dirs.reverse()) chmodQuiet(dir, mode);
}

/** Every regular file under `root` with its SHA-256 (tests: "nothing changed"). */
export function hashTree(root: string): Record<string, string> {
  const out: Record<string, string> = {};
  const visit = (dir: string, rel: string): void => {
    for (const name of fs.readdirSync(dir).sort()) {
      const full = path.join(dir, name);
      const r = rel ? `${rel}/${name}` : name;
      const st = fs.lstatSync(full);
      if (st.isDirectory()) visit(full, r);
      else if (st.isFile()) out[r] = crypto.createHash('sha256').update(fs.readFileSync(full)).digest('hex');
      else out[r] = 'special';
    }
  };
  visit(root, '');
  return out;
}

/** "1.2 MB". */
export function formatBytes(n: number): string {
  if (n < 1024) return `${n} B`;
  const units = ['KB', 'MB', 'GB', 'TB'];
  let v = n / 1024;
  let i = 0;
  while (v >= 1024 && i < units.length - 1) {
    v /= 1024;
    i++;
  }
  return `${v.toFixed(v < 10 ? 1 : 0)} ${units[i]}`;
}

/** Whether `inner` is `outer` or inside it. */
export function isInside(inner: string, outer: string): boolean {
  const rel = path.relative(path.resolve(outer), path.resolve(inner));
  return rel === '' || (!rel.startsWith('..') && !path.isAbsolute(rel));
}

/** Chmod that doesn't fail on filesystems without modes. */
export function chmodQuiet(file: string, mode: number): void {
  try {
    fs.chmodSync(file, mode);
  } catch {
    /* a mounted dataset this user doesn't own keeps its mode */
  }
}

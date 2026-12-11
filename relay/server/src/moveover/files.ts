// Relay Pro §6, moving over: reading the old data directories without changing them, and copying
// them into the new one.
//
// - A SQLite database (any file that starts with SQLite's header, wherever it is) is copied with
//   VACUUM INTO, never byte for byte: the copy is one consistent snapshot. A database that was
//   closed cleanly (no -wal or hot -journal beside it) is opened `immutable`: SQLite then takes no
//   lock and makes no -wal/-shm file beside it, so the old directory isn't touched at all. One with
//   a -wal beside it belongs to an app that is running (or was killed): refused unless `live`, which
//   reads it read-only through SQLite's own locking (SQLite may then make or update the -shm
//   shared-memory index beside it, as any reader does; the database itself is never written).
// - Every other regular file is copied with its mode; directories are made as they come. Symbolic
//   links and special files are left out (and said).

import crypto from 'node:crypto';
import fs from 'node:fs';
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

/**
 * Opens a database to read, changing nothing beside it when it was closed cleanly (see the top of
 * this file). Throws an ImportError for a database in use, unless `live`.
 */
export function openSourceDb(file: string, live: boolean): DatabaseSync {
  if (!hasOpenJournal(file)) {
    const url = pathToFileURL(file);
    url.searchParams.set('immutable', '1');
    return new DatabaseSync(url, { readOnly: true });
  }
  if (!live) {
    throw new ImportError(
      `${file} is in use: the app that owns it is running, or was stopped without shutting down (a ${path.basename(file)}-wal is beside it). ` +
        'Stop the old app (TrueNAS: Apps → Stop) and run this again. If it is stopped and the file is still there, add --live: the database is then read through SQLite\'s own locking (a consistent copy, but SQLite may touch its -shm file beside it).',
    );
  }
  return new DatabaseSync(file, { readOnly: true, timeout: 10_000 });
}

/** Copies the database `src` to `dest` (which must not exist) as one consistent snapshot. */
export function copySqlite(src: string, dest: string, live: boolean): void {
  const db = openSourceDb(src, live);
  try {
    db.prepare('VACUUM INTO ?').run(dest);
  } finally {
    db.close();
  }
}

export interface TreeEntry {
  /** Path relative to the tree's root, with '/' separators. */
  rel: string;
  kind: 'dir' | 'file' | 'sqlite';
  size: number;
  mode: number;
  /** sqlite only: has a -wal / hot journal beside it (in use). */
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
export function copyTree(tree: Tree, destRoot: string, live: boolean): void {
  fs.mkdirSync(destRoot, { recursive: true, mode: 0o700 });
  const dirs: [string, number][] = [];
  for (const e of tree.entries) {
    const src = path.join(tree.root, ...e.rel.split('/'));
    const dest = path.join(destRoot, ...e.rel.split('/'));
    if (e.kind === 'dir') {
      fs.mkdirSync(dest, { recursive: true, mode: 0o700 });
      dirs.push([dest, (e.mode & 0o777) | 0o700]);
    } else if (e.kind === 'sqlite') {
      copySqlite(src, dest, live);
      fs.chmodSync(dest, e.mode || 0o600);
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

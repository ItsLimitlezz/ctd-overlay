import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { loadConfig } from './config.js';
import { closeDatabase, openDatabase } from './db/database.js';
import { createRepos } from './db/repos.js';
import { createSecretBox } from './security/secretbox.js';
import { closeAppDatabase, createServices, installProcessHandlers, makeDataDirPrivate } from './main.js';

let uninstall: (() => void) | null = null;

afterEach(() => {
  uninstall?.();
  uninstall = null;
});

type ExceptionListener = (err: unknown, origin: string) => void;
type RejectionListener = (reason: unknown, promise: Promise<unknown>) => void;

/**
 * Installs the handlers and returns them. They are called directly rather than through
 * process.emit, which would also run the test runner's own crash handlers.
 */
function setup() {
  const log = { fatal: vi.fn(), error: vi.fn() };
  const exit = vi.fn();
  const before = { exception: process.listeners('uncaughtException'), rejection: process.listeners('unhandledRejection') };
  uninstall = installProcessHandlers(log, exit);
  const onException = process.listeners('uncaughtException').find((l) => !before.exception.includes(l)) as ExceptionListener | undefined;
  const onRejection = process.listeners('unhandledRejection').find((l) => !before.rejection.includes(l)) as RejectionListener | undefined;
  if (!onException || !onRejection) throw new Error('handlers not installed');
  return { log, exit, before, onException, onRejection };
}

describe('installProcessHandlers', () => {
  it('uncaught exception: logs it (without secrets) and exits non-zero once', () => {
    const { log, exit, onException } = setup();
    onException(new Error('connect failed rtmp://live.example.com/app/sk_live_123'), 'uncaughtException');
    expect(exit).toHaveBeenCalledTimes(1);
    expect(exit).toHaveBeenCalledWith(1);
    expect(log.fatal).toHaveBeenCalledTimes(1);
    const [fields, message] = log.fatal.mock.calls[0] as [Record<string, unknown>, string];
    expect(message).toMatch(/uncaught exception/);
    expect(fields).toMatchObject({ name: 'Error', origin: 'uncaughtException', error: expect.stringContaining('rtmp://live.example.com') });
    expect(JSON.stringify(fields)).not.toContain('sk_live_123');
    expect(typeof fields.stack).toBe('string');

    onException(new Error('again'), 'uncaughtException');
    expect(exit).toHaveBeenCalledTimes(1);
  });

  it('unhandled rejection: logs it and keeps running', () => {
    const { log, exit, onRejection } = setup();
    onRejection('plain reason https://api.example.com/x?token=secret', Promise.resolve());
    expect(exit).not.toHaveBeenCalled();
    expect(log.error).toHaveBeenCalledTimes(1);
    const [fields, message] = log.error.mock.calls[0] as [Record<string, unknown>, string];
    expect(message).toBe('unhandled promise rejection');
    expect(fields.error).toContain('https://api.example.com/x');
    expect(JSON.stringify(fields)).not.toContain('secret');
  });

  it('a throwing logger still exits; the returned function removes the handlers', () => {
    const { log, exit, before, onException, onRejection } = setup();
    log.fatal.mockImplementation(() => {
      throw new Error('stdout closed');
    });
    const spy = vi.spyOn(console, 'error').mockImplementation(() => {});
    onException(new Error('boom'), 'uncaughtException');
    expect(exit).toHaveBeenCalledWith(1);
    spy.mockRestore();

    uninstall?.();
    uninstall = null;
    expect(process.listeners('uncaughtException')).not.toContain(onException);
    expect(process.listeners('unhandledRejection')).not.toContain(onRejection);
    expect(process.listeners('uncaughtException')).toHaveLength(before.exception.length);
  });
});

describe('shutdown: the database is closed, with no -wal left (relay-pro import reads a cleanly stopped Relay)', () => {
  const tmp = () => fs.mkdtempSync(path.join(os.tmpdir(), 'relay-close-'));

  it('closeDatabase checkpoints the WAL and closes, with the repos\' cached statements in use', async () => {
    const dir = tmp();
    try {
      const file = path.join(dir, 'app.db');
      const db = openDatabase(file);
      const repos = createRepos(db, createSecretBox(Buffer.alloc(32, 7)));
      repos.settings.set('test.k', { v: 1 });
      await repos.secrets.scoped('test').set('k', 'v');
      expect(repos.settings.get('test.k', null)).toEqual({ v: 1 });
      expect(fs.existsSync(`${file}-wal`)).toBe(true);
      closeDatabase(db);
      closeDatabase(db); // twice: nothing
      expect(db.isOpen).toBe(false);
      expect(fs.readdirSync(dir)).toEqual(['app.db']);
      const again = new DatabaseSync(file, { readOnly: true });
      expect(again.prepare("SELECT value FROM settings WHERE key = 'test.k'").get()).toEqual({ value: '{"v":1}' });
      again.close();
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });

  it('closeAppDatabase closes the services\' app.db (reports, music and issue history share it)', async () => {
    const dir = tmp();
    try {
      const services = await createServices(loadConfig({ DATA_DIR: dir, TLS_MODE: 'off', LOG_LEVEL: 'fatal', STUDIO: 'off' }));
      services.repos.settings.set('test.k', 1);
      await new Promise((r) => setTimeout(r, 50)); // background loads (pull links, guest routes) settle
      expect(fs.existsSync(path.join(dir, 'app.db-wal'))).toBe(true);
      closeAppDatabase(services);
      closeAppDatabase(services);
      expect(fs.readdirSync(dir).filter((n) => n.startsWith('app.db'))).toEqual(['app.db']);
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });
});

describe('makeDataDirPrivate', () => {
  it.skipIf(process.platform === 'win32')('DATA_DIR 0700 and an older app.db 0600; a directory it can\'t change is a warning', () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'relay-modes-'));
    try {
      fs.chmodSync(dir, 0o755);
      fs.writeFileSync(path.join(dir, 'app.db'), '', { mode: 0o644 });
      const log = { warn: vi.fn() };
      makeDataDirPrivate(dir, log);
      expect(fs.statSync(dir).mode & 0o777).toBe(0o700);
      expect(fs.statSync(path.join(dir, 'app.db')).mode & 0o777).toBe(0o600);
      expect(log.warn).not.toHaveBeenCalled();
      makeDataDirPrivate(path.join(dir, 'app.db', 'not-a-dir'), log);
      expect(log.warn).toHaveBeenCalledTimes(1);
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });
});

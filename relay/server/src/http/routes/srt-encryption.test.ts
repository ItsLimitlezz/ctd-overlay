import Fastify, { type FastifyInstance } from 'fastify';
import pino from 'pino';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { srtStatusOn, type SrtEncryptionResponse } from '../../../../shared/srt.js';
import type { User } from '../../../../shared/types.js';
import { bindSrtEncryption, SrtEncryption, SrtFeedsLiveError } from '../../media/srt-encryption.js';
import { memorySecrets } from '../../media/test-helpers.js';
import type { AppServices, SettingsRepo } from '../../services.js';
import srtEncryptionRoutes from './srt-encryption.js';

const admin: User = { id: 'u1', username: 'admin', role: 'admin', totpEnabled: false, createdAt: '', lastLoginAt: null };
const operator: User = { ...admin, id: 'u2', username: 'op', role: 'operator' };

let app: FastifyInstance | null = null;
afterEach(async () => {
  await app?.close();
  app = null;
});

function settings(): SettingsRepo {
  const data = new Map<string, unknown>();
  return { get: <T>(k: string, f: T) => (data.has(k) ? (data.get(k) as T) : f), set: (k, v) => void data.set(k, v), delete: (k) => void data.delete(k) };
}

async function build(opts: { user?: User; live?: number; existing?: boolean } = {}) {
  const auditLog = vi.fn();
  const services = {
    media: { srtStatus: () => srtStatusOn(8890, true) },
    repos: { audit: { log: auditLog } },
  } as unknown as AppServices;
  const enc = new SrtEncryption({ secrets: memorySecrets(), settings: settings(), log: pino({ level: 'silent' }), existingInstall: async () => opts.existing ?? true });
  const applied: (string | null)[] = [];
  enc.attach({
    async assertCanApply(force) {
      if (!force && (opts.live ?? 0) > 0) throw new SrtFeedsLiveError(opts.live!);
    },
    async apply(p) {
      applied.push(p);
    },
  });
  bindSrtEncryption(services, enc);
  await enc.load(); // main.ts: the media server loads it at start
  app = Fastify();
  app.decorateRequest('user', null);
  app.decorateRequest('authSession', null);
  app.addHook('onRequest', async (req) => {
    req.user = opts.user ?? admin;
  });
  await app.register(srtEncryptionRoutes, { services });
  return { app, enc, applied, auditLog };
}

describe('SRT encryption routes (Settings → OBS setup)', () => {
  it('GET: on, the passphrase (no-store) and the upgrade notice for an existing install', async () => {
    const { app, enc } = await build();
    const res = await app.inject({ method: 'GET', url: '/api/srt/encryption' });
    expect(res.statusCode).toBe(200);
    expect(res.headers['cache-control']).toBe('no-store');
    const body = res.json<SrtEncryptionResponse>();
    expect(body).toMatchObject({ enabled: true, upgradeNotice: true, changedAt: null });
    expect(body.passphrase).toBe(enc.passphrase());
    expect(body.srt).toMatchObject({ enabled: true, encrypted: true });
  });

  it('admin only', async () => {
    const { app } = await build({ user: operator });
    for (const [method, url] of [
      ['GET', '/api/srt/encryption'],
      ['PUT', '/api/srt/encryption'],
      ['POST', '/api/srt/encryption/regenerate'],
      ['DELETE', '/api/srt/encryption/notice'],
    ] as const) {
      const res = await app.inject({ method, url, payload: method === 'PUT' ? { enabled: false } : method === 'POST' ? {} : undefined });
      expect(res.statusCode).toBe(403);
      expect(res.body).not.toMatch(/passphrase"/);
    }
  });

  it('PUT off / on: applied and audited, never with the passphrase', async () => {
    const { app, enc, applied, auditLog } = await build();
    const p = enc.passphrase()!;
    const off = await app.inject({ method: 'PUT', url: '/api/srt/encryption', payload: { enabled: false } });
    expect(off.statusCode).toBe(200);
    expect(off.json<SrtEncryptionResponse>()).toMatchObject({ enabled: false, upgradeNotice: false, passphrase: p });
    expect((await app.inject({ method: 'PUT', url: '/api/srt/encryption', payload: { enabled: true } })).json<SrtEncryptionResponse>().enabled).toBe(true);
    expect(applied).toEqual([null, p]);
    expect(auditLog.mock.calls.map((c) => c[0].action)).toEqual(['srt.encryption.off', 'srt.encryption.on']);
    expect(JSON.stringify(auditLog.mock.calls)).not.toContain(p);
    expect((await app.inject({ method: 'PUT', url: '/api/srt/encryption', payload: { enabled: 'yes' } })).statusCode).toBe(400);
    expect((await app.inject({ method: 'PUT', url: '/api/srt/encryption', payload: { enabled: true, passphrase: 'x' } })).statusCode).toBe(400);
  });

  it('POST regenerate: a new passphrase, the old one gone, audited without it', async () => {
    const { app, enc, auditLog } = await build();
    const old = enc.passphrase()!;
    const res = await app.inject({ method: 'POST', url: '/api/srt/encryption/regenerate', payload: {} });
    expect(res.statusCode).toBe(200);
    const next = res.json<SrtEncryptionResponse>().passphrase;
    expect(next).not.toBe(old);
    expect(next).toBe(enc.passphrase());
    expect(auditLog.mock.calls.map((c) => c[0].action)).toEqual(['srt.passphrase.regenerate']);
    expect(JSON.stringify(auditLog.mock.calls)).not.toContain(next);
  });

  it('409 feeds_live while feeds are coming in; force applies it', async () => {
    const { app, enc } = await build({ live: 1 });
    const old = enc.passphrase()!;
    const res = await app.inject({ method: 'POST', url: '/api/srt/encryption/regenerate', payload: {} });
    expect(res.statusCode).toBe(409);
    expect(res.json()).toMatchObject({ code: 'feeds_live' });
    expect(res.json().error).toMatch(/A feed is coming in right now.*RTMP too/);
    expect(enc.passphrase()).toBe(old);
    expect((await app.inject({ method: 'PUT', url: '/api/srt/encryption', payload: { enabled: false } })).statusCode).toBe(409);
    const forced = await app.inject({ method: 'POST', url: '/api/srt/encryption/regenerate', payload: { force: true } });
    expect(forced.statusCode).toBe(200);
    expect(enc.passphrase()).not.toBe(old);
  });

  it('DELETE notice: the admin has read it', async () => {
    const { app } = await build();
    const res = await app.inject({ method: 'DELETE', url: '/api/srt/encryption/notice' });
    expect(res.json<SrtEncryptionResponse>().upgradeNotice).toBe(false);
  });
});

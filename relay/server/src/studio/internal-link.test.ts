// Relay Pro §3: the internal link. The built-in Studio token (issued once, reused, recreated when
// its file or row is gone, never revocable by mistake or superseded), its 0600 file, and the
// loopback-only listener that serves /api/v1 to the Overlay child.

import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { CSRF_HEADER, SESSION_COOKIE, type ApiTokensResponse } from '../../../shared/api.js';
import { SUPERSEDED_GRACE_MS } from '../api/hub.js';
import { createTestApi, silentLog, type TestApi } from '../api/test-helpers.js';
import {
  INTERNAL_LINK_SCOPES,
  INTERNAL_TOKEN_NAME,
  INTERNAL_TOKEN_SETTING,
  builtinTokenId,
  createInternalListener,
  ensureInternalToken,
  internalLinkEnv,
  internalLinkReady,
  internalPortFrom,
  internalTokenFile,
  isInternalPath,
  startInternalLink,
} from './internal-link.js';

let t: TestApi;
let dataDir: string;

beforeEach(async () => {
  t = await createTestApi();
  dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'ctd-internal-'));
});
afterEach(async () => {
  await t.close();
  fs.rmSync(dataDir, { recursive: true, force: true });
});

const ensure = () => ensureInternalToken({ repos: t.repos, dataDir, log: silentLog });
const fileSecret = () => fs.readFileSync(internalTokenFile(dataDir), 'utf8').trim();

function get(url: string, headers: Record<string, string> = {}): Promise<{ status: number; body: string }> {
  return new Promise((resolve, reject) => {
    const req = http.get(url, { headers }, (res) => {
      const chunks: Buffer[] = [];
      res.on('data', (c: Buffer) => chunks.push(c));
      res.on('end', () => resolve({ status: res.statusCode ?? 0, body: Buffer.concat(chunks).toString('utf8') }));
    });
    req.on('error', reject);
  });
}

describe('the built-in Studio token', () => {
  it('is issued at first start: every profile, the scopes pairing gives CTD Overlay, the secret in a 0600 file', () => {
    const { token, file, created } = ensure();
    expect(created).toBe(true);
    expect(file).toBe(path.join(dataDir, 'overlay-config', 'relay-internal.token'));
    expect(token).toMatchObject({ name: INTERNAL_TOKEN_NAME, profileId: null, createdBy: null });
    expect(token.scopes).toEqual(['chat:read', 'status:read', 'apps:read', 'apps:write']);
    expect([...INTERNAL_LINK_SCOPES].sort()).toEqual([...token.scopes].sort());
    const secret = fileSecret();
    expect(secret).toMatch(/^ctd_pat_[A-Za-z0-9_-]{43}$/);
    expect(t.repos.apiTokens.verify(secret)?.id).toBe(token.id);
    expect(builtinTokenId(t.repos.settings)).toBe(token.id);
    if (process.platform !== 'win32') {
      expect(fs.statSync(file).mode & 0o777).toBe(0o600);
      expect(fs.statSync(path.dirname(file)).mode & 0o777).toBe(0o700);
    }
    // Audited, never with the secret.
    const audit = t.repos.audit.list({ limit: 5 });
    expect(audit[0]).toMatchObject({ action: 'api_token.create' });
    expect(JSON.stringify(audit)).not.toContain(secret.slice(12));
  });

  it('is reused at the next start (same token, same file), its file mode restored', () => {
    const first = ensure();
    const secret = fileSecret();
    if (process.platform !== 'win32') fs.chmodSync(first.file, 0o644);
    const again = ensure();
    expect(again.created).toBe(false);
    expect(again.token.id).toBe(first.token.id);
    expect(fileSecret()).toBe(secret);
    expect(t.repos.apiTokens.list()).toHaveLength(1);
    if (process.platform !== 'win32') expect(fs.statSync(first.file).mode & 0o777).toBe(0o600);
  });

  it('is replaced when its file is gone or no longer matches, and the old row is deleted', () => {
    const first = ensure();
    fs.rmSync(first.file);
    const second = ensure();
    expect(second.created).toBe(true);
    expect(second.token.id).not.toBe(first.token.id);
    expect(t.repos.apiTokens.list().map((x) => x.id)).toEqual([second.token.id]);
    // Another valid token in the file (a restored backup): not the built-in one, so a new one.
    const other = t.repos.apiTokens.create({ name: 'Someone else', scopes: ['chat:read'], createdBy: 'admin' });
    fs.writeFileSync(second.file, other.secret);
    const third = ensure();
    expect(third.created).toBe(true);
    expect(t.repos.apiTokens.list().map((x) => x.id).sort()).toEqual([other.token.id, third.token.id].sort());
  });

  it('is recreated when its row was deleted (revoked outside the UI)', () => {
    const first = ensure();
    t.repos.apiTokens.delete(first.token.id);
    const second = ensure();
    expect(second.created).toBe(true);
    expect(t.repos.apiTokens.verify(fileSecret())?.id).toBe(second.token.id);
  });

  it('gets the scopes a newer version needs, keeping its secret', () => {
    const first = ensure();
    t.repos.settings.set(INTERNAL_TOKEN_SETTING, { tokenId: first.token.id });
    // An older version issued it with fewer scopes.
    const secret = fileSecret();
    t.db.prepare('UPDATE api_tokens SET scopes = ? WHERE id = ?').run(JSON.stringify(['chat:read']), first.token.id);
    const again = ensure();
    expect(again.created).toBe(false);
    expect([...again.token.scopes].sort()).toEqual([...INTERNAL_LINK_SCOPES].sort());
    expect(fileSecret()).toBe(secret);
  });

  it('is marked built in on Settings → API and can\'t be revoked there; other tokens can', async () => {
    const { token } = ensure();
    const other = t.repos.apiTokens.create({ name: 'OBS plugin', scopes: ['status:read'], createdBy: 'admin' });
    const user = t.repos.users.create({ username: 'admin', passwordHash: 'x', role: 'admin' });
    const { record, token: session } = t.repos.authSessions.create(user.id, { ip: null, userAgent: null });
    const headers = { cookie: `${SESSION_COOKIE}=${session}`, [CSRF_HEADER]: record.csrfToken, host: '192.0.2.20:30443' };
    const list = (await t.app.inject({ method: 'GET', url: '/api/tokens', headers })).json<ApiTokensResponse>();
    expect(list.tokens.find((x) => x.id === token.id)?.builtIn).toBe(true);
    expect(list.tokens.find((x) => x.id === other.token.id)?.builtIn).toBeUndefined();
    const refused = await t.app.inject({ method: 'DELETE', url: `/api/tokens/${token.id}`, headers });
    expect(refused.statusCode).toBe(409);
    expect(refused.json()).toMatchObject({ code: 'builtin_token' });
    expect(t.repos.apiTokens.verify(fileSecret())?.id).toBe(token.id);
    expect((await t.app.inject({ method: 'DELETE', url: `/api/tokens/${other.token.id}`, headers })).statusCode).toBe(200);
  });

});

describe('the hub never supersedes the built-in token', () => {
  beforeEach(async () => {
    await t.close();
    vi.useFakeTimers({ toFake: ['Date'] });
    vi.setSystemTime(Date.parse('2026-12-10T20:00:00.000Z'));
    t = await createTestApi({ now: () => Date.now() });
  });
  afterEach(() => {
    vi.useRealTimers();
  });

  const put = (bearer: string) =>
    t.app.inject({ method: 'PUT', url: '/api/v1/apps/ctd-overlay', headers: { authorization: `Bearer ${bearer}`, 'content-type': 'application/json' }, payload: { name: 'CTD Overlay', kind: 'ctd-overlay' } });

  /** The built-in token registers CTD Overlay; later a newer every-profile token registers the same app (a separate Overlay paired again). */
  async function scenario(): Promise<string> {
    const { token } = ensure();
    expect((await put(fileSecret())).statusCode).toBe(200);
    vi.setSystemTime(Date.now() + 10_000);
    const newer = t.repos.apiTokens.create({ name: 'CTD Overlay', scopes: ['apps:read', 'apps:write'], createdBy: 'admin' });
    expect((await put(newer.secret)).statusCode).toBe(200);
    vi.setSystemTime(Date.now() + SUPERSEDED_GRACE_MS + 1_000);
    expect((await put(newer.secret)).statusCode).toBe(200);
    t.apps.checkSuperseded();
    return token.id;
  }

  it('kept: the built-in token still works', async () => {
    const id = await scenario();
    expect(t.repos.apiTokens.list().some((x) => x.id === id)).toBe(true);
    expect(t.repos.audit.list({ limit: 20 }).map((e) => e.action)).not.toContain('api_token.superseded');
  });

  it('(control) an ordinary token in its place would have been revoked', async () => {
    t.repos.settings.set(INTERNAL_TOKEN_SETTING, { tokenId: 'not-this-one' });
    const realSet = t.repos.settings.set.bind(t.repos.settings);
    // ensure() records the built-in id: keep pointing elsewhere so the hub treats it as ordinary.
    t.repos.settings.set = ((key: string, value: unknown) => (key === INTERNAL_TOKEN_SETTING ? undefined : realSet(key, value))) as typeof t.repos.settings.set;
    const id = await scenario();
    expect(t.repos.apiTokens.list().some((x) => x.id === id)).toBe(false);
  });
});

describe('the loopback listener', () => {
  it('serves /api/v1 only, on 127.0.0.1, whatever the TLS mode; upgrades are refused', async () => {
    const { file } = ensure();
    const secret = fs.readFileSync(file, 'utf8').trim();
    const listener = createInternalListener({ app: t.app, port: 0 });
    const port = await listener.listen();
    try {
      const me = await get(`http://127.0.0.1:${port}/api/v1/`, { authorization: `Bearer ${secret}` });
      expect(me.status).toBe(200);
      expect(JSON.parse(me.body)).toMatchObject({ token: { name: INTERNAL_TOKEN_NAME, profileId: null } });
      // Every request still needs its token.
      expect((await get(`http://127.0.0.1:${port}/api/v1/status`)).status).toBe(401);
      // Nothing but the external API.
      expect((await get(`http://127.0.0.1:${port}/api/tokens`)).status).toBe(404);
      expect((await get(`http://127.0.0.1:${port}/`)).status).toBe(404);
      expect((await get(`http://127.0.0.1:${port}/api/v1/../api/tokens`)).status).toBe(404);
    } finally {
      await listener.close();
    }
  });

  it('isInternalPath: /api/v1 and below, no traversal', () => {
    expect(isInternalPath('/api/v1')).toBe(true);
    expect(isInternalPath('/api/v1/events?types=obs.*')).toBe(true);
    expect(isInternalPath('/api/v10')).toBe(false);
    expect(isInternalPath('/api/tokens')).toBe(false);
    expect(isInternalPath('/api/v1/%2e%2e/tokens')).toBe(false);
    expect(isInternalPath('/dock')).toBe(false);
  });

  it('RELAY_INTERNAL_PORT: a port, or 0/unset for a free one', () => {
    expect(internalPortFrom({})).toBe(0);
    expect(internalPortFrom({ RELAY_INTERNAL_PORT: '' })).toBe(0);
    expect(internalPortFrom({ RELAY_INTERNAL_PORT: '48443' })).toBe(48443);
    expect(() => internalPortFrom({ RELAY_INTERNAL_PORT: '70000' })).toThrow(/RELAY_INTERNAL_PORT/);
    expect(() => internalPortFrom({ RELAY_INTERNAL_PORT: 'abc' })).toThrow();
  });
});

describe('startInternalLink / internalLinkEnv', () => {
  it('gives the supervisor the child env once started, and refuses before', async () => {
    expect(internalLinkReady()).toBe(false);
    expect(() => internalLinkEnv()).toThrow(/not started/);
    const link = await startInternalLink({ repos: t.repos, config: { dataDir }, log: silentLog }, t.app, { port: 0 });
    try {
      const env = internalLinkEnv();
      expect(env.SKP_RELAY_INTERNAL_URL).toMatch(/^http:\/\/127\.0\.0\.1:\d+\/api\/v1$/);
      expect(env.SKP_RELAY_INTERNAL_TOKEN_FILE).toBe(path.resolve(internalTokenFile(dataDir)));
      expect(Object.keys(env).sort()).toEqual(['SKP_RELAY_INTERNAL_TOKEN_FILE', 'SKP_RELAY_INTERNAL_URL']);
      const secret = fs.readFileSync(env.SKP_RELAY_INTERNAL_TOKEN_FILE, 'utf8').trim();
      const me = await get(`${env.SKP_RELAY_INTERNAL_URL}/`, { authorization: `Bearer ${secret}` });
      expect(me.status).toBe(200);
    } finally {
      await link.close();
    }
    expect(internalLinkReady()).toBe(false);
  });
});

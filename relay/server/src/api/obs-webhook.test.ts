// Relay Pro §3: the OBS webhook (docs/API.md §20). POST /api/v1/hooks/obs/<secret> takes
// recording / streaming / scene from anything that isn't the CTD OBS plugin, as the same events the
// plugin's §10 batches make; the secret is the only credential (404, never 401, for a wrong,
// malformed or revoked one), rate-limited; admins make, list and revoke it, audited.

import type { LightMyRequestResponse } from 'fastify';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { CSRF_HEADER, SESSION_COOKIE } from '../../../shared/api.js';
import type { ObsWebhookInfo, ObsWebhookList } from '../../../shared/obs-webhook.js';
import { DEFAULT_PROFILE_ID, type Profile, type Role } from '../../../shared/types.js';
import { PROBLEM_TYPE } from './http.js';
import { OBS_WEBHOOK_APP_ID, OBS_WEBHOOK_PER_MINUTE_PER_ADDRESS, OBS_WEBHOOK_PER_MINUTE_PER_PROFILE, obsWebhookScope, obsWebhooksFor, webhookEvents } from './obs-webhook.js';
import { createTestApi, type TestApi } from './test-helpers.js';
import type { Envelope } from './types.js';

let t: TestApi;
let clock: number;
let club: Profile;
let reader: string;
let start: string;

beforeEach(async () => {
  clock = Date.parse('2026-12-10T20:00:00.000Z');
  t = await createTestApi({ now: () => clock });
  club = t.addProfile('DPRTMNT', '#E11D48');
  reader = t.token(['status:read'], 'ctd overlay');
  start = t.hub.cursor();
});
afterEach(async () => {
  await t.close();
});

let users = 0;
function login(role: Role = 'admin') {
  const existing = t.repos.users.list().find((u) => u.username === role);
  const user = existing ?? t.repos.users.create({ username: role, passwordHash: 'x', role });
  users++;
  const { record, token } = t.repos.authSessions.create(user.id, { ip: null, userAgent: null });
  return { cookie: `${SESSION_COOKIE}=${token}`, csrf: record.csrfToken };
}
type Session = ReturnType<typeof login>;
const admin = (s: Session, method: 'GET' | 'POST' | 'DELETE', url: string, payload?: object) =>
  t.app.inject({ method, url, headers: { cookie: s.cookie, [CSRF_HEADER]: s.csrf, host: '192.168.1.20:30443' }, ...(payload ? { payload } : {}) });

async function makeHook(profileId = DEFAULT_PROFILE_ID): Promise<{ info: ObsWebhookInfo; secret: string }> {
  const res = await admin(login(), 'POST', '/api/obs-webhooks', { profileId });
  expect(res.statusCode, res.body).toBe(200);
  const info = res.json<ObsWebhookInfo>();
  return { info, secret: info.url.split('/').at(-1)! };
}

const hook = (secret: string, body: unknown, opts: { contentType?: string; ip?: string } = {}) =>
  t.app.inject({
    method: 'POST',
    url: `/api/v1/hooks/obs/${secret}`,
    headers: { 'content-type': opts.contentType ?? 'application/json' },
    payload: typeof body === 'string' ? body : JSON.stringify(body),
    ...(opts.ip ? { remoteAddress: opts.ip } : {}),
  });

function expectProblem(res: LightMyRequestResponse, status: number, code: string) {
  expect(res.statusCode, res.body).toBe(status);
  expect(res.json()).toEqual({ type: PROBLEM_TYPE, title: expect.any(String), status, detail: expect.any(String), code });
}

/** What /events/poll gives a status:read reader of every profile. */
async function polled(profile = '*'): Promise<Envelope[]> {
  const res = await t.app.inject({ method: 'GET', url: `/api/v1/events/poll?after=${start}&types=obs.*&profile=${profile}`, headers: { authorization: `Bearer ${reader}` } });
  expect(res.statusCode, res.body).toBe(200);
  return res.json<{ items: Envelope[] }>().items;
}

describe('POST /api/v1/hooks/obs/:secret', () => {
  it('a good secret: recording and streaming become obs.output events on /events, like the plugin\'s', async () => {
    const { secret } = await makeHook();
    expect(secret).toMatch(/^[A-Za-z0-9_-]{43}$/);
    const res = await hook(secret, { recording: true });
    expect(res.statusCode, res.body).toBe(202);
    expect(res.json()).toEqual({ accepted: 1, changed: 1 });
    expect(res.headers['cache-control']).toBe('no-store');

    expect((await hook(secret, { streaming: true, canvas: 'vertical' })).json()).toEqual({ accepted: 1, changed: 1 });
    // The same again changes nothing (only changes are re-emitted).
    expect((await hook(secret, { recording: true })).json()).toEqual({ accepted: 1, changed: 0 });

    const events = await polled();
    expect(events.map((e) => [e.type, e.src.connection, e.src.platform, e.src.profile, (e.data as Record<string, unknown>).output, (e.data as Record<string, unknown>).state])).toEqual([
      ['obs.output', OBS_WEBHOOK_APP_ID, 'obs', DEFAULT_PROFILE_ID, 'record', 'live'],
      ['obs.output', OBS_WEBHOOK_APP_ID, 'obs', DEFAULT_PROFILE_ID, 'vertical', 'live'],
    ]);
    expect(events[1]!.data).toMatchObject({ canvas: 'vertical', appId: OBS_WEBHOOK_APP_ID, via: 'webhook', at: clock });

    // GET /profiles/{id}/obs lists it (always online: it has no presence).
    const obs = await t.app.inject({ method: 'GET', url: `/api/v1/profiles/${DEFAULT_PROFILE_ID}/obs`, headers: { authorization: `Bearer ${reader}` } });
    const app = obs.json<{ apps: Record<string, unknown>[] }>().apps.find((a) => a.appId === OBS_WEBHOOK_APP_ID);
    expect(app).toMatchObject({ online: true, webhook: true });
    expect((app!.outputs as Record<string, unknown>[]).map((o) => [o.output, o.state]).sort()).toEqual([
      ['record', 'live'],
      ['vertical', 'live'],
    ]);
  });

  it('scene: the canvas\'s program scene, with previous on a real change; one secret per profile', async () => {
    const mine = await makeHook();
    const theirs = await makeHook(club.id);
    expect(theirs.secret).not.toBe(mine.secret);
    await hook(mine.secret, { scene: 'Live' });
    clock += 1000;
    await hook(theirs.secret, { scene: 'Starting', streaming: false });
    clock += 1000;
    await hook(mine.secret, { scene: 'BRB', recording: false });
    const events = await polled();
    const scenes = events.filter((e) => e.type === 'obs.scene').map((e) => [e.src.profile, (e.data as Record<string, unknown>).scene, (e.data as Record<string, unknown>).previous, (e.data as Record<string, unknown>).canvas]);
    expect(scenes).toEqual([
      [DEFAULT_PROFILE_ID, 'Live', undefined, 'landscape'],
      [club.id, 'Starting', undefined, 'landscape'],
      [DEFAULT_PROFILE_ID, 'BRB', 'Live', 'landscape'],
    ]);
    const club0 = events.find((e) => e.src.profile === club.id && e.type === 'obs.output');
    expect(club0?.data).toMatchObject({ output: 'main', canvas: 'landscape', state: 'stopped' });
  });

  it('a wrong, malformed or revoked secret is 404 like an unknown path (never 401), and says nothing about secrets', async () => {
    const { secret } = await makeHook();
    const unknownPath = await t.app.inject({ method: 'POST', url: '/api/v1/no-such-thing', headers: { 'content-type': 'application/json' }, payload: '{}' });
    expectProblem(unknownPath, 404, 'not_found');
    for (const bad of [`${secret.slice(0, -1)}${secret.endsWith('A') ? 'B' : 'A'}`, 'short', 'x'.repeat(90), `${secret}x`, `${secret.slice(0, 20)}..${secret.slice(22)}`]) {
      const res = await hook(bad, { recording: true });
      expectProblem(res, 404, 'not_found');
      expect(res.headers['www-authenticate']).toBeUndefined();
      expect(res.body).not.toContain(bad);
    }
    // A bad body with a wrong secret is still 404 (the body is looked at once the secret is known).
    expectProblem(await hook('A'.repeat(43), { record: 'yes' }), 404, 'not_found');
    // Revoked: 404 from then on.
    expect((await admin(login(), 'DELETE', `/api/obs-webhooks/${DEFAULT_PROFILE_ID}`)).statusCode).toBe(200);
    expectProblem(await hook(secret, { recording: true }), 404, 'not_found');
    expect(await polled()).toEqual([]);
  });

  it('a bad body is 400 invalid', async () => {
    const { secret } = await makeHook();
    for (const body of [{}, { recording: 'yes' }, { streaming: 1 }, { canvas: 'vertical' }, { scene: '' }, { scene: 'x'.repeat(201) }, { recording: true, extra: 1 }, { recording: true, canvas: 'square' }, []]) {
      expectProblem(await hook(secret, body), 400, 'invalid');
    }
    expectProblem(await hook(secret, '{not json'), 400, 'invalid');
    expectProblem(await hook(secret, 'x'.repeat(5000)), 413, 'invalid');
    // A secret over 100 characters is refused by the router (OpenAPI and API.md §20.1 list it).
    expect((await hook('A'.repeat(101), { recording: true })).statusCode).toBe(414);
    expect(await polled()).toEqual([]);
  });

  it('takes text/plain JSON too (tools that can\'t set a Content-Type)', async () => {
    const { secret } = await makeHook();
    const res = await hook(secret, '{ "streaming": true }', { contentType: 'text/plain' });
    expect(res.statusCode, res.body).toBe(202);
    expect(res.json()).toEqual({ accepted: 1, changed: 1 });
    expect((await polled()).map((e) => (e.data as Record<string, unknown>).output)).toEqual(['main']);
  });

  it('is rate-limited per address, wrong secrets included, and per profile', async () => {
    const { secret } = await makeHook();
    for (let i = 0; i < OBS_WEBHOOK_PER_MINUTE_PER_ADDRESS; i++) await hook('B'.repeat(43), { recording: true }, { ip: '192.0.2.7' });
    const limited = await hook(secret, { recording: true }, { ip: '192.0.2.7' });
    expectProblem(limited, 429, 'rate_limited');
    expect(Number(limited.headers['retry-after'])).toBeGreaterThan(0);
    // Another address is fine; a minute later this one is too.
    expect((await hook(secret, { recording: true }, { ip: '192.0.2.8' })).statusCode).toBe(202);
    clock += 61_000;
    expect((await hook(secret, { recording: false }, { ip: '192.0.2.7' })).statusCode).toBe(202);

    // Per profile, from many addresses.
    clock += 61_000;
    let last: LightMyRequestResponse | null = null;
    for (let i = 0; i <= OBS_WEBHOOK_PER_MINUTE_PER_PROFILE; i++) last = await hook(secret, { recording: i % 2 === 0 }, { ip: `198.51.100.${(i % 200) + 1}` });
    expectProblem(last!, 429, 'rate_limited');
  });

  it('feeds the same pipeline as the plugin: a clean stop of a feed\'s output marks it on purpose', () => {
    const events = webhookEvents({ streaming: false, recording: true, scene: 'BRB', canvas: 'vertical' }, 1000, () => 'Live');
    expect(events.map((e) => [e.type, e.data])).toEqual([
      ['obs.output', { output: 'record', state: 'live', via: 'webhook' }],
      ['obs.output', { output: 'vertical', canvas: 'vertical', state: 'stopped', via: 'webhook' }],
      ['obs.scene', { canvas: 'vertical', scene: 'BRB', atMs: 1000, previous: 'Live', via: 'webhook' }],
    ]);
    expect(new Set(events.map((e) => e.id)).size).toBe(3);
  });
});

describe('Settings → OBS → OBS webhook (/api/obs-webhooks)', () => {
  it('is admin only', async () => {
    expect((await t.app.inject({ method: 'GET', url: '/api/obs-webhooks' })).statusCode).toBe(401);
    const op = login('operator');
    expect((await admin(op, 'GET', '/api/obs-webhooks')).statusCode).toBe(403);
    expect((await admin(op, 'POST', '/api/obs-webhooks', { profileId: DEFAULT_PROFILE_ID })).statusCode).toBe(403);
    expect((await admin(op, 'DELETE', `/api/obs-webhooks/${DEFAULT_PROFILE_ID}`)).statusCode).toBe(403);
  });

  it('makes, lists, replaces and revokes, audited without the secret; stored encrypted', async () => {
    const s = login();
    expect((await admin(s, 'GET', '/api/obs-webhooks')).json<ObsWebhookList>()).toEqual({ items: [] });
    const { info, secret } = await makeHook();
    expect(info).toMatchObject({
      profileId: DEFAULT_PROFILE_ID,
      url: `https://203.0.113.7/api/v1/hooks/obs/${secret}`,
      lanUrl: `http://192.168.1.20:30080/api/v1/hooks/obs/${secret}`,
      createdBy: 'admin',
    });
    const list = await admin(s, 'GET', '/api/obs-webhooks');
    expect(list.headers['cache-control']).toBe('no-store');
    expect(list.json<ObsWebhookList>().items.map((i) => i.url)).toEqual([info.url]);
    // Encrypted at rest: the database row never holds the secret in clear.
    const rows = t.db.prepare('SELECT * FROM secrets').all();
    expect(JSON.stringify(rows)).not.toContain(secret);
    expect(await t.repos.secrets.scoped(obsWebhookScope(DEFAULT_PROFILE_ID)).getJson('webhook')).toMatchObject({ secret });

    // Replace: the old URL stops working.
    const replaced = await makeHook();
    expect(replaced.secret).not.toBe(secret);
    expect((await hook(secret, { recording: true })).statusCode).toBe(404);
    expect((await hook(replaced.secret, { recording: true })).statusCode).toBe(202);

    // Revoke: the state it reported goes too.
    expect((await admin(s, 'DELETE', `/api/obs-webhooks/${DEFAULT_PROFILE_ID}`)).statusCode).toBe(200);
    expect((await admin(s, 'DELETE', `/api/obs-webhooks/${DEFAULT_PROFILE_ID}`)).statusCode).toBe(404);
    const obs = await t.app.inject({ method: 'GET', url: `/api/v1/profiles/${DEFAULT_PROFILE_ID}/obs`, headers: { authorization: `Bearer ${reader}` } });
    expect(obs.json<{ apps: { appId: string }[] }>().apps.map((a) => a.appId)).not.toContain(OBS_WEBHOOK_APP_ID);

    const audit = t.repos.audit.list({ limit: 10 });
    expect(audit.map((e) => e.action)).toEqual(['obs_webhook.revoke', 'obs_webhook.replace', 'obs_webhook.create']);
    expect(JSON.stringify(audit)).not.toContain(secret);
    expect(JSON.stringify(audit)).not.toContain(replaced.secret);
  });

  it('refuses an unknown profile and a bad body', async () => {
    const s = login();
    expect((await admin(s, 'POST', '/api/obs-webhooks', { profileId: 'nope' })).statusCode).toBe(404);
    expect((await admin(s, 'POST', '/api/obs-webhooks', {})).statusCode).toBe(400);
    expect((await admin(s, 'POST', '/api/obs-webhooks', { profileId: DEFAULT_PROFILE_ID, secret: 'mine' })).statusCode).toBe(400);
  });

  it('a deleted profile\'s secret goes (and its URL stops)', async () => {
    const { secret } = await makeHook(club.id);
    obsWebhooksFor(t.services).forgetProfile(club.id);
    expect(await t.repos.secrets.scoped(obsWebhookScope(club.id)).getJson('webhook')).toBeNull();
    expect((await hook(secret, { recording: true })).statusCode).toBe(404);
  });
});

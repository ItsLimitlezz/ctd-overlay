// Relay Pro §3: the OBS webhook (docs/API.md §20). Anything that isn't the CTD OBS plugin (an OBS
// script, Advanced Scene Switcher, a Stream Deck) says OBS started or stopped recording or
// streaming, or switched scenes, with one plain POST:
//
//   POST /api/v1/hooks/obs/<secret>   { "recording": true } | { "streaming": false, "canvas": "vertical" }
//                                     | { "scene": "BRB" } (any mix of them)
//
// - The secret is the only credential: 32 random bytes, base64url (43 characters), one per profile,
//   kept encrypted in the secrets table (scope `obs-webhook:<profileId>`, key `webhook`), loaded
//   into memory once. A presented secret is compared with every stored one in constant time (their
//   SHA-256s, no early exit). An unknown, malformed or revoked secret is 404 `not_found`, exactly
//   like an unknown path: never 401, so the answer says nothing about which secrets exist.
// - Limits: 60 requests a minute per address (before the secret is looked at), 120 a minute per
//   profile; 4 KB bodies; JSON (Content-Type application/json, or text/plain for tools that can't
//   set it). A malformed body is 400 `invalid` (only once the secret is known).
// - The event goes down the same pipeline as the plugin's §10 events: the OBS state store (app id
//   `obs-webhook`, so `GET /profiles/{id}/obs` lists it, always online), then the bus's
//   `obs-event`, so `/events` readers (CTD Overlay's connection, Live) get `obs.output` /
//   `obs.scene` exactly as from the plugin. recording → output `record`; streaming → output `main`
//   (landscape) or `vertical`; scene → that canvas's program scene. Only changes are re-emitted.
// - Admins make, replace and revoke the secret in Settings → OBS (http/routes/obs-webhooks.ts),
//   audited. Revoking forgets the profile's webhook state. Deleting a profile deletes its secret.

import crypto from 'node:crypto';
import type { FastifyInstance, FastifyReply, FastifyRequest } from 'fastify';
import { z } from 'zod';
import type { SecretsRepo, ProfilesRepo } from '../services.js';
import type { EventBus } from '../events.js';
import { obsStoreFor, type ParsedObsEvent } from './obs.js';
import { SlidingWindowLimiter, addressBucket, params, sendProblem } from './http.js';
import type { V1Context } from './v1.js';
import { CONTROL_RE } from './json.js';

/** The app id webhook events carry (src.connection on /events, `appId` in their data). */
export const OBS_WEBHOOK_APP_ID = 'obs-webhook';
export const OBS_WEBHOOK_SECRET_KEY = 'webhook';
export const obsWebhookScope = (profileId: string): string => `obs-webhook:${profileId}`;
export const OBS_WEBHOOK_SECRET_BYTES = 32;
/** A presented secret worth hashing (ours are 43 characters). */
const SECRET_RE = /^[A-Za-z0-9_-]{32,128}$/;
export const OBS_WEBHOOK_BODY_LIMIT = 4 * 1024;
export const OBS_WEBHOOK_PER_MINUTE_PER_ADDRESS = 60;
export const OBS_WEBHOOK_PER_MINUTE_PER_PROFILE = 120;
export const OBS_WEBHOOK_SCENE_MAX = 200;

export const ObsWebhookBodySchema = z
  .strictObject({
    recording: z.boolean().optional(),
    streaming: z.boolean().optional(),
    scene: z
      .string()
      .trim()
      .min(1, 'must not be empty')
      .max(OBS_WEBHOOK_SCENE_MAX, `at most ${OBS_WEBHOOK_SCENE_MAX} characters`)
      .refine((s) => !CONTROL_RE.test(s), 'control characters are not allowed')
      .optional(),
    canvas: z.enum(['landscape', 'vertical']).optional(),
  })
  .refine((b) => b.recording !== undefined || b.streaming !== undefined || b.scene !== undefined, 'send at least one of recording, streaming or scene');
export type ObsWebhookInput = z.infer<typeof ObsWebhookBodySchema>;

export interface ObsWebhookRecord {
  secret: string;
  createdAt: string;
  createdBy: string | null;
}

const sha256 = (s: string): Buffer => crypto.createHash('sha256').update(s, 'utf8').digest();

/** The profiles' webhook secrets, in memory once loaded (writes go to both). */
export class ObsWebhooks {
  private cache: Map<string, ObsWebhookRecord> | null = null;
  private loading: Promise<Map<string, ObsWebhookRecord>> | null = null;

  constructor(
    private readonly deps: {
      secrets: SecretsRepo;
      profiles: Pick<ProfilesRepo, 'list' | 'get'>;
      now?: () => number;
      random?: (n: number) => Buffer;
    },
  ) {}

  private async loaded(): Promise<Map<string, ObsWebhookRecord>> {
    if (this.cache) return this.cache;
    this.loading ??= (async () => {
      const map = new Map<string, ObsWebhookRecord>();
      for (const p of this.deps.profiles.list()) {
        const rec = await this.deps.secrets.scoped(obsWebhookScope(p.id)).getJson<ObsWebhookRecord>(OBS_WEBHOOK_SECRET_KEY);
        if (rec && typeof rec.secret === 'string' && SECRET_RE.test(rec.secret)) map.set(p.id, rec);
      }
      // A write that happened while loading is already in the cache: keep it.
      if (!this.cache) this.cache = map;
      return this.cache;
    })().catch((err: unknown) => {
      this.loading = null; // try again on the next call
      throw err;
    });
    return this.loading;
  }

  /** Every profile's webhook (profiles that still exist). */
  async list(): Promise<{ profileId: string; record: ObsWebhookRecord }[]> {
    const map = await this.loaded();
    return [...map.entries()].filter(([id]) => this.deps.profiles.get(id)).map(([profileId, record]) => ({ profileId, record }));
  }

  async get(profileId: string): Promise<ObsWebhookRecord | null> {
    return (await this.loaded()).get(profileId) ?? null;
  }

  /** Make a new secret for the profile (replacing its old one). */
  async create(profileId: string, createdBy: string | null): Promise<{ record: ObsWebhookRecord; replaced: boolean }> {
    const map = await this.loaded();
    const random = this.deps.random ?? ((n: number) => crypto.randomBytes(n));
    const record: ObsWebhookRecord = {
      secret: random(OBS_WEBHOOK_SECRET_BYTES).toString('base64url'),
      createdAt: new Date((this.deps.now ?? Date.now)()).toISOString(),
      createdBy,
    };
    await this.deps.secrets.scoped(obsWebhookScope(profileId)).setJson(OBS_WEBHOOK_SECRET_KEY, record);
    const replaced = map.has(profileId);
    map.set(profileId, record);
    return { record, replaced };
  }

  /** Revoke the profile's secret; false when it had none. */
  async revoke(profileId: string): Promise<boolean> {
    const map = await this.loaded();
    const had = map.delete(profileId);
    await this.deps.secrets.scoped(obsWebhookScope(profileId)).delete(OBS_WEBHOOK_SECRET_KEY);
    return had;
  }

  /** A profile was deleted: its secret goes (synchronous, for the profile delete route). */
  forgetProfile(profileId: string): void {
    this.deps.secrets.deleteScope(obsWebhookScope(profileId));
    this.cache?.delete(profileId);
  }

  /** The profile whose secret this is, or null. Compares with every stored secret in constant time. */
  async match(presented: string): Promise<string | null> {
    const map = await this.loaded();
    const valid = SECRET_RE.test(presented);
    const want = sha256(valid ? presented : '');
    let found: string | null = null;
    for (const [profileId, rec] of map) {
      if (crypto.timingSafeEqual(want, sha256(rec.secret)) && valid) found = profileId;
    }
    return found && this.deps.profiles.get(found) ? found : null;
  }
}

const bound = new WeakMap<object, ObsWebhooks>();

/** The webhooks of these services (one per process). */
export function obsWebhooksFor(services: { repos: { secrets: SecretsRepo; profiles: ProfilesRepo } }): ObsWebhooks {
  let w = bound.get(services);
  if (!w) {
    w = new ObsWebhooks({ secrets: services.repos.secrets, profiles: services.repos.profiles });
    bound.set(services, w);
  }
  return w;
}

/**
 * The §10 events a webhook body stands for (ids `wh-…`, ts = now). `previousScene`: the canvas's
 * scene the webhook said last (for `previous` on a real change).
 */
export function webhookEvents(body: ObsWebhookInput, now: number, previousScene: (canvas: string) => unknown = () => undefined): ParsedObsEvent[] {
  const canvas = body.canvas ?? 'landscape';
  const id = () => `wh-${crypto.randomUUID()}`;
  const events: ParsedObsEvent[] = [];
  if (body.recording !== undefined) {
    events.push({ id: id(), type: 'obs.output', ts: now, data: { output: 'record', state: body.recording ? 'live' : 'stopped', via: 'webhook' } });
  }
  if (body.streaming !== undefined) {
    events.push({ id: id(), type: 'obs.output', ts: now, data: { output: canvas === 'vertical' ? 'vertical' : 'main', canvas, state: body.streaming ? 'live' : 'stopped', via: 'webhook' } });
  }
  if (body.scene !== undefined) {
    const prev = previousScene(canvas);
    events.push({
      id: id(),
      type: 'obs.scene',
      ts: now,
      data: { canvas, scene: body.scene, atMs: now, ...(typeof prev === 'string' && prev !== body.scene ? { previous: prev } : {}), via: 'webhook' },
    });
  }
  return events;
}

/** Feed webhook events into the OBS state store and the bus, as POST /apps/{id}/events does. Returns how many changed something. */
export function applyWebhookEvents(services: { bus: EventBus }, profileId: string, events: ParsedObsEvent[], now: number): number {
  const store = obsStoreFor(services);
  let changed = 0;
  for (const ev of events) {
    if (!store.apply(profileId, OBS_WEBHOOK_APP_ID, ev, now)) continue;
    changed++;
    services.bus.emit('obs-event', { appId: OBS_WEBHOOK_APP_ID, profileId, type: ev.type, id: ev.id, ts: ev.ts, data: ev.data });
  }
  return changed;
}

/** POST /api/v1/hooks/obs/:secret (registered by v1.ts). */
export function registerObsWebhookRoute(app: FastifyInstance, ctx: V1Context): void {
  const { services } = ctx;
  const byAddress = new SlidingWindowLimiter(OBS_WEBHOOK_PER_MINUTE_PER_ADDRESS, 60_000, ctx.now);
  const byProfile = new SlidingWindowLimiter(OBS_WEBHOOK_PER_MINUTE_PER_PROFILE, 60_000, ctx.now);
  const hooks = obsWebhooksFor(services);
  // The same answer as an unknown path (v1.ts's not-found handler), without repeating the secret.
  const notFound = (req: FastifyRequest, reply: FastifyReply) => sendProblem(reply, 404, 'not_found', `No such endpoint: ${req.method} /api/v1/hooks/obs/…`);

  void app.register(async (scope) => {
    // Tools that can't set a Content-Type often send text/plain: read it as JSON too.
    const json = scope.getDefaultJsonParser('error', 'error');
    scope.addContentTypeParser('text/plain', { parseAs: 'string' }, (req, body, done) => {
      const text = typeof body === 'string' ? body : body.toString('utf8');
      if (text.trim() === '') {
        done(null, undefined);
        return;
      }
      json(req, text, done);
    });

    scope.post('/hooks/obs/:secret', { bodyLimit: OBS_WEBHOOK_BODY_LIMIT }, async (req, reply) => {
      reply.header('cache-control', 'no-store');
      const rate = byAddress.hit(addressBucket(req.ip));
      if (!rate.ok) {
        reply.header('retry-after', String(rate.retryAfterSec));
        return sendProblem(reply, 429, 'rate_limited', `Over ${OBS_WEBHOOK_PER_MINUTE_PER_ADDRESS} webhook calls per minute from this address. Retry in ${rate.retryAfterSec} s.`);
      }
      const secret = params(req).secret;
      const profileId = typeof secret === 'string' ? await hooks.match(secret) : null;
      if (!profileId) return notFound(req, reply);
      const perProfile = byProfile.hit(profileId);
      if (!perProfile.ok) {
        reply.header('retry-after', String(perProfile.retryAfterSec));
        return sendProblem(reply, 429, 'rate_limited', `Over ${OBS_WEBHOOK_PER_MINUTE_PER_PROFILE} webhook calls per minute for this profile. Retry in ${perProfile.retryAfterSec} s.`);
      }
      const parsed = ObsWebhookBodySchema.safeParse(req.body ?? {});
      if (!parsed.success) {
        return sendProblem(reply, 400, 'invalid', parsed.error.issues.map((i) => `${i.path.join('.') || 'body'}: ${i.message}`).join('; '));
      }
      const now = ctx.now();
      const store = obsStoreFor(services);
      const scenes = store.view(profileId).find((a) => a.appId === OBS_WEBHOOK_APP_ID)?.scenes ?? [];
      const events = webhookEvents(parsed.data, now, (canvas) => scenes.find((s) => s.canvas === canvas)?.scene);
      const changed = applyWebhookEvents(services, profileId, events, now);
      return reply.code(202).send({ accepted: events.length, changed });
    });
  });
}

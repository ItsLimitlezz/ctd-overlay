// Relay Pro §3: Settings → OBS → "OBS webhook" [admin]. One secret per profile for
// POST /api/v1/hooks/obs/<secret> (api/obs-webhook.ts, docs/API.md §20): list, make or replace,
// revoke. Admin only, like the ingest keys: the URLs carry the secret. Make and revoke are audited
// (never the secret).

import type { FastifyPluginAsync, FastifyRequest } from 'fastify';
import { z } from 'zod';
import type { ObsWebhookInfo, ObsWebhookList } from '../../../../shared/obs-webhook.js';
import { OBS_WEBHOOK_APP_ID, obsWebhooksFor, type ObsWebhookRecord } from '../../api/obs-webhook.js';
import { obsStoreFor } from '../../api/obs.js';
import type { AppServices } from '../../services.js';
import { audit, requireAdmin, sendError, type RouteOptions } from '../guards.js';
import { MAX_PROFILE_ID } from '../validation.js';
import { apiAccess } from './tokens.js';

const CreateBody = z.strictObject({ profileId: z.string().trim().min(1, 'profileId is required').max(MAX_PROFILE_ID) });
const ProfileParams = z.object({ profileId: z.string().min(1).max(MAX_PROFILE_ID) });

function infoOf(services: AppServices, req: FastifyRequest, profileId: string, record: ObsWebhookRecord): ObsWebhookInfo {
  const access = apiAccess(services, req);
  const tail = `/hooks/obs/${record.secret}`;
  return {
    profileId,
    profileName: services.repos.profiles.get(profileId)?.name ?? profileId,
    url: `${access.baseUrl}${tail}`,
    lanUrl: access.lanBaseUrl ? `${access.lanBaseUrl}${tail}` : null,
    createdAt: record.createdAt,
    createdBy: record.createdBy,
  };
}

const obsWebhookRoutes: FastifyPluginAsync<RouteOptions> = async (app, { services }) => {
  const hooks = obsWebhooksFor(services);
  const profileName = (id: string) => services.repos.profiles.get(id)?.name ?? id;

  app.get('/api/obs-webhooks', { preHandler: requireAdmin }, async (req, reply) => {
    const items = (await hooks.list()).map(({ profileId, record }) => infoOf(services, req, profileId, record));
    const body: ObsWebhookList = { items };
    return reply.header('cache-control', 'no-store').send(body);
  });

  app.post('/api/obs-webhooks', { preHandler: requireAdmin }, async (req, reply) => {
    const parsed = CreateBody.safeParse(req.body ?? {});
    if (!parsed.success) {
      return sendError(reply, 400, parsed.error.issues.map((i) => `${i.path.join('.') || 'body'}: ${i.message}`).join('; '), 'invalid');
    }
    const { profileId } = parsed.data;
    if (!services.repos.profiles.get(profileId)) return sendError(reply, 404, 'Profile not found', 'unknown_profile');
    const { record, replaced } = await hooks.create(profileId, req.user?.username ?? null);
    audit(services, req, replaced ? 'obs_webhook.replace' : 'obs_webhook.create', `OBS webhook for profile ${JSON.stringify(profileName(profileId))} (${profileId})${replaced ? '; the old URL stops working' : ''}`);
    return reply.header('cache-control', 'no-store').send(infoOf(services, req, profileId, record));
  });

  app.delete('/api/obs-webhooks/:profileId', { preHandler: requireAdmin }, async (req, reply) => {
    const parsed = ProfileParams.safeParse(req.params);
    if (!parsed.success) return sendError(reply, 400, 'Invalid profile id', 'invalid');
    const { profileId } = parsed.data;
    if (!(await hooks.revoke(profileId))) return sendError(reply, 404, 'This profile has no OBS webhook', 'not_found');
    // What it said goes too: GET /profiles/{id}/obs no longer lists it.
    obsStoreFor(services).forgetAppIn(profileId, OBS_WEBHOOK_APP_ID);
    audit(services, req, 'obs_webhook.revoke', `OBS webhook for profile ${JSON.stringify(profileName(profileId))} (${profileId})`);
    return reply.header('cache-control', 'no-store').send({});
  });
};

export default obsWebhookRoutes;

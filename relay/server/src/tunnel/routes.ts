// Settings → Remote access [admin] (docs/relay-pro/REMOTE-ACCESS.md):
//
//   GET    /api/remote-access         status, whether a token is set (never the token), the public address
//   PUT    /api/remote-access         { publicAddress }: the "Public address" setting ('' = automatic)
//   PUT    /api/remote-access/token   { token }: set or replace the tunnel token (write-only)
//   DELETE /api/remote-access/token   remove it (remote access off)
//
// The token routes answer 409 env_managed while TUNNEL_TOKEN is set. Changes are audited, never
// with the token.

import type { FastifyPluginAsync, FastifyReply } from 'fastify';
import { z } from 'zod';
import type { AppSettings } from '../../../shared/api.js';
import { TUNNEL_TOKEN_MAX, type RemoteAccessResponse, type TunnelStatus } from '../../../shared/tunnel.js';
import { audit, requireAdmin, sendError, type RouteOptions } from '../http/guards.js';
import { installErrorHandler, isRecord, normalizePublicBaseUrl } from '../http/validation.js';
import type { AppServices } from '../services.js';
import { resolvePublicAddress } from './public-url.js';
import { remoteAccessOf, TunnelTokenError } from './remote-access.js';

const SETTINGS_KEY = 'app';

const TokenBody = z.strictObject({ token: z.string().max(TUNNEL_TOKEN_MAX * 2) });
const AddressBody = z.strictObject({ publicAddress: z.string().max(2048) });

function offStatus(): TunnelStatus {
  return {
    state: 'off',
    connections: 0,
    locations: [],
    message: 'Remote access is not available on this server.',
    routes: [],
    originUrl: '',
    version: null,
    since: new Date(0).toISOString(),
  };
}

export function remoteAccessResponse(services: AppServices): RemoteAccessResponse {
  const remote = remoteAccessOf(services);
  const settings = services.appSettings();
  const effective = resolvePublicAddress({
    setting: settings.publicBaseUrl,
    tunnelHostname: remote?.tunnelHostname() ?? null,
    config: services.config,
    publicIp: services.tls.status().publicIp ?? services.config.publicIp ?? null,
  });
  const tokenSource = remote?.tokenSource() ?? null;
  return {
    status: remote?.status() ?? offStatus(),
    tokenSet: tokenSource !== null,
    tokenSource,
    publicAddress: settings.publicBaseUrl,
    effectivePublicAddress: services.publicBaseUrl(),
    effectiveSource: effective.source,
    letsEncryptSkipped: services.config.tlsMode === 'auto' && tokenSource !== null,
  };
}

function tokenError(reply: FastifyReply, err: unknown) {
  if (err instanceof TunnelTokenError) return sendError(reply, err.code === 'env_managed' ? 409 : 400, err.message, err.code);
  throw err;
}

const remoteAccessRoutes: FastifyPluginAsync<RouteOptions> = async (app, { services }) => {
  installErrorHandler(app);

  app.get('/api/remote-access', { preHandler: requireAdmin }, async (_req, reply) => {
    return reply.header('cache-control', 'no-store').send(remoteAccessResponse(services));
  });

  app.put('/api/remote-access', { preHandler: requireAdmin }, async (req, reply) => {
    const body = AddressBody.parse(req.body ?? {});
    const value = normalizePublicBaseUrl(body.publicAddress);
    const before = services.appSettings().publicBaseUrl;
    if (value !== before) {
      const stored = services.repos.settings.get<unknown>(SETTINGS_KEY, {});
      const next: Partial<AppSettings> = { ...(isRecord(stored) ? stored : {}), publicBaseUrl: value };
      services.repos.settings.set(SETTINGS_KEY, next);
      audit(services, req, 'settings.update', 'publicBaseUrl (Remote access → Public address)');
    }
    return reply.header('cache-control', 'no-store').send(remoteAccessResponse(services));
  });

  app.put('/api/remote-access/token', { preHandler: requireAdmin, bodyLimit: 16 * 1024 }, async (req, reply) => {
    const remote = remoteAccessOf(services);
    if (!remote) return sendError(reply, 503, 'Remote access is not available on this server.', 'unavailable');
    const parsed = TokenBody.safeParse(req.body ?? {});
    if (!parsed.success) return sendError(reply, 400, 'token: the tunnel token from the Cloudflare dashboard', 'invalid');
    const replacing = remote.tokenSource() === 'settings';
    try {
      await remote.setToken(parsed.data.token);
    } catch (err) {
      return tokenError(reply, err);
    }
    audit(services, req, replacing ? 'remote_access.token.replace' : 'remote_access.token.set', 'Cloudflare tunnel token (Settings → Remote access)');
    return reply.header('cache-control', 'no-store').send(remoteAccessResponse(services));
  });

  app.delete('/api/remote-access/token', { preHandler: requireAdmin }, async (req, reply) => {
    const remote = remoteAccessOf(services);
    if (!remote) return sendError(reply, 503, 'Remote access is not available on this server.', 'unavailable');
    const had = remote.tokenSource() === 'settings';
    try {
      await remote.clearToken();
    } catch (err) {
      return tokenError(reply, err);
    }
    if (had) audit(services, req, 'remote_access.token.remove', 'Cloudflare tunnel token removed: remote access off');
    return reply.header('cache-control', 'no-store').send(remoteAccessResponse(services));
  });
};

export default remoteAccessRoutes;

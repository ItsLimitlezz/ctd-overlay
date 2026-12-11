// The Studio on Relay's port: /studio/… is Overlay's admin UI and API (the prefix stripped), and
// /o/, /sdk/, /media/ are Overlay's overlay pages, SDK and media at the same paths as on its own
// port (overlay URLs are permanent). Forwarded from each route's onRequest hook, after Relay's
// own (helmet, the session): Fastify never parses the body, so uploads and event streams pass as
// they are. Relay's sign-in isn't asked for yet: Overlay signs people in itself (section 2).
// Nothing is registered when no Studio is bound (tests of the rest of the app).

import type { FastifyPluginAsync, FastifyReply, FastifyRequest } from 'fastify';
import type { RouteOptions } from '../http/guards.js';
import { STUDIO_PREFIX, STUDIO_ROOT_PATHS } from './config.js';
import { studioOf } from './index.js';
import { createStudioProxy } from './proxy.js';

/** The request's path and query with dot segments resolved, or null when it isn't a path. */
export function normalizedTarget(rawUrl: string): { path: string; search: string } | null {
  if (!rawUrl.startsWith('/') || rawUrl.startsWith('//')) return null;
  try {
    const u = new URL(rawUrl, 'http://relay.invalid');
    return { path: u.pathname, search: u.search };
  } catch {
    return null;
  }
}

const studioRoutes: FastifyPluginAsync<RouteOptions> = async (app, { services }) => {
  const studio = studioOf(services);
  if (!studio) return;
  const proxy = createStudioProxy({
    target: { host: '127.0.0.1', port: studio.config.port },
    status: () => (studio.config.enabled ? studio.status() : null),
    log: services.log.child({ mod: 'studio-proxy' }),
  });
  app.addHook('onClose', async () => proxy.close());

  const notFound = (reply: FastifyReply): void => proxy.answer(reply, 404, { error: 'Not found', code: 'not_found' });

  // /studio: the app lives at /studio/ (its files load relative to it).
  app.all(STUDIO_PREFIX, {
    onRequest: async (req: FastifyRequest, reply: FastifyReply) => {
      const at = normalizedTarget(req.raw.url ?? '');
      proxy.answer(reply, 308, null, { location: `${STUDIO_PREFIX}/${at?.search ?? ''}` });
    },
    handler: async () => undefined,
  });

  app.all(`${STUDIO_PREFIX}/*`, {
    onRequest: async (req: FastifyRequest, reply: FastifyReply) => {
      const at = normalizedTarget(req.raw.url ?? '');
      if (!at || !at.path.startsWith(`${STUDIO_PREFIX}/`)) return notFound(reply);
      proxy.forward(req, reply, at.path.slice(STUDIO_PREFIX.length) + at.search, STUDIO_PREFIX);
    },
    handler: async () => undefined,
  });

  for (const root of STUDIO_ROOT_PATHS) {
    app.all(`${root}*`, {
      onRequest: async (req: FastifyRequest, reply: FastifyReply) => {
        const at = normalizedTarget(req.raw.url ?? '');
        if (!at || !at.path.startsWith(root)) return notFound(reply);
        proxy.forward(req, reply, at.path + at.search, null);
      },
      handler: async () => undefined,
    });
  }
};

export default studioRoutes;

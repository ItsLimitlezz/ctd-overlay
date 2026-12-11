// The Studio on Relay's port: /studio/… is Overlay's admin UI and API (the prefix stripped), and
// /o/, /sdk/, /media/ are Overlay's overlay pages, SDK and media at the same paths as on its own
// port (overlay URLs are permanent). Forwarded from each route's onRequest hook, after Relay's
// own (helmet, the session): Fastify never parses the body, so uploads and event streams pass as
// they are. Nothing is registered when no Studio is bound (tests of the rest of the app).
//
// Relay Pro §2, one sign-in: /studio/… needs a Relay sign-in. Signed in, the request goes to
// Overlay with Relay's signed identity header (identity.ts) and Overlay takes the person as its
// user. Not signed in: a page load goes to Relay's sign-in (/login?next=/studio/…), anything else
// gets Relay's 401. One exception: Overlay's own API tokens (Authorization: Bearer skp_pat_…) on
// /studio/api/, which Overlay checks itself (its tokens keep working, at its LAN-only rule), but
// never on Overlay's setup, sign-in, session and account routes (tokenMayReach).
// /o/, /sdk/ and /media/ are never asked for a sign-in: overlay URLs carry their own keys.

import type { FastifyPluginAsync, FastifyReply, FastifyRequest } from 'fastify';
import { SESSION_RECHECK_MS, sessionRevalidator } from '../http/auth-plugin.js';
import type { RouteOptions } from '../http/guards.js';
import { STUDIO_PREFIX, STUDIO_ROOT_PATHS } from './config.js';
import { studioOf } from './index.js';
import { createStudioProxy } from './proxy.js';

let streamRecheckMs = SESSION_RECHECK_MS;
/** Tests: how often an open /studio/ event stream re-checks its Relay session. */
export function setStudioStreamRecheckMs(ms: number): void {
  streamRecheckMs = ms;
}

/**
 * Overlay's API routes a token alone never reaches through Relay: the ones Overlay serves to anyone
 * (setup, sign-in, its OpenAPI document) and its own session and account routes (`/api/v1/auth/…`),
 * which are Relay's business in Relay Pro. A made-up `skp_pat_` would otherwise take a stranger
 * past Relay's sign-in to them. Matched on the path's segments as Overlay's router sees them
 * (percent-decoded, case as it is: overlay/src/http/server.js).
 */
const SIGN_IN_ONLY = new Set(['setup', 'auth', 'openapi.json']);

/** Whether a token alone may take this upstream path (its query aside) to Overlay: under /api/, and not one of SIGN_IN_ONLY. */
export function tokenMayReach(upstreamPath: string): boolean {
  const pathname = upstreamPath.split('?')[0]!;
  let segments: string[];
  try {
    segments = pathname.split('/').slice(1).map((s) => decodeURIComponent(s));
  } catch {
    return false;
  }
  if (segments[0] !== 'api') return false;
  return !(segments[1] === 'v1' && SIGN_IN_ONLY.has(segments[2] ?? ''));
}

/** Overlay's own API token on its API (Overlay checks it; never the command line's local token, which works only on Overlay's machine). */
export function carriesOverlayToken(req: Pick<FastifyRequest, 'headers'>, upstreamPath: string): boolean {
  const authz = req.headers.authorization;
  return tokenMayReach(upstreamPath) && typeof authz === 'string' && /^Bearer\s+skp_pat_\S+\s*$/i.test(authz);
}

/** A browser loading a page (not a script's request): it is sent to Relay's sign-in. */
function isPageLoad(req: FastifyRequest): boolean {
  if (req.method !== 'GET' && req.method !== 'HEAD') return false;
  const dest = req.headers['sec-fetch-dest'];
  if (typeof dest === 'string') return dest === 'document';
  return String(req.headers.accept ?? '').includes('text/html');
}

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
    identity: studio.identity,
    recheckMs: streamRecheckMs,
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
      const upstreamPath = at.path.slice(STUDIO_PREFIX.length) + at.search;
      if (req.user) {
        proxy.forward(req, reply, upstreamPath, STUDIO_PREFIX, { stillAllowed: services.repos ? sessionRevalidator(services, req) : undefined });
        return;
      }
      if (carriesOverlayToken(req, upstreamPath)) {
        proxy.forward(req, reply, upstreamPath, null);
        return;
      }
      if (isPageLoad(req)) {
        proxy.answer(reply, 302, null, { location: `/login?next=${encodeURIComponent(at.path + at.search)}` });
        return;
      }
      proxy.answer(reply, 401, { error: 'Not logged in', code: 'unauthenticated' });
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

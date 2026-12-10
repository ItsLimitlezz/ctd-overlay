// Who is asking, for Overlay (section 2 of docs/PLAN.md: one sign-in). Relay will pass the
// signed-in person to Overlay in a signed header over loopback. Until then nothing is added:
// Overlay signs people in itself.
//
// The proxy (proxy.ts) strips every incoming x-relaypro-* header, and every x-skp-* header except
// the two Overlay's own clients send (x-skp-csrf, x-skp-filename), before it adds these, so a
// client can never send the identity header itself. Name the identity header x-relaypro-<…>.

import type { FastifyRequest } from 'fastify';

/** Headers Relay adds to a request it forwards to Overlay (after stripping the client's). */
export function studioRequestHeaders(_req: FastifyRequest): Record<string, string> {
  return {};
}

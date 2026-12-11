// Settings → OBS setup → SRT encryption [admin] (docs/SRT.md → Encryption):
//
//   GET    /api/srt/encryption              on/off, the passphrase (admin only, no-store), the upgrade notice
//   PUT    /api/srt/encryption              { enabled, force? }: turn it on or off
//   POST   /api/srt/encryption/regenerate   { force? }: a new passphrase; the old one stops working
//   DELETE /api/srt/encryption/notice       the admin has read the upgrade notice
//
// Changing it reloads MediaMTX's path defaults, which drops every incoming feed for a moment, so it
// answers 409 feeds_live while a feed is coming in unless `force` is true. Audited, never with the
// passphrase.

import type { FastifyPluginAsync, FastifyReply } from 'fastify';
import { z } from 'zod';
import type { SrtEncryptionResponse } from '../../../../shared/srt.js';
import { SrtFeedsLiveError, srtEncryptionOf, type SrtEncryption } from '../../media/srt-encryption.js';
import { srtStatusOf } from '../../media/srt-status.js';
import type { AppServices } from '../../services.js';
import { audit, requireAdmin, sendError, type RouteOptions } from '../guards.js';
import { installErrorHandler } from '../validation.js';

const UpdateBody = z.strictObject({ enabled: z.boolean(), force: z.boolean().optional() });
const RegenerateBody = z.strictObject({ force: z.boolean().optional() });

export function srtEncryptionResponse(services: AppServices, enc: SrtEncryption): SrtEncryptionResponse {
  const s = enc.status();
  return {
    enabled: s.enabled,
    passphrase: enc.storedPassphrase() ?? '',
    upgradeNotice: s.upgradeNotice,
    changedAt: s.changedAt,
    srt: srtStatusOf(services.media),
  };
}

function busy(reply: FastifyReply, err: unknown) {
  if (err instanceof SrtFeedsLiveError) return sendError(reply, err.statusCode, err.message, err.code);
  throw err;
}

const srtEncryptionRoutes: FastifyPluginAsync<RouteOptions> = async (app, { services }) => {
  installErrorHandler(app);

  const encryption = async (reply: FastifyReply): Promise<SrtEncryption | null> => {
    const enc = srtEncryptionOf(services);
    if (!enc) {
      sendError(reply, 503, 'SRT encryption is not available on this server.', 'unavailable');
      return null;
    }
    await enc.load();
    return enc;
  };

  const send = (reply: FastifyReply, enc: SrtEncryption) => reply.header('cache-control', 'no-store').send(srtEncryptionResponse(services, enc));

  app.get('/api/srt/encryption', { preHandler: requireAdmin }, async (_req, reply) => {
    const enc = await encryption(reply);
    return enc ? send(reply, enc) : reply;
  });

  app.put('/api/srt/encryption', { preHandler: requireAdmin }, async (req, reply) => {
    const parsed = UpdateBody.safeParse(req.body ?? {});
    if (!parsed.success) return sendError(reply, 400, 'enabled: true or false', 'invalid');
    const enc = await encryption(reply);
    if (!enc) return reply;
    try {
      if (await enc.setEnabled(parsed.data.enabled, parsed.data.force === true)) {
        audit(services, req, parsed.data.enabled ? 'srt.encryption.on' : 'srt.encryption.off', parsed.data.force ? 'applied while feeds were coming in' : null);
      }
    } catch (err) {
      return busy(reply, err);
    }
    return send(reply, enc);
  });

  app.post('/api/srt/encryption/regenerate', { preHandler: requireAdmin }, async (req, reply) => {
    const parsed = RegenerateBody.safeParse(req.body ?? {});
    if (!parsed.success) return sendError(reply, 400, 'force: true or false', 'invalid');
    const enc = await encryption(reply);
    if (!enc) return reply;
    try {
      await enc.regenerate(parsed.data.force === true);
    } catch (err) {
      return busy(reply, err);
    }
    audit(services, req, 'srt.passphrase.regenerate', parsed.data.force ? 'applied while feeds were coming in' : null);
    return send(reply, enc);
  });

  app.delete('/api/srt/encryption/notice', { preHandler: requireAdmin }, async (_req, reply) => {
    const enc = await encryption(reply);
    if (!enc) return reply;
    await enc.dismissNotice();
    return send(reply, enc);
  });
};

export default srtEncryptionRoutes;

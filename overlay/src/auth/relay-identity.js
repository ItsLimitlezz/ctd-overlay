// Relay Pro §2, one sign-in: Overlay's managed mode (docs/relay-pro/SIGN-IN.md in Relay Pro).
// Relay Pro signs people in and passes who they are to Overlay on each request its proxy forwards
// to /studio/, in a signed header:
//
//   x-relaypro-identity: v1.<payload>.<mac>
//   payload: base64url of JSON { v: 1, uid, name, role: 'admin' | 'operator', owner, sid, iat, exp, jti, m, p }
//   mac:     base64url of HMAC-SHA256(secret, "v1." + payload)
//
// The secret is 32 random bytes (hex) in a file Relay writes (0600) under its data directory and
// names in SKP_RELAY_IDENTITY_FILE; that variable is what turns managed mode on (config.js).
//
// A header is taken only when all of these hold, else the request is refused (401), never taken as
// signed out: a request that carries one claims to be from Relay.
// - it came from a trusted proxy (SKP_TRUST_PROXY, net.js clientOf: req.client.proxied) that is
//   this machine (a loopback peer): Relay's proxy, never a client on the network;
// - its MAC is right (compared in constant time);
// - it is in time: issued no later than now (5 s of skew allowed), not expired, valid for at most
//   60 s (Relay gives 30 s);
// - it names this request: its method and path (with the query) as Overlay got them;
// - it hasn't been seen before (its jti, kept until it expires).
// The result is kept per request: an event stream checked again at each heartbeat is the same
// request, still the person who opened it (Relay ends the stream when they sign out).
import { createHmac, timingSafeEqual } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { isLoopback } from '../net.js';

export const IDENTITY_HEADER = 'x-relaypro-identity';
const SKEW_MS = 5_000;
const MAX_TTL_MS = 60_000;
const REREAD_MS = 5_000;
const UID = /^[A-Za-z0-9_-]{1,128}$/;
const JTI = /^[A-Za-z0-9_-]{16,64}$/;
const SID = /^[A-Za-z0-9_-]{16,128}$/;
const ROLES = new Set(['admin', 'operator']);

export class IdentitySecretError extends Error {}

// The secret in the file Relay wrote: 64 hex characters.
export function readIdentitySecret(file) {
  let text;
  try { text = readFileSync(file, 'utf8').trim(); } catch (err) {
    throw new IdentitySecretError(`Can't read Relay Pro's identity secret ${file} (${err.code || err.message}): Relay Pro writes it before it starts Overlay.`);
  }
  if (!/^[0-9a-f]{64}$/.test(text)) throw new IdentitySecretError(`Relay Pro's identity secret ${file} isn't 64 hexadecimal characters: delete it and restart Relay Pro, which makes a new one.`);
  return Buffer.from(text, 'hex');
}

const DETAIL = 'This request\'s Relay Pro identity isn\'t valid: sign in to Relay Pro again, and open the Studio through Relay Pro\'s own address.';

// { of(req) → { identity } | { error, reason } | {}, csrfFor(sid) }. file: SKP_RELAY_IDENTITY_FILE.
export function createRelayIdentity({ file, now = Date.now, log, read = readIdentitySecret }) {
  let secret = read(file);
  let readAt = now();
  const seen = new Map(); // jti → until (ms)
  const results = new WeakMap(); // req → its result
  const warned = new Set();

  const mac = (body, key = secret) => createHmac('sha256', key).update(body).digest();
  const sameMac = (body, given) => {
    const want = mac(body);
    const got = Buffer.from(String(given), 'base64url');
    return got.length === want.length && timingSafeEqual(got, want);
  };
  // Relay made a new secret (its file deleted, then a restart): read it again, at most every 5 s.
  const fresh = () => {
    if (now() - readAt < REREAD_MS) return false;
    readAt = now();
    try {
      const next = read(file);
      const changed = !next.equals(secret);
      secret = next;
      return changed;
    } catch (err) {
      log?.warn('Relay Pro\'s identity secret could not be read again', { err: err.message });
      return false;
    }
  };
  const prune = () => {
    const t = now();
    for (const [jti, until] of seen) if (until < t) seen.delete(jti);
  };

  function check(req) {
    const raw = req.headers[IDENTITY_HEADER];
    if (raw === undefined) return {};
    const fail = (reason) => {
      // Each kind of refusal once in the log, so a misrouted proxy shows; never the header itself.
      if (!warned.has(reason)) {
        warned.add(reason);
        log?.warn('refused a request with a Relay Pro identity header', { reason, ip: req.client?.ip });
      }
      return { error: DETAIL, reason };
    };
    if (typeof raw !== 'string' || raw.length > 4096) return fail('malformed');
    // Relay's proxy only: a trusted proxy, and this machine.
    if (!req.client?.proxied || !isLoopback(req.socket?.remoteAddress)) return fail('not-from-relay');
    const parts = raw.split('.');
    if (parts.length !== 3 || parts[0] !== 'v1' || !parts[1] || !parts[2]) return fail('malformed');
    const body = `v1.${parts[1]}`;
    if (!sameMac(body, parts[2]) && !(fresh() && sameMac(body, parts[2]))) return fail('signature');
    let c;
    try { c = JSON.parse(Buffer.from(parts[1], 'base64url').toString('utf8')); } catch { return fail('malformed'); }
    if (!c || typeof c !== 'object' || c.v !== 1 || typeof c.uid !== 'string' || !UID.test(c.uid) || typeof c.name !== 'string' || !c.name || c.name.length > 64
      || !ROLES.has(c.role) || typeof c.owner !== 'boolean' || (c.owner && c.role !== 'admin') || typeof c.sid !== 'string' || !SID.test(c.sid)
      || !Number.isSafeInteger(c.iat) || !Number.isSafeInteger(c.exp) || typeof c.jti !== 'string' || !JTI.test(c.jti) || typeof c.m !== 'string' || typeof c.p !== 'string') {
      return fail('malformed');
    }
    const t = now();
    if (c.iat > t + SKEW_MS || c.exp <= c.iat || c.exp - c.iat > MAX_TTL_MS) return fail('bad-time');
    if (c.exp < t) return fail('expired');
    if (c.m !== req.method || c.p !== req.url) return fail('another-request');
    if (seen.size > 1000) prune();
    if (seen.has(c.jti)) return fail('replayed');
    seen.set(c.jti, c.exp + SKEW_MS);
    return { identity: { uid: c.uid, name: c.name, role: c.role, owner: c.owner, sid: c.sid } };
  }

  return {
    file,
    of(req) {
      if (results.has(req)) return results.get(req);
      const result = check(req);
      results.set(req, result);
      return result;
    },
    // Overlay's CSRF token for a Relay session (sid): what GET /auth/session gives the admin UI, and
    // what its changes must send in X-SKP-CSRF.
    csrfFor: (sid) => mac(`csrf:${sid}`).toString('base64url'),
  };
}

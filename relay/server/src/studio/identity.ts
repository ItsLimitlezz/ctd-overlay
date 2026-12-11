// Who is asking, for Overlay: Relay Pro's one sign-in (docs/PLAN.md §2, docs/relay-pro/SIGN-IN.md).
// People sign in to Relay; the proxy (proxy.ts) passes who they are to Overlay in a signed header on
// every /studio/ request it forwards over loopback, and Overlay (its managed mode,
// overlay/src/auth/relay-identity.js) takes them as that user: no second sign-in.
//
// The header: `x-relaypro-identity: v1.<payload>.<mac>`
// - payload: base64url of JSON { v: 1, uid, name, role: 'admin' | 'operator', owner, sid, iat, exp,
//   jti, m, p }: Relay's user id, username and role; owner: this user is the one who set Relay Pro up
//   (the earliest admin); sid: a hash of the Relay session (Overlay derives its CSRF token from it);
//   iat/exp: issued and expires, in ms (IDENTITY_TTL_MS apart); jti: 16 random bytes, once only;
//   m and p: the method and the path (with its query) Overlay is asked for, so a header seen once
//   can't be used for another request.
// - mac: base64url of HMAC-SHA256(secret, "v1." + payload).
// - The secret: 32 random bytes (hex) in DATA_DIR/overlay-config/relay-identity.key (0600), made
//   when the Studio first starts and kept; Overlay gets its path in SKP_RELAY_IDENTITY_FILE. Rotate:
//   delete the file and restart Relay Pro.
//
// The proxy strips every incoming x-relaypro-* header (and Relay's session cookie) before it adds
// this one, so a client can never send it itself; Overlay takes it only from a trusted proxy on
// loopback, with a good MAC, in time, once, for the request it names.

import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import type { FastifyRequest } from 'fastify';
import type { User } from '../../../shared/types.js';
import { writeSecretFile } from './internal-link.js';

export const IDENTITY_HEADER = 'x-relaypro-identity';
/** The secret's file name in Overlay's config directory (DATA_DIR/overlay-config). */
export const IDENTITY_SECRET_FILE = 'relay-identity.key';
/** The child's variable that names the secret's file: its presence turns on Overlay's managed mode. */
export const IDENTITY_FILE_ENV = 'SKP_RELAY_IDENTITY_FILE';
/** How long a signed header is good for: one request over loopback, so a few seconds is plenty. */
export const IDENTITY_TTL_MS = 30_000;

export interface IdentityClaims {
  v: 1;
  uid: string;
  name: string;
  role: 'admin' | 'operator';
  owner: boolean;
  sid: string;
  iat: number;
  exp: number;
  jti: string;
  m: string;
  p: string;
}

const b64url = (b: Buffer | string): string => Buffer.from(b).toString('base64url');

/** `v1.<payload>.<mac>` for these claims. */
export function signIdentity(secret: Buffer, claims: IdentityClaims): string {
  const body = `v1.${b64url(JSON.stringify(claims))}`;
  return `${body}.${b64url(crypto.createHmac('sha256', secret).update(body).digest())}`;
}

/** The earliest admin: the person who set Relay Pro up (setup makes the first user, an admin). */
export function ownerIdOf(users: readonly Pick<User, 'id' | 'role' | 'createdAt'>[]): string | null {
  // users.list() is in creation order already (created_at, rowid); a stable sort keeps that order.
  const admins = users.filter((u) => u.role === 'admin');
  return admins.length ? [...admins].sort((a, b) => (a.createdAt < b.createdAt ? -1 : a.createdAt > b.createdAt ? 1 : 0))[0]!.id : null;
}

export function identitySecretFile(configDir: string): string {
  return path.join(configDir, IDENTITY_SECRET_FILE);
}

/** The secret in `file` (64 hex characters), or a new one written there (0600). */
export function ensureIdentitySecret(file: string): Buffer {
  try {
    const text = fs.readFileSync(file, 'utf8').trim();
    if (/^[0-9a-f]{64}$/.test(text)) {
      try {
        fs.chmodSync(file, 0o600);
      } catch {
        /* best effort (Windows) */
      }
      return Buffer.from(text, 'hex');
    }
  } catch {
    /* missing: made below */
  }
  const secret = crypto.randomBytes(32);
  writeSecretFile(file, `${secret.toString('hex')}\n`);
  return secret;
}

export interface StudioIdentity {
  /** The secret's file (SKP_RELAY_IDENTITY_FILE). */
  readonly file: string;
  /** Read (or make) the secret; called before each start of Overlay. */
  ensure(): void;
  /** The identity header for a signed-in user's request to Overlay at `upstreamPath`, or {} when there is none to give. */
  headersFor(req: Pick<FastifyRequest, 'user' | 'authSession' | 'method'>, upstreamPath: string): Record<string, string>;
}

export function createStudioIdentity(opts: { file: string; users: () => readonly Pick<User, 'id' | 'role' | 'createdAt'>[]; now?: () => number }): StudioIdentity {
  const now = opts.now ?? Date.now;
  let secret: Buffer | null = null;
  return {
    file: opts.file,
    ensure() {
      secret = ensureIdentitySecret(opts.file);
    },
    headersFor(req, upstreamPath): Record<string, string> {
      const user = req.user;
      if (!secret || !user || !req.authSession) return {};
      const iat = now();
      const claims: IdentityClaims = {
        v: 1,
        uid: user.id,
        name: user.username,
        role: user.role === 'admin' ? 'admin' : 'operator',
        owner: user.role === 'admin' && ownerIdOf(opts.users()) === user.id,
        // Not the session's own id (that is its cookie's hash): a hash of it, which Overlay can't use.
        sid: crypto.createHash('sha256').update(`relay-pro-studio:${req.authSession.id}`).digest('base64url').slice(0, 32),
        iat,
        exp: iat + IDENTITY_TTL_MS,
        jti: crypto.randomBytes(16).toString('base64url'),
        m: req.method,
        p: upstreamPath,
      };
      return { [IDENTITY_HEADER]: signIdentity(secret, claims) };
    },
  };
}

/** Headers Relay adds to a request it forwards to Overlay (after stripping the client's): the identity on /studio/, nothing elsewhere. */
export function studioRequestHeaders(identity: StudioIdentity | null, req: FastifyRequest, upstreamPath: string, prefix: string | null): Record<string, string> {
  return identity && prefix ? identity.headersFor(req, upstreamPath) : {};
}

// Relay Pro §2: the identity header's parts (identity.ts): the secret's file (made 0600, kept,
// remade when it isn't a secret), the owner (the earliest admin), and what is signed for whom.

import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import type { User } from '../../../shared/types.js';
import type { AuthSessionRecord } from '../services.js';
import { createStudioIdentity, ensureIdentitySecret, IDENTITY_HEADER, ownerIdOf, signIdentity, studioRequestHeaders, type IdentityClaims } from './identity.js';

const dirs: string[] = [];
afterEach(() => {
  for (const d of dirs.splice(0)) fs.rmSync(d, { recursive: true, force: true });
});
const tmp = (): string => {
  const d = fs.mkdtempSync(path.join(os.tmpdir(), 'relay-identity-'));
  dirs.push(d);
  return d;
};

const user = (id: string, role: User['role'], createdAt: string): User => ({ id, username: id, role, totpEnabled: false, createdAt, lastLoginAt: null });
const session: AuthSessionRecord = { id: 'cookie-hash', userId: 'a', csrfToken: 'c', createdAt: '', lastSeenAt: '', expiresAt: '', ip: null, userAgent: null };

const decode = (header: string): IdentityClaims => JSON.parse(Buffer.from(header.split('.')[1]!, 'base64url').toString('utf8')) as IdentityClaims;

describe('the identity secret', () => {
  it('is made once (64 hex, 0600, its directory 0700) and kept; a file that isn\'t one is replaced', () => {
    const file = path.join(tmp(), 'overlay-config', 'relay-identity.key');
    const first = ensureIdentitySecret(file);
    expect(first).toHaveLength(32);
    expect(fs.readFileSync(file, 'utf8').trim()).toBe(first.toString('hex'));
    if (process.platform !== 'win32') {
      expect(fs.statSync(file).mode & 0o777).toBe(0o600);
      expect(fs.statSync(path.dirname(file)).mode & 0o777).toBe(0o700);
      fs.chmodSync(file, 0o644);
    }
    expect(ensureIdentitySecret(file).equals(first)).toBe(true);
    if (process.platform !== 'win32') expect(fs.statSync(file).mode & 0o777).toBe(0o600);
    fs.writeFileSync(file, 'not a secret');
    const next = ensureIdentitySecret(file);
    expect(next.equals(first)).toBe(false);
    expect(fs.readFileSync(file, 'utf8').trim()).toBe(next.toString('hex'));
  });
});

describe('ownerIdOf', () => {
  it('is the earliest admin, whoever else is older', () => {
    expect(ownerIdOf([user('op', 'operator', '2025-01-01'), user('b', 'admin', '2026-03-01'), user('a', 'admin', '2026-01-01')])).toBe('a');
    expect(ownerIdOf([user('op', 'operator', '2025-01-01')])).toBeNull();
    expect(ownerIdOf([])).toBeNull();
  });
});

describe('createStudioIdentity', () => {
  const users = [user('a', 'admin', '2026-01-01'), user('b', 'admin', '2026-02-01'), user('op', 'operator', '2025-01-01')];

  it('signs the user, role, owner, session hash, time, a fresh jti, and the request it is for', () => {
    const file = path.join(tmp(), 'k');
    const identity = createStudioIdentity({ file, users: () => users, now: () => 1_000_000 });
    identity.ensure();
    const secret = Buffer.from(fs.readFileSync(file, 'utf8').trim(), 'hex');
    const h = identity.headersFor({ user: users[0]!, authSession: session, method: 'DELETE' }, '/api/v1/overlays/x?y=1');
    const header = h[IDENTITY_HEADER]!;
    const claims = decode(header);
    expect(claims).toMatchObject({ v: 1, uid: 'a', name: 'a', role: 'admin', owner: true, iat: 1_000_000, exp: 1_030_000, m: 'DELETE', p: '/api/v1/overlays/x?y=1' });
    expect(header).toBe(signIdentity(secret, claims));
    expect(claims.sid).not.toContain('cookie-hash');
    expect(decode(identity.headersFor({ user: users[1]!, authSession: session, method: 'GET' }, '/')[IDENTITY_HEADER]!)).toMatchObject({ role: 'admin', owner: false });
    expect(decode(identity.headersFor({ user: users[2]!, authSession: session, method: 'GET' }, '/')[IDENTITY_HEADER]!)).toMatchObject({ role: 'operator', owner: false });
    const again = decode(identity.headersFor({ user: users[0]!, authSession: session, method: 'DELETE' }, '/api/v1/overlays/x?y=1')[IDENTITY_HEADER]!);
    expect(again.jti).not.toBe(claims.jti);
  });

  it('signs nothing without a signed-in user and session, before the secret is read, or off /studio/', () => {
    const identity = createStudioIdentity({ file: path.join(tmp(), 'k'), users: () => users });
    expect(identity.headersFor({ user: users[0]!, authSession: session, method: 'GET' }, '/')).toEqual({});
    identity.ensure();
    expect(identity.headersFor({ user: null, authSession: null, method: 'GET' }, '/')).toEqual({});
    expect(identity.headersFor({ user: users[0]!, authSession: null, method: 'GET' }, '/')).toEqual({});
    const req = { user: users[0]!, authSession: session, method: 'GET' } as never;
    expect(studioRequestHeaders(identity, req, '/o/x', null)).toEqual({});
    expect(studioRequestHeaders(null, req, '/x', '/studio')).toEqual({});
    expect(Object.keys(studioRequestHeaders(identity, req, '/x', '/studio'))).toEqual([IDENTITY_HEADER]);
  });

  it('a header made with another secret is not the same', () => {
    const claims = decode(createStudioIdentity({ file: path.join(tmp(), 'k'), users: () => users }).headersFor({ user: users[0]!, authSession: session, method: 'GET' }, '/') [IDENTITY_HEADER] ?? 'v1.e30.x');
    expect(signIdentity(crypto.randomBytes(32), claims)).not.toBe(signIdentity(crypto.randomBytes(32), claims));
  });
});

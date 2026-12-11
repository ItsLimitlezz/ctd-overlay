// Relay Pro §2, one sign-in: Overlay's managed mode (auth/relay-identity.js, auth/index.js).
// Relay's signed identity header from its proxy on loopback: taken as the Relay user (made or brought
// up to date by Relay's user id, roles mapped, the one who set Relay Pro up the owner); forged,
// expired, replayed, misdirected and non-proxy headers refused; no setup code; Overlay's own sign-in
// off but the owner's break-glass from the LAN; the CSRF header still asked for; the LAN-only rule
// lifted for signed requests only; API tokens and the local token still working.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createHmac, randomBytes } from 'node:crypto';
import { writeFileSync } from 'node:fs';
import path from 'node:path';
import { startPlatform } from '../src/app.js';
import { createRelayIdentity, IDENTITY_HEADER } from '../src/auth/relay-identity.js';
import { loadConfig } from '../src/config.js';
import { defer, memoryLogger, signedIn, tempDir } from './helpers.js';

const PASSWORD = 'correct horse battery staple';
const OWNER = { uid: '6f1c3a2e-0000-4000-8000-000000000001', name: 'Juan', role: 'admin', owner: true };
const ADMIN = { uid: '6f1c3a2e-0000-4000-8000-000000000002', name: 'sam', role: 'admin', owner: false };
const OPERATOR = { uid: '6f1c3a2e-0000-4000-8000-000000000003', name: 'alex', role: 'operator', owner: false };

function sign(secret, claims) {
  const body = `v1.${Buffer.from(JSON.stringify(claims)).toString('base64url')}`;
  return `${body}.${createHmac('sha256', secret).update(body).digest('base64url')}`;
}

// The claims Relay puts in the header for `who` asking `method path` now.
const claimsFor = (who, method, p, over = {}) => {
  const iat = Date.now();
  return { v: 1, sid: `sid-${who.uid.slice(-8)}-abcdefghij`, ...who, iat, exp: iat + 30_000, jti: randomBytes(16).toString('base64url'), m: method, p, ...over };
};

async function managed(t, { env = {}, managedMode = true } = {}) {
  const root = tempDir(t);
  const secret = randomBytes(32);
  const file = path.join(root, 'relay-identity.key');
  writeFileSync(file, `${secret.toString('hex')}\n`, { mode: 0o600 });
  const config = loadConfig({
    argv: ['--port', '0'],
    env: {
      SKP_DATA_DIR: path.join(root, 'data'), SKP_CONFIG_DIR: path.join(root, 'config'), SKP_EXPOSURE: 'lan', SKP_HOST: '127.0.0.1',
      SKP_TRUST_PROXY: '127.0.0.1,::1', SKP_BASE_PATH: '/studio', ...(managedMode ? { SKP_RELAY_IDENTITY_FILE: file } : {}), ...env,
    },
  });
  const { log, entries } = memoryLogger();
  const platform = await startPlatform(config, { log, scrypt: { N: 1024 } });
  defer(t, () => platform.stop());
  // A request as Relay's proxy sends it: from loopback, forwarded, for the client at `ip`.
  const relay = (who, method, p, { body, headers = {}, claims = {}, ip = '192.168.1.20', header } = {}) => fetch(`${platform.url}${p}`, {
    method,
    headers: {
      'x-forwarded-for': ip, 'x-forwarded-proto': 'https', 'x-forwarded-host': 'overlay.example.com', 'x-forwarded-prefix': '/studio',
      ...(who ? { [IDENTITY_HEADER]: header ?? sign(secret, claimsFor(who, method, p, claims)) } : {}),
      ...(body !== undefined ? { 'content-type': 'application/json' } : {}),
      ...headers,
    },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  return { platform, secret, relay, entries, config };
}

const usersOf = async (platform) => (await (await fetch(`${platform.url}/api/v1/users`, { headers: signedIn(platform) })).json()).items;

test('managed mode: no setup code, Overlay\'s setup is off', async (t) => {
  const { platform, entries } = await managed(t);
  assert.equal(platform.auth.setupCode, undefined);
  assert.equal(platform.auth.managed, true);
  assert.ok(!entries.some((e) => /setup code/i.test(e.msg)), 'Relay\'s setup code is the only one');
  assert.deepEqual(await (await fetch(`${platform.url}/api/v1/setup`)).json(), { needed: false });
  const res = await fetch(`${platform.url}/api/v1/setup`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ code: 'AAAA-BBBB-CCCC', username: 'x', password: PASSWORD }) });
  assert.equal(res.status, 409);
  assert.equal((await res.json()).type, 'https://skp.dev/errors/managed');
  assert.ok(entries.some((e) => e.msg === 'listening' && e.context.managed === 'Relay Pro'));
});

test('a signed request is the Relay user: made on first sight by Relay user id, roles mapped, the first admin the owner', async (t) => {
  const { platform, relay } = await managed(t);
  const seen = {};
  for (const [who, role] of [[OWNER, 'owner'], [ADMIN, 'admin'], [OPERATOR, 'operator']]) {
    const res = await relay(who, 'GET', '/api/v1/auth/session');
    assert.equal(res.status, 200, who.name);
    const body = await res.json();
    assert.equal(body.via, 'relay');
    assert.equal(body.role, role);
    assert.equal(body.managed, true);
    assert.equal(body.user.username, who.name.toLowerCase());
    assert.match(body.csrf, /^[A-Za-z0-9_-]{43}$/);
    seen[who.uid] = body.user.id;
  }
  // Again: the same accounts, none made twice.
  assert.equal((await (await relay(OWNER, 'GET', '/api/v1/auth/session')).json()).user.id, seen[OWNER.uid]);
  const users = await usersOf(platform);
  assert.deepEqual(users.map((u) => [u.username, u.role]).sort(), [['alex', 'operator'], ['juan', 'owner'], ['sam', 'admin']]);
  // Scopes follow the role: an operator can't manage users.
  assert.equal((await relay(OPERATOR, 'GET', '/api/v1/users')).status, 403);
  assert.equal((await relay(ADMIN, 'GET', '/api/v1/users')).status, 403, 'users:admin is the owner\'s');
  assert.equal((await relay(OWNER, 'GET', '/api/v1/users')).status, 200);

  // Relay changes a role: brought up to date when next seen.
  const promoted = await (await relay({ ...OPERATOR, role: 'admin' }, 'GET', '/api/v1/auth/session')).json();
  assert.equal(promoted.role, 'admin');
  assert.equal(promoted.user.id, seen[OPERATOR.uid]);
  // A new name in Relay: the new name here, the same account.
  const renamed = await (await relay({ ...ADMIN, name: 'Sam.Two' }, 'GET', '/api/v1/auth/session')).json();
  assert.deepEqual([renamed.user.id, renamed.user.username], [seen[ADMIN.uid], 'sam.two']);

  // Relay's owner changes (the first admin removed): one owner, Relay's; the old one an admin.
  const moved = await (await relay({ ...ADMIN, name: 'Sam.Two', owner: true }, 'GET', '/api/v1/auth/session')).json();
  assert.equal(moved.role, 'owner');
  const after = await usersOf(platform);
  assert.deepEqual(after.filter((u) => u.role === 'owner').map((u) => u.id), [seen[ADMIN.uid]]);
  assert.equal(after.find((u) => u.id === seen[OWNER.uid]).role, 'admin');
  // An owner Relay no longer calls one is the role Relay gives.
  assert.equal((await (await relay({ ...ADMIN, name: 'Sam.Two', role: 'operator' }, 'GET', '/api/v1/auth/session')).json()).role, 'operator');
});

test('a Relay user whose name another account has gets its own; Overlay\'s owner from before is the first admin\'s', async (t) => {
  const root = tempDir(t);
  // Overlay with its own owner first (its setup, or moved over from regular Overlay)…
  const env = { SKP_DATA_DIR: path.join(root, 'data'), SKP_CONFIG_DIR: path.join(root, 'config'), SKP_EXPOSURE: 'lan', SKP_HOST: '127.0.0.1', SKP_TRUST_PROXY: '127.0.0.1' };
  const { log } = memoryLogger();
  const before = await startPlatform(loadConfig({ argv: ['--port', '0'], env }), { log, scrypt: { N: 1024 } });
  const made = await fetch(`${before.url}/api/v1/setup`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ code: before.auth.setupCode, username: 'juan', password: PASSWORD }) });
  assert.equal(made.status, 201);
  const ownerId = (await made.json()).user.id;
  await fetch(`${before.url}/api/v1/users`, { method: 'POST', headers: signedIn(before, { 'content-type': 'application/json' }), body: JSON.stringify({ username: 'sam', password: PASSWORD, role: 'viewer' }) });
  await before.stop();
  // …then in Relay Pro, managed.
  const secret = randomBytes(32);
  const file = path.join(root, 'relay-identity.key');
  writeFileSync(file, secret.toString('hex'), { mode: 0o600 });
  const platform = await startPlatform(loadConfig({ argv: ['--port', '0'], env: { ...env, SKP_RELAY_IDENTITY_FILE: file } }), { log, scrypt: { N: 1024 } });
  defer(t, () => platform.stop());
  const ask = (who) => fetch(`${platform.url}/api/v1/auth/session`, { headers: { 'x-forwarded-for': '192.168.1.20', [IDENTITY_HEADER]: sign(secret, claimsFor(who, 'GET', '/api/v1/auth/session')) } }).then((r) => r.json());
  const owner = await ask(OWNER);
  assert.deepEqual([owner.user.id, owner.role], [ownerId, 'owner'], 'the owner from before is the Relay owner\'s account');
  const sam = await ask(ADMIN);
  assert.equal(sam.user.username, 'sam-2', 'by Relay user id, never by name: the local "sam" stays its own');
  assert.equal(sam.role, 'admin');
});

test('forged, expired, replayed and misdirected headers are refused, never signed out', async (t) => {
  const { secret, relay, entries } = await managed(t);
  const p = '/api/v1/auth/session';
  const refused = async (res, what) => {
    assert.equal(res.status, 401, what);
    assert.match((await res.json()).detail, /Relay Pro identity isn't valid/, what);
  };
  // Signed with another secret; a MAC that is cut short; a payload changed after signing.
  await refused(await relay(OWNER, 'GET', p, { header: sign(randomBytes(32), claimsFor(OWNER, 'GET', p)) }), 'another secret');
  const good = sign(secret, claimsFor(OWNER, 'GET', p));
  await refused(await relay(OWNER, 'GET', p, { header: good.slice(0, -4) }), 'a short MAC');
  const [v, , mac] = good.split('.');
  const elevated = Buffer.from(JSON.stringify(claimsFor(OPERATOR, 'GET', p, { role: 'admin', owner: true }))).toString('base64url');
  await refused(await relay(OPERATOR, 'GET', p, { header: `${v}.${elevated}.${mac}` }), 'a changed payload');
  await refused(await relay(OWNER, 'GET', p, { header: 'admin' }), 'not a header at all');
  await refused(await relay(OWNER, 'GET', p, { header: `v2.${good.split('.').slice(1).join('.')}` }), 'another version');
  // Out of time: expired, issued in the future, valid for too long.
  const t0 = Date.now();
  await refused(await relay(OWNER, 'GET', p, { claims: { iat: t0 - 60_000, exp: t0 - 30_000 } }), 'expired');
  await refused(await relay(OWNER, 'GET', p, { claims: { iat: t0 + 60_000, exp: t0 + 90_000 } }), 'from the future');
  await refused(await relay(OWNER, 'GET', p, { claims: { iat: t0, exp: t0 + 3_600_000 } }), 'valid for an hour');
  // For another request: another path, another method, another query.
  await refused(await relay(OWNER, 'GET', p, { claims: { p: '/api/v1/overlays' } }), 'another path');
  await refused(await relay(OWNER, 'GET', p, { claims: { m: 'POST' } }), 'another method');
  await refused(await relay(OWNER, 'GET', '/api/v1/users?limit=5', { claims: { p: '/api/v1/users' } }), 'another query');
  // Malformed claims, even signed: an owner who isn't an admin, an unknown role.
  await refused(await relay(OPERATOR, 'GET', p, { claims: { owner: true } }), 'an operator owner');
  await refused(await relay(OWNER, 'GET', p, { claims: { role: 'owner' } }), 'an unknown role');
  // Replayed: the same header twice.
  const once = sign(secret, claimsFor(OWNER, 'GET', p));
  assert.equal((await relay(OWNER, 'GET', p, { header: once })).status, 200);
  await refused(await relay(OWNER, 'GET', p, { header: once }), 'replayed');
  assert.ok(entries.some((e) => /Relay Pro identity header/.test(e.msg) && e.context.reason === 'replayed'));
  assert.ok(!JSON.stringify(entries).includes(once), 'the header itself is never logged');
});

test('the header is taken only from a trusted proxy on loopback', async (t) => {
  const { platform, secret } = await managed(t);
  const p = '/api/v1/auth/session';
  // Straight to this port from this machine, with no forwarding headers: not Relay's proxy.
  const direct = await fetch(`${platform.url}${p}`, { headers: { [IDENTITY_HEADER]: sign(secret, claimsFor(OWNER, 'GET', p)) } });
  assert.equal(direct.status, 401);

  // A peer that isn't loopback (another machine), even one listed as a trusted proxy: refused.
  const relay = createRelayIdentity({ file: '/unused', read: () => secret });
  const req = (remoteAddress, proxied) => ({ method: 'GET', url: p, socket: { remoteAddress }, client: { proxied, ip: '192.168.1.20' }, headers: { [IDENTITY_HEADER]: sign(secret, claimsFor(OWNER, 'GET', p)) } });
  assert.equal(relay.of(req('192.0.2.10', true)).reason, 'not-from-relay');
  assert.equal(relay.of(req('::ffff:198.51.100.7', true)).reason, 'not-from-relay');
  assert.equal(relay.of(req('127.0.0.1', false)).reason, 'not-from-relay');
  assert.equal(relay.of(req('::ffff:127.0.0.1', true)).identity.uid, OWNER.uid, 'loopback as IPv4-mapped IPv6 too');
  // One result per request: checked again (an event stream at its heartbeat), still the same.
  const r = req('127.0.0.1', true);
  assert.equal(relay.of(r).identity.uid, OWNER.uid);
  assert.equal(relay.of(r).identity.uid, OWNER.uid);
  // No header: nothing to say.
  assert.deepEqual(relay.of({ headers: {} }), {});
});

test('outside managed mode the header means nothing', async (t) => {
  const { relay } = await managed(t, { managedMode: false });
  const res = await relay(OWNER, 'GET', '/api/v1/auth/session');
  assert.equal(res.status, 401);
  assert.match((await res.json()).detail, /Sign in first/);
});

test('managed mode needs a loopback trusted proxy', () => {
  assert.throws(() => loadConfig({ argv: [], env: { SKP_DATA_DIR: '/tmp/x/data', SKP_CONFIG_DIR: '/tmp/x/config', SKP_RELAY_IDENTITY_FILE: '/tmp/x/key' } }), /SKP_TRUST_PROXY must include 127\.0\.0\.1/);
  const config = loadConfig({ argv: [], env: { SKP_DATA_DIR: '/tmp/x/data', SKP_CONFIG_DIR: '/tmp/x/config', SKP_TRUST_PROXY: '127.0.0.1', SKP_RELAY_IDENTITY_FILE: '/tmp/x/key' } });
  assert.equal(config.relayIdentityFile, '/tmp/x/key');
});

test('a missing or bad secret file stops the platform at startup', async (t) => {
  const root = tempDir(t);
  for (const content of [undefined, 'not hex']) {
    const file = path.join(root, `key-${content ? 'bad' : 'none'}`);
    if (content) writeFileSync(file, content);
    const config = loadConfig({ argv: ['--port', '0'], env: { SKP_DATA_DIR: path.join(root, 'data'), SKP_CONFIG_DIR: path.join(root, 'config'), SKP_TRUST_PROXY: '127.0.0.1', SKP_RELAY_IDENTITY_FILE: file } });
    await assert.rejects(startPlatform(config, { log: memoryLogger().log }), /identity secret/);
  }
});

test('the LAN-only rule: lifted for a request Relay signed, kept for everything else', async (t) => {
  const { relay } = await managed(t);
  const p = '/api/v1/auth/session';
  const outside = '203.0.113.9';
  // Through Relay from the internet (its tunnel), signed: served.
  assert.equal((await relay(OWNER, 'GET', p, { ip: outside })).status, 200);
  // The same client without Relay's identity, or with a bad one: Overlay's LAN-only 403.
  for (const res of [await relay(null, 'GET', p, { ip: outside }), await relay(OWNER, 'GET', p, { ip: outside, header: sign(randomBytes(32), claimsFor(OWNER, 'GET', p)) })]) {
    assert.equal(res.status, 403);
    assert.match((await res.json()).detail, /local network only/);
  }
  // Overlay pages carry their own keys: no identity, no exception.
  assert.equal((await relay(null, 'GET', '/o/nothing', { ip: outside })).status, 403);
});

test('CSRF: a change through Relay still sends X-SKP-CSRF, derived from the Relay session', async (t) => {
  const { relay } = await managed(t);
  const { csrf } = await (await relay(OWNER, 'GET', '/api/v1/auth/session')).json();
  const change = (headers, who = OWNER) => relay(who, 'PUT', '/api/v1/auth/preferences', { body: { theme: 'dark' }, headers });
  const none = await change({});
  assert.equal(none.status, 403);
  assert.equal((await none.json()).type, 'https://skp.dev/errors/csrf');
  assert.equal((await change({ 'x-skp-csrf': 'nope' })).status, 403);
  // Another Relay session's token (another sid) doesn't do.
  assert.equal((await relay(OWNER, 'PUT', '/api/v1/auth/preferences', { body: { theme: 'dark' }, headers: { 'x-skp-csrf': csrf }, claims: { sid: 'another-session-sid-0000' } })).status, 403);
  assert.equal((await change({ 'x-skp-csrf': csrf })).status, 200);
  // A cross-site page's Origin: refused before anything else.
  assert.equal((await change({ 'x-skp-csrf': csrf, origin: 'https://evil.example' })).status, 403);
});

test('break-glass: the owner signs in on this port from the local network; nobody else, from nowhere else', async (t) => {
  const { platform, relay } = await managed(t);
  // The owner and an admin, seen through Relay; the owner's break-glass password set on the machine.
  const owner = (await (await relay(OWNER, 'GET', '/api/v1/auth/session')).json()).user;
  const admin = (await (await relay(ADMIN, 'GET', '/api/v1/auth/session')).json()).user;
  for (const u of [owner, admin]) {
    const res = await fetch(`${platform.url}/api/v1/users/${u.id}`, { method: 'PATCH', headers: signedIn(platform, { 'content-type': 'application/json' }), body: JSON.stringify({ password: PASSWORD }) });
    assert.equal(res.status, 200, 'the command line sets a password');
  }
  const login = (username, headers = {}) => fetch(`${platform.url}/api/v1/auth/login`, { method: 'POST', headers: { 'content-type': 'application/json', ...headers }, body: JSON.stringify({ username, password: PASSWORD }) });
  // From the internet (a trusted proxy names the client): refused, before any password is looked at.
  const far = await login('juan', { 'x-forwarded-for': '203.0.113.9', 'x-forwarded-proto': 'https' });
  assert.equal(far.status, 403);
  // Nor from an address that is nobody's LAN: Relay Pro's unnamed tunnel visitor (192.0.2.1), 0.0.0.0,
  // reserved ranges and NAT64 (lan mode refuses them first; the sign-in itself refuses them too).
  for (const ip of ['192.0.2.1', '0.0.0.0', '240.0.0.1', '198.18.0.1', '64:ff9b::a00:1']) {
    assert.equal((await login('juan', { 'x-forwarded-for': ip, 'x-forwarded-proto': 'https' })).status, 403, ip);
    await assert.rejects(platform.auth.login({ username: 'juan', password: PASSWORD }, { ip }), { code: 'managed' }, ip);
  }
  // An admin, from the LAN: Overlay's own sign-in is off.
  const notOwner = await login('sam');
  assert.equal(notOwner.status, 403);
  assert.equal((await notOwner.json()).type, 'https://skp.dev/errors/managed');
  // A Relay user made here has no password of its own.
  const operator = (await (await relay(OPERATOR, 'GET', '/api/v1/auth/session')).json()).user;
  assert.equal((await login(operator.username)).status, 401);
  // The owner, from this machine: a session that works on this port.
  const ok = await login('juan');
  assert.equal(ok.status, 200);
  const cookie = ok.headers.get('set-cookie').split(';')[0];
  const session = await (await fetch(`${platform.url}/api/v1/auth/session`, { headers: { cookie } })).json();
  assert.deepEqual([session.via, session.role], ['session', 'owner']);
  // From another LAN address (through a trusted proxy on this machine) too.
  const lan = await fetch(`${platform.url}/api/v1/auth/session`, { headers: { cookie, 'x-forwarded-for': '10.0.0.5', 'x-forwarded-proto': 'http' } });
  assert.equal(lan.status, 200);
  // Not from an address that only looks private.
  for (const ip of ['192.0.2.1', '0.0.0.0']) {
    assert.ok(platform.auth.authenticate({ headers: { cookie }, client: { ip }, socket: { remoteAddress: '127.0.0.1' } }).error, ip);
  }
  // A wrong password is still wrong.
  const wrong = await fetch(`${platform.url}/api/v1/auth/login`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ username: 'juan', password: 'not the password at all' }) });
  assert.equal(wrong.status, 401);
});

test('API tokens and the command line\'s local token keep working; a Relay user makes tokens in the Studio', async (t) => {
  const { platform, relay } = await managed(t);
  const { csrf } = await (await relay(OWNER, 'GET', '/api/v1/auth/session')).json();
  const made = await relay(OWNER, 'POST', '/api/v1/tokens', { body: { name: 'Stream Deck', scopes: ['overlays:read'] }, headers: { 'x-skp-csrf': csrf } });
  assert.equal(made.status, 201);
  const { token } = await made.json();
  assert.match(token, /^skp_pat_/);
  // Straight to this port, and through Relay's proxy (no identity), the token is who is asking.
  const direct = await fetch(`${platform.url}/api/v1/overlays`, { headers: { authorization: `Bearer ${token}` } });
  assert.equal(direct.status, 200);
  const proxied = await relay(null, 'GET', '/api/v1/overlays', { headers: { authorization: `Bearer ${token}` } });
  assert.equal(proxied.status, 200);
  // Its scopes, not more.
  assert.equal((await fetch(`${platform.url}/api/v1/users`, { headers: { authorization: `Bearer ${token}` } })).status, 403);
  // The command line's local token.
  assert.equal((await fetch(`${platform.url}/api/v1/system/health`, { headers: signedIn(platform) })).status, 200);
  // The token is the owner's, listed as theirs.
  const listed = await (await relay(OWNER, 'GET', '/api/v1/tokens')).json();
  assert.deepEqual(listed.items.map((x) => x.name), ['Stream Deck']);
  // The account's password and two-factor are Relay Pro's.
  const pw = await relay(OWNER, 'POST', '/api/v1/auth/password', { body: { current: 'x', password: PASSWORD }, headers: { 'x-skp-csrf': csrf } });
  assert.equal(pw.status, 403);
  assert.equal((await pw.json()).type, 'https://skp.dev/errors/managed');
});

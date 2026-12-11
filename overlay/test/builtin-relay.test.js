// Relay Pro §3: inside Relay Pro, Overlay links to Relay by itself. With SKP_RELAY_INTERNAL_URL and
// SKP_RELAY_INTERNAL_TOKEN_FILE set (Relay's supervisor sets them), one "CTD Relay (built in)"
// connection is made at startup, following every profile with the token from the file: no
// pairing. It can't be deleted or paired, and its connection settings are Relay Pro's; the rest
// is the operator's. A token Relay replaces is read again from the file when Relay refuses the
// old one. Started again, it is the same connection; without the variables it is an ordinary one.
// Against the pretend Relay (fixtures/fake-multistream.mjs).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { writeFileSync } from 'node:fs';
import path from 'node:path';
import { startPlatform } from '../src/app.js';
import { ConfigError, loadConfig } from '../src/config.js';
import { BUILTIN_NAME, BUILTIN_SOURCE } from '../src/connectors/builtin-relay.js';
import { until } from './connector-helpers.js';
import { startFakeMultistream } from './fixtures/fake-multistream.mjs';
import { defer, FIXTURE_TEMPLATES, memoryLogger, signedIn, tempDir } from './helpers.js';

const running = (s) => ['connected', 'degraded'].includes(s);

function configFor(root, env = {}) {
  // lan, with an address OBS reaches it at: the overlays it shares have URLs (as in Relay Pro).
  return loadConfig({ argv: ['--port', '0'], env: { SKP_DATA_DIR: path.join(root, 'data'), SKP_CONFIG_DIR: path.join(root, 'config'), SKP_EXPOSURE: 'lan', SKP_HOST: '127.0.0.1', SKP_HOSTS: '192.0.2.50:4850', ...env } });
}

async function boot(t, config) {
  const { log, entries } = memoryLogger();
  const platform = await startPlatform(config, { log, templateDirs: [FIXTURE_TEMPLATES], connectors: { random: () => 0.5 } });
  let stopped = false;
  const stop = async () => { if (!stopped) { stopped = true; await platform.stop(); } };
  defer(t, stop);
  const H = signedIn(platform, { 'content-type': 'application/json' });
  const api = async (method, p, body, headers = {}) => {
    const r = await fetch(`${platform.url}/api/v1${p}`, { method, headers: { ...H, ...headers }, body: body === undefined ? undefined : JSON.stringify(body) });
    return { status: r.status, body: await r.json().catch(() => null) };
  };
  return { platform, api, stop, entries };
}

async function setup(t) {
  const ms = await startFakeMultistream();
  defer(t, () => ms.close());
  const root = tempDir(t);
  const tokenFile = path.join(root, 'relay-internal.token');
  const token = ms.addToken();
  writeFileSync(tokenFile, `${token}\n`, { mode: 0o600 });
  const env = { SKP_RELAY_INTERNAL_URL: `${ms.url}/api/v1`, SKP_RELAY_INTERNAL_TOKEN_FILE: tokenFile };
  return { ms, root, tokenFile, token, env };
}

const builtins = (platform) => platform.connectors.list().filter((c) => c.source === BUILTIN_SOURCE);

test('config: both variables or neither, Relay\'s API on this machine only', () => {
  const root = '/srv/skp-test';
  const base = { SKP_DATA_DIR: `${root}/data`, SKP_CONFIG_DIR: `${root}/config` };
  const load = (env) => loadConfig({ argv: [], env: { ...base, ...env }, platform: 'linux', home: '/home/x' });
  assert.equal(load({}).relayInternal, undefined);
  assert.deepEqual({ ...load({ SKP_RELAY_INTERNAL_URL: 'http://127.0.0.1:41234/api/v1/', SKP_RELAY_INTERNAL_TOKEN_FILE: '/srv/x/relay-internal.token' }).relayInternal }, { url: 'http://127.0.0.1:41234/api/v1', tokenFile: '/srv/x/relay-internal.token' });
  assert.equal(load({ SKP_RELAY_INTERNAL_URL: 'http://[::1]:41234/api/v1', SKP_RELAY_INTERNAL_TOKEN_FILE: '/t' }).relayInternal.url, 'http://[::1]:41234/api/v1');
  assert.throws(() => load({ SKP_RELAY_INTERNAL_URL: 'http://127.0.0.1:41234/api/v1' }), ConfigError, 'one without the other');
  assert.throws(() => load({ SKP_RELAY_INTERNAL_TOKEN_FILE: '/t' }), ConfigError);
  // Plain HTTP with the token never leaves this machine.
  assert.throws(() => load({ SKP_RELAY_INTERNAL_URL: 'http://192.0.2.10:30080/api/v1', SKP_RELAY_INTERNAL_TOKEN_FILE: '/t' }), /on this machine/);
  assert.throws(() => load({ SKP_RELAY_INTERNAL_URL: 'http://overlay.example.com/api/v1', SKP_RELAY_INTERNAL_TOKEN_FILE: '/t' }), /on this machine/);
  assert.throws(() => load({ SKP_RELAY_INTERNAL_URL: 'http://127.0.0.1:41234/', SKP_RELAY_INTERNAL_TOKEN_FILE: '/t' }), /ending in \/api\/v1/);
  assert.throws(() => load({ SKP_RELAY_INTERNAL_URL: 'ftp://127.0.0.1/api/v1', SKP_RELAY_INTERNAL_TOKEN_FILE: '/t' }), ConfigError);
  assert.throws(() => load({ SKP_RELAY_INTERNAL_URL: 'not a url', SKP_RELAY_INTERNAL_TOKEN_FILE: '/t' }), ConfigError);
});

test('made at startup with no pairing: every profile, overlays in the hub, OBS state as from a paired connection', { timeout: 60000 }, async (t) => {
  const { ms, root, env } = await setup(t);
  const { platform } = await boot(t, configFor(root, env));
  const [c] = builtins(platform);
  assert.ok(c, 'made');
  assert.equal(builtins(platform).length, 1);
  assert.deepEqual([c.name, c.connector, c.builtIn, c.config.baseUrl, c.secretFields], [BUILTIN_NAME, 'ctd-multistream', true, `${ms.url}/api/v1`, ['token']]);
  assert.equal('profile' in c.config, false, 'follows every profile');
  const get = () => platform.connectors.get(c.id);
  await until(() => running(get().health.status) && get().info?.profiles?.length === 2, 8000, 'connected to every profile');
  assert.equal(ms.pairings.length, 0, 'no pairing');
  assert.equal(get().name, BUILTIN_NAME, 'the name it was given stays (not "Relay")');

  // Shares overlays through the hub like a paired connection (CTD OBS reads them from Relay).
  platform.overlays.create({ slug: 'chat', template: { id: 'dev.skp.testbed', version: '1.0.0' }, settings: {}, connections: [c.id] });
  await until(() => ms.registrations.some((r) => r.appId === 'ctd-overlay' && r.body.resources?.length), 8000, 'registered in the hub');

  // OBS recording and streaming (a plugin's, or Relay Pro's OBS webhook's: the same events).
  ms.obsOutput({ appId: 'obs-webhook', output: 'record', state: 'live' });
  const feed = (p) => get().feeds?.find((f) => f.profile === p)?.state || {};
  await until(() => feed('default')['obs.recording'] === true, 5000, 'recording');
  ms.obsOutput({ appId: 'obs-webhook', output: 'record', state: 'stopped' });
  await until(() => feed('default')['obs.recording'] === false, 5000, 'stopped recording');
});

test('built in: no delete, no pairing, its connection settings are Relay Pro\'s; the rest is the operator\'s', { timeout: 60000 }, async (t) => {
  const { root, env } = await setup(t);
  const { platform, api } = await boot(t, configFor(root, env));
  const [c] = builtins(platform);
  const del = await api('DELETE', `/connections/${c.id}`);
  assert.equal(del.status, 409, JSON.stringify(del.body));
  assert.match(del.body.detail, /built into Relay Pro/);
  assert.equal(builtins(platform).length, 1);
  assert.equal((await api('POST', `/connections/${c.id}/authorize`)).status, 422, 'no pairing');

  const now = () => platform.connectors.get(c.id);
  const etag = () => `"${c.id}-r${now().rev}"`;
  for (const body of [
    { config: { ...now().config, baseUrl: 'http://127.0.0.1:1/api/v1' } },
    { config: { ...now().config, profile: 'default' } },
    { config: { ...now().config, tlsFingerprint256: `${'AB:'.repeat(31)}AB` } },
    { secrets: { token: `ctd_pat_${'Z'.repeat(43)}` } },
  ]) {
    const r = await api('PATCH', `/connections/${c.id}`, body, { 'if-match': etag() });
    assert.equal(r.status, 409, JSON.stringify(body));
  }
  // What the settings form sends: the hidden address unchanged, a setting of the operator's changed.
  const ok = await api('PATCH', `/connections/${c.id}`, { name: 'Relay Pro', config: { ...now().config, alerts: false } }, { 'if-match': etag() });
  assert.equal(ok.status, 200, JSON.stringify(ok.body));
  assert.deepEqual([ok.body.name, ok.body.config.alerts, ok.body.builtIn], ['Relay Pro', false, true]);
  // Turned off and on: the operator's.
  assert.equal((await api('PATCH', `/connections/${c.id}`, { enabled: false }, { 'if-match': etag() })).status, 200);
  assert.equal((await api('PATCH', `/connections/${c.id}`, { enabled: true }, { 'if-match': etag() })).status, 200);
});

test('a token Relay replaced is read again from the file when Relay refuses the old one', { timeout: 60000 }, async (t) => {
  const { ms, root, env, token, tokenFile } = await setup(t);
  const { platform, entries } = await boot(t, configFor(root, env));
  const [c] = builtins(platform);
  const get = () => platform.connectors.get(c.id);
  await until(() => running(get().health.status), 8000, 'connected');

  // Relay made a new token (its file rewritten) and the old one is gone: the stream reconnects, is
  // refused, and the connection takes the new one from the file.
  const fresh = ms.addToken();
  writeFileSync(tokenFile, `${fresh}\n`);
  ms.tokens.delete(token);
  ms.dropStreams();
  await until(() => ms.requests.some((r) => r.headers.authorization === `Bearer ${fresh}`), 10000, 'the new token used');
  await until(() => running(get().health.status), 10000, 'connected again');
  assert.equal(platform.connectors.records.secretsOf(platform.connectors.records.get(c.id)).token, fresh);
  assert.ok(!JSON.stringify(entries).includes(fresh) && !JSON.stringify(entries).includes(token), 'no token in the log');
});

test('started again: the same connection, its address brought up to date; without the variables an ordinary one', { timeout: 60000 }, async (t) => {
  const { ms, root, env } = await setup(t);
  const first = await boot(t, configFor(root, env));
  const id = builtins(first.platform)[0].id;
  await first.stop();

  // Relay listens on another loopback port this time (a free port each start).
  const ms2 = await startFakeMultistream();
  defer(t, () => ms2.close());
  for (const [k, v] of ms.tokens) ms2.tokens.set(k, v);
  const second = await boot(t, configFor(root, { ...env, SKP_RELAY_INTERNAL_URL: `${ms2.url}/api/v1` }));
  const list = builtins(second.platform);
  assert.deepEqual(list.map((c) => [c.id, c.config.baseUrl]), [[id, `${ms2.url}/api/v1`]]);
  await until(() => running(second.platform.connectors.get(id).health.status), 8000, 'connected to the new address');
  await second.stop();

  // Overlay on its own (not inside Relay Pro): the connection left is an ordinary one.
  const alone = await boot(t, configFor(root));
  const c = alone.platform.connectors.get(id);
  assert.equal(c.builtIn, undefined);
  assert.equal((await alone.api('DELETE', `/connections/${id}`)).status, 200);
});

// Relay Pro §6 (relay/server/src/moveover/overlay-side.ts): moving over, `relay-pro import` marks
// regular Overlay's paired CTD Relay connection built in (source "relay-pro"), with its token and
// its own address details (Profile, certificate pin) dropped, its cursor and tokens records gone.
// At Relay Pro's first start that connection is the built-in one: the same id, name, settings and
// the overlays bound to it; Relay Pro's address and token; every profile.
test('a paired connection the import marked built in becomes the built-in one, keeping its id, name, settings and bindings', { timeout: 60000 }, async (t) => {
  const { ms, root, env } = await setup(t);
  const old = await boot(t, configFor(root));
  const made = await old.api('POST', '/connections', { connector: 'ctd-multistream', name: 'Relay', config: { baseUrl: 'http://192.0.2.10:30080/api/v1', profile: 'default', chat: false }, secrets: { token: `ctd_pat_${'o'.repeat(43)}` } });
  assert.equal(made.status, 201);
  const id = made.body.id;
  old.platform.overlays.create({ slug: 'takeover', template: { id: 'dev.skp.testbed', version: '1.0.0' }, settings: {}, connections: [`${id}/default`] });
  await old.stop();

  // What the import writes into the copy (applyOverlayLinks).
  const { openStore } = await import('../src/store/index.js');
  const store = openStore({ dataDir: path.join(root, 'data'), backend: 'sqlite', log: memoryLogger().log });
  const doc = store.get('connections', id);
  const data = { ...doc.data, config: { ...doc.data.config }, source: BUILTIN_SOURCE, secretFields: [] };
  delete data.secrets;
  delete data.config.profile;
  delete data.config.tlsFingerprint256;
  store.put('connections', id, data, { ifRev: doc.rev });
  for (const c of ['connection_tokens', 'connection_state']) if (store.get(c, id)) store.delete(c, id);
  store.close();

  const { platform } = await boot(t, configFor(root, env));
  const list = builtins(platform);
  assert.deepEqual(list.map((c) => c.id), [id], 'no second connection is made');
  const c = platform.connectors.get(id);
  assert.deepEqual([c.name, c.builtIn, c.config.baseUrl, c.config.chat, 'profile' in c.config, c.secretFields], ['Relay', true, `${ms.url}/api/v1`, false, false, ['token']]);
  await until(() => running(platform.connectors.get(id).health.status), 8000, 'connected with Relay Pro\'s token');
  assert.equal(ms.pairings.length, 0, 'no pairing');
  assert.deepEqual(platform.overlays.bindingOf(platform.store.list('overlays', { limit: 10 }).find((d) => d.data.slug === 'takeover')), [`${id}/default`]);
});

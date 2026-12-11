// The OBS uplink (docs/API.md §12.3, Relay Pro): a fake CTD OBS plugin dials out to Relay and
// bridges channels to a fake obs-websocket 5 server on 127.0.0.1; a phone on /api/v1/obs/socket
// reaches OBS through it. Relay never connects to the OBS computer and never holds OBS's password.

import crypto from 'node:crypto';
import type { AddressInfo } from 'node:net';
import pino from 'pino';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import WebSocket, { WebSocketServer, type RawData } from 'ws';
import { CSRF_HEADER, SESSION_COOKIE } from '../../../shared/api.js';
import { isLanUpgradePath } from '../tls/http-listener.js';
import { createTunnelListener, type TunnelListener } from '../tunnel/listener.js';
import { createLanHandler } from './lan.js';
import { OBS_RELAY_CLOSE, OBS_SUBPROTOCOL, obsAuthString, obsRelayFor } from './obs-relay.js';
import { DEFAULT_PROFILE_ID } from '../../../shared/types.js';
import {
  cleanReason,
  frame,
  OBS_UPLINK_SUBPROTOCOL,
  ObsUplinks,
  splitFrame,
  UPLINK_CLOSE,
  UPLINK_IDLE_FRAME_BYTES,
  UPLINK_MAX_FRAME_BYTES,
  UPLINK_MAX_UPLINKS,
} from './obs-uplink.js';
import { createTestApi, type TestApi } from './test-helpers.js';

type Msg = { op: number; d: Record<string, unknown> };
const APP_ID = 'ctd-obs-plugin-studio';
const OBS_PASSWORD = 'obs-secret-on-the-obs-pc';

const tick = (ms = 10) => new Promise((r) => setTimeout(r, ms));
async function until(check: () => boolean, ms = 3000): Promise<void> {
  const end = Date.now() + ms;
  while (!check()) {
    if (Date.now() > end) throw new Error('timed out waiting');
    await tick();
  }
}

/** A socket whose messages and close can be awaited in order. */
class Peer {
  private readonly queue: Msg[] = [];
  private readonly waiting: ((m: Msg) => void)[] = [];
  readonly closed: Promise<{ code: number; reason: string }>;
  readonly rejected: Promise<number>;

  constructor(readonly ws: WebSocket) {
    ws.on('message', (data: RawData) => {
      const m = JSON.parse(data.toString()) as Msg;
      const w = this.waiting.shift();
      if (w) w(m);
      else this.queue.push(m);
    });
    this.closed = new Promise((resolve) => ws.on('close', (code, reason) => resolve({ code, reason: reason.toString() })));
    this.rejected = new Promise((resolve) => ws.on('unexpected-response', (_req, res) => resolve(res.statusCode ?? 0)));
    ws.on('error', () => {});
  }

  next(): Promise<Msg> {
    const m = this.queue.shift();
    return m ? Promise.resolve(m) : new Promise((resolve) => this.waiting.push(resolve));
  }

  send(m: Msg): void {
    this.ws.send(JSON.stringify(m));
  }
}

/** A fake OBS (obs-websocket 5 with a password), as in obs-relay.test.ts. */
class FakeObs {
  readonly server: WebSocketServer;
  readonly identifies: Record<string, unknown>[] = [];
  readonly sockets: WebSocket[] = [];
  private readonly salt = crypto.randomBytes(16).toString('base64');

  constructor(
    readonly label: string,
    readonly password: string | null = OBS_PASSWORD,
  ) {
    this.server = new WebSocketServer({ port: 0, host: '127.0.0.1', handleProtocols: (p) => (p.has(OBS_SUBPROTOCOL) ? OBS_SUBPROTOCOL : false) });
    this.server.on('connection', (ws) => {
      this.sockets.push(ws);
      ws.on('error', () => {});
      const challenge = crypto.randomBytes(16).toString('base64');
      const send = (m: Msg) => ws.send(JSON.stringify(m));
      send({ op: 0, d: { obsWebSocketVersion: '5.6.2', rpcVersion: 1, ...(this.password ? { authentication: { challenge, salt: this.salt } } : {}) } });
      ws.on('message', (data) => {
        const m = JSON.parse(data.toString()) as Msg;
        if (m.op === 1) {
          this.identifies.push(m.d);
          if (this.password && m.d.authentication !== obsAuthString(this.password, this.salt, challenge)) {
            ws.close(4009, 'Authentication failed.');
            return;
          }
          send({ op: 2, d: { negotiatedRpcVersion: 1 } });
          send({ op: 5, d: { eventType: 'CurrentProgramSceneChanged', eventIntent: 4, eventData: { sceneName: 'Main' } } });
        } else if (m.op === 6) {
          const responseData =
            m.d.requestType === 'GetVersion'
              ? { obsVersion: '31.1.2', obsWebSocketVersion: '5.6.2', who: this.label }
              : m.d.requestType === 'GetSourceScreenshot'
                ? { imageData: `data:image/jpeg;base64,${'A'.repeat(2 * 1024 * 1024)}` }
                : { echo: m.d.requestId, who: this.label };
          send({ op: 7, d: { requestType: m.d.requestType, requestId: m.d.requestId, requestStatus: { result: true, code: 100 }, responseData } });
        }
      });
    });
  }

  get port(): number {
    return (this.server.address() as AddressInfo).port;
  }

  open(): WebSocket[] {
    return this.sockets.filter((s) => s.readyState === WebSocket.OPEN);
  }

  async ready(): Promise<void> {
    if (!this.server.address()) await new Promise((resolve) => this.server.once('listening', resolve));
  }

  close(): Promise<void> {
    for (const s of this.sockets) s.terminate();
    return new Promise((resolve) => this.server.close(() => resolve()));
  }
}

/**
 * A fake CTD OBS plugin, written from the contract in docs/API.md §12.3: one uplink, a local
 * obs-websocket connection per channel, OBS's challenge answered here with the password read on
 * the OBS computer.
 */
class FakePlugin {
  readonly ws: WebSocket;
  readonly control: Record<string, unknown>[] = [];
  readonly local = new Map<number, WebSocket>();
  readonly opened: Promise<void>;
  readonly closed: Promise<{ code: number; reason: string }>;
  readonly rejected: Promise<number>;
  answerPings = true;

  constructor(
    url: string,
    token: string,
    private readonly obs: { readonly port: number },
    opts: { protocol?: string | null; hello?: boolean } = {},
  ) {
    const protocol = opts.protocol === undefined ? OBS_UPLINK_SUBPROTOCOL : opts.protocol;
    this.ws = new WebSocket(url, protocol ? [protocol] : [], { headers: { authorization: `Bearer ${token}` } });
    this.ws.on('error', () => {});
    this.opened = new Promise((resolve) => this.ws.once('open', () => resolve()));
    this.closed = new Promise((resolve) => this.ws.on('close', (code, reason) => resolve({ code, reason: reason.toString() })));
    this.rejected = new Promise((resolve) => this.ws.on('unexpected-response', (_req, res) => resolve(res.statusCode ?? 0)));
    this.ws.on('open', () => {
      if (opts.hello !== false) this.sendControl({ op: 'hello', v: 1, plugin: '9.9.0', obs: '31.1.2' });
    });
    this.ws.on('close', () => {
      for (const s of this.local.values()) s.close(1000);
      this.local.clear();
    });
    this.ws.on('message', (data: Buffer) => {
      const split = splitFrame(data);
      if (!split) throw new Error('bad frame from Relay');
      const [ch, payload] = split;
      if (ch === 0) this.onControl(JSON.parse(payload.toString()) as Record<string, unknown>);
      else this.toObs(ch, payload);
    });
  }

  sendControl(msg: Record<string, unknown>): void {
    this.ws.send(frame(0, JSON.stringify(msg)), { binary: false });
  }

  private readonly auth = new Map<number, { challenge: string; salt: string } | null>();
  private readonly identified = new Set<number>();

  private onControl(msg: Record<string, unknown>): void {
    this.control.push(msg);
    if (msg.op === 'ping') {
      if (this.answerPings) this.sendControl({ op: 'pong', t: msg.t });
    } else if (msg.op === 'open') {
      const ch = msg.ch as number;
      const local = new WebSocket(`ws://127.0.0.1:${this.obs.port}`, OBS_SUBPROTOCOL);
      local.on('error', () => {});
      this.local.set(ch, local);
      local.on('message', (data: Buffer) => {
        const m = JSON.parse(data.toString()) as Msg;
        if (m.op === 0 && !this.auth.has(ch)) {
          // OBS's Hello: keep the challenge here, pass the Hello on without it.
          this.auth.set(ch, (m.d.authentication as { challenge: string; salt: string } | undefined) ?? null);
          delete m.d.authentication;
          this.ws.send(frame(ch, JSON.stringify(m)), { binary: false });
          return;
        }
        this.ws.send(frame(ch, data), { binary: false });
      });
      local.on('close', (code, reason) => {
        if (this.local.get(ch) !== local) return;
        this.local.delete(ch);
        if (this.ws.readyState === WebSocket.OPEN) this.sendControl({ op: 'close', ch, code, reason: reason.toString() });
      });
    } else if (msg.op === 'close') {
      const local = this.local.get(msg.ch as number);
      this.local.delete(msg.ch as number);
      local?.close(1000);
    }
  }

  private toObs(ch: number, payload: Buffer): void {
    const local = this.local.get(ch);
    if (!local || local.readyState !== WebSocket.OPEN) return;
    if (!this.identified.has(ch)) {
      // The first message on a channel is the Identify: answer OBS's challenge on the OBS computer.
      this.identified.add(ch);
      const m = JSON.parse(payload.toString()) as Msg;
      const auth = this.auth.get(ch);
      if (m.op === 1 && auth) m.d.authentication = obsAuthString(OBS_PASSWORD, auth.salt, auth.challenge);
      local.send(JSON.stringify(m));
      return;
    }
    local.send(payload.toString());
  }

  async welcomed(): Promise<void> {
    await this.opened;
    await until(() => this.control.some((m) => m.op === 'welcome'));
  }
}

let t: TestApi;
let obs: FakeObs;
let port: number;
let pluginToken: string;
let phoneToken: string;
const plugins: FakePlugin[] = [];
const extraObs: FakeObs[] = [];

const register = (token: string, appId = APP_ID, name = 'Studio PC') =>
  t.app.inject({
    method: 'PUT',
    url: `/api/v1/apps/${appId}`,
    headers: { authorization: `Bearer ${token}`, 'content-type': 'application/json' },
    payload: JSON.stringify({ name, kind: 'ctd-obs-plugin' }),
  });

const uplinkUrl = (p = port, appId = APP_ID) => `ws://127.0.0.1:${p}/api/v1/apps/${appId}/obs/uplink`;

function plugin(opts: { token?: string; url?: string; obs?: { readonly port: number }; protocol?: string | null; hello?: boolean } = {}): FakePlugin {
  const p = new FakePlugin(opts.url ?? uplinkUrl(), opts.token ?? pluginToken, opts.obs ?? obs, opts);
  plugins.push(p);
  return p;
}

const phone = (token = phoneToken, p = port) =>
  new Peer(new WebSocket(`ws://127.0.0.1:${p}/api/v1/obs/socket`, OBS_SUBPROTOCOL, { headers: { authorization: `Bearer ${token}` } }));

async function identify(p: Peer): Promise<Msg> {
  const hello = await p.next();
  p.send({ op: 1, d: { rpcVersion: 1, eventSubscriptions: 33 } });
  return hello;
}

beforeEach(async () => {
  t = await createTestApi();
  obs = new FakeObs('uplink');
  await obs.ready();
  await t.app.listen({ port: 0, host: '127.0.0.1' });
  port = (t.app.server.address() as AddressInfo).port;
  pluginToken = t.token(['apps:write', 'obs:write'], 'CTD OBS plugin');
  phoneToken = t.token(['chat:read', 'status:read', 'obs:control'], 'CTD Live mobile (iPhone)');
  expect((await register(pluginToken)).statusCode).toBe(200);
  // Nothing set up for dialling: no address, no password. Only the uplink can reach OBS.
  await obsRelayFor(t.services).configure({ host: null, port: 4455, password: null });
});
afterEach(async () => {
  for (const p of plugins.splice(0)) p.ws.terminate();
  await t.close();
  await obs.close();
  for (const o of extraObs.splice(0)) await o.close();
});

describe('GET /api/v1/apps/{appId}/obs/uplink', () => {
  it('phone → Relay → uplink → OBS and back; OBS’s password is only on the OBS computer', async () => {
    const relay = obsRelayFor(t.services);
    const p = plugin();
    await p.welcomed();
    expect(p.control.find((m) => m.op === 'welcome')).toEqual({ op: 'welcome', v: 1, pingIntervalMs: 10_000, timeoutMs: 30_000, maxChannels: 32 });

    const status = await relay.status();
    expect(status).toMatchObject({ via: 'uplink', hasPassword: false, uplinks: [{ appId: APP_ID, name: 'Studio PC', profileId: null, pluginVersion: '9.9.0', obsVersion: '31.1.2' }] });

    const ph = phone();
    // The phone's experience is unchanged: OBS's own Hello, without a challenge.
    expect(await identify(ph)).toEqual({ op: 0, d: { obsWebSocketVersion: '5.6.2', rpcVersion: 1 } });
    expect(await ph.next()).toEqual({ op: 2, d: { negotiatedRpcVersion: 1 } });
    expect((await ph.next()).d.eventType).toBe('CurrentProgramSceneChanged');
    // OBS got the phone's Identify with the challenge answered by the plugin.
    expect(obs.identifies).toEqual([{ rpcVersion: 1, eventSubscriptions: 33, authentication: expect.any(String) }]);

    // A 2 MB screenshot comes back whole (larger than the 1 MB frames other WebSockets may send).
    ph.send({ op: 6, d: { requestType: 'GetSourceScreenshot', requestId: 'r1', requestData: { sourceName: 'Main', imageFormat: 'jpg' } } });
    const res = await ph.next();
    expect(res.d.requestId).toBe('r1');
    expect(String((res.d.responseData as { imageData: string }).imageData).length).toBeGreaterThan(2 * 1024 * 1024);
    expect((await relay.status()).uplinks[0]!.sessions).toBe(1);

    // Relay holds no OBS password at all, and the audit log never saw one.
    expect(await t.services.repos.secrets.scoped('obs-relay').get('password')).toBeNull();
    expect(JSON.stringify(t.repos.audit.list({ limit: 50 }))).not.toContain(OBS_PASSWORD);

    // The phone leaves: the plugin is told to close its socket to OBS.
    ph.ws.close();
    await ph.closed;
    await until(() => p.control.some((m) => m.op === 'close') && obs.open().length === 0);
    expect((await relay.status()).uplinks[0]!.sessions).toBe(0);
  });

  it('carries two sessions at once (two phones, and Relay’s own Test connection)', async () => {
    const relay = obsRelayFor(t.services);
    await plugin().welcomed();
    const a = phone();
    const b = phone(t.token(['obs:control'], 'CTD Live mobile (iPad)'));
    await Promise.all([identify(a), identify(b)]);
    for (const ph of [a, b]) {
      expect((await ph.next()).op).toBe(2);
      await ph.next(); // the scene event
    }
    expect(obs.open()).toHaveLength(2);
    // Interleaved requests come back on the right session.
    a.send({ op: 6, d: { requestType: 'Echo', requestId: 'from-a' } });
    b.send({ op: 6, d: { requestType: 'Echo', requestId: 'from-b' } });
    a.send({ op: 6, d: { requestType: 'Echo', requestId: 'from-a-2' } });
    expect([(await a.next()).d.requestId, (await a.next()).d.requestId]).toEqual(['from-a', 'from-a-2']);
    expect((await b.next()).d.requestId).toBe('from-b');

    // Test connection opens a third channel alongside, over the uplink.
    expect(await relay.test()).toEqual({
      ok: true,
      via: 'uplink',
      host: null,
      port: null,
      uplink: { appId: APP_ID, name: 'Studio PC' },
      obsVersion: '31.1.2',
      obsWebSocketVersion: '5.6.2',
    });
    // Both phones are still fine.
    a.send({ op: 6, d: { requestType: 'Echo', requestId: 'still-a' } });
    expect((await a.next()).d.requestId).toBe('still-a');
    a.ws.close();
    b.ws.close();
  });

  it('the uplink dropping mid-session ends the phone’s session cleanly (4103), then dialling is the fallback', async () => {
    const relay = obsRelayFor(t.services);
    const p = plugin();
    await p.welcomed();
    const ph = phone();
    await identify(ph);
    expect((await ph.next()).op).toBe(2);
    await ph.next();

    p.ws.terminate(); // the OBS computer goes offline: no close frame
    expect(await ph.closed).toEqual({ code: OBS_RELAY_CLOSE.obsClosed, reason: expect.stringContaining('CTD OBS plugin') });
    await until(() => relay.uplinks.list().length === 0);
    expect((await relay.status()).sessions).toBe(0);
    expect((await relay.status()).via).toBeNull(); // nothing to dial either

    // A phone now gets the usual "not set up" answer instead of hanging.
    expect((await phone().closed).code).toBe(OBS_RELAY_CLOSE.notConfigured);
  });

  it('OBS closing on the OBS computer reaches the phone with OBS’s own code', async () => {
    const p = plugin();
    await p.welcomed();
    const ph = phone();
    await identify(ph);
    await ph.next();
    obs.open()[0]!.close(4012, 'Stopping.');
    expect(await ph.closed).toEqual({ code: 4012, reason: 'Stopping.' });
    // The uplink itself stays up for the next phone.
    expect(obsRelayFor(t.services).uplinks.list()).toHaveLength(1);
  });

  it('a plugin that can’t reach OBS, or whose OBS rejects its password, gives the phone a reason to show', async () => {
    const relay = obsRelayFor(t.services);
    // OBS's WebSocket server is off: the plugin's local connect fails and it says so.
    const off = new FakeObs('off');
    await off.ready();
    const offPort = off.port;
    await off.close();
    const p = plugin({ obs: { port: offPort } });
    await p.welcomed();
    const ph = phone();
    expect(await ph.closed).toEqual({ code: OBS_RELAY_CLOSE.unreachable, reason: expect.any(String) });

    // Wrong password on the OBS computer: OBS closes with 4009 during Identify.
    const wrong = new FakeObs('wrong', 'another-password');
    extraObs.push(wrong);
    await wrong.ready();
    const q = plugin({ obs: wrong }); // replaces the first plugin's uplink (same app id)
    await q.welcomed();
    expect(await p.closed).toEqual({ code: UPLINK_CLOSE.replaced, reason: expect.stringContaining('replaced') });
    const ph2 = phone();
    await identify(ph2);
    expect(await ph2.closed).toEqual({ code: OBS_RELAY_CLOSE.authFailed, reason: expect.stringContaining('CTD OBS plugin') });
    expect((await relay.test()).ok).toBe(false);
  });

  it('refuses the wrong or another app’s token, and needs the subprotocol', async () => {
    // No token, an unknown one, a phone's token (obs:control is not obs:write).
    expect(await plugin({ token: '' }).rejected).toBe(401);
    expect(await plugin({ token: 'ctd_pat_' + 'x'.repeat(43) }).rejected).toBe(401);
    expect(await plugin({ token: phoneToken }).rejected).toBe(403);
    // A token with obs:write that didn't register this app id.
    const other = t.token(['apps:write', 'obs:write'], 'another plugin');
    expect(await plugin({ token: other }).rejected).toBe(409);
    // An app id nobody registered.
    expect(await plugin({ url: uplinkUrl(port, 'nobody-here') }).rejected).toBe(404);
    // No subprotocol.
    expect(await plugin({ protocol: null }).rejected).toBe(400);
    expect(obsRelayFor(t.services).uplinks.list()).toEqual([]);
  });

  it('drops the uplink when its app is removed or its token revoked', async () => {
    const relay = obsRelayFor(t.services);
    let p = plugin();
    await p.welcomed();
    const ph = phone();
    await identify(ph);
    await ph.next();
    t.apps.remove(APP_ID); // the plugin disconnected in Settings → API
    expect((await p.closed).code).toBe(UPLINK_CLOSE.revoked);
    expect((await ph.closed).code).toBe(OBS_RELAY_CLOSE.obsClosed);

    expect((await register(pluginToken)).statusCode).toBe(200);
    p = plugin();
    await p.welcomed();
    const id = t.repos.apiTokens.list().find((tk) => tk.name === 'CTD OBS plugin')!.id;
    const res = await t.app.inject({ method: 'DELETE', url: `/api/tokens/${id}`, headers: await adminHeaders() });
    expect(res.statusCode, res.body).toBe(200);
    expect((await p.closed).code).toBe(UPLINK_CLOSE.revoked);
    expect(relay.uplinks.list()).toEqual([]);
  });

  it('a plugin that sends no hello, or breaks the framing, is closed with 4302', async () => {
    const silent = plugin({ hello: false });
    await silent.opened;
    silent.ws.send('not framed');
    expect((await silent.closed).code).toBe(UPLINK_CLOSE.protocol);
    const binary = plugin();
    await binary.welcomed();
    binary.ws.send(Buffer.from('0 {}'), { binary: true });
    expect((await binary.closed).code).toBe(UPLINK_CLOSE.protocol);
  });

  it('answers the plugin’s own pings', async () => {
    const p = plugin();
    await p.welcomed();
    p.sendControl({ op: 'ping', t: 42 });
    await until(() => p.control.some((m) => m.op === 'pong'));
    expect(p.control.find((m) => m.op === 'pong')).toEqual({ op: 'pong', t: 42 });
  });

  it('PUT …/obs-websocket says whether the uplink is up, and password: null takes back a shared password', async () => {
    const relay = obsRelayFor(t.services);
    const put = (body: unknown) =>
      t.app.inject({ method: 'PUT', url: `/api/v1/apps/${APP_ID}/obs-websocket`, headers: { authorization: `Bearer ${pluginToken}`, 'content-type': 'application/json' }, payload: JSON.stringify(body) });
    // An older plugin shared its password; the updated one takes it back.
    expect((await put({ enabled: true, port: 4455, authRequired: true, password: 'old-share' })).json()).toMatchObject({ hasPassword: true, uplink: false });
    const p = plugin();
    await p.welcomed();
    const res = await put({ enabled: true, port: 4455, authRequired: true, password: null, addresses: ['192.0.2.40'] });
    expect(res.json()).toMatchObject({ hasPassword: false, uplink: true });
    expect(await t.services.repos.secrets.scoped('obs-relay').get('password')).toBeNull();
    expect(t.repos.audit.list({ limit: 1 })[0]!.detail).toContain('password forgotten');
    expect((await relay.status()).via).toBe('uplink');
  });
});

describe('what one token can hold (memory)', () => {
  it('one live uplink per token: a second app id of the same token replaces the first (4300)', async () => {
    const relay = obsRelayFor(t.services);
    expect((await register(pluginToken, 'ctd-obs-plugin-second', 'Second PC')).statusCode).toBe(200);
    const first = plugin();
    await first.welcomed();
    const second = plugin({ url: uplinkUrl(port, 'ctd-obs-plugin-second') });
    await second.welcomed();
    expect(await first.closed).toEqual({ code: UPLINK_CLOSE.replaced, reason: expect.stringContaining('same token') });
    expect(relay.uplinks.list().map((u) => u.owner.appId)).toEqual(['ctd-obs-plugin-second']);
  });

  it(`at most ${UPLINK_MAX_UPLINKS} uplinks at once: the next is refused (429) until one goes; a reconnect replaces its own`, async () => {
    const relay = obsRelayFor(t.services);
    const tokens = [pluginToken];
    for (let i = 1; i < UPLINK_MAX_UPLINKS + 1; i++) {
      const token = t.token(['apps:write', 'obs:write'], `plugin ${i}`);
      expect((await register(token, `ctd-obs-plugin-pc${i}`, `PC ${i}`)).statusCode).toBe(200);
      tokens.push(token);
    }
    const url = (i: number) => (i === 0 ? uplinkUrl() : uplinkUrl(port, `ctd-obs-plugin-pc${i}`));
    const up: FakePlugin[] = [];
    for (let i = 0; i < UPLINK_MAX_UPLINKS; i++) {
      up.push(plugin({ token: tokens[i]!, url: url(i) }));
      await up[i]!.welcomed();
    }
    expect(relay.uplinks.list()).toHaveLength(UPLINK_MAX_UPLINKS);
    expect(await plugin({ token: tokens[UPLINK_MAX_UPLINKS]!, url: url(UPLINK_MAX_UPLINKS) }).rejected).toBe(429);
    // The same plugin reconnecting takes its own place.
    const again = plugin({ token: tokens[0]!, url: url(0) });
    await again.welcomed();
    expect((await up[0]!.closed).code).toBe(UPLINK_CLOSE.replaced);
    // One goes: there is room again.
    up[1]!.ws.close(1000);
    await until(() => relay.uplinks.list().length === UPLINK_MAX_UPLINKS - 1);
    await plugin({ token: tokens[UPLINK_MAX_UPLINKS]!, url: url(UPLINK_MAX_UPLINKS) }).welcomed();
    expect(relay.uplinks.list()).toHaveLength(UPLINK_MAX_UPLINKS);
  });

  it('accept() itself refuses past the cap (4304), for an upgrade that raced the check', async () => {
    const uplinks = new ObsUplinks({ log: pino({ level: 'silent' }) });
    const server = new WebSocketServer({ port: 0, host: '127.0.0.1' });
    await new Promise((r) => server.once('listening', r));
    let n = 0;
    server.on('connection', (ws) => {
      n++;
      uplinks.accept(ws, { appId: `p${n}`, tokenId: `t${n}`, name: 'P', profileId: null });
    });
    const sockets: FakePlugin[] = [];
    for (let i = 0; i <= UPLINK_MAX_UPLINKS; i++) {
      sockets.push(new FakePlugin(`ws://127.0.0.1:${(server.address() as AddressInfo).port}`, 'x', obs));
      plugins.push(sockets[i]!);
      await sockets[i]!.opened;
    }
    expect((await sockets[UPLINK_MAX_UPLINKS]!.closed).code).toBe(UPLINK_CLOSE.full);
    await until(() => uplinks.list().length === UPLINK_MAX_UPLINKS);
    uplinks.closeAll();
    await new Promise((r) => server.close(() => r(undefined)));
  });

  it('frames over 1 MB only while a session is open (OBS screenshots), and for a moment after', async () => {
    const uplinks = new ObsUplinks({ log: pino({ level: 'silent' }), idleAfterMs: 100 });
    const server = new WebSocketServer({ port: 0, host: '127.0.0.1' });
    await new Promise((r) => server.once('listening', r));
    server.on('connection', (ws) => uplinks.accept(ws, { appId: 'p', tokenId: 't', name: 'P', profileId: null }));
    const big = (ch: number) => frame(ch, JSON.stringify({ op: 5, d: { pad: 'A'.repeat(2 * 1024 * 1024) } }));
    try {
      const p = new FakePlugin(`ws://127.0.0.1:${(server.address() as AddressInfo).port}`, 'x', obs);
      plugins.push(p);
      await p.welcomed();
      const uplink = uplinks.get('p')!;
      expect(uplink.frameCap()).toBe(UPLINK_IDLE_FRAME_BYTES);
      const { socket: ch } = await uplink.openChannel(2000);
      expect(uplink.frameCap()).toBe(UPLINK_MAX_FRAME_BYTES);
      const got = new Promise<Buffer>((resolve) => ch.once('message', (m: Buffer) => resolve(m)));
      p.ws.send(big(ch.id), { binary: false });
      expect((await got).length).toBeGreaterThan(2 * 1024 * 1024);
      // The session ends: a 2 MB answer already on its way still arrives (dropped), then 1 MB again.
      ch.close(1000, '');
      expect(uplink.frameCap()).toBe(UPLINK_MAX_FRAME_BYTES);
      p.ws.send(big(ch.id), { binary: false });
      await until(() => uplink.frameCap() === UPLINK_IDLE_FRAME_BYTES);
      expect(uplinks.get('p')).not.toBeNull();
      // With no session open, a frame over 1 MB ends the uplink (ws: 1009), whatever it says.
      p.sendControl({ op: 'pong', t: 'A'.repeat(UPLINK_IDLE_FRAME_BYTES) });
      expect((await p.closed).code).toBe(1009);
      await until(() => uplinks.get('p') === null);
    } finally {
      uplinks.closeAll();
      await new Promise((r) => server.close(() => r(undefined)));
    }
  });

  it('a frame for a channel Relay never opened, or a control message over 64 KB, closes the uplink (4302); one for a closed channel is dropped', async () => {
    const made = plugin();
    await made.welcomed();
    made.ws.send(frame(7, '{"op":0,"d":{}}'), { binary: false });
    expect(await made.closed).toEqual({ code: UPLINK_CLOSE.protocol, reason: expect.stringContaining('never opened') });

    const big = plugin();
    await big.welcomed();
    big.sendControl({ op: 'pong', t: 'A'.repeat(64 * 1024) });
    expect((await big.closed).code).toBe(UPLINK_CLOSE.protocol);

    // A frame that crossed Relay's close of its channel: dropped, the uplink stays.
    const relay = obsRelayFor(t.services);
    const p = plugin();
    await p.welcomed();
    const ph = phone();
    await identify(ph);
    await ph.next();
    ph.ws.close();
    await until(() => p.control.some((m) => m.op === 'close'));
    p.ws.send(frame(1, '{"op":5,"d":{"eventType":"Late"}}'), { binary: false });
    p.sendControl({ op: 'ping', t: 1 });
    await until(() => p.control.some((m) => m.op === 'pong'));
    expect(relay.uplinks.list()).toHaveLength(1);
  });
});

describe('uplink first, dialling as the fallback', () => {
  let lan: FakeObs;
  beforeEach(async () => {
    lan = new FakeObs('dialled', 'lan-password');
    extraObs.push(lan);
    await lan.ready();
  });

  it('without an uplink, Relay dials OBS as before (a plugin that has not updated)', async () => {
    const relay = obsRelayFor(t.services);
    await relay.configure({ host: '127.0.0.1', port: lan.port, password: 'lan-password' });
    expect((await relay.status()).via).toBe('dial');
    const ph = phone();
    await identify(ph);
    expect((await ph.next()).op).toBe(2);
    expect(lan.open()).toHaveLength(1);
    expect(obs.sockets).toHaveLength(0);
    expect(await relay.test()).toMatchObject({ ok: true, via: 'dial', host: '127.0.0.1', port: lan.port, uplink: null });
    ph.ws.close();
  });

  it('with both, the uplink wins, even over an address typed in Settings', async () => {
    const relay = obsRelayFor(t.services);
    await relay.configure({ host: '127.0.0.1', port: lan.port, password: 'lan-password' });
    await plugin().welcomed();
    expect((await relay.status()).via).toBe('uplink');
    const ph = phone();
    await identify(ph);
    expect((await ph.next()).op).toBe(2);
    await ph.next();
    ph.send({ op: 6, d: { requestType: 'Echo', requestId: 'which' } });
    expect(((await ph.next()).d.responseData as { who: string }).who).toBe('uplink');
    expect(lan.sockets).toHaveLength(0); // Relay never dialled
    expect((await relay.test()).via).toBe('uplink');
    ph.ws.close();
  });

  it('a phone limited to a profile never uses another profile’s plugin (it dials instead)', async () => {
    const relay = obsRelayFor(t.services);
    const club = t.addProfile('Club');
    const studio = t.addProfile('Studio');
    const clubPlugin = t.token(['apps:write', 'obs:write'], 'Club plugin', club.id);
    expect((await register(clubPlugin, 'ctd-obs-plugin-club', 'Club PC')).statusCode).toBe(200);
    // Replace the every-profile plugin from beforeEach: only the Club one has an uplink.
    await plugin({ token: clubPlugin, url: uplinkUrl(port, 'ctd-obs-plugin-club') }).welcomed();
    await relay.configure({ host: '127.0.0.1', port: lan.port, password: 'lan-password' });

    const clubPhone = phone(t.token(['obs:control'], 'club phone', club.id));
    await identify(clubPhone);
    expect((await clubPhone.next()).op).toBe(2);
    expect(obs.open()).toHaveLength(1);

    const studioPhone = phone(t.token(['obs:control'], 'studio phone', studio.id));
    await identify(studioPhone);
    expect((await studioPhone.next()).op).toBe(2);
    expect(lan.open()).toHaveLength(1);
    clubPhone.ws.close();
    studioPhone.ws.close();
  });

  it('an every-profile phone never uses a profile-limited plugin (it dials), but does use the default profile\'s', async () => {
    const relay = obsRelayFor(t.services);
    const club = t.addProfile('Club');
    const clubPlugin = t.token(['apps:write', 'obs:write'], 'Club plugin', club.id);
    expect((await register(clubPlugin, 'ctd-obs-plugin-club', 'Club PC')).statusCode).toBe(200);
    await plugin({ token: clubPlugin, url: uplinkUrl(port, 'ctd-obs-plugin-club') }).welcomed();
    await relay.configure({ host: '127.0.0.1', port: lan.port, password: 'lan-password' });
    expect(relay.uplinks.pick(null)).toBeNull();

    const everyProfile = phone();
    await identify(everyProfile);
    expect((await everyProfile.next()).op).toBe(2);
    expect(lan.open()).toHaveLength(1);
    expect(obs.open()).toHaveLength(0);
    everyProfile.ws.close();

    // The default profile's plugin serves it.
    const defaultPlugin = t.token(['apps:write', 'obs:write'], 'Default plugin', DEFAULT_PROFILE_ID);
    expect((await register(defaultPlugin, 'ctd-obs-plugin-main', 'Main PC')).statusCode).toBe(200);
    await plugin({ token: defaultPlugin, url: uplinkUrl(port, 'ctd-obs-plugin-main') }).welcomed();
    expect(relay.uplinks.pick(null)?.owner.appId).toBe('ctd-obs-plugin-main');
    const again = phone();
    await identify(again);
    expect((await again.next()).op).toBe(2);
    expect(obs.open()).toHaveLength(1);
    again.ws.close();
  });
});

describe('front doors', () => {
  let tunnel: TunnelListener;
  afterEach(async () => {
    // Upgraded sockets aren't the listener's any more: end them first, or close() waits on them.
    for (const p of plugins.splice(0)) p.ws.terminate();
    await tunnel?.close();
  });

  it('works through the Cloudflare tunnel listener (internet traffic, token only)', async () => {
    tunnel = createTunnelListener({ port: 0, handler: () => createLanHandler(t.app), log: pino({ level: 'silent' }) });
    const tport = await tunnel.listen();
    const p = new FakePlugin(uplinkUrl(tport), pluginToken, obs);
    plugins.push(p);
    // Cloudflare's headers can't be added by ws here, but nothing on this path asks where the request came from.
    await p.welcomed();
    const ph = phone(phoneToken, tport);
    await identify(ph);
    expect((await ph.next()).op).toBe(2);
    ph.ws.terminate();
    // Without a token the tunnel gets nowhere either.
    const anonymous = new FakePlugin(uplinkUrl(tport), '', obs);
    plugins.push(anonymous);
    expect(await anonymous.rejected).toBe(401);
  });

  it('LAN plugins may open it over the plain-HTTP port; other paths stay off it', () => {
    expect(isLanUpgradePath('/api/v1/apps/ctd-obs-plugin-studio/obs/uplink')).toBe(true);
    expect(isLanUpgradePath('/api/v1/apps/../obs/uplink')).toBe(false);
    expect(isLanUpgradePath('/api/v1/apps/Studio/obs/uplink')).toBe(false);
    expect(isLanUpgradePath('/api/v1/apps/x/obs/uplink/more')).toBe(false);
  });
});

describe('liveness', () => {
  it('drops an uplink that stops answering within the timeout, and its sessions end', async () => {
    const uplinks = new ObsUplinks({ log: pino({ level: 'silent' }), pingIntervalMs: 40, timeoutMs: 150, helloTimeoutMs: 1000 });
    const server = new WebSocketServer({ port: 0, host: '127.0.0.1' });
    await new Promise((r) => server.once('listening', r));
    server.on('connection', (ws) => uplinks.accept(ws, { appId: 'p', tokenId: 't', name: 'P', profileId: null }));
    const p = new FakePlugin(`ws://127.0.0.1:${(server.address() as AddressInfo).port}`, 'x', obs);
    plugins.push(p);
    await p.welcomed();
    const uplink = uplinks.get('p')!;
    const { socket: ch } = await uplink.openChannel(1000);
    const ended = new Promise<number>((resolve) => ch.on('close', (code: number) => resolve(code)));
    await until(() => p.control.some((m) => m.op === 'ping'));
    // Pinged and answered: still up after more than the timeout.
    await tick(250);
    expect(uplinks.get('p')).not.toBeNull();
    // The plugin goes quiet (no pongs, no frames, and the socket stays open).
    p.answerPings = false;
    const started = Date.now();
    expect(await ended).toBe(OBS_RELAY_CLOSE.obsClosed);
    expect(Date.now() - started).toBeLessThan(1000);
    expect(uplinks.get('p')).toBeNull();
    uplinks.closeAll();
    await new Promise((r) => server.close(() => r(undefined)));
  });
});

describe('framing helpers', () => {
  it('splits "<channel> <payload>" and nothing else', () => {
    expect(splitFrame(Buffer.from('0 {"op":"hello"}'))).toEqual([0, Buffer.from('{"op":"hello"}')]);
    expect(splitFrame(Buffer.from('17 {"op":6}'))).toEqual([17, Buffer.from('{"op":6}')]);
    for (const bad of ['{"op":0}', ' 1 {}', '01 {}', '-1 {}', '1.5 {}', 'a {}', '12345678901 {}']) expect(splitFrame(Buffer.from(bad))).toBeNull();
    expect(frame(3, '{"op":1}').toString()).toBe('3 {"op":1}');
  });

  it('cleans close reasons from the plugin', () => {
    expect(cleanReason('fine', 'x')).toBe('fine');
    expect(cleanReason('a\nb', 'x')).toBe('a b');
    expect(cleanReason(42, 'fallback')).toBe('fallback');
    expect(Buffer.byteLength(cleanReason('é'.repeat(200), 'x'))).toBeLessThanOrEqual(123);
  });
});

/** A signed-in admin's cookie and CSRF token, for the web UI's own routes. */
async function adminHeaders(): Promise<Record<string, string>> {
  const user = t.repos.users.list().find((u) => u.username === 'admin') ?? t.repos.users.create({ username: 'admin', passwordHash: 'x', role: 'admin' });
  const { record, token } = t.repos.authSessions.create(user.id, { ip: null, userAgent: null });
  return { cookie: `${SESSION_COOKIE}=${token}`, [CSRF_HEADER]: record.csrfToken, host: 'relay.example.com' };
}

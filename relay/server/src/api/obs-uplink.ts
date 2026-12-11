// OBS uplink (docs/API.md §12.3, Relay Pro): the CTD OBS plugin dials OUT to Relay and keeps one
// WebSocket open, so Relay reaches OBS without ever connecting to the OBS computer (no port opened
// or forwarded there, OBS on any network).
//
//   phone ──wss /api/v1/obs/socket──▶ Relay ◀──wss /api/v1/apps/{appId}/obs/uplink── CTD OBS plugin ──ws──▶ OBS 127.0.0.1:4455
//
// One uplink carries any number of obs-websocket sessions ("channels"), multiplexed by a number in
// front of every text frame: `<channel> <payload>`. Channel 0 is the control channel (small JSON
// messages); every other channel carries one obs-websocket 5 session, one message per frame,
// byte for byte as OBS and the phone send them. Relay opens a channel per session (`open`), the
// plugin connects to OBS on 127.0.0.1 for it and answers OBS's authentication challenge itself, so
// OBS's password never leaves the OBS computer.

import { EventEmitter } from 'node:events';
import type { Logger } from 'pino';
import WebSocket, { type RawData } from 'ws';
import type { ObsUplinkInfo } from '../../../shared/api.js';
import { DEFAULT_PROFILE_ID } from '../../../shared/types.js';

/** The subprotocol the plugin must offer (versioned: a v2 framing gets a new name). */
export const OBS_UPLINK_SUBPROTOCOL = 'ctd-obs-uplink.1';
/** Relay sends a control `ping` this often. */
export const UPLINK_PING_INTERVAL_MS = 10_000;
/** An uplink silent this long (no frame of any kind, pongs included) is dead: Relay drops it. */
export const UPLINK_TIMEOUT_MS = 30_000;
/** The plugin's `hello` must arrive this soon after the upgrade. */
export const UPLINK_HELLO_TIMEOUT_MS = 10_000;
/** Sessions at once on one uplink. */
export const UPLINK_MAX_CHANNELS = 32;
/** Largest frame the plugin may send while a session is open on its uplink (OBS screenshots); the phone's own frames stay at 1 MB. */
export const UPLINK_MAX_FRAME_BYTES = 64 * 1024 * 1024;
/** Largest frame the plugin may send while no session is open (control messages only, and what crosses a close): every other WebSocket's limit. */
export const UPLINK_IDLE_FRAME_BYTES = 1024 * 1024;
/** How long the large frame limit stays after the last session closed: an answer already on its way for it still arrives. */
export const UPLINK_IDLE_AFTER_MS = 5_000;
/** Largest control message (channel 0). */
export const UPLINK_MAX_CONTROL_BYTES = 64 * 1024;
/** Uplinks connected at once, all apps and tokens together (one plugin per OBS computer). */
export const UPLINK_MAX_UPLINKS = 4;
/** A plugin this far behind on frames from Relay isn't reading: drop the uplink rather than buffer without end. */
export const UPLINK_MAX_BUFFERED_BYTES = 64 * 1024 * 1024;

/** Close codes on the uplink itself (43xx; never sent to phones). */
export const UPLINK_CLOSE = {
  /** Another uplink connected for the same app id: this one is replaced. Don't reconnect this copy. */
  replaced: 4300,
  /** The app was removed or taken over, or its token was revoked or lost obs:write. */
  revoked: 4301,
  /** Not the framing (binary frame, bad prefix, bad control JSON, no hello in time). */
  protocol: 4302,
  /** Too far behind on frames from Relay. */
  tooSlow: 4303,
  /** UPLINK_MAX_UPLINKS uplinks are connected already (normally refused before the upgrade: 429). */
  full: 4304,
  restarting: 1001,
} as const;

/** Close codes on a channel (what the phone sees, see obs-relay.ts OBS_RELAY_CLOSE). */
const CH = { unreachable: 4101, obsClosed: 4103 } as const;

const CHANNEL_PREFIX_RE = /^(0|[1-9]\d{0,8})$/;
const MAX_PREFIX_BYTES = 10;
const REASON_MAX_BYTES = 123;

export const UPLINK_DROPPED_TEXT = "The CTD OBS plugin's connection to CTD Relay dropped (OBS closed or offline).";
export const UPLINK_NO_HELLO_TEXT = "OBS didn't answer through the CTD OBS plugin in time.";
export const UPLINK_UNREACHABLE_TEXT = "The CTD OBS plugin can't reach OBS's WebSocket server: turn it on in OBS, Tools → WebSocket Server Settings.";
export const UPLINK_FULL_TEXT = 'Too many OBS sessions through the CTD OBS plugin at once; close one first.';

/** A close reason from the plugin, made safe to pass on (≤ 123 bytes, no control characters). */
export function cleanReason(v: unknown, fallback: string): string {
  if (typeof v !== 'string') return fallback;
  // eslint-disable-next-line no-control-regex
  let s = v.replace(/[\u0000-\u001f\u007f]/g, ' ').trim();
  if (!s) return fallback;
  while (Buffer.byteLength(s, 'utf8') > REASON_MAX_BYTES) s = s.slice(0, -1);
  return s;
}

function toBuffer(data: RawData | string): Buffer {
  if (typeof data === 'string') return Buffer.from(data, 'utf8');
  if (Buffer.isBuffer(data)) return data;
  if (Array.isArray(data)) return Buffer.concat(data);
  return Buffer.from(data);
}

/** `<channel> <payload>` → [channel, payload], or null when the frame isn't framed like that. */
export function splitFrame(buf: Buffer): [number, Buffer] | null {
  const space = buf.indexOf(0x20);
  if (space < 1 || space > MAX_PREFIX_BYTES) return null;
  const prefix = buf.subarray(0, space).toString('latin1');
  if (!CHANNEL_PREFIX_RE.test(prefix)) return null;
  return [Number(prefix), buf.subarray(space + 1)];
}

export function frame(channel: number, payload: RawData | string): Buffer {
  return Buffer.concat([Buffer.from(`${channel} `, 'latin1'), toBuffer(payload)]);
}

/**
 * ws caps incoming frames with one maxPayload for every WebSocket route (1 MB, http/app.ts).
 * Frames on the uplink carry OBS's answers (screenshots of several MB), so while a session is open
 * its own receiver gets a larger cap (ObsUplink.fitFrameCap). ws keeps the cap on its receiver and
 * reads it at each frame's header; if that ever moves, the 1 MB cap stays (and the uplink test
 * with a 2 MB screenshot fails).
 */
export function raiseMaxPayload(ws: WebSocket, bytes: number): boolean {
  const receiver = (ws as unknown as { _receiver?: { _maxPayload?: unknown } })._receiver;
  if (!receiver || typeof receiver._maxPayload !== 'number') return false;
  receiver._maxPayload = bytes;
  return true;
}

type ObsMessage = { op: number; d: Record<string, unknown> };

function parseObs(buf: Buffer): ObsMessage | null {
  try {
    const v = JSON.parse(buf.toString('utf8')) as { op?: unknown; d?: unknown } | null;
    if (!v || typeof v !== 'object' || typeof v.op !== 'number') return null;
    return { op: v.op, d: v.d && typeof v.d === 'object' && !Array.isArray(v.d) ? (v.d as Record<string, unknown>) : {} };
  } catch {
    return null;
  }
}

/**
 * One obs-websocket session over an uplink, with the surface of a ws WebSocket that the OBS relay
 * uses (send, close, terminate, ping, 'message', 'close', 'pong'), so a relayed phone session
 * doesn't care whether OBS was dialled or came in over the uplink.
 */
export class UplinkChannel extends EventEmitter {
  readyState: number = WebSocket.CONNECTING;

  constructor(
    readonly id: number,
    private readonly uplink: ObsUplink,
  ) {
    super();
    // Errors on a channel are reported as 'close'; this keeps an 'error' from ever being unhandled.
    this.on('error', () => {});
  }

  send(data: RawData | string, _opts?: { binary?: boolean }): void {
    if (this.readyState !== WebSocket.OPEN) return;
    this.uplink.sendFrame(this.id, data);
  }

  /** Relay ends the session: the plugin closes its socket to OBS. */
  close(code = 1000, reason = ''): void {
    if (this.readyState === WebSocket.CLOSED) return;
    this.uplink.sendControl({ op: 'close', ch: this.id, code, reason: cleanReason(reason, '') });
    this.ended(code, reason);
  }

  terminate(): void {
    this.close(1000, '');
  }

  /** Liveness of a channel is the uplink's own (pinged every 10 s, dropped after 30 s silent). */
  ping(): void {
    if (this.readyState === WebSocket.OPEN && this.uplink.alive()) setImmediate(() => this.emit('pong'));
  }

  /** A frame from the plugin for this channel. */
  deliver(payload: Buffer): void {
    if (this.readyState === WebSocket.CLOSED) return;
    if (this.readyState === WebSocket.CONNECTING) this.readyState = WebSocket.OPEN;
    this.emit('message', payload, false);
  }

  /** The session ended (either side, or the uplink went). Emits 'close' once. */
  ended(code: number, reason: string): void {
    if (this.readyState === WebSocket.CLOSED) return;
    this.readyState = WebSocket.CLOSED;
    this.uplink.forget(this.id);
    this.emit('close', code, Buffer.from(reason, 'utf8'));
  }
}

export interface UplinkOwner {
  appId: string;
  tokenId: string;
  name: string;
  profileId: string | null;
}

export interface UplinkDeps {
  now: () => number;
  log: Logger;
  pingIntervalMs: number;
  timeoutMs: number;
  helloTimeoutMs: number;
  /** UPLINK_IDLE_AFTER_MS (tests shorten it). */
  idleAfterMs: number;
}

/** One plugin's uplink: its socket, its channels and their numbers. */
export class ObsUplink {
  private readonly channels = new Map<number, UplinkChannel>();
  private nextChannel = 1;
  private lastSeen: number;
  private helloTimer: NodeJS.Timeout | null;
  private idleTimer: NodeJS.Timeout | null = null;
  private closed = false;
  /** The plugin sent its hello: channels may open. */
  ready = false;
  readonly connectedAt: string;
  pluginVersion: string | null = null;
  obsVersion: string | null = null;

  constructor(
    readonly socket: WebSocket,
    readonly owner: UplinkOwner,
    private readonly deps: UplinkDeps,
    private readonly onGone: (u: ObsUplink) => void,
  ) {
    this.lastSeen = deps.now();
    this.connectedAt = new Date(deps.now()).toISOString();
    this.helloTimer = setTimeout(() => this.close(UPLINK_CLOSE.protocol, 'Send hello first (docs/API.md §12.3).'), deps.helloTimeoutMs);
    this.fitFrameCap();
    socket.on('error', () => {});
    socket.on('pong', () => this.seen());
    socket.on('message', (data, isBinary) => this.onFrame(data, isBinary));
    socket.on('close', () => this.gone());
  }

  get sessions(): number {
    return this.channels.size;
  }

  info(): ObsUplinkInfo {
    return {
      appId: this.owner.appId,
      name: this.owner.name,
      profileId: this.owner.profileId,
      connectedAt: this.connectedAt,
      sessions: this.channels.size,
      pluginVersion: this.pluginVersion,
      obsVersion: this.obsVersion,
    };
  }

  alive(): boolean {
    return !this.closed && this.socket.readyState === WebSocket.OPEN && this.deps.now() - this.lastSeen <= this.deps.timeoutMs;
  }

  private seen(): void {
    this.lastSeen = this.deps.now();
  }

  /** Every ping interval: ping the plugin, drop it when silent past the timeout. */
  maintain(): void {
    if (this.closed) return;
    if (this.deps.now() - this.lastSeen > this.deps.timeoutMs) {
      this.deps.log.warn({ appId: this.owner.appId }, 'obs uplink: no answer from the plugin, dropping it');
      this.socket.terminate();
      this.gone();
      return;
    }
    if (this.ready) this.sendControl({ op: 'ping', t: this.deps.now() });
  }

  sendControl(msg: Record<string, unknown>): void {
    this.sendFrame(0, JSON.stringify(msg));
  }

  sendFrame(channel: number, payload: RawData | string): void {
    if (this.closed || this.socket.readyState !== WebSocket.OPEN) return;
    if (this.socket.bufferedAmount > UPLINK_MAX_BUFFERED_BYTES) {
      this.close(UPLINK_CLOSE.tooSlow, 'Too far behind on frames from CTD Relay.');
      return;
    }
    this.socket.send(frame(channel, payload), { binary: false });
  }

  forget(channel: number): void {
    this.channels.delete(channel);
    this.fitFrameCap();
  }

  /**
   * The largest frame the plugin may send now: UPLINK_MAX_FRAME_BYTES while a session is open (OBS
   * screenshots), else UPLINK_IDLE_FRAME_BYTES, after UPLINK_IDLE_AFTER_MS for what was already on
   * its way. A token alone (obs:write) opens no session, so it never gets the large cap: only a
   * phone or Relay's Test connection does, through Relay.
   */
  private fitFrameCap(): void {
    if (this.channels.size > 0) {
      if (this.idleTimer) clearTimeout(this.idleTimer);
      this.idleTimer = null;
      raiseMaxPayload(this.socket, UPLINK_MAX_FRAME_BYTES);
      return;
    }
    if (this.idleTimer) return;
    if (this.nextChannel === 1 || this.closed) {
      raiseMaxPayload(this.socket, UPLINK_IDLE_FRAME_BYTES);
      return;
    }
    this.idleTimer = setTimeout(() => {
      this.idleTimer = null;
      if (this.channels.size === 0) raiseMaxPayload(this.socket, UPLINK_IDLE_FRAME_BYTES);
    }, this.deps.idleAfterMs);
    this.idleTimer.unref();
  }

  /** The frame cap the plugin's frames have now (tests). */
  frameCap(): number | null {
    const receiver = (this.socket as unknown as { _receiver?: { _maxPayload?: unknown } })._receiver;
    return typeof receiver?._maxPayload === 'number' ? receiver._maxPayload : null;
  }

  /**
   * Open a session: Relay sends `open`, the plugin connects to OBS and sends OBS's Hello on the new
   * channel. Resolves with the channel and that Hello (its `authentication` removed: the plugin
   * answers OBS's challenge itself).
   */
  openChannel(timeoutMs: number): Promise<{ socket: UplinkChannel; hello: ObsMessage }> {
    return new Promise((resolve, reject) => {
      const fail = (code: number, text: string) => reject(Object.assign(new Error(text), { closeCode: code }));
      if (!this.alive() || !this.ready) return fail(CH.obsClosed, UPLINK_DROPPED_TEXT);
      if (this.channels.size >= UPLINK_MAX_CHANNELS) return fail(CH.unreachable, UPLINK_FULL_TEXT);
      const ch = new UplinkChannel(this.nextChannel++, this);
      this.channels.set(ch.id, ch);
      this.fitFrameCap();
      const cleanup = () => {
        clearTimeout(timer);
        ch.off('message', onMessage);
        ch.off('close', onClose);
      };
      const onMessage = (payload: Buffer) => {
        const msg = parseObs(payload);
        if (msg?.op !== 0) return; // OBS sends nothing before its Hello
        cleanup();
        delete msg.d.authentication;
        resolve({ socket: ch, hello: msg });
      };
      const onClose = (code: number, reason: Buffer) => {
        cleanup();
        // Before OBS's Hello, any close means OBS couldn't be reached from the plugin.
        const text = reason.toString('utf8');
        if (code === CH.obsClosed) fail(CH.obsClosed, text || UPLINK_DROPPED_TEXT);
        else fail(CH.unreachable, code === CH.unreachable && text ? text : UPLINK_UNREACHABLE_TEXT);
      };
      const timer = setTimeout(() => {
        cleanup();
        ch.close(1000, 'timeout');
        fail(CH.unreachable, UPLINK_NO_HELLO_TEXT);
      }, timeoutMs);
      ch.on('message', onMessage);
      ch.on('close', onClose);
      this.sendControl({ op: 'open', ch: ch.id });
    });
  }

  private onFrame(data: RawData, isBinary: boolean): void {
    this.seen();
    if (isBinary) return this.close(UPLINK_CLOSE.protocol, 'Text frames only: "<channel> <payload>".');
    const split = splitFrame(toBuffer(data));
    if (!split) return this.close(UPLINK_CLOSE.protocol, 'Every frame starts with "<channel> ".');
    const [channel, payload] = split;
    if (channel !== 0) {
      if (!this.ready) return this.close(UPLINK_CLOSE.protocol, 'Send hello first (docs/API.md §12.3).');
      // A channel Relay never opened: the plugin made it up.
      if (channel >= this.nextChannel) return this.close(UPLINK_CLOSE.protocol, `Channel ${channel} was never opened.`);
      // A frame for a channel Relay already closed crossed its close on the way: dropped unread.
      this.channels.get(channel)?.deliver(payload);
      return;
    }
    if (payload.length > UPLINK_MAX_CONTROL_BYTES) return this.close(UPLINK_CLOSE.protocol, `Control messages are at most ${UPLINK_MAX_CONTROL_BYTES} bytes.`);
    let msg: Record<string, unknown>;
    try {
      const v = JSON.parse(payload.toString('utf8')) as unknown;
      if (!v || typeof v !== 'object' || Array.isArray(v)) throw new Error('not an object');
      msg = v as Record<string, unknown>;
    } catch {
      return this.close(UPLINK_CLOSE.protocol, 'Channel 0 carries JSON objects.');
    }
    switch (msg.op) {
      case 'hello': {
        const str = (v: unknown) => (typeof v === 'string' && v.length <= 64 ? cleanReason(v, '') || null : null);
        this.pluginVersion = str(msg.plugin);
        this.obsVersion = str(msg.obs);
        if (!this.ready) {
          this.ready = true;
          if (this.helloTimer) clearTimeout(this.helloTimer);
          this.helloTimer = null;
          this.sendControl({ op: 'welcome', v: 1, pingIntervalMs: this.deps.pingIntervalMs, timeoutMs: this.deps.timeoutMs, maxChannels: UPLINK_MAX_CHANNELS });
          this.deps.log.info({ appId: this.owner.appId, plugin: this.pluginVersion }, 'obs uplink: the CTD OBS plugin connected');
        }
        return;
      }
      case 'ping':
        this.sendControl({ op: 'pong', ...(msg.t !== undefined ? { t: msg.t } : {}) });
        return;
      case 'close': {
        const ch = typeof msg.ch === 'number' ? this.channels.get(msg.ch) : undefined;
        if (!ch) return;
        const code = typeof msg.code === 'number' && Number.isInteger(msg.code) && msg.code >= 1000 && msg.code <= 4999 ? msg.code : 1006;
        ch.ended(code, cleanReason(msg.reason, ''));
        return;
      }
      default:
        // pong, and anything a newer plugin sends that this Relay doesn't know: ignored.
        return;
    }
  }

  /** Close the uplink (and with it every session on it). */
  close(code: number, reason: string): void {
    if (this.closed) return;
    if (this.socket.readyState === WebSocket.OPEN || this.socket.readyState === WebSocket.CONNECTING) this.socket.close(code, cleanReason(reason, ''));
    this.gone();
  }

  private gone(): void {
    if (this.closed) return;
    this.closed = true;
    if (this.helloTimer) clearTimeout(this.helloTimer);
    this.helloTimer = null;
    if (this.idleTimer) clearTimeout(this.idleTimer);
    this.idleTimer = null;
    for (const ch of [...this.channels.values()]) ch.ended(CH.obsClosed, UPLINK_DROPPED_TEXT);
    this.channels.clear();
    this.onGone(this);
  }
}

/** Every connected uplink: one per app id, one per token, UPLINK_MAX_UPLINKS in all. */
export class ObsUplinks {
  private readonly byApp = new Map<string, ObsUplink>();
  private readonly timer: NodeJS.Timeout;
  private readonly deps: UplinkDeps;

  constructor(deps: Partial<UplinkDeps> & { log: Logger }) {
    this.deps = {
      now: deps.now ?? Date.now,
      log: deps.log,
      pingIntervalMs: deps.pingIntervalMs ?? UPLINK_PING_INTERVAL_MS,
      timeoutMs: deps.timeoutMs ?? UPLINK_TIMEOUT_MS,
      helloTimeoutMs: deps.helloTimeoutMs ?? UPLINK_HELLO_TIMEOUT_MS,
      idleAfterMs: deps.idleAfterMs ?? UPLINK_IDLE_AFTER_MS,
    };
    this.timer = setInterval(() => {
      for (const u of [...this.byApp.values()]) u.maintain();
    }, this.deps.pingIntervalMs);
    this.timer.unref();
  }

  /** The uplinks a new one for `owner` replaces: the same app id's, and the same token's (one live uplink per token). */
  private replacedBy(owner: Pick<UplinkOwner, 'appId' | 'tokenId'>): ObsUplink[] {
    return [...this.byApp.values()].filter((u) => u.owner.appId === owner.appId || u.owner.tokenId === owner.tokenId);
  }

  /** Whether an uplink for `owner` would be taken now: what it replaces aside, fewer than UPLINK_MAX_UPLINKS are connected. */
  hasRoomFor(owner: Pick<UplinkOwner, 'appId' | 'tokenId'>): boolean {
    return this.byApp.size - this.replacedBy(owner).length < UPLINK_MAX_UPLINKS;
  }

  /** The route accepted a plugin's upgrade (token, scope, app ownership and subprotocol checked); null when there is no room (closed with 4304). */
  accept(socket: WebSocket, owner: UplinkOwner): ObsUplink | null {
    if (!this.hasRoomFor(owner)) {
      socket.close(UPLINK_CLOSE.full, `At most ${UPLINK_MAX_UPLINKS} OBS uplinks at once.`);
      return null;
    }
    const before = this.replacedBy(owner);
    const uplink = new ObsUplink(socket, owner, this.deps, (u) => {
      if (this.byApp.get(u.owner.appId) === u) this.byApp.delete(u.owner.appId);
      this.deps.log.info({ appId: u.owner.appId }, 'obs uplink: closed');
    });
    for (const u of before) if (u.owner.appId !== owner.appId) this.byApp.delete(u.owner.appId);
    this.byApp.set(owner.appId, uplink);
    // After the new one is in place, so nothing in between picks an old one.
    for (const u of before) {
      u.close(UPLINK_CLOSE.replaced, u.owner.appId === owner.appId ? 'Another connection for this app id replaced this one.' : 'Another uplink with the same token replaced this one.');
    }
    return uplink;
  }

  list(): ObsUplink[] {
    return [...this.byApp.values()].filter((u) => u.ready && u.alive());
  }

  get(appId: string): ObsUplink | null {
    const u = this.byApp.get(appId);
    return u && u.ready && u.alive() ? u : null;
  }

  /**
   * The uplink a session for `profileId` uses: one of that profile's plugins, else one serving
   * every profile; for an every-profile caller, an every-profile plugin, else the default
   * profile's, else none (a profile-limited plugin never serves an every-profile caller). Never
   * another profile's plugin for a profile-limited caller. Newest first.
   */
  pick(profileId: string | null): ObsUplink | null {
    const ready = this.list().sort((a, b) => b.connectedAt.localeCompare(a.connectedAt));
    const of = (p: string | null) => ready.find((u) => u.owner.profileId === p) ?? null;
    if (profileId !== null) return of(profileId) ?? of(null);
    return of(null) ?? of(DEFAULT_PROFILE_ID);
  }

  /** Close the uplinks `stale` says no longer count (app removed or taken over, token revoked). */
  revalidate(stale: (owner: UplinkOwner) => boolean): void {
    for (const u of [...this.byApp.values()]) {
      if (stale(u.owner)) u.close(UPLINK_CLOSE.revoked, 'This app was removed from CTD Relay or its token was revoked.');
    }
  }

  closeAll(): void {
    for (const u of [...this.byApp.values()]) u.close(UPLINK_CLOSE.restarting, 'CTD Relay is restarting.');
  }
}

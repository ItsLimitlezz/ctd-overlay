// SRT encryption (docs/SRT.md → Encryption): one passphrase per Relay install, a second lock next to
// the key in the streamid. MediaMTX sets it on every path (pathDefaults `srtPublishPassphrase` /
// `srtReadPassphrase`), so an SRT sender or reader without it is refused, and the packets are
// AES-encrypted between the sender (OBS, FFmpeg, BELABOX, Moblin) and MediaMTX. srtla_rec forwards
// SRT packets untouched, so bonded senders are encrypted end to end too.
//
// Storage: the passphrase in the encrypted secrets (scope 'srt', key 'passphrase'), never in plain
// text and never in a log line; on/off and the upgrade notice in settings ('srt.encryption').
//
// On by default, for new installs and on upgrade. An install that already handed out SRT addresses
// (its ingest secret existed before) gets `upgradeNotice`: Settings then says every SRT sender and
// SRT pull link has to be updated, until an admin dismisses it.
//
// Changing it (on/off, regenerate) reloads MediaMTX's path defaults, which drops every incoming feed
// for a moment (RTMP too), so it is refused while a feed is coming in unless the admin forces it.

import { randomBytes } from 'node:crypto';
import type { Logger } from 'pino';
import { isValidSrtPassphrase, SRT_PASSPHRASE_LENGTH } from '../../../shared/srt.js';
import type { ScopedSecrets, SettingsRepo } from '../services.js';

export const SRT_SECRET_SCOPE = 'srt';
export const SRT_PASSPHRASE_SECRET = 'passphrase';
export const SRT_ENCRYPTION_SETTING = 'srt.encryption';

/** What settings keep ('srt.encryption'); the passphrase is not in here. */
export interface SrtEncryptionState {
  enabled: boolean;
  upgradeNotice: boolean;
  changedAt: string | null;
}

/** 32 base64url characters (24 random bytes): inside SRT's 10–79, URL-safe, no quoting needed anywhere. */
export function generateSrtPassphrase(): string {
  const p = randomBytes((SRT_PASSPHRASE_LENGTH * 3) / 4).toString('base64url');
  if (!isValidSrtPassphrase(p)) throw new Error('generated SRT passphrase is invalid');
  return p;
}

function isState(v: unknown): v is SrtEncryptionState {
  if (!v || typeof v !== 'object') return false;
  const s = v as Record<string, unknown>;
  return typeof s.enabled === 'boolean' && typeof s.upgradeNotice === 'boolean' && (s.changedAt === null || typeof s.changedAt === 'string');
}

/** Refused: a feed is coming in, and applying would drop it (409 feeds_live). */
export class SrtFeedsLiveError extends Error {
  readonly statusCode = 409;
  readonly code = 'feeds_live';
  constructor(readonly live: number) {
    super(
      `${live === 1 ? 'A feed is' : `${live} feeds are`} coming in right now. Changing SRT encryption reloads the media server, which drops every incoming feed for a moment (RTMP too; OBS reconnects by itself). Stop the feeds first, or apply it anyway.`,
    );
    this.name = 'SrtFeedsLiveError';
  }
}

/** Where a change goes: the media server (mediamtx.ts attaches itself). */
export interface SrtPassphraseTarget {
  /** Throws SrtFeedsLiveError when a feed is coming in (unless `force`). */
  assertCanApply(force: boolean): Promise<void>;
  /** Put this passphrase in force (null = unencrypted). */
  apply(passphrase: string | null): Promise<void>;
}

export interface SrtEncryptionOptions {
  secrets: ScopedSecrets;
  settings: SettingsRepo;
  log: Logger;
  /**
   * Did this install hand out SRT addresses before encryption existed? (main.ts: the ingest secret
   * was there before this start.) Asked once, when there is no state yet.
   */
  existingInstall: () => Promise<boolean>;
}

export interface SrtEncryptionDeps {
  now?: () => Date;
  generate?: () => string;
}

export class SrtEncryption {
  private readonly now: () => Date;
  private readonly generate: () => string;
  private state: SrtEncryptionState | null = null;
  private pass: string | null = null;
  private loading: Promise<void> | null = null;
  private target: SrtPassphraseTarget | null = null;
  private queue: Promise<unknown> = Promise.resolve();

  constructor(
    private readonly opts: SrtEncryptionOptions,
    deps: SrtEncryptionDeps = {},
  ) {
    this.now = deps.now ?? (() => new Date());
    this.generate = deps.generate ?? generateSrtPassphrase;
  }

  /** Read (or on first use create) the passphrase and the state. Idempotent. */
  load(): Promise<void> {
    if (this.state && this.pass) return Promise.resolve();
    this.loading ??= this.doLoad().finally(() => {
      this.loading = null;
    });
    return this.loading;
  }

  private async doLoad(): Promise<void> {
    const stored = this.opts.settings.get<unknown>(SRT_ENCRYPTION_SETTING, null);
    let state: SrtEncryptionState | null = isState(stored) ? stored : null;
    let pass: string | null = null;
    try {
      pass = await this.opts.secrets.get(SRT_PASSPHRASE_SECRET);
    } catch (err) {
      this.opts.log.error({ err: err instanceof Error ? err.message : String(err) }, 'SRT encryption: could not read the stored passphrase; making a new one');
    }
    if (!isValidSrtPassphrase(pass)) {
      pass = this.generate();
      await this.opts.secrets.set(SRT_PASSPHRASE_SECRET, pass);
      this.opts.log.info('SRT encryption: generated a new SRT passphrase');
      // A passphrase senders already had is gone: they need the new addresses.
      if (state?.enabled) state = { ...state, upgradeNotice: true };
    }
    if (!state) {
      const existing = await this.opts.existingInstall().catch(() => true);
      state = { enabled: true, upgradeNotice: existing, changedAt: null };
      this.opts.log.info({ existingInstall: existing }, 'SRT encryption: on (the default)');
    }
    this.opts.settings.set(SRT_ENCRYPTION_SETTING, state);
    this.state = state;
    this.pass = pass;
  }

  /** The media server registers itself (start). */
  attach(target: SrtPassphraseTarget): void {
    this.target = target;
  }

  loaded(): boolean {
    return this.state !== null && this.pass !== null;
  }

  /** The passphrase in force (what every SRT address carries), or null when encryption is off. */
  passphrase(): string | null {
    return this.state?.enabled && this.pass ? this.pass : null;
  }

  /** The stored passphrase, on or off (admin view only). */
  storedPassphrase(): string | null {
    return this.pass;
  }

  status(): SrtEncryptionState {
    return this.state ? { ...this.state } : { enabled: false, upgradeNotice: false, changedAt: null };
  }

  /** Turn encryption on or off. Returns true when something changed. */
  setEnabled(enabled: boolean, force = false): Promise<boolean> {
    return this.serial(async () => {
      await this.load();
      if (this.state!.enabled === enabled) return false;
      await this.target?.assertCanApply(force);
      this.save({ ...this.state!, enabled, upgradeNotice: false, changedAt: this.now().toISOString() });
      await this.target?.apply(this.passphrase());
      this.opts.log.info({ enabled }, `SRT encryption turned ${enabled ? 'on' : 'off'}`);
      return true;
    });
  }

  /** A new passphrase; the old one stops working at once (when encryption is on). */
  regenerate(force = false): Promise<void> {
    return this.serial(async () => {
      await this.load();
      if (this.state!.enabled) await this.target?.assertCanApply(force);
      const next = this.generate();
      await this.opts.secrets.set(SRT_PASSPHRASE_SECRET, next);
      this.pass = next;
      this.save({ ...this.state!, upgradeNotice: false, changedAt: this.now().toISOString() });
      if (this.state!.enabled) await this.target?.apply(next);
      this.opts.log.info('SRT encryption: passphrase regenerated');
    });
  }

  /** The admin has read the upgrade notice. */
  async dismissNotice(): Promise<void> {
    await this.load();
    if (this.state!.upgradeNotice) this.save({ ...this.state!, upgradeNotice: false });
  }

  private save(state: SrtEncryptionState): void {
    this.opts.settings.set(SRT_ENCRYPTION_SETTING, state);
    this.state = state;
  }

  /** One change at a time. */
  private serial<T>(fn: () => Promise<T>): Promise<T> {
    const run = this.queue.then(fn, fn);
    this.queue = run.catch(() => {});
    return run;
  }
}

const bound = new WeakMap<object, SrtEncryption>();

/** main.ts (and tests) hand the services their SRT encryption. */
export function bindSrtEncryption(services: object, enc: SrtEncryption): void {
  bound.set(services, enc);
}

export function srtEncryptionOf(services: object): SrtEncryption | null {
  return bound.get(services) ?? null;
}

/** The passphrase every SRT address of these services carries, or null (off, or no encryption here). */
export function srtPassphraseOf(services: object): string | null {
  return srtEncryptionOf(services)?.passphrase() ?? null;
}

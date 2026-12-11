// SRT (docs/SRT.md): low-delay ingest and pull links over one UDP port of the bundled MediaMTX.
// Same paths and keys as RTMP: the key travels inside SRT's `streamid`
// (`publish:<path>:key=<k>` / `read:<path>:key=<k>`), which MediaMTX hands to Relay's auth hook as
// the query `key=<k>`, so every RTMP rule applies unchanged (an ingest key never reads, a read key
// never publishes, the reader cap, rotate and revoke).

/** Default UDP port of the SRT listener (env SRT_PORT; 0 turns SRT off). */
export const DEFAULT_SRT_PORT = 8890;

/**
 * SRT receive latency, in milliseconds. SRT holds every packet this long so lost ones can be resent;
 * the two ends use the larger of their two values. Rule of thumb: about 4 × the round trip.
 * The links Relay hands out carry the internet value (senders and players are often on another
 * network, through a forwarded UDP port); on a good link it can go lower, and on a LAN 150 ms is enough.
 */
export const SRT_LATENCY_INTERNET_MS = 500;
export const SRT_LATENCY_LAN_MS = 150;
/** What the links carry. */
export const SRT_LATENCY_DEFAULT_MS = SRT_LATENCY_INTERNET_MS;

/**
 * FFmpeg's libsrt and OBS read `latency=` in the URL in **microseconds** (FFmpeg docs → Protocols →
 * srt → latency), so 500 ms is `latency=500000`.
 */
export function srtLatencyParam(ms: number): string {
  return `latency=${Math.round(ms * 1000)}`;
}

/** Whether SRT works on this server, for the UI and the API (never contains a key). */
export interface SrtStatus {
  /** The SRT listener is running (SRT_PORT > 0 and the UDP port could be bound). */
  enabled: boolean;
  /** UDP port inside the container (what to map/forward), or null when SRT is off. */
  port: number | null;
  /** Latency (ms) built into the links: the internet value (lower it on a good link). */
  latencyMs: number;
  /** Latency (ms) enough when sender and Relay (or Relay and player) share a LAN. */
  lanLatencyMs: number;
  /** Why SRT is off (plain words), null when it's on. */
  reason: string | null;
  /**
   * API 1.22: SRT is encrypted with this server's passphrase (Settings → OBS setup → SRT encryption), so
   * every SRT address carries `&passphrase=…` and a sender or reader without it is refused. Never the
   * passphrase itself.
   */
  encrypted: boolean;
}

export function srtStatusOff(reason: string): SrtStatus {
  return { enabled: false, port: null, latencyMs: SRT_LATENCY_DEFAULT_MS, lanLatencyMs: SRT_LATENCY_LAN_MS, reason, encrypted: false };
}

export function srtStatusOn(port: number, encrypted = false): SrtStatus {
  return { enabled: true, port, latencyMs: SRT_LATENCY_DEFAULT_MS, lanLatencyMs: SRT_LATENCY_LAN_MS, reason: null, encrypted };
}

// ---- encryption (docs/SRT.md → Encryption) ---------------------------------------------------------

/** SRT's own limits on a passphrase (SRTO_PASSPHRASE): 10 to 79 characters. */
export const SRT_PASSPHRASE_MIN = 10;
export const SRT_PASSPHRASE_MAX = 79;

/** Generated passphrases: 32 base64url characters (192 random bits). */
export const SRT_PASSPHRASE_LENGTH = 32;

/** A passphrase SRT accepts: 10–79 printable ASCII characters (what Relay generates is base64url). */
export function isValidSrtPassphrase(value: unknown): value is string {
  return typeof value === 'string' && value.length >= SRT_PASSPHRASE_MIN && value.length <= SRT_PASSPHRASE_MAX && /^[\x21-\x7e]+$/.test(value);
}

/**
 * `&passphrase=<p>` for an SRT URL's query, URL-encoded; '' when there is none. No `pbkeylen`: the
 * sender picks the key length (OBS/FFmpeg default AES-128) and MediaMTX takes whatever it sends.
 */
export function srtPassphraseParam(passphrase: string | null | undefined): string {
  return passphrase ? `&passphrase=${encodeURIComponent(passphrase)}` : '';
}

/** Admin view of SRT encryption (GET/PUT /api/srt/encryption). Holds the passphrase: admin only, no-store. */
export interface SrtEncryptionResponse {
  /** Encryption is on: MediaMTX refuses SRT senders and readers without the passphrase. */
  enabled: boolean;
  /** The server's passphrase (kept while encryption is off, so turning it back on keeps old senders working). */
  passphrase: string;
  /**
   * Encryption was turned on by an upgrade on an install that already handed out SRT addresses:
   * every SRT sender and SRT pull link has to be updated. Stays until an admin dismisses it.
   */
  upgradeNotice: boolean;
  /** When encryption was last turned on or off or the passphrase changed (ISO), null if never by hand. */
  changedAt: string | null;
  /** The SRT listener (encryption needs it on to matter). */
  srt: SrtStatus;
}

/** PUT /api/srt/encryption. `force`: apply even though feeds are coming in (they drop for a moment). */
export interface SrtEncryptionUpdate {
  enabled: boolean;
  force?: boolean;
}

/** POST /api/srt/encryption/regenerate. */
export interface SrtPassphraseRegenerate {
  force?: boolean;
}

/**
 * `srt://<host>:<port>?streamid=<mode>:<path>:key=<key>&latency=<µs>[&passphrase=<p>]`. `path` is the
 * MediaMTX path (`live/landscape`, `live/<slug>/vertical`, `guest/<slot>`). Keys are URL-safe, so
 * nothing needs escaping; the `=` inside the streamid value is fine for FFmpeg/OBS (they split on
 * `&`). The passphrase (when SRT encryption is on) is URL-encoded: OBS and FFmpeg decode it.
 */
export function srtUrl(
  host: string,
  port: number,
  mode: 'publish' | 'read',
  path: string,
  key: string,
  latencyMs = SRT_LATENCY_DEFAULT_MS,
  passphrase: string | null = null,
): string {
  return `srt://${host}:${port}?streamid=${mode}:${path}:key=${key}&${srtLatencyParam(latencyMs)}${srtPassphraseParam(passphrase)}`;
}

/**
 * The SRT publish URL for an RTMP app + OBS "Stream Key" field (`landscape?key=…`,
 * `<slug>/landscape?key=…`, `<slot>?key=…`). Null when the field has no key.
 */
export function srtPublishUrlFromStreamKey(
  host: string,
  port: number,
  app: string,
  streamKeyField: string,
  latencyMs = SRT_LATENCY_DEFAULT_MS,
  passphrase: string | null = null,
): string | null {
  const q = streamKeyField.indexOf('?');
  if (q < 0) return null;
  const key = new URLSearchParams(streamKeyField.slice(q + 1)).get('key');
  if (!key) return null;
  return srtUrl(host, port, 'publish', `${app}/${streamKeyField.slice(0, q)}`, key, latencyMs, passphrase);
}

/** The same link with the latency swapped (e.g. the internet suggestion). */
export function withSrtLatency(url: string, latencyMs: number): string {
  return url.replace(/([?&])latency=\d+/, `$1${srtLatencyParam(latencyMs)}`);
}

/** The link with its key (and passphrase) hidden, for showing on screen. */
export function maskSrtUrl(url: string): string {
  return url.replace(/(:key=)[^&]*/, '$1••••••••').replace(/([?&]passphrase=)[^&]*/, '$1••••••••');
}

// Pull links (docs/GUEST-FEEDS.md → Pull link, docs/API.md §18.9): a plain RTMP address an admin
// pastes into an OBS Media Source or VLC to watch a guest feed (or a profile's own Landscape /
// Vertical feed) without a server to push to. Off by default; each feed has its own read key.

import type { SrtStatus } from './srt.js';
import type { Feed } from './types.js';

/** Default of the server's cap on concurrent pull readers per feed (env PULL_LINK_MAX_READERS). */
export const DEFAULT_PULL_LINK_MAX_READERS = 2;

/** One feed's pull link state: what `status:read` may see (never the key). */
export interface PullLinkState {
  enabled: boolean;
  /** Players reading through the pull link right now (Relay's own readers aren't counted). */
  readers: number;
  maxReaders: number;
}

/** GET /api/v1/profiles/{id}/pull-links: every pull link of a profile (no keys). */
export interface ProfilePullLinks {
  profileId: string;
  maxReaders: number;
  /** By slot id; every guest feed of the profile is listed. */
  guestFeeds: Record<string, PullLinkState>;
  feeds: Record<Feed, PullLinkState>;
}

/** An admin's view of one pull link: the state plus the link itself (null while off). */
export interface PullLinkInfo extends PullLinkState {
  /** rtmp://<host>:<port>/<path>?key=<read key>: paste into OBS (Media Source → Input) or VLC. Null while off. */
  url: string | null;
  /** The same as `url` without the query (handy to show which feed it is). */
  serverUrl: string;
  /**
   * API 1.18: the pull link over SRT (lower delay), `srt://<host>:<port>?streamid=read:<path>:key=<read key>&latency=<µs>`.
   * OBS Media Source: untick Local File, paste into Input, Input Format `mpegts`. Null while off or when SRT is off.
   */
  srtUrl?: string | null;
  /** API 1.18: whether SRT works here (docs/SRT.md). */
  srt?: SrtStatus;
}

/**
 * The OBS Media Source "FFmpeg Options" Relay recommends for a pull link (docs/PULL-LINK.md). Measured
 * with the real MediaMTX + FFmpeg (npm run e2e:srt): a player joining a running feed starts at about
 * 0 s behind over RTMP and about the SRT latency over SRT, with video and audio found. With no options
 * it starts 1.35 s (RTMP) / 5.5 s (SRT) behind and keeps it. Smaller probes (probesize=32) give no
 * picture at all, so don't go lower.
 */
export const MEDIA_SOURCE_FFMPEG_OPTIONS = 'fflags=nobuffer probesize=32768 analyzeduration=0';

/** One OBS Media Source setting for a pull link, as OBS names it. `copy`: worth a copy button. */
export interface MediaSourceSetting {
  label: string;
  value: string;
  copy?: boolean;
}

/** The Media Source settings for an RTMP or an SRT pull link, in OBS's order. */
export function mediaSourceSettings(kind: 'rtmp' | 'srt'): MediaSourceSetting[] {
  return [
    { label: 'Local File', value: 'Off (unticked)' },
    { label: 'Input', value: kind === 'srt' ? 'the SRT pull link' : 'the pull link' },
    { label: 'Input Format', value: kind === 'srt' ? 'mpegts' : 'leave empty', ...(kind === 'srt' ? { copy: true } : {}) },
    { label: 'Network Buffering', value: '0 MB' },
    { label: 'FFmpeg Options', value: MEDIA_SOURCE_FFMPEG_OPTIONS, copy: true },
    { label: 'Use hardware decoding when available', value: 'On' },
    { label: 'Restart playback when source becomes active', value: 'Off' },
  ];
}

/** Why the settings matter, in one line. */
export const MEDIA_SOURCE_WHY =
  'Players buffer when they start and keep that delay for as long as they play; these settings make OBS start close to live.';

/** The settings as plain lines, for "Copy with steps". */
export function mediaSourceSettingsText(kind: 'rtmp' | 'srt'): string[] {
  return [
    'OBS Media Source settings (low delay):',
    ...mediaSourceSettings(kind).map((s) => `  ${s.label}: ${s.value}`),
    `Why: ${MEDIA_SOURCE_WHY}`,
    'After the feed is up: right-click the source → Restart, so it joins close to live.',
  ];
}

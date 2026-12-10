// Relay Pro's Studio: where CTD Overlay is, the port it listens on, where its data and key live,
// and the environment it runs with (docs/relay-pro/STUDIO.md). Read from Relay's environment
// here, not in config.ts (a contract file): a bad value turns the Studio off with a reason on its
// status, it never stops Relay.

import fs from 'node:fs';
import path from 'node:path';
import type { AppConfig } from '../config.js';

/** Where Relay serves Overlay's admin UI and API (the prefix is stripped before forwarding). */
export const STUDIO_PREFIX = '/studio';
/** Overlay's own port: OBS on the LAN opens overlays there, so it never changes by itself. */
export const DEFAULT_OVERLAY_PORT = 4848;
/** Overlay pages, the SDK and media: forwarded at Relay's root as they are (permanent URLs). */
export const STUDIO_ROOT_PATHS = ['/o/', '/sdk/', '/media/'] as const;

export interface StudioConfig {
  enabled: boolean;
  /** Why it is off when it should be on (bad setting, Overlay not found); null otherwise. */
  problem: string | null;
  /** Overlay's directory (with src/main.js), or null when it wasn't found. */
  overlayDir: string | null;
  /** The entry point Relay runs with its own Node: <overlayDir>/src/main.js. */
  entry: string | null;
  port: number;
  /** DATA_DIR/overlay: Overlay's data (SKP_DATA_DIR). */
  dataDir: string;
  /** DATA_DIR/overlay-config: Overlay's config.json and master key (SKP_CONFIG_DIR). */
  configDir: string;
}

/** More environment for the Overlay child, read at every start (section 3: the internal link). */
export type StudioChildEnv = () => Record<string, string | undefined>;

const OFF = new Set(['off', 'false', '0', 'no']);
const ON = new Set(['', 'on', 'true', '1', 'yes']);

/**
 * STUDIO (on by default; off|false|0|no turns it off), OVERLAY_DIR (default: ./overlay, else
 * ../overlay, from Relay's working directory: /app/overlay in the image, the repository's overlay/
 * when Relay runs from relay/), OVERLAY_PORT (4848).
 */
export function loadStudioConfig(env: NodeJS.ProcessEnv, appConfig: Pick<AppConfig, 'dataDir'>, cwd = process.cwd()): StudioConfig {
  const dataDir = path.join(appConfig.dataDir, 'overlay');
  const configDir = path.join(appConfig.dataDir, 'overlay-config');
  const off = (problem: string | null, port = DEFAULT_OVERLAY_PORT): StudioConfig => ({ enabled: false, problem, overlayDir: null, entry: null, port, dataDir, configDir });

  const switchValue = (env.STUDIO ?? '').trim().toLowerCase();
  if (OFF.has(switchValue)) return off(null);
  if (!ON.has(switchValue)) return off(`STUDIO must be on or off (got "${env.STUDIO}")`);

  const rawPort = (env.OVERLAY_PORT ?? '').trim();
  const port = rawPort === '' ? DEFAULT_OVERLAY_PORT : /^\d+$/.test(rawPort) ? Number(rawPort) : NaN;
  if (!Number.isInteger(port) || port < 1 || port > 65535) return off(`OVERLAY_PORT must be a port from 1 to 65535 (got "${env.OVERLAY_PORT}")`);

  const explicit = env.OVERLAY_DIR?.trim();
  const candidates = explicit ? [path.resolve(cwd, explicit)] : [path.resolve(cwd, 'overlay'), path.resolve(cwd, '..', 'overlay')];
  const overlayDir = candidates.find((dir) => fs.existsSync(path.join(dir, 'src', 'main.js'))) ?? null;
  if (!overlayDir) {
    return off(`CTD Overlay was not found (no src/main.js in ${candidates.join(' or ')}); set OVERLAY_DIR, or STUDIO=off`, port);
  }
  return { enabled: true, problem: null, overlayDir, entry: path.join(overlayDir, 'src', 'main.js'), port, dataDir, configDir };
}

// What the child inherits from Relay's environment: what Node and the OS need, and the operator's
// own SKP_* settings for Overlay (SKP_HOSTS, SKP_PUBLIC_URL, SKP_GITHUB_TOKEN …). Never the rest:
// Relay's own secrets (tunnel token, platform keys) stay with Relay.
const INHERITED = ['PATH', 'HOME', 'USER', 'LANG', 'LC_ALL', 'TZ', 'TMPDIR', 'TEMP', 'TMP', 'NODE_ENV', 'NODE_EXTRA_CA_CERTS', 'SystemRoot', 'SYSTEMROOT', 'WINDIR', 'ComSpec', 'PATHEXT', 'USERPROFILE', 'APPDATA', 'LOCALAPPDATA', 'ProgramData'];
const PINO_TO_SKP: Record<string, string> = { trace: 'debug', debug: 'debug', info: 'info', warn: 'warn', error: 'error', fatal: 'error' };
/** Relay's proxy reaches Overlay over loopback; Overlay believes its X-Forwarded-* only from there. */
const LOOPBACK_PROXY = ['127.0.0.1', '::1'];

/**
 * The child's environment. Overridable defaults (an SKP_* in Relay's environment wins):
 * SKP_EXPOSURE=lan, SKP_HOST=0.0.0.0 (OBS on the LAN keeps opening overlays at :4848),
 * SKP_FFMPEG=Relay's ffmpeg, SKP_LOG_LEVEL from LOG_LEVEL. Then `extra` (later wins). Always set
 * last: SKP_DATA_DIR, SKP_CONFIG_DIR, SKP_PORT, SKP_BASE_PATH=/studio, and SKP_TRUST_PROXY with
 * loopback added to the operator's list.
 */
export function studioChildEnv(
  studio: Pick<StudioConfig, 'dataDir' | 'configDir' | 'port'>,
  appConfig: Pick<AppConfig, 'ffmpegBin' | 'logLevel'>,
  parentEnv: NodeJS.ProcessEnv,
  extra: StudioChildEnv[] = [],
): NodeJS.ProcessEnv {
  const env: NodeJS.ProcessEnv = {};
  for (const name of INHERITED) if (parentEnv[name] !== undefined) env[name] = parentEnv[name];
  Object.assign(env, {
    SKP_EXPOSURE: 'lan',
    SKP_HOST: '0.0.0.0',
    SKP_FFMPEG: appConfig.ffmpegBin,
    SKP_LOG_LEVEL: PINO_TO_SKP[appConfig.logLevel] ?? 'info',
  });
  for (const [name, value] of Object.entries(parentEnv)) if (name.startsWith('SKP_') && value !== undefined && value !== '') env[name] = value;
  for (const more of extra) {
    for (const [name, value] of Object.entries(more())) if (value !== undefined) env[name] = value;
  }
  const trusted = (parentEnv.SKP_TRUST_PROXY ?? '').split(',').map((s) => s.trim()).filter(Boolean);
  return {
    ...env,
    SKP_DATA_DIR: studio.dataDir,
    SKP_CONFIG_DIR: studio.configDir,
    SKP_PORT: String(studio.port),
    SKP_BASE_PATH: STUDIO_PREFIX,
    SKP_TRUST_PROXY: [...new Set([...trusted, ...LOOPBACK_PROXY])].join(','),
  };
}

/** Overlay's data and key directories, made (0700) if missing. */
export function prepareStudioDirs(studio: Pick<StudioConfig, 'dataDir' | 'configDir'>): void {
  for (const dir of [studio.dataDir, studio.configDir]) {
    fs.mkdirSync(dir, { recursive: true, mode: 0o700 });
    try {
      fs.chmodSync(dir, 0o700);
    } catch {
      // A mounted dataset this user doesn't own keeps its mode; Overlay checks its key's own.
    }
  }
}

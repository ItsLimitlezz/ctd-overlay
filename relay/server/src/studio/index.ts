// Relay Pro's Studio: CTD Overlay run by Relay (docs/relay-pro/STUDIO.md). main.ts creates it
// (createStudio), binds it to the services (bindStudio) and starts and stops it; the proxy
// (routes.ts) and the status routes find it with studioOf(services). Nothing here is on the
// streaming path.

import path from 'node:path';
import type { Logger } from 'pino';
import type { AppConfig } from '../config.js';
import type { User } from '../../../shared/types.js';
import { loadStudioConfig, prepareStudioDirs, studioChildEnv, type StudioChildEnv, type StudioConfig } from './config.js';
import { createStudioIdentity, IDENTITY_FILE_ENV, identitySecretFile, type StudioIdentity } from './identity.js';
import { createStudioSupervisor, type StudioStatus, type StudioSupervisor, type StudioSupervisorOptions } from './supervisor.js';

export { STUDIO_PREFIX, STUDIO_ROOT_PATHS, type StudioChildEnv } from './config.js';
export type { StudioIdentity } from './identity.js';
export type { StudioState, StudioStatus } from './supervisor.js';

export interface Studio {
  readonly config: StudioConfig;
  /** Relay Pro §2: the signed identity header the proxy adds on /studio/ (identity.ts). */
  readonly identity: StudioIdentity;
  start(): void;
  stop(): Promise<void>;
  status(): StudioStatus;
  /** More environment for the child from the next start on (section 3: the internal link). */
  addChildEnv(more: StudioChildEnv): void;
}

export interface CreateStudioOptions {
  config: Pick<AppConfig, 'dataDir' | 'ffmpegBin' | 'logLevel'>;
  /** A logger for the Studio: Overlay's own log lines go here too. */
  log: Logger;
  env?: NodeJS.ProcessEnv;
  /** More environment for the child, read at every start (section 3: the internal link). */
  childEnv?: StudioChildEnv[];
  /** Relay's users, for the identity header's owner (the earliest admin). */
  users?: () => readonly Pick<User, 'id' | 'role' | 'createdAt'>[];
  cwd?: string;
  /** Tests: supervisor options (timings, the command). */
  supervisor?: Partial<StudioSupervisorOptions>;
}

export function createStudio(opts: CreateStudioOptions): Studio {
  const env = opts.env ?? process.env;
  const childEnv: StudioChildEnv[] = [...(opts.childEnv ?? [])];
  const config = loadStudioConfig(env, opts.config, opts.cwd);
  // Relay Pro §2: one sign-in. The secret's file is made before each start; its path turns on
  // Overlay's managed mode (its own sign-in off, Relay's identity header taken instead).
  const identity = createStudioIdentity({ file: identitySecretFile(config.configDir), users: opts.users ?? (() => []) });
  childEnv.unshift(() => ({ [IDENTITY_FILE_ENV]: identity.file }));
  const supervisor: StudioSupervisor = createStudioSupervisor({
    enabled: config.enabled,
    problem: config.problem,
    command: process.execPath,
    args: config.entry ? [config.entry] : [],
    cwd: config.overlayDir ?? undefined,
    env: () => studioChildEnv(config, opts.config, env, childEnv),
    port: config.port,
    log: opts.log,
    prepare: () => {
      prepareStudioDirs(config);
      identity.ensure();
    },
    ...opts.supervisor,
  });
  return {
    config,
    identity,
    start: () => supervisor.start(),
    stop: () => supervisor.stop(),
    status: () => supervisor.status(),
    addChildEnv: (more) => {
      childEnv.push(more);
    },
  };
}

const bound = new WeakMap<object, Studio>();

export function bindStudio(services: object, studio: Studio): void {
  bound.set(services, studio);
}

/** The Studio of these services, or null when none is bound (tests, tools). */
export function studioOf(services: object): Studio | null {
  return bound.get(services) ?? null;
}

/** Where Overlay's files are, for a log line. */
export function describeStudio(studio: Studio): Record<string, unknown> {
  const c = studio.config;
  return { enabled: c.enabled, port: c.port, overlayDir: c.overlayDir ? path.normalize(c.overlayDir) : null, dataDir: c.dataDir, configDir: c.configDir };
}

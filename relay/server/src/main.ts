// Composition root: build every service, wire them together, start listening.

import fs from 'node:fs';
import type https from 'node:https';
import path from 'node:path';
import pino, { type Logger } from 'pino';
import type { AppSettings } from '../../shared/api.js';
import { eventHubFor } from './api/event-hub.js';
import { bindIssueHistoryDatabase, issueHistoryFor } from './api/issue-history.js';
import { musicFor } from './music/music-service.js';
import { createAppRegistry } from './api/hub.js';
import { createLanHandler } from './api/lan.js';
import { createPairingService } from './api/pairing.js';
import { createScopeUpgradeService } from './api/scope-upgrade.js';
import { createChatHub } from './chat/chat-hub.js';
import { createBrowserManager } from './browser/browser-manager.js';
import { loadConfig, type AppConfig } from './config.js';
import { closeDatabase, openDatabase, type Db } from './db/database.js';
import { createRepos } from './db/repos.js';
import { EventBus } from './events.js';
import { buildApp } from './http/app.js';
import { createPushSupervisor } from './media/ffmpeg-supervisor.js';
import { createMediaServer } from './media/mediamtx.js';
import { GuestFeeds } from './media/guest-feeds.js';
import { createGuestFeedsRepo } from './db/guest-feeds-repo.js';
import { bindGuestFeeds } from './api/guest-feeds.js';
import { DEFAULT_GUEST_LIMITS } from './media/guest-feeds.js';
import { bindGuestRoutes, GuestRoutes, guestRoutesOf } from './media/guest-routes.js';
import { createGuestRoutesRepo } from './db/guest-routes-repo.js';
import { PullLinks } from './media/pull-links.js';
import { bindPullLinks } from './api/pull-links.js';
import { DEFAULT_PULL_LINK_MAX_READERS } from '../../shared/pull-links.js';
import { DEFAULT_PROFILE_ID } from '../../shared/types.js';
import { transcodeCapabilitiesFor } from './media/transcode-capabilities.js';
import { createTranscodeRuntime } from './media/transcode-settings.js';
import { errorMessage, redactText } from './orchestrator/async-utils.js';
import { createOrchestratorRegistry } from './orchestrator/registry.js';
import { chatPackStore } from './platforms/instagram/chat-pack.js';
import { createPlatformRegistry } from './platforms/registry.js';
import { bindReportsDatabase, reportsFor } from './reports/index.js';
import type { DriverContext } from './platforms/types.js';
import { createSecretBox, loadMasterKey } from './security/secretbox.js';
import { announceSetupCodeIfNeeded } from './security/setup-code.js';
import { profileSecretScope, type AppServices } from './services.js';
import { createBlobStore, resolveBlobLimits, type BlobLimits } from './storage/blob-store.js';
import { bindStudio, createStudio, describeStudio, studioOf } from './studio/index.js';
import { createTlsManager } from './tls/tls-manager.js';
import { internalLinkEnv, startInternalLink } from './studio/internal-link.js'; // Relay Pro §3
import { studioHostsEnv } from './studio/hosts.js';
import { inContainer, LAN_HTTP_HOST_ENV, localIPv4Addresses } from './api/access.js';
// Relay Pro §5: remote access without port forwarding (Cloudflare tunnel).
import { publicBaseUrlFn } from './tunnel/public-url.js';
import { bindRemoteAccess, RemoteAccess, remoteAccessOf, TUNNEL_SECRET_SCOPE } from './tunnel/remote-access.js';
import { bindSrtEncryption, SrtEncryption, SRT_SECRET_SCOPE } from './media/srt-encryption.js';
import { INTERNAL_READER_KEY, isValidKey } from './media/authorize.js';
import { DEFAULT_TUNNEL_PORT } from '../../shared/tunnel.js';

export const DEFAULT_APP_SETTINGS: AppSettings = {
  publicBaseUrl: '',
  ingestHost: '',
  disconnectGraceSec: 15,
};

function readVersion(): string {
  try {
    const pkg = JSON.parse(fs.readFileSync(path.resolve('package.json'), 'utf8')) as { version?: string };
    return pkg.version ?? '0.0.0';
  } catch {
    return '0.0.0';
  }
}

/**
 * Hard deadline for a graceful shutdown. Keep it under the container's stop grace period
 * (stop_grace_period: 30s in docker-compose.yml and the TrueNAS app YAML). The orchestrator
 * teardown fits inside: push stop (<= ~7 s) + end() (DEFAULT_TIMINGS.shutdownEndTimeoutMs, 15 s),
 * leaving the rest for the browser session save and closing the listeners.
 */
export const SHUTDOWN_FORCE_EXIT_MS = 28_000;

async function saveBrowserSessions(services: AppServices): Promise<void> {
  let accounts: { id: string }[];
  try {
    accounts = services.repos.accounts.list();
  } catch {
    return;
  }
  await Promise.all(
    accounts.map((a) =>
      services.browser.save(a.id).catch((err: unknown) =>
        services.log.warn({ accountId: a.id, error: err instanceof Error ? err.message : String(err) }, 'saving browser session on shutdown failed'),
      ),
    ),
  );
}

/** Secret-free log fields for something thrown (messages and stacks can embed RTMP URLs with keys). */
function crashFields(err: unknown): { error: string; name?: string; stack?: string } {
  if (!(err instanceof Error)) return { error: errorMessage(err) };
  return { error: errorMessage(err), name: err.name, ...(err.stack ? { stack: redactText(err.stack) } : {}) };
}

/**
 * Process-level safety net. An uncaught exception leaves the process in an unknown state: log it
 * and exit non-zero, so Docker (restart: unless-stopped) or TrueNAS restarts the app. An unhandled
 * promise rejection is only logged (Node's default would kill the process for it). Returns a
 * function that removes the handlers (tests).
 */
export function installProcessHandlers(
  log: Pick<Logger, 'fatal' | 'error'>,
  exit: (code: number) => void = (code) => process.exit(code),
): () => void {
  let exiting = false;
  const onException = (err: unknown, origin: string): void => {
    try {
      log.fatal({ ...crashFields(err), origin }, 'uncaught exception; exiting so the app is restarted');
    } catch {
      console.error('uncaught exception; exiting', errorMessage(err));
    }
    if (exiting) return;
    exiting = true;
    exit(1);
  };
  const onRejection = (reason: unknown): void => {
    try {
      log.error(crashFields(reason), 'unhandled promise rejection');
    } catch {
      console.error('unhandled promise rejection', errorMessage(reason));
    }
  };
  process.on('uncaughtException', onException);
  process.on('unhandledRejection', onRejection);
  return () => {
    process.off('uncaughtException', onException);
    process.off('unhandledRejection', onRejection);
  };
}

/** The database each set of services opened (createServices), closed last at shutdown (closeAppDatabase). */
const appDatabases = new WeakMap<AppServices, Db>();

/**
 * Closes the services' app.db (stream reports, music and the issue history keep their tables in it
 * too: one node:sqlite handle). Call it last, once everything that writes has stopped: the WAL is
 * checkpointed and the -wal/-shm removed. Never throws (logs instead); safe to call twice.
 */
export function closeAppDatabase(services: AppServices): void {
  const db = appDatabases.get(services);
  if (!db) return;
  appDatabases.delete(services);
  try {
    closeDatabase(db);
  } catch (err) {
    services.log.warn({ error: errorMessage(err) }, 'closing the database failed');
  }
}

/**
 * Relay's data is its own (password and token hashes, encrypted secrets): DATA_DIR 0700. Best effort:
 * a mounted dataset this user doesn't own keeps its mode, with a warning. Files are made 0600 by the
 * umask main() sets (process.umask(0o077)).
 */
export function makeDataDirPrivate(dataDir: string, log: Pick<Logger, 'warn'>): void {
  try {
    fs.mkdirSync(dataDir, { recursive: true, mode: 0o700 });
    if ((fs.statSync(dataDir).mode & 0o077) !== 0) fs.chmodSync(dataDir, 0o700);
  } catch (err) {
    log.warn({ dataDir, error: errorMessage(err) }, 'could not make the data directory private (chmod 0700): other users on this host may read it');
  }
  // The database an older Relay made under umask 022 (0644): owner only too.
  for (const name of ['app.db', 'app.db-wal', 'app.db-shm']) {
    const file = path.join(dataDir, name);
    try {
      if ((fs.statSync(file).mode & 0o077) !== 0) fs.chmodSync(file, 0o600);
    } catch {
      /* not there, or not ours to change: the directory's mode protects it */
    }
  }
}

/** Owner-only files and directories for everything Relay (and the children it starts) makes from now on. */
export const PRIVATE_UMASK = 0o077;

export async function createServices(config: AppConfig): Promise<AppServices> {
  fs.mkdirSync(config.dataDir, { recursive: true });

  const log = pino({
    level: config.logLevel,
    redact: {
      paths: ['*.password', '*.passphrase', '*.streamKey', '*.accessToken', '*.refreshToken', '*.token', '*.url', 'req.headers.cookie'],
      censor: '[redacted]',
    },
  });
  const bus = new EventBus();
  const masterKey = loadMasterKey(config);
  const secretBox = createSecretBox(masterKey);
  const db = openDatabase(path.join(config.dataDir, 'app.db'));
  const repos = createRepos(db, secretBox);

  // Relay Pro §5: the tunnel token (TUNNEL_TOKEN, else Settings → Remote access, encrypted), its
  // loopback listener and cloudflared. Nothing runs without a token.
  const remoteAccess = new RemoteAccess({
    log: log.child({ mod: 'tunnel' }),
    secrets: repos.secrets.scoped(TUNNEL_SECRET_SCOPE),
    envToken: config.tunnel?.token ?? null,
    port: config.tunnel?.port ?? DEFAULT_TUNNEL_PORT,
    bin: config.tunnel?.bin ?? 'cloudflared',
  });
  // TLS_MODE=auto asks Let's Encrypt for nothing while a tunnel token is set.
  const tls = createTlsManager({ config, log: log.child({ mod: 'tls' }), settings: repos.settings }, { tunnelActive: () => remoteAccess.wantsTunnel() });
  // Guest feeds (docs/GUEST-FEEDS.md): remote guests publish to guest/<slot> on the same MediaMTX;
  // read back only as LL-HLS / thumbnails, never pushed. Own table track (guest_feeds_meta).
  const guests = new GuestFeeds({
    repo: createGuestFeedsRepo(db),
    secrets: repos.secrets,
    bus,
    log: log.child({ mod: 'guest-feeds' }),
    limits: config.guestFeeds ?? DEFAULT_GUEST_LIMITS,
  });
  // Every profile's OBS ingest (the default profile keeps live/landscape|vertical and the 'ingest' keys).
  // Guest feed routing (docs/GUEST-FEEDS.md → Routing): passthrough to custom servers or into a
  // profile's input. Its own push supervisor and bus; the auth hook asks it about route keys.
  let liveCheck: (profileId: string) => boolean = () => false;
  let selfHosts: () => string[] = () => [];
  const guestRoutes = new GuestRoutes({
    config,
    repo: createGuestRoutesRepo(db),
    guests,
    secrets: repos.secrets,
    settings: repos.settings,
    profiles: repos.profiles,
    bus,
    log: log.child({ mod: 'guest-routes' }),
    isLive: (profileId) => liveCheck(profileId),
    selfHosts: () => selfHosts(),
  });
  // Pull links (docs/GUEST-FEEDS.md → Pull link): OBS Media Source / VLC read a guest feed (or a
  // profile's own feed) straight from MediaMTX with a per-feed read key. Off by default.
  const pull = new PullLinks({
    secrets: repos.secrets,
    log: log.child({ mod: 'pull-links' }),
    maxReaders: config.pullLinkMaxReaders ?? DEFAULT_PULL_LINK_MAX_READERS,
    guestProfileOf: (slot) => guests.profileOf(slot),
    slugOf: (profileId) => {
      if (profileId === DEFAULT_PROFILE_ID) return null;
      return repos.profiles.get(profileId)?.slug;
    },
    profileOfSlug: (slug) => {
      if (slug === null) return DEFAULT_PROFILE_ID;
      const row = repos.profiles.getBySlug(slug);
      return row && row.id !== DEFAULT_PROFILE_ID ? row.id : null;
    },
  });
  bus.on('guest-feeds-changed', (e) => {
    for (const slot of e.removed) void pull.forgetGuest(slot).catch(() => {});
  });
  void pull.load().catch((err: unknown) => log.error({ err: err instanceof Error ? err.message : String(err) }, 'Could not load pull link keys'));
  // SRT encryption (docs/SRT.md → Encryption): one passphrase per install, on by default. An install
  // whose ingest secret already exists handed out SRT addresses before: Settings says to update them.
  const srtEncryption = new SrtEncryption({
    secrets: repos.secrets.scoped(SRT_SECRET_SCOPE),
    settings: repos.settings,
    log: log.child({ mod: 'srt' }),
    existingInstall: async () => isValidKey(await repos.secrets.scoped(profileSecretScope(DEFAULT_PROFILE_ID, 'ingest')).get(INTERNAL_READER_KEY)),
  });
  const media = createMediaServer({ config, bus, log: log.child({ mod: 'mediamtx' }), repos, guests, routeAuth: guestRoutes, pull, srtEncryption });
  guestRoutes.attachMedia(media);
  void guestRoutes.load();
  // Push ids are destination ids; the supervisor reads the destination's profile to pick its feeds.
  // A destination with a transcoding profile encodes in its own push while Settings → Transcoding is
  // on (off by default; docs/TRANSCODING.md). The capability service lives on `services`, built below.
  const pushes = createPushSupervisor({
    config,
    bus,
    log: log.child({ mod: 'ffmpeg' }),
    media,
    repos,
    transcode: createTranscodeRuntime(repos.settings, () => transcodeCapabilitiesFor(services)),
  });
  const browser = createBrowserManager({ config, log: log.child({ mod: 'browser' }), secrets: repos.secrets });
  // Per-profile chat + overlay tokens (the default profile keeps its 'chat' scope token, so the
  // existing OBS overlay URL keeps working).
  const chat = createChatHub({ bus, log: log.child({ mod: 'chat' }), secrets: repos.secrets, profiles: repos.profiles });
  const platforms = createPlatformRegistry();
  // The hub: connected apps (presence + resources) and "connect this app" pairing requests.
  const apps = createAppRegistry({ repos, bus, log: log.child({ mod: 'apps' }) });
  const pairings = createPairingService({ repos, bus, log: log.child({ mod: 'pairing' }), config });
  // Paired apps asking for more scopes for the token they hold (docs/API.md §9.3.1).
  const scopeUpgrades = createScopeUpgradeService({ repos, bus, log: log.child({ mod: 'scope-upgrade' }) });

  // Show-profile assets and bundles under DATA_DIR/blobs. Limits: defaults < ASSETS_QUOTA_BYTES < the
  // 'assets.limits' setting (Partial<BlobLimits>), read on every upload so a change applies at once.
  const blobStore = createBlobStore({
    dataDir: config.dataDir,
    repo: repos.blobs,
    limits: () => resolveBlobLimits(config.assetLimits, repos.settings.get<Partial<BlobLimits> | null>('assets.limits', null)),
    log: log.child({ mod: 'blobs' }),
  });

  const appSettings = (): AppSettings => ({ ...DEFAULT_APP_SETTINGS, ...repos.settings.get<Partial<AppSettings>>('app', {}) });

  // Every outside link (QR connect, OAuth redirects, overlay links, approve links): the "Public
  // address" setting, else the tunnel's hostname (Relay Pro §5), else PUBLIC_HOST / the public IP.
  const publicBaseUrl = publicBaseUrlFn({
    setting: () => appSettings().publicBaseUrl,
    tunnelHostname: () => remoteAccess.tunnelHostname(),
    config,
    publicIp: () => tls.status().publicIp,
  });

  const services = {
    config,
    log,
    bus,
    repos,
    secretBox,
    media,
    pushes,
    browser,
    chat,
    platforms,
    apps,
    pairings,
    scopeUpgrades,
    tls,
    blobStore,
    appSettings,
    publicBaseUrl,
  } as Omit<AppServices, 'orchestrators' | 'driverContext'> as AppServices;

  bindGuestFeeds(services, guests);
  bindRemoteAccess(services, remoteAccess);
  bindGuestRoutes(services, guestRoutes);
  bindPullLinks(services, pull);
  bindSrtEncryption(services, srtEncryption);
  liveCheck = (profileId) => {
    try {
      return services.orchestrators.get(profileId).state().status !== 'offline';
    } catch {
      return false;
    }
  };
  selfHosts = () => [appSettings().ingestHost, config.publicHost ?? '', config.publicIp ?? '', tls.status().publicIp ?? ''].filter((h): h is string => Boolean(h));

  services.driverContext = async ({ platform, accountId, destinationId, signal }): Promise<DriverContext> => {
    const app = await repos.secrets.scoped(`app:${platform}`).getJson<Record<string, string>>('values');
    return {
      log: log.child({ mod: `platform:${platform}`, accountId, destinationId }),
      accountSecrets: accountId ? repos.secrets.scoped(`account:${accountId}`) : null,
      destinationSecrets: destinationId ? repos.secrets.scoped(`destination:${destinationId}`) : null,
      app: app && Object.keys(app).length > 0 ? app : null,
      browser,
      publicBaseUrl: publicBaseUrl(),
      signal: signal ?? new AbortController().signal,
      async updateAccount(patch) {
        if (!accountId) return;
        const updated = repos.accounts.update(accountId, patch);
        bus.emit('account', updated);
      },
    };
  };

  // One go-live engine per profile; profiles run independently and can be live at the same time.
  services.orchestrators = createOrchestratorRegistry(services);
  // Stream reports keep their tables in app.db, on their own schema track (reports/schema.ts).
  bindReportsDatabase(services, db);
  // The 7-day issue history (docs/API.md §17.7): its own table track too (db/issue-history-repo.ts).
  bindIssueHistoryDatabase(services, db);
  // Relay Pro's Studio: CTD Overlay as a child process Relay supervises, served under /studio/
  // (docs/relay-pro/STUDIO.md). Started in main() once Relay listens; never on the streaming path.
  // More environment for the child (read at every start) is added with studio.addChildEnv().
  // Relay Pro §2: the Studio's identity header names the earliest admin as Overlay's owner.
  const studio = createStudio({ config, log: log.child({ mod: 'studio' }), users: () => repos.users.list() });
  // SKP_HOSTS (where Overlay builds overlay URLs for CTD OBS), unless the operator set it: the
  // ingest host setting, LAN_HTTP_HOST, this machine's LAN addresses, the public address' host.
  studio.addChildEnv(
    studioHostsEnv({
      env: process.env,
      configDir: studio.config.configDir,
      sources: () => ({
        ingestHost: appSettings().ingestHost,
        lanHttpHost: process.env[LAN_HTTP_HOST_ENV] ?? null,
        publicBaseUrl: publicBaseUrl(),
        localAddresses: localIPv4Addresses(),
        inContainer: inContainer(),
      }),
      onDefault: (hosts) => log.child({ mod: 'studio' }).info({ hosts }, 'SKP_HOSTS is not set: the Studio builds overlay URLs for these hosts (set SKP_HOSTS to choose)'),
    }),
  );
  bindStudio(services, studio);
  appDatabases.set(services, db);
  return services;
}

/** Stop the hub's background timers (presence checks, pairing and scope-upgrade expiry), when the implementation has them. */
function closeHub(services: AppServices): void {
  for (const part of [services.apps, services.pairings, services.scopeUpgrades]) (part as Partial<{ close(): void }>).close?.();
}

export async function main(): Promise<void> {
  // Before anything is written: app.db and its -wal, keys, certificates, Overlay's files (the
  // children inherit it) are made owner-only. MediaMTX, FFmpeg, Chromium and Overlay run as this
  // same user, so nothing that must read them is shut out.
  process.umask(PRIVATE_UMASK);
  const config = loadConfig(process.env, readVersion());
  const services = await createServices(config);
  const { log } = services;
  installProcessHandlers(log);
  makeDataDirPrivate(config.dataDir, log);

  // External API event buffer: subscribe before anything starts emitting.
  const apiEvents = eventHubFor(services);
  // Issue history: records the hub's issue.raised / issue.cleared (closes what the last run left open, prunes hourly).
  const issueHistory = issueHistoryFor(services);
  issueHistory?.start();
  // Spotify now playing + chat song requests (listens to chat, polls connected profiles).
  const music = musicFor(services);
  music.start();
  // Daily: drop blobs no show-profile revision or library entry has referenced for 7 days.
  const stopBlobGc = services.blobStore.startGc();
  // Which video encoders work here (docs/TRANSCODING.md §4): test encodes in the background, at low
  // priority; never delays startup and never touches streaming.
  const transcodeCaps = transcodeCapabilitiesFor(services);
  void transcodeCaps.start();

  // The Instagram chat reader's selector pack: load the operator's override, if one is stored
  // (docs/PLATFORMS.md → Instagram). A stored pack that no longer validates is ignored.
  const packProblems = chatPackStore.attach(services.repos.settings);
  if (packProblems.length > 0) log.warn({ problems: packProblems }, 'stored Instagram chat selector pack ignored; using the built-in one');
  else if (chatPackStore.state().source === 'override') log.info({ version: chatPackStore.active().version }, 'Instagram chat selector pack: operator override active');

  await services.media.start();
  await services.orchestrators.init();
  // Stream reports (docs/REPORTS.md): listens to the event bus; never in the go-live path.
  const reports = reportsFor(services);
  reports.start();

  // Relay Pro §5: read the stored tunnel token first, so TLS_MODE=auto knows whether to skip Let's Encrypt.
  await remoteAccessOf(services)?.load();
  const tlsMaterial = await services.tls.init();
  const app = await buildApp(services, tlsMaterial);
  await app.listen({ host: '0.0.0.0', port: config.webPort });
  log.info(`Web UI listening on ${tlsMaterial ? 'https' : 'http'}://0.0.0.0:${config.webPort}`);

  // LAN clients get /api/v1, /dock and /overlay over plain HTTP on HTTP_PORT (TLS modes only).
  services.tls.setLanHandler?.(createLanHandler(app));
  // Relay Pro §5: with a tunnel token, cloudflared delivers to 127.0.0.1:TUNNEL_PORT (all of it the internet).
  await remoteAccessOf(services)?.start(createLanHandler(app));

  // Relay Pro §3: the built-in Overlay's link (token file + loopback-only /api/v1; studio/internal-link.ts).
  // Before the supervisor starts Overlay (it reads internalLinkEnv()). A failure never stops Relay.
  const internalLink = await startInternalLink(services, app).catch((err: unknown) => {
    log.error({ error: errorMessage(err) }, 'internal link for Relay Pro Studio could not start');
    return null;
  });
  // The Studio child gets the link's address and token file at every start (none when it didn't start).
  if (internalLink) studioOf(services)?.addChildEnv(() => ({ ...internalLinkEnv() }));

  await services.tls.start((material) => {
    if (tlsMaterial) {
      (app.server as https.Server).setSecureContext({ key: material.key, cert: material.cert });
      log.info('TLS certificate reloaded');
    }
  });

  announceSetupCodeIfNeeded(services.repos, log);

  // The Studio (CTD Overlay) starts once Relay serves; it restarts by itself if it exits.
  const studio = studioOf(services);
  if (studio) {
    log.info({ studio: describeStudio(studio) }, 'Studio (CTD Overlay)');
    studio.start();
  }

  let shuttingDown = false;
  const shutdown = async (signal: string) => {
    if (shuttingDown) return;
    shuttingDown = true;
    log.info({ signal }, 'shutting down');
    const force = setTimeout(() => {
      log.warn('shutdown took too long; exiting');
      process.exit(1);
    }, SHUTDOWN_FORCE_EXIT_MS);
    force.unref();
    // The Studio stops beside the rest (SIGTERM, SIGKILL after 10 s): it never holds up a stream's end.
    const studioStopped = studio?.stop().catch((err: unknown) => log.warn({ err }, 'stopping the Studio failed'));
    try {
      // Save browser sessions up front (storage state only, contexts stay open for end()), so a
      // slow end() cannot cost the login. browser.shutdown() saves again and closes afterwards.
      const earlySave = saveBrowserSessions(services);
      // Every profile's session ends in parallel, within the same budget.
      await services.orchestrators.shutdown();
      await earlySave;
      await services.pushes.stopAll();
      await guestRoutesOf(services)?.stopAll();
      await services.browser.shutdown();
      await services.media.stop();
      await remoteAccessOf(services)?.stop(); // Relay Pro §5
      await services.tls.stop();
      await studioStopped;
      await internalLink?.close(); // Relay Pro §3
      await app.close();
      music.close();
      reports.close();
      stopBlobGc();
      transcodeCaps.close();
      issueHistory?.close();
      apiEvents.close();
      closeHub(services);
    } catch (err) {
      log.error({ err }, 'error during shutdown');
    }
    // Last, once nothing writes: app.db checkpointed and closed (no -wal left after a clean stop).
    closeAppDatabase(services);
    log.info('stopped');
    process.exit(0);
  };
  process.on('SIGINT', () => void shutdown('SIGINT'));
  process.on('SIGTERM', () => void shutdown('SIGTERM'));
}

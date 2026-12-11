// SRT encryption end to end (docs/SRT.md → Encryption) with the real binaries, through Relay's own
// MediaServer, its auth hook and SrtEncryption:
//
//   - MediaMTX starts with the passphrase in pathDefaults (srtPublishPassphrase / srtReadPassphrase)
//   - FFmpeg publishes over SRT with the address Relay builds (…&passphrase=…): accepted
//   - no passphrase, or a wrong one: refused
//   - an SRT pull link read with the passphrase works, without it is refused
//   - Relay's own reads (loopback RTMP, what thumbnails, probes and pushes use) are unaffected
//   - SRTLA: FFmpeg → srtla_send → srtla_rec → MediaMTX with the passphrase (encrypted end to end):
//     accepted; without: refused (skipped when ./tools has no srtla_send)
//   - regenerate while a feed is in: refused (feeds_live); forced: applied at runtime (no restart),
//     the old passphrase is refused, the new one accepted
//   - encryption off: plain SRT accepted again
//   - the passphrase never reaches Relay's logs
//
//   npm run setup-tools && npm run e2e:srt-passphrase

import { spawn, type ChildProcess } from 'node:child_process';
import crypto from 'node:crypto';
import { existsSync } from 'node:fs';
import fs from 'node:fs/promises';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { Writable } from 'node:stream';
import pino from 'pino';
import { srtPublishUrlFromStreamKey } from '../shared/srt.js';
import { srtlaEndpointFromStreamKey } from '../shared/srtla.js';
import { DEFAULT_PROFILE_ID, type Feed, type FeedState } from '../shared/types.js';
import { loadConfig } from '../server/src/config.js';
import { openDatabase } from '../server/src/db/database.js';
import { createRepos } from '../server/src/db/repos.js';
import { EventBus } from '../server/src/events.js';
import { createMediaServer, udpPortFree } from '../server/src/media/mediamtx.js';
import { PullLinks, type PullTarget } from '../server/src/media/pull-links.js';
import { SRT_SECRET_SCOPE, SrtEncryption, SrtFeedsLiveError } from '../server/src/media/srt-encryption.js';
import { createSecretBox } from '../server/src/security/secretbox.js';

const children = new Set<ChildProcess>();
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

function freePort(): Promise<number> {
  return new Promise((resolve, reject) => {
    const srv = net.createServer();
    srv.once('error', reject);
    srv.listen(0, '127.0.0.1', () => {
      const { port } = srv.address() as net.AddressInfo;
      srv.close(() => resolve(port));
    });
  });
}

async function freeUdpPort(): Promise<number> {
  for (let i = 0; i < 50; i++) {
    const p = 20_000 + Math.floor(Math.random() * 20_000);
    if (await udpPortFree(p)) return p;
  }
  throw new Error('no free UDP port');
}

type Proc = ChildProcess & { tail: string[] };
function proc(bin: string, args: string[]): Proc {
  const child = spawn(bin, args, { stdio: ['ignore', 'pipe', 'pipe'], windowsHide: true }) as Proc;
  child.tail = [];
  for (const s of [child.stdout, child.stderr]) {
    s?.setEncoding('utf8');
    s?.on('data', (d: string) => {
      for (const l of d.split(/\r?\n/)) if (l) child.tail.push(l);
      child.tail.splice(0, Math.max(0, child.tail.length - 20));
    });
  }
  children.add(child);
  child.on('exit', () => children.delete(child));
  return child;
}

function exitCode(child: ChildProcess, timeoutMs: number): Promise<number | null> {
  if (child.exitCode !== null || child.signalCode !== null) return Promise.resolve(child.exitCode);
  return new Promise((resolve) => {
    const timer = setTimeout(() => resolve(null), timeoutMs);
    child.once('exit', (code) => {
      clearTimeout(timer);
      resolve(code);
    });
  });
}

async function until(check: () => boolean, timeoutMs: number, what: string): Promise<void> {
  const deadline = Date.now() + timeoutMs;
  while (!check()) {
    if (Date.now() > deadline) throw new Error(`timed out after ${timeoutMs / 1000} s waiting for ${what}`);
    await sleep(100);
  }
}

async function step<T>(name: string, fn: () => Promise<T>): Promise<T> {
  const t0 = Date.now();
  process.stdout.write(`- ${name} ... `);
  try {
    const result = await fn();
    console.log(`ok (${((Date.now() - t0) / 1000).toFixed(1)} s)`);
    return result;
  } catch (err) {
    console.log('FAILED');
    throw err;
  }
}

function pattern(url: string, extra: string[] = []): string[] {
  return [
    '-hide_banner', '-nostdin', '-loglevel', 'error', '-re',
    '-f', 'lavfi', '-i', 'testsrc2=size=640x360:rate=30',
    '-f', 'lavfi', '-i', 'sine=frequency=700',
    '-c:v', 'libx264', '-preset', 'veryfast', '-tune', 'zerolatency', '-bf', '0', '-g', '30', '-pix_fmt', 'yuv420p', '-b:v', '1000k',
    '-c:a', 'aac', '-b:a', '96k',
    ...extra, '-pkt_size', '1316', '-f', 'mpegts', url,
  ];
}

async function run(): Promise<void> {
  const [rtmpPort, apiPort, hlsPort] = await Promise.all([freePort(), freePort(), freePort()]);
  const srtPort = await freeUdpPort();
  const srtlaPort = await freeUdpPort();
  const dataDir = await fs.mkdtemp(path.join(os.tmpdir(), 'ctd-srt-pass-'));
  const config = loadConfig({
    DATA_DIR: dataDir,
    RTMP_PORT: String(rtmpPort),
    SRT_PORT: String(srtPort),
    SRTLA_PORT: String(srtlaPort),
    SRTLA_BIN: process.env.SRTLA_BIN,
    MEDIAMTX_API_PORT: String(apiPort),
    MEDIAMTX_HLS_PORT: String(hlsPort),
    MEDIAMTX_BIN: process.env.MEDIAMTX_BIN,
    FFMPEG_BIN: process.env.FFMPEG_BIN,
    TLS_MODE: 'off',
  });
  for (const bin of [config.mediamtxBin, config.ffmpegBin]) {
    if (!existsSync(bin)) throw new Error(`${bin} not found; run \`npm run setup-tools\` first`);
  }
  const srtlaSend = path.join(path.dirname(config.srtlaBin!), 'srtla_send');
  const haveSrtla = existsSync(config.srtlaBin!) && existsSync(srtlaSend);
  const ff = config.ffmpegBin;

  const logLines: string[] = [];
  const sink = new Writable({
    write(chunk: Buffer, _enc, cb) {
      logLines.push(chunk.toString());
      if (process.env.SRT_PASS_E2E_LOG) process.stderr.write(chunk);
      cb();
    },
  });
  const log = pino({ level: 'trace' }, sink);
  const bus = new EventBus();
  const repos = createRepos(openDatabase(':memory:'), createSecretBox(crypto.randomBytes(32)));
  const pull = new PullLinks({
    secrets: repos.secrets,
    log,
    maxReaders: 2,
    guestProfileOf: () => null,
    slugOf: (id) => (id === DEFAULT_PROFILE_ID ? null : undefined),
    profileOfSlug: (slug) => (slug === null ? DEFAULT_PROFILE_ID : null),
  });
  await pull.load();
  const enc = new SrtEncryption({ secrets: repos.secrets.scoped(SRT_SECRET_SCOPE), settings: repos.settings, log: log.child({ mod: 'srt' }), existingInstall: async () => false });
  const media = createMediaServer({ config, bus, log: log.child({ mod: 'mediamtx' }), repos, pull, srtEncryption: enc });
  const host = '127.0.0.1';
  const online = (feed: Feed) => media.feed(DEFAULT_PROFILE_ID, feed).online && !!media.feed(DEFAULT_PROFILE_ID, feed).video;
  const passphrases: string[] = [];

  /** Publish to a feed; resolves 'online' or 'refused' (FFmpeg exits non-zero, the feed stays offline). */
  const tryPublish = async (feed: Feed, url: string, viaSrtla = false): Promise<{ result: 'online' | 'refused'; p: Proc; tail: string }> => {
    let sender: Proc | null = null;
    let target = url;
    if (viaSrtla) {
      const port = await freeUdpPort();
      const ips = path.join(dataDir, 'srtla_ips');
      await fs.writeFile(ips, '127.0.0.1\n');
      sender = proc(srtlaSend, [String(port), '127.0.0.1', String(srtlaPort), ips]);
      await sleep(1500);
      target = url.replace(/^srtla:\/\/[^?]+/, `srt://127.0.0.1:${port}`);
    }
    const p = proc(ff, pattern(target));
    const deadline = Date.now() + 20_000;
    while (Date.now() < deadline) {
      if (online(feed)) return { result: 'online', p, tail: '' };
      if (p.exitCode !== null) break;
      await sleep(150);
    }
    await exitCode(p, 1000);
    p.kill('SIGKILL');
    sender?.kill('SIGKILL');
    if (online(feed)) return { result: 'online', p, tail: '' };
    return { result: 'refused', p, tail: p.tail.slice(-2).join(' | ') };
  };
  const stopPublish = async (feed: Feed, p: Proc) => {
    p.kill('SIGKILL');
    await until(() => !media.feed(DEFAULT_PROFILE_ID, feed).online, 20_000, `${feed} offline`);
  };
  const expectRefused = async (feed: Feed, url: string, what: string, viaSrtla = false) => {
    const r = await tryPublish(feed, url, viaSrtla);
    if (r.result !== 'refused') {
      r.p.kill('SIGKILL');
      throw new Error(`accepted ${what}`);
    }
    return r.tail;
  };

  try {
    console.log(`MediaMTX ${config.mediamtxBin}\nFFmpeg   ${ff}\nSRT :${srtPort}/udp${haveSrtla ? `, SRTLA :${srtlaPort}/udp` : ' (no srtla_send: SRTLA steps skipped)'}\n`);
    await step('start: MediaMTX with the passphrase in pathDefaults', async () => {
      await media.start();
      await sleep(haveSrtla ? 1500 : 300);
      const yml = await fs.readFile(path.join(dataDir, 'mediamtx', 'mediamtx.yml'), 'utf8');
      const p = enc.passphrase();
      if (!p || !yml.includes(`srtPublishPassphrase: "${p}"`) || !yml.includes(`srtReadPassphrase: "${p}"`)) throw new Error('passphrase not in the config');
      if (!media.srtStatus?.().encrypted) throw new Error('status not encrypted');
      passphrases.push(p);
    });
    const field = (feed: Feed) => media.streamKeyField(DEFAULT_PROFILE_ID, feed);
    const pubUrl = async (feed: Feed, pass: string | null) => srtPublishUrlFromStreamKey(host, srtPort, media.appName, await field(feed), undefined, pass)!;

    const land = await step('publish over SRT with the address Relay shows (…&passphrase=…): accepted', async () => {
      const url = await pubUrl('landscape', enc.passphrase());
      if (!url.includes('&passphrase=')) throw new Error('no passphrase in the address');
      const r = await tryPublish('landscape', url);
      if (r.result !== 'online') throw new Error(`refused: ${r.tail}`);
      return r.p;
    });

    await step('publish without the passphrase: refused', async () => {
      await expectRefused('vertical', await pubUrl('vertical', null), 'a publish without the passphrase');
      await until(() => logLines.some((l) => l.includes('passphrase not provided by client')), 5_000, 'MediaMTX: "passphrase not provided by client"');
    });
    await step('publish with a wrong passphrase: refused', async () => {
      await expectRefused('vertical', await pubUrl('vertical', 'WrongPassphrase_0123456789'), 'a wrong passphrase');
      await until(() => logLines.some((l) => l.includes('invalid passphrase')), 5_000, 'MediaMTX: "invalid passphrase"');
    });

    const target: PullTarget = { kind: 'feed', profileId: DEFAULT_PROFILE_ID, feed: 'landscape' };
    await step('SRT pull link: read with the passphrase works, without it is refused', async () => {
      await pull.setEnabled(target, true);
      const info = pull.info(target, host, rtmpPort, media.srtStatus!(), enc.passphrase());
      const good = proc(ff, ['-hide_banner', '-nostdin', '-loglevel', 'error', '-i', info.srtUrl!, '-t', '2', '-f', 'null', '-']);
      if ((await exitCode(good, 20_000)) !== 0) throw new Error(`read with the passphrase failed: ${good.tail.slice(-2).join(' | ')}`);
      const bare = pull.info(target, host, rtmpPort, media.srtStatus!(), null).srtUrl!;
      const bad = proc(ff, ['-hide_banner', '-nostdin', '-loglevel', 'error', '-i', bare, '-t', '2', '-f', 'null', '-']);
      if ((await exitCode(bad, 20_000)) === 0) throw new Error('read without the passphrase worked');
    });

    await step("Relay's own reads (loopback RTMP: thumbnails, probes, pushes) are unaffected", async () => {
      const r = proc(ff, ['-hide_banner', '-nostdin', '-loglevel', 'error', '-i', media.readUrl(DEFAULT_PROFILE_ID, 'landscape'), '-t', '2', '-f', 'null', '-']);
      if ((await exitCode(r, 20_000)) !== 0) throw new Error(`internal read failed: ${r.tail.slice(-2).join(' | ')}`);
    });

    if (haveSrtla && media.srtlaStatus?.().enabled) {
      await step('SRTLA (srtla_send → srtla_rec → MediaMTX) with the passphrase: accepted (encrypted end to end)', async () => {
        const e = srtlaEndpointFromStreamKey(host, srtlaPort, media.appName, await field('vertical'), enc.passphrase())!;
        const r = await tryPublish('vertical', e.url, true);
        if (r.result !== 'online') throw new Error(`refused: ${r.tail}`);
        await stopPublish('vertical', r.p);
      });
      await step('SRTLA without the passphrase: refused', async () => {
        const e = srtlaEndpointFromStreamKey(host, srtlaPort, media.appName, await field('vertical'), null)!;
        await expectRefused('vertical', e.url, 'SRTLA without the passphrase', true);
      });
    }

    await step('regenerate while a feed is in: refused (feeds_live)', async () => {
      try {
        await enc.regenerate();
      } catch (err) {
        if (err instanceof SrtFeedsLiveError) return;
        throw err;
      }
      throw new Error('regenerated while live');
    });

    await step('regenerate, forced: applied at runtime (no MediaMTX restart); old passphrase refused, new accepted', async () => {
      const old = enc.passphrase()!;
      await enc.regenerate(true);
      const next = enc.passphrase()!;
      passphrases.push(next);
      if (next === old) throw new Error('same passphrase');
      land.kill('SIGKILL');
      await until(() => !online('landscape'), 20_000, 'landscape offline');
      if (!logLines.some((l) => l.includes('SRT encryption applied to the media server'))) throw new Error('not applied at runtime');
      if (logLines.some((l) => l.includes('restarting MediaMTX'))) throw new Error('MediaMTX was restarted');
      await expectRefused('landscape', await pubUrl('landscape', old), 'the old passphrase');
      const r = await tryPublish('landscape', await pubUrl('landscape', next));
      if (r.result !== 'online') throw new Error(`new passphrase refused: ${r.tail}`);
      await stopPublish('landscape', r.p);
    });

    await step('encryption off: plain SRT accepted again', async () => {
      await enc.setEnabled(false);
      if (media.srtStatus?.().encrypted) throw new Error('still encrypted');
      const r = await tryPublish('landscape', await pubUrl('landscape', null));
      if (r.result !== 'online') throw new Error(`refused: ${r.tail}`);
      await stopPublish('landscape', r.p);
    });

    await step("the passphrase never reaches Relay's logs", async () => {
      const text = logLines.join('');
      for (const p of passphrases) if (text.includes(p) || text.includes(encodeURIComponent(p))) throw new Error('a passphrase reached the logs');
      console.log(`\n  ${logLines.length} log lines checked`);
    });
    console.log('\nPASS');
  } finally {
    await media.stop().catch(() => {});
    for (const c of children) c.kill('SIGKILL');
    await fs.rm(dataDir, { recursive: true, force: true }).catch(() => {});
  }
}

run().then(
  () => process.exit(0),
  (err) => {
    console.error(err instanceof Error ? err.stack : err);
    for (const c of children) c.kill('SIGKILL');
    process.exit(1);
  },
);

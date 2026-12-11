import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { studioChildEnv } from './config.js';
import { defaultStudioHosts, overlayHost, studioHostsEnv, type StudioHostSources } from './hosts.js';

const base: StudioHostSources = { ingestHost: '', lanHttpHost: null, publicBaseUrl: '', localAddresses: [], inContainer: false };

describe('overlayHost', () => {
  it('takes the host out of a setting, in the form Overlay accepts (no port)', () => {
    expect(overlayHost('192.168.1.20')).toBe('192.168.1.20');
    expect(overlayHost(' NAS.lan:1935 ')).toBe('nas.lan');
    expect(overlayHost('https://Relay.Example.com:8443/x')).toBe('relay.example.com');
    expect(overlayHost('fd00::20')).toBe('[fd00::20]');
    expect(overlayHost('[fd00::20]:4848')).toBe('[fd00::20]');
    for (const none of ['', 'localhost', 'https://localhost:8443', '127.0.0.1', '::1', '0.0.0.0', 'not a host', '169.254.1.2']) expect(overlayHost(none)).toBeNull();
  });
});

describe('defaultStudioHosts', () => {
  it('the ingest host, LAN_HTTP_HOST, the LAN addresses and the public host; LAN ones first, each once', () => {
    expect(
      defaultStudioHosts({ ingestHost: 'stream.example.com', lanHttpHost: 'nas.lan', publicBaseUrl: 'https://stream.example.com', localAddresses: ['192.168.1.20', '10.0.0.5', '203.0.113.7'], inContainer: false }),
    ).toEqual(['nas.lan', '192.168.1.20', '10.0.0.5', 'stream.example.com']);
  });

  it('in a container its own addresses are not the LAN\'s: left out', () => {
    expect(defaultStudioHosts({ ...base, localAddresses: ['172.17.0.2'], inContainer: true })).toEqual([]);
    expect(defaultStudioHosts({ ...base, ingestHost: '192.168.1.50', localAddresses: ['172.17.0.2'], inContainer: true })).toEqual(['192.168.1.50']);
  });
});

describe('studioHostsEnv', () => {
  let dir: string;
  beforeEach(() => {
    dir = fs.mkdtempSync(path.join(os.tmpdir(), 'studio-hosts-'));
  });
  afterEach(() => fs.rmSync(dir, { recursive: true, force: true }));

  const studio = () => ({ dataDir: path.join(dir, 'overlay'), configDir: dir, port: 4848 });
  const app = { ffmpegBin: 'ffmpeg', logLevel: 'info' as const };

  it('gives the child SKP_HOSTS from what Relay knows, read at every start', () => {
    let sources: StudioHostSources = { ...base, localAddresses: ['192.168.1.20'] };
    const told: string[][] = [];
    const more = studioHostsEnv({ env: {}, configDir: dir, sources: () => sources, onDefault: (h) => told.push(h) });
    expect(studioChildEnv(studio(), app, {}, [more]).SKP_HOSTS).toBe('192.168.1.20');
    sources = { ...sources, ingestHost: 'nas.home.arpa' };
    expect(studioChildEnv(studio(), app, {}, [more]).SKP_HOSTS).toBe('nas.home.arpa,192.168.1.20');
    expect(studioChildEnv(studio(), app, {}, [more]).SKP_HOSTS).toBe('nas.home.arpa,192.168.1.20');
    expect(told).toEqual([['192.168.1.20'], ['nas.home.arpa', '192.168.1.20']]);
    // Nothing known: no SKP_HOSTS (Overlay says so on its connection).
    sources = base;
    expect(studioChildEnv(studio(), app, {}, [more]).SKP_HOSTS).toBeUndefined();
  });

  it('the operator\'s SKP_HOSTS, or hosts in Overlay\'s config.json, win', () => {
    const sources = () => ({ ...base, localAddresses: ['192.168.1.20'] });
    const env = { SKP_HOSTS: '192.168.1.50' };
    expect(studioChildEnv(studio(), app, env, [studioHostsEnv({ env, configDir: dir, sources })]).SKP_HOSTS).toBe('192.168.1.50');
    fs.writeFileSync(path.join(dir, 'config.json'), JSON.stringify({ hosts: ['nas.lan'] }));
    expect(studioChildEnv(studio(), app, {}, [studioHostsEnv({ env: {}, configDir: dir, sources })]).SKP_HOSTS).toBeUndefined();
  });
});

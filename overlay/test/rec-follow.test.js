// REC follows CTD Relay (a show's recFollowsRelay, 09 §9.1): REC back to 0:00 and running when the
// show's Relay profile goes live; never on a restart mid-stream or for a show that doesn't ask.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import path from 'node:path';
import { startPlatform } from '../src/app.js';
import { loadConfig } from '../src/config.js';
import { createRecFollow } from '../src/shows/rec-follow.js';
import { defer, memoryLogger, signedIn, tempDir } from './helpers.js';

async function setup(t) {
  const root = tempDir(t);
  const config = loadConfig({ argv: ['--port', '0'], env: { SKP_DATA_DIR: path.join(root, 'data'), SKP_CONFIG_DIR: path.join(root, 'config') } });
  const { log, entries } = memoryLogger();
  const platform = await startPlatform(config, { log, scrypt: { N: 1024 } });
  defer(t, () => platform.stop());
  // What CTD Relay says about each show's profile, set by the test; looked at by hand.
  const relay = new Map();
  let t0 = Date.UTC(2026, 11, 5, 21, 0);
  const clock = { now: () => t0, advance: (ms) => { t0 += ms; } };
  const streams = { ofShow: (show) => ({ profiles: relay.has(show.id) ? [{ connection: 'con_1', profile: 'dprtmnt', name: 'DPRTMNT', ...relay.get(show.id) }] : [] }) };
  const follow = createRecFollow({ shows: platform.shows, streams, now: clock.now, timers: { setInterval: () => 0, clearInterval: () => {} }, log: memoryLogger().log });
  const make = (name, extra = {}) => platform.shows.create({ name, overlays: [], date: '2026-12-05', timezone: 'UTC', goLive: '21:30', ...extra });
  return { platform, entries, relay, clock, follow, make };
}

test('a show that follows CTD Relay starts REC from 0:00 when its profile goes live, from Relay\'s own start time; only a change counts', async (t) => {
  const { platform, relay, clock, follow, make } = await setup(t);
  const show = make('DPRTMNT Saturday', { recFollowsRelay: true });
  const other = make('Not following');
  assert.equal(show.recFollowsRelay, true);
  const rec = (id) => platform.shows.get(id).recStartedAt;

  // Offline, then starting: nothing yet.
  relay.set(show.id, { status: 'offline' });
  relay.set(other.id, { status: 'offline' });
  follow.look();
  relay.set(show.id, { status: 'starting' });
  follow.look();
  assert.equal(rec(show.id), undefined);
  // A REC left running from a rehearsal: going live resets it to 0:00, at Relay's start time.
  platform.shows.rec(show.id, 'start');
  clock.advance(60000);
  const startedAt = clock.now() - 4000;
  relay.set(show.id, { status: 'live', startedAt: new Date(startedAt).toISOString() });
  relay.set(other.id, { status: 'live' });
  follow.look();
  assert.equal(rec(show.id), startedAt, 'from when Relay says the stream started');
  assert.equal(rec(other.id), undefined, 'a show that doesn\'t follow Relay is left alone');
  assert.deepEqual(platform.audit.list({ action: 'show.rec-relay' }).items.map((e) => e.target), ['DPRTMNT Saturday']);
  // Still live: no new reset; the operator's reset stands until the next go-live.
  clock.advance(10 * 60000);
  follow.look();
  assert.equal(rec(show.id), startedAt);
  platform.shows.rec(show.id, 'reset');
  follow.look();
  assert.equal(rec(show.id), undefined, 'reset by hand mid-stream: stays reset');
  // Offline leaves REC alone; live again resets it, from now when Relay's start time is old.
  relay.set(show.id, { status: 'offline' });
  follow.look();
  platform.shows.rec(show.id, 'start');
  const before = rec(show.id);
  relay.set(show.id, { status: 'live', startedAt: new Date(clock.now() - 60 * 60000).toISOString() });
  clock.advance(1000);
  follow.look();
  assert.notEqual(rec(show.id), before);
  assert.equal(rec(show.id), clock.now(), 'a start time from long ago: from now');
  assert.equal(platform.shows.get(show.id).rev, 1, 'live control: its ETag stays');
});

test('already live at the first look (a restart mid-stream, or the setting just turned on): REC is kept', async (t) => {
  const { platform, relay, clock, follow, make } = await setup(t);
  const show = make('Mid-stream');
  platform.shows.rec(show.id, 'start');
  const running = platform.shows.get(show.id).recStartedAt;
  relay.set(show.id, { status: 'live', startedAt: new Date(clock.now() - 1000).toISOString() });
  platform.shows.update(show.id, { recFollowsRelay: true });
  follow.look();
  clock.advance(5000);
  follow.look();
  assert.equal(platform.shows.get(show.id).recStartedAt, running);
  // Turned off: going offline and live again changes nothing.
  platform.shows.update(show.id, { recFollowsRelay: false });
  relay.set(show.id, { status: 'offline' });
  follow.look();
  relay.set(show.id, { status: 'live' });
  follow.look();
  assert.equal(platform.shows.get(show.id).recStartedAt, running);
});

test('the API takes recFollowsRelay on a show (true or false), and refuses anything else', async (t) => {
  const { platform } = await setup(t);
  const call = async (method, url, body) => {
    const res = await fetch(`${platform.url}/api/v1${url}`, { method, headers: signedIn(platform, { 'content-type': 'application/json' }), body: JSON.stringify(body) });
    return { status: res.status, body: await res.json() };
  };
  const made = await call('POST', '/shows', { name: 'Night', overlays: [], date: '2026-12-05', timezone: 'UTC', recFollowsRelay: true });
  assert.equal(made.status, 201, JSON.stringify(made.body));
  assert.equal(made.body.recFollowsRelay, true);
  const off = await call('PATCH', `/shows/${made.body.id}`, { recFollowsRelay: false });
  assert.equal(off.status, 200);
  assert.equal(off.body.recFollowsRelay, false);
  assert.equal((await call('PATCH', `/shows/${made.body.id}`, { recFollowsRelay: 'yes' })).status, 422);
});

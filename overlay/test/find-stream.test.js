// Shows that find their stream (a show's findsStream, 09 §9.1): when a CTD Relay profile goes from
// not live to live, the show it belongs to is found (one fed by exactly that profile, else the one
// whose go-live is nearest, within 90 minutes, not live, tonight's) and starts: its go-live moves
// to the stream's start, REC from 0:00 then, the countdown ends; undone in one tap for 10 minutes.
// Two shows equally near: neither, a warning, and the operator picks.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import path from 'node:path';
import { readFileSync } from 'node:fs';
import { startPlatform } from '../src/app.js';
import { loadConfig } from '../src/config.js';
import { createFindStream } from '../src/shows/find-stream.js';
import { createRecFollow } from '../src/shows/rec-follow.js';
import { defer, memoryLogger, signedIn, tempDir } from './helpers.js';

const TAKEOVER = { id: 'com.dprtmnt.takeover', version: JSON.parse(readFileSync(new URL('../templates/takeover/template.json', import.meta.url), 'utf8')).version };
const at = (hh, mm, ss = 0) => Date.UTC(2026, 11, 5, hh, mm, ss);
const NO_TIMER = { setInterval: () => undefined, clearInterval: () => {} };

async function setup(t, { now = at(21, 30, 10) } = {}) {
  const root = tempDir(t);
  const config = loadConfig({ argv: ['--port', '0'], env: { SKP_DATA_DIR: path.join(root, 'data'), SKP_CONFIG_DIR: path.join(root, 'config') } });
  let t0 = now;
  const clock = { now: () => t0, set: (ms) => { t0 = ms; }, advance: (ms) => { t0 += ms; } };
  const { log, entries } = memoryLogger();
  const platform = await startPlatform(config, { log, scrypt: { N: 1024 }, clock: { now: clock.now } });
  defer(t, () => platform.stop());
  // What CTD Relay says of each profile, and what feeds each show (its members' bindings), set by
  // the test: streams.js as find-stream reads it.
  const relay = new Map([['con_1/dprtmnt', { name: 'DPRTMNT', status: 'offline' }], ['con_1/miami', { name: 'Miami or Bust', status: 'offline' }]]);
  const bindings = new Map(); // show id → 'all' (the default) or ["con_1/dprtmnt", …]
  const profiles = () => [...relay].map(([k, v]) => ({ connection: k.split('/')[0], profile: k.split('/')[1], name: v.name, status: v.status, ...(v.startedAt ? { startedAt: v.startedAt } : {}) }));
  const streams = {
    of: () => ({ connections: [{ id: 'con_1', name: 'Relay' }], profiles: profiles() }),
    bindingOfShow: (s) => bindings.get(s.id) ?? 'all',
    ofShow: (s) => {
      const b = bindings.get(s.id) ?? 'all';
      return { profiles: profiles().filter((p) => b === 'all' || b.includes(`${p.connection}/${p.profile}`)) };
    },
  };
  const recFollow = createRecFollow({ shows: platform.shows, streams, now: clock.now, timers: NO_TIMER, log });
  const finder = (opts = {}) => createFindStream({ shows: platform.shows, streams, now: clock.now, timers: NO_TIMER, log, after: (acted) => recFollow.look({ skip: acted }), ...opts });
  const find = finder();
  const make = (name, extra = {}) => platform.shows.create({ name, overlays: [], date: '2026-12-05', timezone: 'UTC', ...extra });
  const set = (key, v) => relay.set(key, { ...relay.get(key), ...v });
  // Relay goes live (startedAt: when it says it started), after a look that saw it offline.
  const goLive = (key, startedAt = clock.now() - 8000) => {
    find.look();
    set(key, { status: 'live', startedAt: new Date(startedAt).toISOString() });
    return find.look();
  };
  const get = (id) => platform.shows.get(id);
  const audit = (action) => platform.audit.list({ action }).items;
  const warnings = () => entries.filter((e) => e.level === 'warn').map((e) => e.msg);
  return { platform, clock, relay, bindings, find, finder, make, set, goLive, get, audit, warnings, entries };
}

test('the nearest show within 90 minutes starts: its go-live moves to the stream\'s start, REC from 0:00 then, the countdown ends; the lineup stays as typed', async (t) => {
  const { platform, clock, make, goLive, get, audit } = await setup(t);
  // A TAKEOVER on Auto: the countdown runs to the go-live.
  platform.overlays.create({ slug: 'tk-h', template: TAKEOVER, settings: {} });
  const near = make('Saturday TAKEOVER', { overlays: ['tk-h'], goLive: '21:35', lineup: [{ time: '22:00', name: 'Opener' }, { time: '01:00', name: 'Headliner', headliner: true }] });
  const late = make('Late one', { goLive: '23:30' });
  assert.equal(near.findsStream, true, 'on for a new show');
  assert.equal(near.scene, 'auto');
  const lineup = near.lineup.map((s) => s.startAt);
  const started = at(21, 30, 2);
  const acted = goLive('con_1/dprtmnt', started);
  assert.deepEqual([...acted], [near.id]);
  const s = get(near.id);
  assert.equal(s.goLive, '21:30');
  assert.equal(s.plannedGoLive, '21:35');
  assert.equal(s.recStartedAt, started, 'REC from 0:00 when Relay says the stream started');
  assert.equal(s.live, true);
  assert.equal(s.goLiveAt, at(21, 30), 'on "auto", the go-live has come: the countdown ends');
  assert.ok(s.goLiveAt <= clock.now());
  assert.equal(s.scene, 'auto');
  assert.deepEqual(s.lineup.map((x) => [x.time, x.startAt]), [['22:00', lineup[0]], ['01:00', lineup[1]]], 'the lineup\'s times as typed');
  assert.equal(s.rev, near.rev + 1, 'the go-live is an edit: its ETag moves');
  assert.deepEqual({ ...s.foundStream, undoUntil: undefined }, { at: started, profile: 'con_1/dprtmnt', name: 'Relay · DPRTMNT', matchedBy: 'nearest', fedByAll: true, goLive: '21:30', plannedGoLive: '21:35', undoUntil: undefined });
  assert.equal(s.foundStream.undoUntil, clock.now() + 10 * 60000);
  // The members have it as state: the countdown's go-live and REC.
  const state = platform.overlays.resolve('tk-h').channel.snapshot().state;
  assert.equal(state['show.goLiveAt'], s.goLiveAt);
  assert.equal(state['show.recStartedAt'], started);
  assert.equal(get(late.id).goLive, '23:30', 'the other show is left alone');
  assert.equal(get(late.id).recStartedAt, undefined);
  const [entry] = audit('show.found-stream');
  assert.equal(entry.target, 'Saturday TAKEOVER');
  assert.equal(entry.actor, 'platform');
  // Still live: nothing more happens.
  clock.advance(60000);
  assert.deepEqual([...goLive('con_1/dprtmnt')], []);
  assert.equal(audit('show.found-stream').length, 1);
});

test('a show fed by exactly that profile wins over a nearer one, on tonight\'s night; another profile finds the nearest of the rest', async (t) => {
  const { bindings, make, goLive, get } = await setup(t);
  const own = make('DPRTMNT night', { goLive: '23:00' });
  bindings.set(own.id, ['con_1/dprtmnt']);
  const near = make('Any stream', { goLive: '21:35' });
  goLive('con_1/dprtmnt', at(21, 30));
  assert.equal(get(own.id).goLive, '21:30', 'its own profile: the show, though its go-live is 90 minutes away');
  assert.equal(get(own.id).plannedGoLive, '23:00');
  assert.equal(get(own.id).foundStream.matchedBy, 'profile');
  assert.equal(get(own.id).foundStream.fedByAll, undefined);
  assert.equal(get(near.id).recStartedAt, undefined);
  // Miami goes live: the DPRTMNT show isn't fed by it; the nearest show fed by every connection is.
  goLive('con_1/miami', at(21, 30, 5));
  assert.equal(get(near.id).goLive, '21:30');
  assert.equal(get(near.id).foundStream.name, 'Relay · Miami or Bust');
});

test('no show within 90 minutes, on another night, already live, or the first look (a restart mid-stream): nothing starts', async (t) => {
  const { platform, clock, relay, bindings, finder, make, set, goLive, get, audit } = await setup(t);
  const far = make('Far', { goLive: '23:05' }); // 95 minutes after 21:30
  const week = make('Next week', { date: '2026-12-12', goLive: '21:35' });
  const exactOther = make('Exactly fed, next week', { date: '2026-12-12', goLive: '21:30' });
  bindings.set(exactOther.id, ['con_1/dprtmnt']);
  goLive('con_1/dprtmnt', at(21, 30));
  for (const s of [far, week, exactOther]) assert.equal(get(s.id).recStartedAt, undefined, s.name);
  assert.equal(audit('show.found-stream').length, 0);
  // Already live (REC started by hand): not started again.
  set('con_1/dprtmnt', { status: 'offline' });
  const running = make('Running', { goLive: '21:35' });
  platform.shows.rec(running.id, 'start');
  const rec = get(running.id).recStartedAt;
  clock.advance(60000);
  goLive('con_1/dprtmnt');
  assert.equal(get(running.id).recStartedAt, rec);
  assert.equal(get(running.id).goLive, '21:35');
  // A restart mid-stream: the first look at a live profile counts for nothing.
  platform.shows.rec(running.id, 'reset');
  const fresh = finder();
  assert.equal(relay.get('con_1/dprtmnt').status, 'live');
  assert.deepEqual([...fresh.look()], []);
  clock.advance(2000);
  assert.deepEqual([...fresh.look()], []);
  assert.equal(get(running.id).recStartedAt, undefined);
  assert.equal(audit('show.found-stream').length, 0);
});

test('two shows equally near: neither starts, a warning, and the operator picks one on Live (the API)', async (t) => {
  const { platform, clock, make, goLive, get, warnings } = await setup(t);
  const a = make('Early', { goLive: '21:25' });
  const b = make('Late', { goLive: '21:35' });
  goLive('con_1/dprtmnt', at(21, 30, 5));
  assert.equal(get(a.id).recStartedAt, undefined);
  assert.equal(get(b.id).recStartedAt, undefined);
  assert.ok(warnings().some((w) => /two shows/.test(w)));
  const call = async (method, url, body) => {
    const res = await fetch(`${platform.url}/api/v1${url}`, { method, headers: signedIn(platform, { 'content-type': 'application/json' }), body: body === undefined ? undefined : JSON.stringify(body) });
    return { status: res.status, body: await res.json().catch(() => null) };
  };
  // The platform's own finder has seen nothing: the test's is the one here; ask it as the routes do.
  const listed = await call('GET', '/stream-matches');
  assert.equal(listed.status, 200);
  assert.deepEqual(listed.body.items, [], 'the platform\'s finder: no Relay here');
  // The platform's finder, fed the same way, as Live reads it.
  const { find } = await setupShared(t, platform, clock);
  find.look();
  find.relay.set('con_1/dprtmnt', { ...find.relay.get('con_1/dprtmnt'), status: 'live', startedAt: new Date(at(21, 30, 5)).toISOString() });
  find.look();
  const pending = (await call('GET', '/stream-matches')).body.items;
  assert.equal(pending.length, 1);
  assert.equal(pending[0].name, 'Relay · DPRTMNT');
  assert.deepEqual(pending[0].shows.map((s) => s.name).sort(), ['Early', 'Late']);
  assert.equal((await call('POST', `/stream-matches/${pending[0].id}/use`, { show: 'Nope' })).status, 404);
  const used = await call('POST', `/stream-matches/${pending[0].id}/use`, { show: b.id });
  assert.equal(used.status, 200, JSON.stringify(used.body));
  assert.equal(used.body.goLive, '21:30');
  assert.equal(used.body.recStartedAt, new Date(at(21, 30, 5)).toISOString());
  assert.equal(used.body.foundStream.matchedBy, 'chosen');
  assert.equal(get(a.id).recStartedAt, undefined);
  assert.deepEqual((await call('GET', '/stream-matches')).body.items, []);
  assert.equal((await call('POST', `/stream-matches/${pending[0].id}/use`, { show: a.id })).status, 404, 'once');
});

// The platform's own finder, fed by a stub Relay like the test's (so the API reads what it found).
async function setupShared(t, platform, clock) {
  const relay = new Map([['con_1/dprtmnt', { name: 'DPRTMNT', status: 'offline' }]]);
  const profiles = () => [...relay].map(([k, v]) => ({ connection: 'con_1', profile: k.split('/')[1], name: v.name, status: v.status, ...(v.startedAt ? { startedAt: v.startedAt } : {}) }));
  const streams = { of: () => ({ connections: [{ id: 'con_1', name: 'Relay' }], profiles: profiles() }), bindingOfShow: () => 'all', ofShow: () => ({ profiles: profiles() }) };
  // Swapped in for the platform's: the routes ask platform.findStream's methods.
  const own = createFindStream({ shows: platform.shows, streams, now: clock.now, timers: NO_TIMER, log: memoryLogger().log });
  for (const k of ['look', 'pending', 'use', 'dismiss']) platform.findStream[k] = own[k];
  return { find: Object.assign(own, { relay }) };
}

test('undo puts the go-live as planned and REC as it was, for 10 minutes; a show live only by its go-live on Auto (a late stream) is found', async (t) => {
  const { platform, clock, make, goLive, get, audit } = await setup(t, { now: at(21, 36) });
  platform.overlays.create({ slug: 'tk-late', template: TAKEOVER, settings: {} });
  const show = make('Late start', { overlays: ['tk-late'], goLive: '21:35' });
  assert.equal(show.scene, 'auto');
  // Auto reached its go-live: REC by the clock, from 21:35.
  platform.shows.take(show.id, 'auto');
  assert.equal(get(show.id).recStartedAt, at(21, 35));
  assert.equal(get(show.id).live, true);
  clock.set(at(21, 40, 3));
  goLive('con_1/dprtmnt', at(21, 40));
  let s = get(show.id);
  assert.equal(s.goLive, '21:40');
  assert.equal(s.recStartedAt, at(21, 40), 'REC from the stream\'s start, not the planned go-live');
  // Undo through the API: as it was, REC from 21:35 by the clock.
  const call = async (method, url, body) => {
    const res = await fetch(`${platform.url}/api/v1${url}`, { method, headers: signedIn(platform, { 'content-type': 'application/json' }), body: body === undefined ? undefined : JSON.stringify(body) });
    return { status: res.status, body: await res.json().catch(() => null) };
  };
  const got = await call('GET', `/shows/${show.id}`);
  assert.equal(got.body.foundStream.at, new Date(at(21, 40)).toISOString());
  assert.equal(got.body.foundStream.undoUntil, new Date(at(21, 50, 3)).toISOString());
  assert.equal(got.body.foundStream.undo, undefined, 'the undo record is the server\'s');
  const undone = await call('POST', `/shows/${show.id}/found-stream/undo`, {});
  assert.equal(undone.status, 200, JSON.stringify(undone.body));
  s = get(show.id);
  assert.equal(s.goLive, '21:35');
  assert.equal(s.plannedGoLive, undefined);
  assert.equal(s.foundStream, undefined);
  assert.equal(s.recStartedAt, at(21, 35));
  assert.equal(audit('show.found-stream-undone').length, 1);
  assert.equal((await call('POST', `/shows/${show.id}/found-stream/undo`, {})).status, 409, 'nothing left to undo');

  // An early stream, undone: no REC, the countdown to 21:35 again. Too late after 10 minutes.
  const early = make('Early start', { goLive: '23:00' });
  clock.set(at(22, 50));
  platform.shows.rec(show.id, 'reset'); // the first one is off air
  goLive('con_1/miami', at(22, 49, 50));
  s = get(early.id);
  assert.equal(s.goLive, '22:49');
  platform.shows.undoFoundStream(early.id);
  s = get(early.id);
  assert.deepEqual([s.goLive, s.recStartedAt, s.live], ['23:00', undefined, false]);
  // Still live: undone stays undone.
  clock.advance(60000);
  goLive('con_1/miami', clock.now());
  assert.equal(get(early.id).goLive, '23:00');
});

test('too late to undo after 10 minutes; REC by hand since takes the undo away', async (t) => {
  const { platform, clock, make, set, goLive, get } = await setup(t);
  const show = make('Tonight', { goLive: '21:35' });
  goLive('con_1/dprtmnt', at(21, 30));
  clock.advance(10 * 60000 + 1000);
  assert.throws(() => platform.shows.undoFoundStream(show.id), { code: 'too-late' });
  assert.equal(get(show.id).goLive, '21:30');
  // Another night's stream on the same show: REC reset, then live again; REC by hand removes undo.
  platform.shows.rec(show.id, 'reset');
  set('con_1/dprtmnt', { status: 'offline' });
  goLive('con_1/dprtmnt', clock.now());
  assert.equal(get(show.id).plannedGoLive, '21:35', 'the go-live as first planned is kept');
  platform.shows.rec(show.id, 'start');
  assert.equal(get(show.id).foundStream.undoUntil, undefined);
  assert.throws(() => platform.shows.undoFoundStream(show.id), { code: 'nothing-to-undo' });
  // A go-live set by hand: what the stream did is gone.
  platform.shows.update(show.id, { goLive: '21:45' });
  assert.equal(get(show.id).foundStream, undefined);
  assert.equal(get(show.id).plannedGoLive, undefined);
});

test('REC starts once for a show that both follows CTD Relay and finds its stream; findsStream off (a show saved before) is left alone', async (t) => {
  const { platform, bindings, make, goLive, get, audit } = await setup(t);
  const both = make('Both', { goLive: '21:35', recFollowsRelay: true });
  bindings.set(both.id, ['con_1/dprtmnt']);
  const recOnly = make('REC only', { goLive: '21:40', recFollowsRelay: true, findsStream: false });
  bindings.set(recOnly.id, ['con_1/miami']);
  goLive('con_1/dprtmnt', at(21, 30));
  assert.equal(get(both.id).recStartedAt, at(21, 30));
  assert.equal(audit('show.found-stream').length, 1);
  assert.equal(audit('show.rec-relay').length, 0, 'not started twice');
  goLive('con_1/miami', at(21, 30, 8));
  assert.equal(get(recOnly.id).recStartedAt, at(21, 30, 8), 'REC follows Relay');
  assert.equal(get(recOnly.id).goLive, '21:40', 'but it doesn\'t find its stream');
  assert.equal(audit('show.rec-relay').length, 1);
  // A show saved before findsStream existed has none: off.
  const old = make('Old', { goLive: '21:35' });
  const doc = platform.store.get('shows', old.id);
  const { findsStream, ...rest } = doc.data;
  platform.store.put('shows', old.id, rest);
  assert.equal(get(old.id).findsStream, false);
});

test('a go-live that, moved, would move an act to another day stays as planned; REC still starts', async (t) => {
  const { make, goLive, get, warnings } = await setup(t, { now: at(11, 58, 30) });
  // Go-live 12:05: the day starts at noon, so an act at 11:00 is the next morning. Moved to 11:58
  // (a morning go-live) the day would start at 10:00 and the act would be this morning.
  const show = make('Noon', { goLive: '12:05', lineup: [{ time: '11:00', name: 'Closer' }] });
  goLive('con_1/dprtmnt', at(11, 58));
  const s = get(show.id);
  assert.equal(s.goLive, '12:05');
  assert.equal(s.plannedGoLive, undefined);
  assert.equal(s.recStartedAt, at(11, 58));
  assert.equal(s.foundStream.goLiveKept, true);
  assert.ok(warnings().some((w) => /stays as planned/.test(w)));
});

test('the API takes findsStream (true by default for a new show), and refuses anything else', async (t) => {
  const { platform } = await setup(t);
  const call = async (method, url, body) => {
    const res = await fetch(`${platform.url}/api/v1${url}`, { method, headers: signedIn(platform, { 'content-type': 'application/json' }), body: JSON.stringify(body) });
    return { status: res.status, body: await res.json() };
  };
  const made = await call('POST', '/shows', { name: 'Night', overlays: [], date: '2026-12-05', timezone: 'UTC' });
  assert.equal(made.status, 201);
  assert.equal(made.body.findsStream, true);
  const off = await call('POST', '/shows', { name: 'Off', overlays: [], date: '2026-12-05', timezone: 'UTC', findsStream: false });
  assert.equal(off.body.findsStream, false);
  const on = await call('PATCH', `/shows/${off.body.id}`, { findsStream: true });
  assert.equal(on.status, 200);
  assert.equal(on.body.findsStream, true);
  assert.equal((await call('PATCH', `/shows/${made.body.id}`, { findsStream: 'yes' })).status, 422);
});

test('skp show create|edit --finds-stream on|off', async (t) => {
  const { platform, get } = await setup(t);
  const { run } = await import('../src/cli.js');
  const env = { SKP_DATA_DIR: platform.config.dataDir, SKP_CONFIG_DIR: platform.config.configDir, SKP_PORT: String(platform.port) };
  const cli = async (argv) => {
    let stdout = '';
    let stderr = '';
    const code = await run(argv, { stdout: { write: (s) => { stdout += s; } }, stderr: { write: (s) => { stderr += s; } }, env });
    return { code, stdout, stderr };
  };
  const made = await cli(['show', 'create', '--name', 'Night', '--overlays', '', '--date', '2026-12-05', '--timezone', 'UTC', '--finds-stream', 'off']);
  assert.equal(made.code, 0, made.stderr);
  const id = platform.shows.get('Night').id;
  assert.equal(get(id).findsStream, false);
  assert.equal((await cli(['show', 'edit', 'Night', '--finds-stream', 'on'])).code, 0);
  assert.equal(get(id).findsStream, true);
  const bad = await cli(['show', 'edit', 'Night', '--finds-stream', 'maybe']);
  assert.equal(bad.code, 64);
  assert.match(bad.stderr, /--finds-stream is on or off/);
});

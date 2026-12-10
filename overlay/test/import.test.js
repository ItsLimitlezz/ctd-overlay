// The v0 importer (src/import/v0.js, `skp import v0`): a D/PRTMNT Stream Kit data directory becomes
// a show, its TAKEOVER overlay, the Line clip, the timeline, planned dates and kept credentials.
// The fixtures under test/fixtures/v0/ are in v0's own formats: full (a real directory the week
// of a VIKKSTAR night), cfg-only (an install from before kit.json, its event in the legacy
// evParams form) and messy (every field of the wrong type, broken files).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { cpSync, existsSync, mkdirSync, readdirSync, readFileSync, statSync, symlinkSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { openData } from '../src/app.js';
import { cliActor } from '../src/auth/audit.js';
import { run } from '../src/cli.js';
import { loadConfig } from '../src/config.js';
import { decodeCfg, ImportError, mapV0, matchHeadliner, PENDING_CONNECTIONS, readV0, upgradeSetup } from '../src/import/v0.js';
import { mediaUrl } from '../src/media/library.js';
import { loadMasterKey } from '../src/secrets.js';
import { resolveTime } from '../src/shows/time.js';
import { auditOf, DIAG, memoryLogger, tempDir } from './helpers.js';

const FIXTURES = fileURLToPath(new URL('./fixtures/v0/', import.meta.url));
const FULL = path.join(FIXTURES, 'full');
const CFG_ONLY = path.join(FIXTURES, 'cfg-only');
const MESSY = path.join(FIXTURES, 'messy');
const MANIFEST = JSON.parse(readFileSync(new URL('../templates/takeover/template.json', import.meta.url), 'utf8'));
const NO_FFMPEG = path.join(fileURLToPath(new URL('.', import.meta.url)), 'no-such-ffmpeg-here');
const FAKE_FFMPEG = [process.execPath, fileURLToPath(new URL('./fixtures/fake-ffmpeg.mjs', import.meta.url))];
const ZONE = 'America/Toronto';
// Thursday 15 October 2026, noon in Toronto: the Saturday show (17th) is still to come.
const NOW = Date.UTC(2026, 9, 15, 16, 0);
const SECRETS = ['TWITCH-SECRET-9f8e7d6c', 'KICK-SECRET-1a2b3c4d'];
const SHOW = 'CODA · TORONTO';
const at = (time, date = '2026-10-17') => new Date(resolveTime(date, time, { timezone: ZONE }).at).toISOString();

async function cli(args, env = {}, { now = NOW, ffmpeg } = {}) {
  let stdout = '';
  let stderr = '';
  const code = await run(args, {
    stdout: { write: (s) => { stdout += s; } },
    stderr: { write: (s) => { stderr += s; } },
    env: { ...process.env, SKP_STORE: '', SKP_DATA_DIR: '', SKP_CONFIG_DIR: '', SKP_LOG_LEVEL: '', TZ: '', SKP_FFMPEG: NO_FFMPEG, ...env },
    clock: { now: () => now },
    ffmpeg,
  });
  return { code, stdout, stderr };
}

// key: the master key the platform makes on its first start (a command line never makes one).
function dirs(t, { key = true } = {}) {
  const root = tempDir(t);
  const env = { SKP_DATA_DIR: path.join(root, 'data'), SKP_CONFIG_DIR: path.join(root, 'config') };
  const config = loadConfig({ argv: [], env });
  if (key) {
    mkdirSync(config.configDir, { recursive: true });
    loadMasterKey(config);
  }
  return { root, env, config };
}

// The data directory, opened on the test's clock, closed when fn is done.
async function inspect(config, fn, now = NOW) {
  const data = openData(config, { log: memoryLogger().log, purpose: 'test', clock: { now: () => now } });
  try {
    return await fn(data);
  } finally {
    data.close();
  }
}

// Every file under a directory, as text: no secret may be in any of them.
function filesUnder(dir) {
  if (!existsSync(dir)) return [];
  return readdirSync(dir, { recursive: true }).map((n) => path.join(dir, n)).filter((f) => statSync(f).isFile()).map((f) => readFileSync(f).toString('latin1'));
}
function noSecrets(...texts) {
  for (const text of texts) for (const secret of SECRETS) assert.ok(!text.includes(secret), `a v0 secret leaked: ${secret}`);
}

const IMPORT = ['import', 'v0', FULL, '--timezone', ZONE];
const EVENT_SETTINGS = {
  look: 'event', venue: SHOW, presents: 'D/PRTMNT × VIKKSTAR', ticker: true, tickerItems: ['DPRTMNT TAKEOVER', 'NO PHONES ON THE FLOOR', 'VIKKSTAR TONIGHT'],
  scanlines: false, starStyle: 'ghost', showPoster: false, lockup: false, stinger: true, address: '1 KING ST W',
};
const LINEUP = [
  { time: '22:30', name: 'Trapment' },
  { time: '23:30', name: 'BIA', b2b: 'DOLF' },
  { time: '00:30', name: 'Vik Starr', headliner: true },
  { time: '02:00', name: 'UNDERCOVER', closer: true },
];

// ---- reading and mapping, with no platform ----------------------------------------------------

test('mapV0: kit.json becomes the show, its overlay\'s settings, v0\'s recipe, its cues, plans and credentials', () => {
  const map = mapV0(readV0(FULL), { timezone: ZONE, timezoneSource: 'given', now: NOW, manifest: MANIFEST });
  // kit.json wins over the older setup in live.json's cfg.
  assert.equal(map.from, 'kit.json');
  assert.deepEqual(map.found.sort(), ['kit.json', 'live.json', 'rundown.json', 'shows.json', 'viewers.json']);
  const { lineup, ...show } = map.show;
  assert.deepEqual(show, { name: SHOW, date: '2026-10-17', goLive: '22:00', timezone: ZONE, dayBoundary: '12:00' });
  // v0's order kept; blank names and times skipped and said; "2:00" is 02:00; the event's artist
  // (VIKKSTAR) matched loosely to "Vik Starr", flagged headliner; the closer stays the closer (H8).
  assert.deepEqual(lineup, LINEUP);
  assert.deepEqual(map.headliner, { name: 'VIKKSTAR', source: 'the event\'s billed artist', slot: 2, matched: true });
  assert.ok(map.skipped.some((s) => /act 3 at 00:00 has no name/.test(s)));
  assert.ok(map.skipped.some((s) => /"Ghost" has no time/.test(s)));
  // Only what differs from the template's defaults; _cmig was done, so the operator's ticker item
  // stays; the matched headliner needs no setting (it follows show.headliner).
  assert.equal(map.overlay.look, 'event');
  assert.deepEqual(map.overlay.saved, EVENT_SETTINGS);
  assert.deepEqual(map.recipe, { titleCard: true, introOffsetMin: 7, nowPlayingEveryMin: 15, headliner: false });
  // v0's hand-made cues for that night, not done; its generated ones (4) come from the recipe.
  assert.equal(map.v0Generated, 4);
  assert.deepEqual(map.cues.map((c) => [c.at, c.v0, c.action.type, c.action.name ?? c.action.scene ?? c.action.steps?.map((s) => s.action.type).join('+')]), [
    ['22:55', 'sched:opening', 'overlay.action', 'chipOpening'],
    ['23:45', 'clip:play', 'media.play', undefined],
    ['23:50', 'clip:stop', 'media.stop', undefined],
    ['00:05', 'clubintro', 'show.scene', 'intro'],
    ['00:15', 'sched:onat', 'overlay.action', 'chipOnAt'],
    ['00:30', 'headliner', 'show.scene', 'headliner'],
    ['01:30', 'djnp', 'sequence', 'show.slot+overlay.action'],
    ['02:55', 'scene:outro', 'show.scene', 'outro'],
    ['23:20', 'title', 'overlay.action', 'titleCard'],
  ]);
  // A DJ cue's v0 position (3, counting the blank act) is the act it named, by name.
  assert.deepEqual(map.cues[6].action.steps.map((s) => s.action), [{ type: 'show.slot', slot: 'Vik Starr' }, { type: 'overlay.action', name: 'nowPlaying', args: { name: 'Vik Starr' } }]);
  for (const why of [/"djtitle" at 23:10: it already happened/, /"Confetti cannon" at 03:00: this platform has nothing like "confetti"/, /"Last week" at 22:00: it was for another night \(2026-10-10\)/]) {
    assert.ok(map.skipped.some((s) => why.test(s)), `skipped: ${why}`);
  }
  assert.ok(map.warnings.some((w) => /"np": its time "25:00" isn't HH:MM/.test(w)));
  // Plans from today on: the show's own date and one v0 had loaded are skipped; two past ones too.
  assert.equal(map.pastPlans, 2);
  assert.deepEqual(map.plans.map((p) => [p.date, p.look, p.goLive]), [['2026-10-24', 'takeover', '22:30'], ['2026-10-31', 'event', '22:00']]);
  assert.ok(map.skipped.some((s) => /plan for 2026-10-17: it is the show's own date/.test(s)));
  assert.ok(map.skipped.some((s) => /plan for 2026-11-07: v0 had already loaded it/.test(s)));
  // The plan for the 24th was never cleaned by v0 (_cmig): it is now.
  assert.deepEqual(map.plans[0].saved, { venue: SHOW, tickerItems: ['DPRTMNT TAKEOVER', 'DOORS 10:30PM'] });
  assert.deepEqual(map.plans[0].lineup, [{ time: '22:30', name: 'Manzone' }, { time: '00:30', name: 'Deecee', b2b: 'quim', closer: true }]);
  assert.ok(map.warnings.some((w) => /plan for 2026-10-24 had its own cue timings/.test(w)));
  assert.deepEqual(map.plans[1].saved, EVENT_SETTINGS);
  assert.deepEqual(map.plans[1].lineup, [{ time: '23:00', name: 'Trapment' }, { time: '01:00', name: 'VIKKSTAR', closer: true, headliner: true }]);
  // Credentials, as v0 had them; the Twitch login lowercased as v0 sent it.
  assert.deepEqual(map.connections, [
    { platform: 'twitch', clientId: 'twitchclientid0001', clientSecret: SECRETS[0], channel: 'dprtmnt', enabled: true },
    { platform: 'kick', clientId: 'kickclientid0002', clientSecret: SECRETS[1], channel: 'dprtmnt', enabled: true },
  ]);
  // The clip by its base name inside uploads/, with the name it was uploaded as.
  assert.equal(map.clip.name, '1760000000000-IMG_0042.mp4');
  assert.equal(map.clip.original, 'IMG_0042.MOV');
  assert.equal(map.clip.file, path.join(FULL, 'uploads', '1760000000000-IMG_0042.mp4'));
  for (const what of [/the roster \(6 names/, /v0's live state/, /1 other upload in uploads/, /crash\.log/]) assert.ok(map.notImported.some((n) => what.test(n)), `not imported: ${what}`);
});

test('decodeCfg and upgradeSetup: live.json\'s cfg, the legacy evParams form, and v0\'s one-time content cleanup', () => {
  const setup = { venue: 'CAFÉ · TORONTO ★', lineup: [{ name: 'Ñandú', time: '23:00' }] };
  // As v0's kit page encoded it: encodeURIComponent(btoa(unescape(encodeURIComponent(json)))).
  const cfg = encodeURIComponent(Buffer.from(JSON.stringify(setup), 'utf8').toString('base64'));
  assert.deepEqual(decodeCfg(cfg), setup);
  for (const bad of ['%E0%A4%A', 'bm90IGpzb24=', encodeURIComponent(Buffer.from('[1,2]').toString('base64'))]) assert.equal(decodeCfg(bad), undefined);

  const old = upgradeSetup({ doors: 'DOORS 10PM', ticker: ['A', 'NO PHONES ON THE FLOOR', 'DOORS 10PM'], evParams: 'event=vikstarr&star=b&headliner=Nobody%20Famous&viewers=live&poster=0' });
  assert.deepEqual(old, { doors: 'DOORS 10:30PM', ticker: ['A', 'DOORS 10:30PM'], event: 'vikstarr', evOpts: { star: 'b', headliner: 'Nobody Famous', poster: 0 }, viewersMode: 'live', _cmig: true });
  // A typed viewer number moved out of the event options too (and isn't imported: H6).
  assert.deepEqual(upgradeSetup({ evOpts: { viewers: '1,284' } }), { evOpts: {}, viewersMode: 'manual', viewersText: '1,284', _cmig: true });
  // Cleaned already (_cmig): the operator's own ticker item stays.
  const done = { _cmig: true, ticker: ['NO PHONES ON THE FLOOR'], doors: 'DOORS 10PM' };
  assert.deepEqual(upgradeSetup(done), done);
});

test('matchHeadliner: as v0\'s overlay matched it, exact first, then a prefix, in the night\'s order', () => {
  const slots = [{ time: '01:00', name: 'VIKKSTAR b2b Friends' }, { time: '23:00', name: 'Vik-Starr' }, { time: '00:00', name: 'Vikstar Jr' }];
  assert.equal(matchHeadliner(slots, 'VIKKSTAR'), 1); // exact (loosely) beats the earlier prefix
  assert.equal(matchHeadliner(slots.filter((s) => s.name !== 'Vik-Starr'), 'vik star'), 1); // a prefix: 00:00 before 01:00
  assert.equal(matchHeadliner(slots, 'Nobody'), -1);
  assert.equal(matchHeadliner(slots, '123'), -1); // no letters: no match
});

test('mapV0 without kit.json: the setup from live.json\'s cfg, its legacy event, a headliner off the lineup, a clip path that tries to leave uploads/', () => {
  const read = readV0(CFG_ONLY);
  assert.equal(read.clip, undefined); // secret.mp4 sits beside the data, not in uploads/: never read
  const map = mapV0(read, { timezone: ZONE, now: NOW, manifest: MANIFEST });
  assert.equal(map.from, 'live.json');
  assert.deepEqual(map.show.lineup, [{ time: '23:00', name: 'Trapment' }, { time: '00:00', name: 'BIA', b2b: 'DOLF' }, { time: '02:00', name: 'UNDERCOVER', closer: true }]);
  // Nobody on the lineup is "Nobody Famous": no act is flagged (the closer isn't made the
  // headliner), and the overlay shows the name, as v0 did.
  assert.deepEqual(map.headliner, { name: 'Nobody Famous', source: 'the event options', slot: -1, matched: false });
  assert.deepEqual(map.overlay.saved, { look: 'event', tickerItems: ['DPRTMNT TAKEOVER', 'DOORS 10:30PM'], starStyle: 'rise', showPoster: false, headliner: 'Nobody Famous' });
  assert.ok(map.warnings.some((w) => /clip "secret\.mp4" isn't a file in .*uploads; it isn't imported/.test(w)));
  assert.deepEqual([map.cues, map.plans, map.connections], [[], [], []]);
});

test('mapV0 tolerates every wrong type and broken file: each is skipped with a warning, nothing throws', () => {
  const map = mapV0(readV0(MESSY), { timezone: ZONE, now: NOW, manifest: MANIFEST });
  assert.equal(map.show.name, 'Imported show'); // the venue isn't text
  assert.equal(map.show.date, '2026-10-17'); // no date: the coming Saturday, as v0's kit page did
  assert.equal(map.show.goLive, '23:00'); // v0's default
  assert.deepEqual(map.show.lineup, [{ time: '23:00', name: 'Valid' }]);
  assert.equal(map.overlay.look, 'takeover');
  assert.deepEqual(map.overlay.saved, { tagline: 'OK TAGLINE', viewers: false });
  assert.deepEqual(map.recipe, { titleCard: true, introOffsetMin: 5, nowPlayingEveryMin: 8, headliner: false });
  for (const w of [
    /shows\.json isn't JSON/, /golive is boolean/, /venue is a list/, /presents is number/, /scanlines is string/, /tickerOn is string/,
    /clubIntroMin is string/, /ticker is string/, /evOpts is string/, /has the date 20261017, which isn't one/, /entry 1 is null/,
    /entry 2 is string/, /act 3's name is number/, /"Valid"'s b2b is number/, /"Valid"'s closer is string/, /the event "oktoberfest" isn't one v0 had/,
    /npIntervalMin 7\.5 becomes 8/, /rundown\.json has no list of cues/, /viewers\.json is a list/,
  ]) assert.ok(map.warnings.some((x) => w.test(x)), `warning: ${w}`);
  assert.ok(map.skipped.some((s) => /"Late" has the time "25:99"/.test(s)));
  assert.ok(map.notImported.some((n) => /typed viewer number \("1,284"\).*H6/.test(n)));
});

// A setup as v0's kit page saved it, with the timings and switches given, and a plan like it.
const timed = (kit, live) => {
  const setup = { golive: '22:00', event: 'vikstarr', lineup: [{ name: 'Vik Starr', time: '00:30' }], ...kit };
  return {
    dir: 'x', found: ['kit.json', 'live.json', 'shows.json'], uploads: [], crashLog: false, warnings: [], live,
    kit: { date: '2026-10-17', ...setup },
    shows: { byDate: { '2026-10-24': { setup: { date: '2026-10-24', ...setup } } } },
  };
};
const NEW_IN_1_1 = ['cardSec', 'npSec', 'autoCard', 'autoCardSec', 'scheduleChips', 'nowPlayingBar'];

test('mapV0: v0\'s hold times, its title card\'s delay, the event look\'s chip and now-playing switches and the REC switch become the overlay\'s settings', () => {
  const read = timed({ cardSec: 9, npSec: 30, delaySec: 120, evOpts: { sched: 0, np: 0 } }, { showRec: false });
  const map = mapV0(read, { timezone: ZONE, now: NOW, manifest: MANIFEST });
  assert.deepEqual(map.overlay.saved, { look: 'event', viewers: false, cardSec: 9, npSec: 30, autoCardSec: 120, scheduleChips: false, nowPlayingBar: false, rec: false });
  // v0 showed its title card by itself on standalone links only (the bus, which a show is, had the
  // operator and the rundown): the switch stays off, the delay is there for when it is turned on.
  assert.equal(map.overlay.saved.autoCard, undefined);
  // What the switches turn off isn't made as cues either.
  assert.equal(map.recipe.nowPlayingEveryMin, null);
  // A plan carries them for its night, the REC switch included.
  assert.deepEqual(map.plans[0].saved, map.overlay.saved);
  assert.deepEqual(map.warnings, []);

  // v0's own defaults are the template's: nothing to save. A hold of 0 was v0's default too.
  const plain = mapV0(timed({ cardSec: 0, npSec: 22, delaySec: 210, evOpts: { sched: 1, np: 1 } }, { showRec: true }), { timezone: ZONE, now: NOW, manifest: MANIFEST });
  assert.deepEqual(plain.overlay.saved, { look: 'event', viewers: false });
  assert.deepEqual(plain.warnings, []);
  // Still given: an existing overlay that had others goes back to these.
  for (const key of ['cardSec', 'npSec', 'autoCardSec', 'scheduleChips', 'nowPlayingBar', 'rec']) assert.ok(plain.overlay.considered.has(key), key);
  assert.equal(plain.overlay.considered.has('autoCard'), false, 'v0 has no word on it: the operator\'s switch stays');
  // Without live.json, v0 left no word on REC either.
  assert.equal(mapV0(timed({}), { timezone: ZONE, now: NOW, manifest: MANIFEST }).overlay.considered.has('rec'), false);
  // Out of the template's bounds, or not whole seconds: the nearest it takes, said.
  const odd = mapV0(timed({ cardSec: 500, npSec: 1.4, delaySec: -5 }), { timezone: ZONE, now: NOW, manifest: MANIFEST });
  assert.deepEqual([odd.overlay.saved.cardSec, odd.overlay.saved.npSec, odd.overlay.saved.autoCardSec], [60, 3, 0]);
  for (const w of [/the overlay: cardSec 500 becomes 60 \(whole seconds, 2 to 60\)/, /the overlay: npSec 1\.4 becomes 3 \(whole seconds, 3 to 120\)/, /the overlay: delaySec -5 becomes 0 \(whole seconds, 0 to 3600\)/]) {
    assert.ok(odd.warnings.some((x) => w.test(x)), `warning: ${w}`);
  }
});

test('an overlay still on TAKEOVER 1.0.0 keeps what it can take; the rest says to upgrade it first', () => {
  const old = structuredClone(MANIFEST);
  old.version = '1.0.0';
  for (const key of NEW_IN_1_1) delete old.definitions.settings.properties[key];
  const map = mapV0(timed({ cardSec: 9, delaySec: 210, evOpts: { sched: 0 } }, { showRec: false }), { timezone: ZONE, now: NOW, manifest: old });
  assert.deepEqual(map.overlay.saved, { look: 'event', viewers: false, rec: false });
  assert.ok(map.warnings.some((w) => /^the overlay: cardSec = 9 is a setting of a newer D\/PRTMNT TAKEOVER than 1\.0\.0; upgrade the overlay, then import again to bring it\.$/.test(w)), map.warnings.join('\n'));
  assert.ok(map.warnings.some((w) => /^the overlay: scheduleChips = false is a setting of a newer/.test(w)));
  // What equals v0's default (the delay, Now playing's hold and switch here) is what 1.0.0 does
  // anyway, so it says nothing.
  assert.ok(!map.warnings.some((w) => /autoCardSec|npSec|nowPlayingBar/.test(w)), map.warnings.join('\n'));
});

test('a directory with nothing to import is refused, as is one that isn\'t there', async (t) => {
  const { root, env } = dirs(t);
  const empty = path.join(root, 'empty');
  mkdirSync(empty);
  assert.throws(() => mapV0(readV0(empty), { timezone: ZONE }), (err) => err instanceof ImportError && err.code === 'nothing');
  const res = await cli(['import', 'v0', empty, '--json'], env);
  assert.equal(res.code, 1);
  assert.equal(JSON.parse(res.stdout).error, 'nothing');
  const missing = await cli(['import', 'v0', path.join(root, 'nope')], env);
  assert.equal(missing.code, 1);
  assert.match(missing.stderr, /There is no directory/);
  assert.equal(existsSync(env.SKP_DATA_DIR), false);
  assert.equal((await cli(['import', 'v0'], env)).code, 64);
  assert.equal((await cli([...IMPORT, '--slug', 'Not A Slug'], env)).code, 64);
  assert.match((await cli(['import', 'v0', FULL, '--timezone', 'Mars/Olympus'], env)).stderr, /IANA time zone/);
});

// ---- the command -------------------------------------------------------------------------------

test('skp import v0 --dry-run says what it would do and changes nothing, not even making the data directory', async (t) => {
  const { env } = dirs(t, { key: false });
  const res = await cli([...IMPORT, '--dry-run'], env);
  assert.equal(res.code, 0, res.stderr);
  assert.match(res.stdout, /^A dry run: importing v0's data from .*full \(the setup from kit\.json\) would do this\./);
  assert.match(res.stdout, /Lineup: 4 acts: 22:30 Trapment, 23:30 BIA b2b DOLF, 00:30 Vik Starr \(headliner\), 02:00 UNDERCOVER \(closer\)\./);
  assert.ok(res.stdout.includes(`Overlay "takeover": would be made, from com.dprtmnt.takeover@${MANIFEST.version}, in the headliner event look`), res.stdout);
  assert.match(res.stdout, /Twitch and Kick credentials would be kept, encrypted, for when connections arrive/);
  assert.match(res.stdout, /Nothing changed \(--dry-run\)\./);
  assert.equal(existsSync(env.SKP_DATA_DIR), false);
  assert.equal(existsSync(env.SKP_CONFIG_DIR), false);
  const json = await cli([...IMPORT, '--dry-run', '--json'], env);
  const out = JSON.parse(json.stdout);
  assert.equal(out.dryRun, true);
  assert.deepEqual(out.overlay.settings, EVENT_SETTINGS);
  assert.deepEqual(out.connections, [{ platform: 'twitch', channel: 'dprtmnt', secret: true }, { platform: 'kick', channel: 'dprtmnt', secret: true }]);
  noSecrets(res.stdout, res.stderr, json.stdout, json.stderr);
});

test('skp import v0: the show, its overlay with the Line clip, the timeline, plans and kept credentials, each change in the audit log', async (t) => {
  const { root, env, config } = dirs(t);
  const res = await cli(IMPORT, env);
  assert.equal(res.code, 0, res.stderr);
  assert.match(res.stdout, /^Imported v0's data from .*full \(the setup from kit\.json\)\./);
  assert.match(res.stdout, /timezone America\/Toronto \(given with --timezone; v0 used its server's zone/);
  assert.match(res.stdout, /Timeline: 30 cues from the lineup/);
  assert.match(res.stdout, /Added 9 cues v0's operator set by hand/);
  assert.match(res.stdout, /Planned dates: 2026-10-24 \(with its own look\), 2026-10-31\./);
  assert.match(res.stdout, /Twitch and Kick credentials are kept, encrypted, for when connections arrive/);
  // What to do next: the OBS URLs, both canvases, with the overlay's key.
  assert.match(res.stdout, /horizontal, 1920 x 1080: http:\/\/127\.0\.0\.1:4848\/o\/takeover\?key=skp_ovl_\w+\n/);
  assert.match(res.stdout, /vertical, 1080 x 1920: http:\/\/127\.0\.0\.1:4848\/o\/takeover\?key=skp_ovl_\w+&canvas=v/);
  assert.match(res.stdout, /Kept as uploaded: ffmpeg isn't available/);

  await inspect(config, (data) => {
    const show = data.shows.get(SHOW);
    assert.deepEqual([show.date, show.timezone, show.dayBoundary, show.goLive, show.members], ['2026-10-17', ZONE, '12:00', '22:00', ['takeover']]);
    assert.deepEqual(show.lineup.map(({ startAt, ...s }) => s), LINEUP);
    assert.equal(show.lineup[2].startAt, Date.parse(at('00:30'))); // 00:30 is Sunday morning (H7)
    assert.deepEqual(show.recipe, { titleCard: true, introOffsetMin: 7, nowPlayingEveryMin: 15, headliner: false });

    // The clip: in the media library as uploaded (no ffmpeg here), and the overlay's Line clip.
    const [clip, ...more] = data.media.list();
    assert.equal(more.length, 0);
    assert.deepEqual([clip.data.name, clip.data.original.name, clip.data.status], ['IMG_0042.mp4', 'IMG_0042.MOV', 'ready']);
    const overlay = data.overlays.resolve('takeover');
    assert.equal(overlay.doc.data.template.id, 'com.dprtmnt.takeover');
    assert.deepEqual(overlay.doc.data.settings, { ...EVENT_SETTINGS, lineClip: mediaUrl(clip) });
    assert.equal(overlay.settings.headliner, 'Vik Starr'); // follows the show's headliner (H8)

    const cues = data.timeline.list(show.id);
    const generated = cues.filter((c) => c.generated);
    assert.equal(generated.length, 30);
    // v0's recipe: a title card at every start, the headliner's too; the Event Intro 7 minutes in;
    // now playing every 15 minutes until the next set.
    assert.deepEqual(generated.filter((c) => c.action.name === 'titleCard').map((c) => [c.at, c.action.args.name]), [[at('22:30'), 'Trapment'], [at('23:30'), 'BIA'], [at('00:30'), 'Vik Starr'], [at('02:00'), 'UNDERCOVER']]);
    assert.ok(!generated.some((c) => c.action.name === 'headliner'));
    assert.deepEqual(generated.filter((c) => c.action.name === 'intro').map((c) => c.at), [at('22:37'), at('23:37'), at('00:37'), at('02:07')]);
    assert.deepEqual(generated.filter((c) => c.action.name === 'nowPlaying' && c.action.args.name === 'Trapment').map((c) => c.at), [at('22:45'), at('23:00'), at('23:15')]);
    const manual = cues.filter((c) => !c.generated);
    assert.deepEqual(manual.map((c) => [c.time, c.label ?? null, c.action.type, c.status]), [
      ['22:55', 'Opening chip', 'overlay.action', 'armed'],
      ['23:20', null, 'overlay.action', 'armed'],
      ['23:45', 'Line clip', 'media.play', 'armed'],
      ['23:50', null, 'media.stop', 'armed'],
      ['00:05', 'Club intro', 'show.scene', 'armed'],
      ['00:15', 'VIKKSTAR on at', 'overlay.action', 'armed'],
      ['00:30', 'Headliner takeover', 'show.scene', 'armed'],
      ['01:30', null, 'sequence', 'armed'],
      ['02:55', null, 'show.scene', 'armed'],
    ]);
    assert.equal(manual[2].action.mediaId, clip.id);

    // Plans: the 24th in the TAKEOVER look carries the overlay's whole settings (applied, they
    // replace the overlay's), the clip included; the 31st looks like the show, so it carries none.
    const plans = data.timeline.plans.list(show.id);
    assert.deepEqual(plans.map((p) => [p.date, p.goLive, p.lineup.length]), [['2026-10-24', '22:30', 2], ['2026-10-31', '22:00', 2]]);
    assert.ok(plans.every((p) => p.dayBoundary === undefined), 'a plan carries no day boundary: its go-live gives it');
    assert.deepEqual(plans[0].overlaySettings, { takeover: { venue: SHOW, tickerItems: ['DPRTMNT TAKEOVER', 'DOORS 10:30PM'], lineClip: mediaUrl(clip) } });
    // A plan with the show's own look carries it too: a plan before it would otherwise leave its look on air.
    assert.deepEqual(plans[1].overlaySettings, { takeover: data.overlays.resolve('takeover').doc.data.settings });
    assert.deepEqual(plans[1].lineup, [{ time: '23:00', name: 'Trapment' }, { time: '01:00', name: 'VIKKSTAR', headliner: true, closer: true }]);

    // Credentials kept for connections: the secret encrypted, bound to its record.
    for (const [i, platform, clientId] of [[0, 'twitch', 'twitchclientid0001'], [1, 'kick', 'kickclientid0002']]) {
      const doc = data.store.get(PENDING_CONNECTIONS, platform);
      const { clientSecret, ...rest } = doc.data;
      assert.deepEqual(rest, { platform, clientId, channel: 'dprtmnt', enabled: true, from: 'v0', importedAt: new Date(NOW).toISOString() });
      assert.match(clientSecret, /^enc:v1:/);
      assert.equal(data.secrets.decrypt(clientSecret, platform), SECRETS[i]);
      assert.throws(() => data.secrets.decrypt(clientSecret, platform === 'twitch' ? 'kick' : 'twitch'));
    }
  });

  // One audit entry per thing made, as the command line's user.
  const audit = auditOf(config);
  assert.deepEqual(audit.map((e) => e.action), [
    'import.v0.media.add', 'import.v0.overlay.create', 'import.v0.show.create', 'import.v0.cues.build',
    ...Array(9).fill('import.v0.cue.add'), 'import.v0.plan.add', 'import.v0.plan.add', 'import.v0.connection.keep', 'import.v0.connection.keep',
  ]);
  assert.ok(audit.every((e) => e.actor === cliActor()));
  assert.deepEqual(audit.at(-1).details, { platform: 'kick', channel: 'dprtmnt', replaced: false });
  // No secret in the output, the audit log, the logs, or anywhere in the data or config directory.
  noSecrets(res.stdout, res.stderr, JSON.stringify(audit), ...filesUnder(path.join(root, 'data')), ...filesUnder(path.join(root, 'config')));
});

test('importing again: refused without --replace; --replace replaces the show, its cues and plans, and reuses the overlay and the clip', async (t) => {
  const { env, config } = dirs(t);
  assert.equal((await cli(IMPORT, env)).code, 0);
  const before = await inspect(config, (data) => {
    const show = data.shows.get(SHOW);
    // The operator's own settings on the overlay, and a v0 one changed since.
    data.overlays.updateSettings('takeover', { ...data.overlays.resolve('takeover').doc.data.settings, brbTag: 'HOLD TIGHT', venue: 'SOMEWHERE ELSE' });
    return { show: show.id, overlay: data.overlays.resolve('takeover').doc.id, cues: data.timeline.list(show.id).map((c) => c.id), plans: data.timeline.plans.list(show.id).map((p) => p.id) };
  });
  const entries = auditOf(config).length;

  const refused = await cli(IMPORT, env);
  assert.equal(refused.code, 1);
  assert.match(refused.stderr, /There is already a show called "CODA · TORONTO"\. Import again with --replace/);
  assert.equal(auditOf(config).length, entries);
  const dry = await cli([...IMPORT, '--dry-run'], env);
  assert.equal(dry.code, 1);
  assert.match(dry.stdout, /The Line's clip: \/media\/[0-9a-f]{32}\/IMG_0042\.mp4 \(imported before, would be used again\)/);
  assert.match(dry.stdout, /It would be refused: There is already a show called/);
  assert.equal(auditOf(config).length, entries);

  // A minute later (the audit log orders entries by time).
  const replaced = await cli([...IMPORT, '--replace'], env, { now: NOW + 60000 });
  assert.equal(replaced.code, 0, replaced.stderr);
  assert.match(replaced.stdout, /It replaces the show of that name, with its cues and plans\./);
  assert.match(replaced.stdout, /Overlay "takeover": updated \(it was there already\)/);
  assert.match(replaced.stdout, /\(imported before, used again\)/);
  await inspect(config, (data) => {
    const show = data.shows.get(SHOW);
    assert.notEqual(show.id, before.show);
    assert.equal(data.shows.list().length, 1);
    assert.equal(data.overlays.resolve('takeover').doc.id, before.overlay);
    // v0's settings again, the operator's own one kept.
    assert.deepEqual(data.overlays.resolve('takeover').doc.data.settings, { ...EVENT_SETTINGS, brbTag: 'HOLD TIGHT', lineClip: mediaUrl(data.media.list()[0]) });
    assert.equal(data.media.list().length, 1);
    const cues = [...data.store.list('cues', { limit: 1000 })];
    assert.equal(cues.length, before.cues.length);
    assert.ok(cues.every((c) => c.data.showId === show.id && !before.cues.includes(c.id)));
    const plans = data.timeline.plans.list(show.id);
    assert.equal(plans.length, 2);
    assert.ok(plans.every((p) => !before.plans.includes(p.id)));
  });
  const actions = auditOf(config).slice(entries).map((e) => e.action);
  assert.deepEqual(actions.slice(0, 4), ['import.v0.overlay.update', 'import.v0.show.delete', 'import.v0.show.create', 'import.v0.cues.build']);
  assert.ok(!actions.includes('import.v0.media.add'));
  assert.equal(auditOf(config).at(-1).details.replaced, true);
});

test('an overlay with the slug on another template, or in another show, is never taken over', async (t) => {
  const { env, config } = dirs(t);
  await inspect(config, (data) => {
    data.overlays.create({ slug: 'diag', template: DIAG, settings: {} });
    data.overlays.create({ slug: 'theirs', template: { id: 'com.dprtmnt.takeover', version: MANIFEST.version }, settings: {} });
    data.shows.create({ name: 'Another night', overlays: ['theirs'], date: '2026-10-17', timezone: ZONE });
  });
  const other = await cli([...IMPORT, '--slug', 'diag', '--json'], env);
  assert.equal(other.code, 1);
  assert.deepEqual(JSON.parse(other.stdout), { error: 'slug-taken', message: 'The overlay "diag" uses dev.skp.diagnostic, not the TAKEOVER template; give the import another --slug.' });
  const held = await cli([...IMPORT, '--slug', 'theirs'], env);
  assert.equal(held.code, 1);
  assert.match(held.stderr, /The overlay "theirs" is in the show "Another night"/);
  assert.deepEqual(auditOf(config), []);
  // Under its own name and slug it goes ahead beside them.
  const own = await cli([...IMPORT, '--slug', 'takeover-2', '--name', 'Saturday TAKEOVER'], env);
  assert.equal(own.code, 0, own.stderr);
  assert.match(own.stdout, /\/o\/takeover-2\?key=/);
  await inspect(config, (data) => assert.deepEqual(data.shows.list().map((s) => [s.name, s.members]).sort(), [['Another night', ['theirs']], ['Saturday TAKEOVER', ['takeover-2']]]));
});

test('--json: what was made, the clip converted when ffmpeg is there, and never a secret', async (t) => {
  const { env } = dirs(t);
  const res = await cli([...IMPORT, '--json'], env, { ffmpeg: FAKE_FFMPEG });
  assert.equal(res.code, 0, res.stderr);
  const out = JSON.parse(res.stdout);
  assert.equal(out.dryRun, false);
  assert.deepEqual(out.show, { id: out.show.id, name: SHOW, date: '2026-10-17', timezone: ZONE, goLive: '22:00', dayBoundary: '12:00', acts: 4 });
  assert.deepEqual(out.headliner, { name: 'VIKKSTAR', from: 'the event\'s billed artist', act: 'Vik Starr' });
  assert.equal(out.clip.converted, true);
  assert.deepEqual(out.cues, { generated: 30, manual: 9, total: 39 });
  assert.deepEqual(out.plans.map((p) => [p.date, p.ownLook]), [['2026-10-24', true], ['2026-10-31', false]]);
  assert.deepEqual(out.urls.map((u) => u.canvas), ['h', 'v']);
  assert.equal(out.pastPlans, 2);
  noSecrets(res.stdout, res.stderr);
});

test('skp import v0 puts v0\'s hold times and switches on the overlay, and leaves out the chip cues they turned off', async (t) => {
  const { env, config } = dirs(t);
  const dir = copyOf(t, FULL);
  editJson(path.join(dir, 'kit.json'), (kit) => ({ ...kit, cardSec: 12, npSec: 40, delaySec: 90, evOpts: { ...kit.evOpts, sched: 0 } }));
  editJson(path.join(dir, 'live.json'), (live) => ({ ...live, showRec: false }));
  const res = await cli(['import', 'v0', dir, '--timezone', ZONE], env);
  assert.equal(res.code, 0, res.stderr);
  const differ = /Settings that differ from the template's: (.*)\./.exec(res.stdout)[1].split(', ');
  for (const key of ['cardSec', 'npSec', 'autoCardSec', 'scheduleChips', 'rec']) assert.ok(differ.includes(key), `${key} in ${differ}`);
  assert.match(res.stdout, /"Opening chip" at 22:55: the opening and on-at chips were off in v0's event look/);
  await inspect(config, (data) => {
    const overlay = data.overlays.resolve('takeover');
    assert.deepEqual([overlay.settings.cardSec, overlay.settings.npSec, overlay.settings.autoCard, overlay.settings.autoCardSec, overlay.settings.scheduleChips, overlay.settings.rec], [12, 40, false, 90, false, false]);
    assert.equal(overlay.doc.data.template.version, MANIFEST.version);
  });
});

test('importing again once v0 is back at its defaults puts the hold times, the chips and REC back too, on the overlay and its plans', async (t) => {
  const { env, config } = dirs(t);
  const dir = copyOf(t, FULL);
  editJson(path.join(dir, 'kit.json'), (kit) => ({ ...kit, cardSec: 12, evOpts: { ...kit.evOpts, sched: 0 } }));
  editJson(path.join(dir, 'live.json'), (live) => ({ ...live, showRec: false }));
  assert.equal((await cli(['import', 'v0', dir, '--timezone', ZONE], env)).code, 0);
  await inspect(config, (data) => data.overlays.updateSettings('takeover', { ...data.overlays.resolve('takeover').doc.data.settings, autoCard: true }));
  editJson(path.join(dir, 'kit.json'), (kit) => ({ ...kit, cardSec: 7, evOpts: { ...kit.evOpts, sched: 1 } }));
  editJson(path.join(dir, 'live.json'), (live) => ({ ...live, showRec: true }));
  const again = await cli(['import', 'v0', dir, '--timezone', ZONE, '--replace'], env, { now: NOW + 60000 });
  assert.equal(again.code, 0, again.stderr);
  await inspect(config, (data) => {
    const overlay = data.overlays.resolve('takeover');
    for (const key of ['cardSec', 'scheduleChips', 'rec']) assert.ok(!Object.hasOwn(overlay.doc.data.settings, key), `${key} is the template's again`);
    assert.deepEqual([overlay.settings.cardSec, overlay.settings.scheduleChips, overlay.settings.rec], [7, true, true]);
    // v0 has no word on the card by itself on a show: the operator's switch stays.
    assert.equal(overlay.settings.autoCard, true);
    const plans = data.timeline.plans.list(data.shows.get(SHOW).id);
    for (const p of plans) for (const key of ['cardSec', 'rec']) assert.ok(!Object.hasOwn(p.overlaySettings.takeover, key), `${p.date}: ${key}`);
    assert.deepEqual(plans.find((p) => p.date === '2026-10-31').overlaySettings.takeover, overlay.doc.data.settings);
  });
});

test('without --timezone the show takes TZ (or this computer\'s zone), and says which; a clip path out of uploads/ is never followed', async (t) => {
  const { env, config } = dirs(t);
  const res = await cli(['import', 'v0', CFG_ONLY], { ...env, TZ: 'America/Vancouver' });
  assert.equal(res.code, 0, res.stderr);
  assert.match(res.stdout, /timezone America\/Vancouver \(from TZ; v0 used its server's zone, so pass --timezone if that was another\)/);
  assert.match(res.stdout, /Headliner: the event options named Nobody Famous, who isn't on the lineup, so no act is flagged/);
  assert.match(res.stdout, /clip "secret\.mp4" isn't a file in/);
  await inspect(config, (data) => {
    const show = data.shows.get('DPRTMNT · TORONTO');
    assert.equal(show.timezone, 'America/Vancouver');
    assert.equal(show.lineup.some((s) => s.headliner), false);
    assert.equal(data.overlays.resolve('takeover').settings.headliner, 'Nobody Famous');
    assert.deepEqual(data.media.list(), []);
  });
  const system = Intl.DateTimeFormat().resolvedOptions().timeZone;
  const own = await cli(['import', 'v0', CFG_ONLY, '--name', 'Local', '--slug', 'local', '--dry-run'], env);
  assert.match(own.stdout, new RegExp(`timezone ${system.replace(/[/+]/g, '\\$&')} \\(this computer's zone`));
});

test('a planned date whose day has begun becomes the show at once, as v0 loaded it at noon', async (t) => {
  const { env, config } = dirs(t);
  const sat = Date.UTC(2026, 9, 24, 17, 0); // Saturday the 24th, 13:00 in Toronto
  const res = await cli(IMPORT, env, { now: sat });
  assert.equal(res.code, 0, res.stderr);
  assert.match(res.stdout, /The plan for 2026-10-24 is the show already: its day has begun\./);
  assert.match(res.stdout, /3 dates in shows\.json are past/);
  await inspect(config, (data) => {
    const show = data.shows.get(SHOW);
    assert.equal(show.date, '2026-10-24');
    assert.deepEqual(show.lineup.map((s) => s.name), ['Manzone', 'Deecee']);
    assert.equal(data.overlays.resolve('takeover').doc.data.settings.look, undefined); // the plan's TAKEOVER look
    const cues = data.timeline.list(show.id);
    assert.ok(cues.some((c) => c.generated && c.action.name === 'titleCard' && c.action.args.name === 'Manzone' && c.at === at('22:30', '2026-10-24')));
    // v0's own cues are at times of the show: they moved to the new night, still to come.
    assert.ok(cues.filter((c) => c.time).every((c) => c.status === 'armed' && Date.parse(c.at) > sat));
    assert.deepEqual(data.timeline.plans.list(show.id).map((p) => [p.date, Boolean(p.activatedAt)]), [['2026-10-24', true], ['2026-10-31', false]]);
  }, sat);
});

test('key rotate re-encrypts the kept credentials; the platform\'s lock keeps the import off a running platform\'s data', async (t) => {
  const { env, config } = dirs(t);
  assert.equal((await cli(IMPORT, env)).code, 0);
  const rotated = await cli(['key', 'rotate', '--json'], env);
  assert.equal(rotated.code, 0, rotated.stderr);
  assert.equal(JSON.parse(rotated.stdout).reencrypted, 3); // the overlay's key and the two secrets
  await inspect(config, async (data) => {
    const doc = data.store.get(PENDING_CONNECTIONS, 'twitch');
    assert.equal(data.secrets.keyIdOf?.(doc.data.clientSecret) ?? doc.data.clientSecret.split(':')[2], JSON.parse(rotated.stdout).to);
    assert.equal(data.secrets.decrypt(doc.data.clientSecret, 'twitch'), SECRETS[0]);
    // While something holds the data directory (the platform), the import waits for it.
    const locked = await cli([...IMPORT, '--replace'], env);
    assert.equal(locked.code, 75);
    assert.match(locked.stderr, /already uses the data directory/);
  });
});

test('with no master key yet (the platform never started here) the import is refused before anything is written', async (t) => {
  const { env, config } = dirs(t, { key: false });
  const res = await cli(IMPORT, env);
  assert.notEqual(res.code, 0);
  assert.match(res.stderr, /There is no master key in .*the platform makes one in the config directory only when it starts/s);
  await inspect(config, (data) => {
    assert.deepEqual([data.shows.list().length, data.overlays.list().length, data.media.list().length], [0, 0, 0], 'nothing half made');
  });
});

// ---- from the adversarial review --------------------------------------------------------------

// A copy of a fixture to change, in the test's temporary directory.
function copyOf(t, fixture) {
  const dir = path.join(tempDir(t), 'v0data');
  cpSync(fixture, dir, { recursive: true });
  return dir;
}
const editJson = (file, fn) => writeFileSync(file, JSON.stringify(fn(JSON.parse(readFileSync(file, 'utf8')))));

test('every plan carries its night\'s whole look: the 24th\'s TAKEOVER look doesn\'t stay on air for the 31st', async (t) => {
  const { env, config } = dirs(t);
  assert.equal((await cli(IMPORT, env)).code, 0);
  const own = await inspect(config, (data) => data.overlays.resolve('takeover').doc.data.settings);
  // Each night as the platform would start it: the plan whose day has begun becomes the show.
  const night = (when) => inspect(config, (data) => {
    data.timeline.start();
    return { date: data.shows.get(SHOW).date, settings: data.overlays.resolve('takeover').doc.data.settings };
  }, when);
  const first = await night(Date.UTC(2026, 9, 24, 17, 0)); // Saturday the 24th, 13:00 in Toronto
  assert.equal(first.date, '2026-10-24');
  assert.equal(first.settings.look, undefined, 'the 24th: the TAKEOVER look');
  const second = await night(Date.UTC(2026, 9, 31, 17, 0)); // and the 31st
  assert.equal(second.date, '2026-10-31');
  assert.deepEqual(second.settings, own, 'the 31st: v0\'s VIKKSTAR night again, not the 24th\'s look');
});

test('--replace refuses a new show the platform would refuse before removing the old one; so does the dry run', async (t) => {
  const { env, config } = dirs(t);
  const dir = copyOf(t, FULL);
  assert.equal((await cli(['import', 'v0', dir, '--timezone', ZONE], env)).code, 0);
  const count = () => inspect(config, (data) => ({ shows: data.shows.list().length, cues: data.timeline.list(SHOW).length, plans: data.timeline.plans.list(SHOW).length }));
  const before = await count();
  // A lineup too large to send to the overlays (24 KiB of show state at most).
  const pad = (n) => String(n).padStart(2, '0');
  editJson(path.join(dir, 'kit.json'), (kit) => ({ ...kit, lineup: Array.from({ length: 60 }, (_, i) => ({ name: `${'★'.repeat(70)} ${i}`, time: `${pad(18 + Math.floor(i / 12))}:${pad((i % 12) * 5)}`, b2b: '☆'.repeat(80), closer: false })) }));
  const dry = await cli(['import', 'v0', dir, '--timezone', ZONE, '--replace', '--dry-run'], env);
  assert.equal(dry.code, 1, dry.stdout);
  assert.match(dry.stdout, /too large to send to its overlays/);
  const real = await cli(['import', 'v0', dir, '--timezone', ZONE, '--replace'], env);
  assert.notEqual(real.code, 0);
  assert.match(real.stderr + real.stdout, /too large to send to its overlays.*stays as it is/s);
  assert.deepEqual(await count(), before, 'the old show, its cues and plans are all still there');
});

test('a malformed v0 file is skipped with a warning, never a crash: an instant out of range, a value nested too deep', async (t) => {
  const { env } = dirs(t);
  const dir = copyOf(t, FULL);
  editJson(path.join(dir, 'rundown.json'), (rd) => ({ ...rd, cues: [...rd.cues, { at: '23:30', epoch: 1e20, action: 'title', auto: false, done: false, label: 'Far away' }] }));
  // 20000 lists deep: JSON.parse reads it; writing it back out (or String()) overflows the stack.
  const deep = `${'['.repeat(20000)}${']'.repeat(20000)}`;
  const kit = JSON.parse(readFileSync(path.join(dir, 'kit.json'), 'utf8'));
  kit.venue = '@@DEEP@@';
  writeFileSync(path.join(dir, 'kit.json'), JSON.stringify(kit).replace('"@@DEEP@@"', deep));
  const map = mapV0(readV0(dir), { timezone: ZONE, now: NOW, manifest: MANIFEST });
  assert.ok(map.warnings.some((w) => /venue is a list \(a list\), not text/.test(w)), map.warnings.join('\n'));
  assert.ok(map.cues.some((c) => c.label === 'Far away'), 'an instant out of range counts as none: the cue stays tonight\'s');
  const res = await cli(['import', 'v0', dir, '--timezone', ZONE], env);
  assert.equal(res.code, 0, res.stderr);
  assert.doesNotMatch(res.stderr, /unexpected error|RangeError/);
});

test('a huge rundown or lineup is capped and summarized: quick, and a short summary', async (t) => {
  const dir = copyOf(t, FULL);
  editJson(path.join(dir, 'rundown.json'), (rd) => ({ ...rd, cues: [
    ...Array.from({ length: 3000 }, (_, i) => ({ at: '23:40', action: 'title', auto: false, done: false, label: `Card ${i}` })),
    ...Array.from({ length: 3000 }, (_, i) => ({ at: '23:40', action: 'title', auto: false, done: true, label: `Done ${i}` })),
  ] }));
  editJson(path.join(dir, 'kit.json'), (kit) => ({ ...kit, lineup: [...kit.lineup, ...Array.from({ length: 2000 }, () => ({ name: '', time: '23:00' }))] }));
  const t0 = performance.now();
  const map = mapV0(readV0(dir), { timezone: ZONE, now: NOW, manifest: MANIFEST });
  assert.ok(performance.now() - t0 < 5000, `took ${Math.round(performance.now() - t0)} ms`);
  assert.equal(map.cues.length, 500, 'at most 500 of v0\'s hand-made cues');
  assert.ok(map.warnings.some((w) => /more hand-made cues past the 500 imported; left out/.test(w)), map.warnings.join('\n'));
  assert.ok(map.skipped.length < 50 && map.warnings.length < 50, `${map.skipped.length} skipped, ${map.warnings.length} warnings`);
  assert.ok(map.skipped.some((s) => /more cues skipped for the same kinds of reasons/.test(s)), map.skipped.join('\n'));
  assert.ok([...map.skipped, ...map.warnings].some((s) => /more problems like those above/.test(s)));
});

test('a dry run changes nothing in the data directory, not even what the platform catches up when it starts', async (t) => {
  const { env, config } = dirs(t);
  assert.equal((await cli(IMPORT, env)).code, 0);
  // The show on "auto": a go-live that passed while nothing ran is caught up (REC) when it opens.
  await inspect(config, (data) => { data.shows.take(SHOW, 'auto', { actor: 'test', transition: 'cut' }); });
  const later = Date.UTC(2026, 9, 18, 3, 0); // 23:00 in Toronto on the 17th: an hour past go-live
  const look = () => {
    const data = openData(config, { log: memoryLogger().log, purpose: 'test', clock: { now: () => later }, readOnly: true });
    try {
      const s = data.shows.get(SHOW);
      return { rev: s.rev, rec: s.recStartedAt ?? null, overlays: data.overlays.list().length, media: data.media.list().length };
    } finally {
      data.close();
    }
  };
  const before = look();
  assert.equal(before.rec, null);
  const dry = await cli([...IMPORT, '--name', 'Other', '--slug', 'other', '--dry-run'], env, { now: later });
  assert.equal(dry.code, 0, dry.stderr);
  assert.deepEqual(look(), before, 'the dry run wrote nothing');
  // A real open catches it up, as the platform's start does.
  assert.ok(await inspect(config, (data) => data.shows.get(SHOW).recStartedAt, later));
});

test('uploads/ that is a link (or a Windows junction) to somewhere else is never read from', async (t) => {
  const root = tempDir(t);
  const dir = path.join(root, 'v0data');
  cpSync(FULL, dir, { recursive: true, filter: (src) => path.basename(src) !== 'uploads' });
  const outside = path.join(root, 'outside');
  mkdirSync(outside);
  const clip = readdirSync(path.join(FULL, 'uploads')).find((n) => n.endsWith('.mp4'));
  writeFileSync(path.join(outside, 'private-video.mp4'), readFileSync(path.join(FULL, 'uploads', clip)));
  try {
    symlinkSync(outside, path.join(dir, 'uploads'), process.platform === 'win32' ? 'junction' : 'dir');
  } catch (err) {
    t.skip(`can't make a link here (${err.code})`);
    return;
  }
  editJson(path.join(dir, 'live.json'), (live) => ({ ...live, video: { url: '/uploads/private-video.mp4', name: 'private-video.mp4', mp4: true } }));
  const read = readV0(dir);
  assert.equal(read.clip, undefined);
  assert.deepEqual(read.uploads, []);
  assert.ok(read.warnings.some((w) => /uploads\/ in .* isn't a directory of its own/.test(w)), read.warnings.join('\n'));
});

test('a star treatment named like an object\'s own property is simply not one of v0\'s', () => {
  const kit = { date: '2026-10-17', golive: '22:00', event: 'vikstarr', lineup: [{ name: 'Vik Starr', time: '00:30' }] };
  for (const star of ['constructor', '__proto__', 'toString']) {
    const read = { dir: 'x', kit: { ...kit, evOpts: { star } }, found: ['kit.json'], uploads: [], crashLog: false, warnings: [] };
    const map = mapV0(read, { timezone: ZONE, now: NOW, manifest: MANIFEST });
    assert.ok(map.warnings.some((w) => w.includes(`the star treatment "${star}" isn't one of v0's (a to d)`)), map.warnings.join('\n'));
    assert.equal(map.overlay.saved.starStyle, undefined, 'the template\'s own');
  }
  // An event named like one is no event of v0's either.
  const read = { dir: 'x', kit: { ...kit, event: 'constructor' }, found: ['kit.json'], uploads: [], crashLog: false, warnings: [] };
  const map = mapV0(read, { timezone: ZONE, now: NOW, manifest: MANIFEST });
  assert.equal(map.headliner, undefined);
  assert.ok(map.warnings.some((w) => /the event "constructor" isn't one v0 had/.test(w)));
});

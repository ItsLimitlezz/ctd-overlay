// Shows that find their stream, in a real browser (issue #34, 09 §9.1): a TAKEOVER overlay's own
// page takes "these acts at these times" (time and name per act, the night's date and go-live on
// one line); in no show, saving makes one behind the scenes with its twin, named after the
// template, tonight, in this browser's zone; in a show, it edits that show's lineup with its
// If-Match (a 412 for an edit elsewhere keeps the acts to save again), keeping what it doesn't
// show (B2B). On Live, a show that found its stream says "Went live at … (planned …) — matched to
// Relay · DPRTMNT" with Undo; a stream as near to two shows lists both, "Use this show".
import { test } from 'node:test';
import assert from 'node:assert/strict';
import path from 'node:path';
import { startPlatform } from '../src/app.js';
import { loadConfig } from '../src/config.js';
import { createFindStream } from '../src/shows/find-stream.js';
import { browserSkip, launchBrowser } from './cdp.js';
import { defer, FIXTURE_TEMPLATES, memoryLogger, signedIn, tempDir, TESTBED } from './helpers.js';

const OWNER = { username: 'juan', password: 'correct horse battery staple' };
const opts = { skip: browserSkip, timeout: 180000 };

async function start(t) {
  const root = tempDir(t);
  const config = loadConfig({ argv: ['--port', '0'], env: { SKP_DATA_DIR: path.join(root, 'data'), SKP_CONFIG_DIR: path.join(root, 'config') } });
  const platform = await startPlatform(config, { log: memoryLogger().log, scrypt: { N: 1024 }, templateDirs: [FIXTURE_TEMPLATES] });
  defer(t, () => platform.stop());
  await platform.auth.createOwner({ code: platform.auth.setupCode, ...OWNER }, { ip: '127.0.0.1' });
  const api = async (method, p, body, headers = {}) => {
    const res = await fetch(`${platform.url}/api/v1${p}`, { method, headers: signedIn(platform, { ...(body !== undefined ? { 'content-type': 'application/json' } : {}), ...headers }), body: body === undefined ? undefined : JSON.stringify(body) });
    return { status: res.status, body: await res.json().catch(() => null) };
  };
  const browser = await launchBrowser(t);
  const page = await browser.open(`${platform.url}/#/login`, { width: 1280, height: 900 });
  await page.waitFor('document.querySelector("input[name=username]")', 15000);
  assert.equal(await page.eval(`fetch('/api/v1/auth/login', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(${JSON.stringify(OWNER)}) }).then((r) => r.status)`), 200);
  const before = page.problems.length;
  await page.send('Network.enable');
  const changes = [];
  const off = browser.cdp.on((m) => {
    if (m.method !== 'Network.requestWillBeSent' || !['PATCH', 'POST', 'DELETE'].includes(m.params.request.method)) return;
    const r = m.params.request;
    changes.push({ method: r.method, path: new URL(r.url).pathname, ifMatch: r.headers['If-Match'] || r.headers['if-match'], body: r.postData ? JSON.parse(r.postData) : undefined });
  });
  t.after(off);
  const problems = () => page.problems.slice(before).filter((p) => !p.startsWith('network:'));
  return { platform, api, page, changes, problems };
}

const click = (page, selector, text) => page.eval(`(() => {
  const el = [...document.querySelectorAll(${JSON.stringify(selector)})].find((b) => b.textContent.trim() === ${JSON.stringify(text)} || b.getAttribute('aria-label') === ${JSON.stringify(text)});
  if (!el) throw new Error('nothing to click: ' + ${JSON.stringify(`${selector} ${text}`)});
  el.click();
})()`);
// Typed as a person types: the text, then leaving the box.
const type = (page, selector, text) => page.eval(`(() => {
  const el = document.querySelector(${JSON.stringify(selector)});
  if (!el) throw new Error('no box: ' + ${JSON.stringify(selector)});
  Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set.call(el, ${JSON.stringify(text)});
  el.dispatchEvent(new Event('input', { bubbles: true }));
  el.dispatchEvent(new Event('change', { bubbles: true }));
})()`);
const toastSeen = (page, re) => page.waitFor(`[...document.querySelectorAll(".toast span")].some((s) => ${re}.test(s.textContent))`, 8000);
const ACTS = '[data-view] .acts-tonight';
const rowsOf = (page) => page.eval(`[...document.querySelectorAll('${ACTS} .act-row')].map((r) => [r.querySelector('.time-field').value, r.querySelector('input:not(.time-field)').value])`);

test('Acts tonight on a TAKEOVER overlay\'s page: in no show, saving makes one with its twin; in one, it edits the lineup with If-Match', opts, async (t) => {
  const { platform, api, page, changes, problems } = await start(t);
  for (const slug of ['tk-h', 'tk-v']) platform.overlays.create({ slug, template: TESTBED, settings: {} });
  await page.goto(`${platform.url}/?signed=1#/overlays/tk-h`);
  await page.waitFor(`document.querySelector("${ACTS}")`, 15000);
  const intro = await page.eval(`document.querySelector("${ACTS}").innerText`);
  assert.match(intro, /Acts tonight/);
  assert.match(intro, /Saving makes a show for "tk-h" and "tk-v", so they show who's on\./);
  assert.match(intro, /No acts yet/);
  // Its night: tonight, in this browser's zone, as Make a show has it; no go-live yet.
  const night = await page.eval(`(() => {
    const zone = Intl.DateTimeFormat().resolvedOptions().timeZone;
    const p = Object.fromEntries(new Intl.DateTimeFormat('en-US', { timeZone: zone, hourCycle: 'h23', year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit' }).formatToParts(new Date()).map((x) => [x.type, x.value]));
    return { zone, tonight: new Date(Date.UTC(+p.year, +p.month - 1, +p.day - (+p.hour < 12 ? 1 : 0))).toISOString().slice(0, 10), date: document.querySelector('${ACTS} input[type=date]').value };
  })()`);
  assert.equal(night.date, night.tonight);

  // Two acts, typed out of order, and the go-live; an act with a name and no time is refused first.
  await click(page, `${ACTS} button`, 'Add act');
  await type(page, `${ACTS} .act-row:nth-child(1) input:not(.time-field)`, 'Headliner');
  await click(page, `${ACTS} button`, 'Save acts and make the show');
  await toastSeen(page, '/Act 1, Headliner needs a start time\\./');
  assert.equal(changes.length, 0, 'nothing sent');
  await type(page, `${ACTS} .act-row:nth-child(1) .time-field`, '01:00');
  await click(page, `${ACTS} button`, 'Add act');
  await type(page, `${ACTS} .act-row:nth-child(2) .time-field`, '22:00');
  await type(page, `${ACTS} .act-row:nth-child(2) input:not(.time-field)`, 'Opener');
  await click(page, `${ACTS} button`, 'Add act'); // left empty: not saved
  await type(page, `${ACTS} .acts-night .time-field`, '21:30');
  await click(page, `${ACTS} button`, 'Save acts and make the show');
  await toastSeen(page, '/Saved 2 acts in the new show "Testbed" .*, with tk-h and tk-v\\./');
  const made = changes.find((c) => c.method === 'POST' && c.path === '/api/v1/shows');
  assert.deepEqual(made.body, { name: 'Testbed', overlays: made.body.overlays, date: night.tonight, timezone: night.zone, goLive: '21:30', lineup: [{ time: '22:00', name: 'Opener' }, { time: '01:00', name: 'Headliner' }] }, 'the night\'s order, one POST');
  const shows = (await api('GET', '/shows')).body.items;
  assert.equal(shows.length, 1);
  const show = shows[0];
  assert.deepEqual(show.members.sort(), ['tk-h', 'tk-v']);
  assert.equal(show.findsStream, true, 'a new show finds its stream');
  // The page again: in the show now, its acts, and the show's page for more.
  await page.waitFor(`document.querySelector("${ACTS} a") && document.querySelectorAll("${ACTS} .act-row").length === 2`, 10000);
  const shown = await page.eval('[...document.querySelectorAll("[data-view] .acts-tonight .act-row")].map((r) => [r.querySelector(".time-field").value, r.querySelector("input:not(.time-field)").value])');
  assert.deepEqual(shown, [['22:00', 'Opener'], ['01:00', 'Headliner']], 'in the night\'s order');
  assert.equal(await page.eval(`document.querySelector("${ACTS} a").textContent`), 'More: the show\'s page');
  assert.equal(await page.eval(`document.querySelector("${ACTS} a").getAttribute('href')`), `#/shows/${show.id}?tab=lineup`);

  // In the show: a B2B set on the show's page stays; one act removed, one added; If-Match sent.
  const withB2b = await api('PATCH', `/shows/${show.id}`, { lineup: [{ time: '22:00', name: 'Opener', b2b: 'Friend' }, { time: '01:00', name: 'Headliner' }] });
  assert.equal(withB2b.status, 200);
  await page.eval('location.reload()');
  await page.waitFor(`document.querySelectorAll("${ACTS} .act-row").length === 2`, 15000);
  await click(page, `${ACTS} button`, 'Remove act 2, Headliner');
  await click(page, `${ACTS} button`, 'Add act');
  await type(page, `${ACTS} .act-row:nth-child(2) .time-field`, '23:15');
  await type(page, `${ACTS} .act-row:nth-child(2) input:not(.time-field)`, 'Closer');
  // Edited elsewhere meanwhile, but not the acts: a 412, the acts kept to save again.
  assert.equal((await api('PATCH', `/shows/${show.id}`, { name: 'Saturday' })).status, 200);
  const before = changes.length;
  await click(page, `${ACTS} button`, 'Save acts');
  await toastSeen(page, '/but not its acts, date or go-live\\. Your acts are still here: save again\\./');
  const refused = changes.slice(before).find((c) => c.method === 'PATCH');
  assert.equal(refused.ifMatch, `"${show.id}-r${withB2b.body.rev}"`);
  assert.deepEqual(await rowsOf(page), [['22:00', 'Opener'], ['23:15', 'Closer']]);
  await click(page, `${ACTS} button`, 'Save acts');
  await toastSeen(page, '/Saved tonight\'s acts in "Saturday"/');
  const sent = changes.filter((c) => c.method === 'PATCH').pop();
  assert.equal(sent.ifMatch, `"${show.id}-r${withB2b.body.rev + 1}"`);
  assert.deepEqual(sent.body, { lineup: [{ time: '22:00', name: 'Opener', b2b: 'Friend' }, { time: '23:15', name: 'Closer' }] });
  assert.deepEqual((await api('GET', `/shows/${show.id}`)).body.lineup.map((s) => [s.time, s.name, s.b2b]), [['22:00', 'Opener', 'Friend'], ['23:15', 'Closer', undefined]]);
  // The overlay is in a show: "Make a show from this overlay" is no longer offered.
  assert.equal(await page.eval('!!document.querySelector("[data-view] .needs-show")'), false);
  // On a phone, nothing scrolls sideways: the time box short, the act's name taking the rest.
  await page.send('Emulation.setDeviceMetricsOverride', { width: 375, height: 740, deviceScaleFactor: 1, mobile: true });
  await page.eval('location.reload()');
  await page.waitFor(`document.querySelectorAll("${ACTS} .act-row").length === 2`, 15000);
  assert.equal(await page.eval('document.documentElement.scrollWidth <= innerWidth'), true);
  assert.equal(await page.eval(`[...document.querySelectorAll("${ACTS} .act-row input, ${ACTS} .act-row button")].every((el) => el.getBoundingClientRect().right <= innerWidth)`), true);
  assert.deepEqual(problems(), []);
});

// A zone where it is evening now (20:xx), so a go-live five minutes on is on tonight's date.
function eveningZone(now = Date.now()) {
  const h = new Date(now).getUTCHours();
  const n = (20 - h + 24) % 24; // UTC+n
  const off = n > 14 ? n - 24 : n;
  const zone = off === 0 ? 'UTC' : `Etc/GMT${off > 0 ? '-' : '+'}${Math.abs(off)}`;
  const p = Object.fromEntries(new Intl.DateTimeFormat('en-US', { timeZone: zone, hourCycle: 'h23', year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit' }).formatToParts(new Date(now + 5 * 60000)).map((x) => [x.type, x.value]));
  return { zone, date: `${p.year}-${p.month}-${p.day}`, goLive: `${p.hour}:${p.minute}` };
}

test('Live: a show that found its stream says so on its card and in its console, with Undo; a stream as near to two shows lists both, "Use this show"', opts, async (t) => {
  const { platform, api, page, problems } = await start(t);
  const night = eveningZone();
  platform.overlays.create({ slug: 'tk-h', template: TESTBED, settings: {} });
  const show = platform.shows.create({ name: 'Saturday', overlays: ['tk-h'], date: night.date, timezone: night.zone, goLive: night.goLive });
  const startedAt = Date.now() - 3000;
  const found = platform.shows.foundStream(show.id, startedAt, { profile: 'con_1/dprtmnt', name: 'Relay · DPRTMNT', matchedBy: 'nearest', fedByAll: true });
  assert.notEqual(found.goLive, night.goLive);
  await page.goto(`${platform.url}/?signed=1#/live`);
  await page.waitFor('document.querySelector("[data-view] .stream-card .found-stream")', 15000);
  const words = await page.eval(`(() => {
    const t = (iso) => new Intl.DateTimeFormat(undefined, { hour: 'numeric', minute: '2-digit', timeZone: ${JSON.stringify(night.zone)} }).format(new Date(iso));
    return { line: document.querySelector('[data-view] .stream-card .found-stream .row span').textContent, at: t(${startedAt}), planned: t(${show.goLiveAt}) };
  })()`);
  assert.equal(words.line, `Went live at ${words.at} (planned ${words.planned}) — matched to Relay · DPRTMNT.`);
  assert.match(await page.eval('document.querySelector("[data-view] .stream-card .found-stream").innerText'), /Its overlays take every connection/);
  // The console says it too.
  await page.eval(`location.hash = '#/live?show=${show.id}'`);
  await page.waitFor('document.querySelector("[data-view] .found-stream")', 15000);
  assert.equal(await page.eval('document.querySelector("[data-view] .found-stream .row span").textContent'), words.line);
  // Undo, from the streams page: the go-live as planned, REC as it was.
  await page.eval('location.hash = "#/live"');
  await page.waitFor('document.querySelector("[data-view] .stream-card .found-stream button")', 15000);
  await click(page, '[data-view] .stream-card .found-stream button', 'Undo: Saturday back to its planned go-live');
  await toastSeen(page, '/Undone: "Saturday" goes live at .* again, and REC is as it was\\./');
  const after = (await api('GET', `/shows/${show.id}`)).body;
  assert.deepEqual([after.goLive, after.recStartedAt, after.foundStream], [night.goLive, undefined, undefined]);
  await page.waitFor('!document.querySelector("[data-view] .stream-card .found-stream")', 8000);

  // A stream as near to two shows: neither started; Live lists both. (The platform's finder, fed a
  // stub CTD Relay as find-stream.test.js has it.)
  const other = platform.shows.create({ name: 'Sunday', overlays: [], date: night.date, timezone: night.zone, goLive: night.goLive });
  const relay = { status: 'offline' };
  const profiles = () => [{ connection: 'con_1', profile: 'dprtmnt', name: 'DPRTMNT', status: relay.status }];
  const streams = { of: () => ({ connections: [{ id: 'con_1', name: 'Relay' }], profiles: profiles() }), bindingOfShow: () => 'all', ofShow: () => ({ profiles: profiles() }) };
  const finder = createFindStream({ shows: platform.shows, streams, timers: { setInterval: () => undefined, clearInterval: () => {} }, log: memoryLogger().log });
  for (const k of ['pending', 'use', 'dismiss']) platform.findStream[k] = finder[k];
  finder.look();
  relay.status = 'live';
  finder.look();
  await page.waitFor('document.querySelector("[data-view] .stream-match")', 10000);
  const text = await page.eval('document.querySelector("[data-view] .stream-match").innerText');
  assert.match(text, /^Relay · DPRTMNT went live at .*, as near to (Saturday|Sunday) \(goes live .*\) as to (Saturday|Sunday) \(goes live .*\)\. Neither started\. Which show is it\?/);
  assert.equal(await page.eval('document.querySelectorAll("[data-view] .stream-match button.primary").length'), 2);
  await click(page, '[data-view] .stream-match button', 'Use this show: Sunday');
  await toastSeen(page, '/"Sunday" started: its go-live is when Relay · DPRTMNT went live, and REC runs from then\\./');
  await page.waitFor('!document.querySelector("[data-view] .stream-match")', 8000);
  const sunday = (await api('GET', `/shows/${other.id}`)).body;
  assert.equal(sunday.live, true);
  assert.equal(sunday.foundStream.matchedBy, 'chosen');
  assert.equal((await api('GET', `/shows/${show.id}`)).body.live, false);
  assert.deepEqual(problems(), []);
});

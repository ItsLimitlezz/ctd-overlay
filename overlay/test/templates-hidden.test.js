// Built-in templates out of the new-overlay list (Settings → Templates): PATCH /templates/:id
// { hidden }, `skp template hide|unhide`, and the admin UI. Hiding deletes nothing: the template
// stays installed and in the gallery (tagged Hidden), overlays on it keep running, and an overlay
// can still be made from it on purpose.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import path from 'node:path';
import { startPlatform } from '../src/app.js';
import { run } from '../src/cli.js';
import { loadConfig } from '../src/config.js';
import { browserSkip, launchBrowser } from './cdp.js';
import { defer, DIAG_DIR, memoryLogger, packTemplate, signedIn, tempDir } from './helpers.js';

const PASSWORD = 'correct horse battery staple';
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

function dirs(t) {
  const root = tempDir(t);
  return { SKP_DATA_DIR: path.join(root, 'data'), SKP_CONFIG_DIR: path.join(root, 'config') };
}
async function start(t, env) {
  const platform = await startPlatform(loadConfig({ argv: ['--port', '0'], env }), { log: memoryLogger().log, scrypt: { N: 1024 } });
  defer(t, () => platform.stop());
  return platform;
}
const call = async (platform, method, p, body) => {
  const res = await fetch(`${platform.url}/api/v1${p}`, {
    method,
    headers: signedIn(platform, body === undefined ? {} : { 'content-type': 'application/json' }),
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  return { status: res.status, body: await res.json() };
};
const listed = async (platform) => {
  const r = await call(platform, 'GET', '/templates?limit=200');
  return Object.fromEntries(r.body.items.map((t) => [t.id, { bundled: t.bundled, hidden: t.hidden }]));
};
async function cli(argv, env) {
  let stdout = '';
  let stderr = '';
  const code = await run(argv, { stdout: { write: (s) => { stdout += s; } }, stderr: { write: (s) => { stderr += s; } }, env });
  return { code, stdout, stderr };
}

test('a built-in template hidden from the new-overlay list stays installed, its overlays run, and it can be put back; installed ones can\'t be hidden', async (t) => {
  const env = dirs(t);
  let platform = await start(t, env);
  platform.templates.install(packTemplate(DIAG_DIR, { manifest: { id: 'dev.skp.mine', version: '1.0.0' } }), { actor: 'test' });
  const before = await listed(platform);
  assert.deepEqual(before['com.dprtmnt.takeover'], { bundled: true, hidden: false });
  assert.deepEqual(before['dev.skp.mine'], { bundled: false, hidden: false });

  // An overlay already on it.
  const takeover = platform.templates.versions('com.dprtmnt.takeover')[0];
  const made = await call(platform, 'POST', '/overlays', { slug: 'night', template: { id: takeover.id, version: takeover.version } });
  assert.equal(made.status, 201);

  const hid = await call(platform, 'PATCH', '/templates/com.dprtmnt.takeover', { hidden: true });
  assert.equal(hid.status, 200);
  assert.equal(hid.body.hidden, true);
  assert.equal(hid.body.latest, takeover.version, 'the answer is the template, as the list gives it');
  assert.equal((await call(platform, 'PATCH', '/templates/com.dprtmnt.takeover', { hidden: true })).status, 200, 'again: nothing to change');
  assert.deepEqual((await listed(platform))['com.dprtmnt.takeover'], { bundled: true, hidden: true });
  assert.equal((await call(platform, 'GET', '/templates/com.dprtmnt.takeover')).body.hidden, true, 'still installed, and says so');

  // Nothing about the overlay changed: it resolves, serves, and a new one can still be made.
  assert.ok(platform.overlays.resolve('night')?.template, 'the overlay on it still has its template');
  const page = await fetch(`${platform.url}/o/night`, { headers: signedIn(platform) });
  assert.notEqual(page.status, 503);
  assert.equal((await call(platform, 'POST', '/overlays', { slug: 'night-2', template: { id: takeover.id, version: takeover.version } })).status, 201, 'the API still makes one');
  assert.equal((await call(platform, 'GET', '/system/health')).body.overlaysOffAir, undefined);

  // Only a template that ships with the platform; one that isn't there; a value that isn't a yes or no.
  const mine = await call(platform, 'PATCH', '/templates/dev.skp.mine', { hidden: true });
  assert.equal(mine.status, 422);
  assert.match(mine.body.detail, /didn't come with the platform.*uninstall it/);
  assert.equal((await call(platform, 'PATCH', '/templates/dev.skp.nothing', { hidden: true })).status, 404);
  assert.equal((await call(platform, 'PATCH', '/templates/com.dprtmnt.chat', { hidden: 'yes' })).status, 422);
  assert.equal((await call(platform, 'PATCH', '/templates/com.dprtmnt.chat', { hidden: true, other: 1 })).status, 422, 'no other fields');
  assert.equal((await listed(platform))['com.dprtmnt.chat'].hidden, false);

  // Recorded once, as the change it was.
  const audit = (await call(platform, 'GET', '/system/audit?limit=200')).body.items.filter((e) => e.action.startsWith('template.'));
  assert.deepEqual(audit.map((e) => `${e.action} ${e.target}`), ['template.hide com.dprtmnt.takeover']);

  // Kept across a restart; then back in the list.
  await platform.stop();
  platform = await start(t, env);
  assert.equal((await listed(platform))['com.dprtmnt.takeover'].hidden, true, 'kept');
  const back = await call(platform, 'PATCH', '/templates/com.dprtmnt.takeover', { hidden: false });
  assert.equal(back.status, 200);
  assert.equal(back.body.hidden, false);
  assert.deepEqual((await listed(platform))['com.dprtmnt.takeover'], { bundled: true, hidden: false });
});

test('a viewer sees which templates are hidden but can\'t hide one', async (t) => {
  const platform = await start(t, dirs(t));
  const json = { 'content-type': 'application/json' };
  const setup = await fetch(`${platform.url}/api/v1/setup`, { method: 'POST', headers: json, body: JSON.stringify({ code: platform.auth.setupCode, username: 'juan', password: PASSWORD }) });
  assert.equal(setup.status, 201);
  const cookie = setup.headers.get('set-cookie').split(';')[0];
  const { csrf } = await setup.json();
  const made = await fetch(`${platform.url}/api/v1/tokens`, { method: 'POST', headers: { ...json, cookie, 'x-skp-csrf': csrf }, body: JSON.stringify({ name: 'deck', scopes: ['templates:read'] }) });
  assert.equal(made.status, 201);
  const { token } = await made.json();
  const as = (method, body) => fetch(`${platform.url}/api/v1/templates/com.dprtmnt.chat`, { method, headers: { ...json, authorization: `Bearer ${token}` }, body: body && JSON.stringify(body) });
  assert.equal((await as('PATCH', { hidden: true })).status, 403);
  assert.equal((await (await as('GET')).json()).hidden, false);
});

test('skp template hide and unhide drive the running platform; template list says which are hidden', async (t) => {
  const env = dirs(t);
  const platform = await start(t, env);
  const withPort = { ...env, SKP_PORT: String(platform.port) };
  const hid = await cli(['template', 'hide', 'com.dprtmnt.takeover'], withPort);
  assert.equal(hid.code, 0, hid.stderr);
  assert.match(hid.stdout, /^D\/PRTMNT TAKEOVER \(com\.dprtmnt\.takeover\) is out of the new-overlay list\. It stays installed: overlays on it keep working.*skp template unhide com\.dprtmnt\.takeover/);
  assert.equal((await listed(platform))['com.dprtmnt.takeover'].hidden, true);

  // The platform holds the data directory: the list asks it.
  const list = await cli(['template', 'list', '--json'], withPort);
  assert.equal(list.code, 0, list.stderr);
  const rows = JSON.parse(list.stdout);
  assert.equal(rows.find((r) => r.id === 'com.dprtmnt.takeover').hidden, true);
  assert.equal(rows.find((r) => r.id === 'com.dprtmnt.chat').hidden, false);
  assert.match((await cli(['template', 'list'], withPort)).stdout, /com\.dprtmnt\.takeover@\S+\s+\S+\s+bundled\s+hidden from the new-overlay list/);

  const mine = await cli(['template', 'hide', 'dev.skp.nothing', '--json'], withPort);
  assert.equal(mine.code, 1);
  assert.equal(JSON.parse(mine.stdout).error, 'not-found');
  assert.equal((await cli(['template', 'hide'], withPort)).code, 64);

  const back = await cli(['template', 'unhide', 'com.dprtmnt.takeover', '--json'], withPort);
  assert.equal(back.code, 0, back.stderr);
  assert.deepEqual(JSON.parse(back.stdout), { id: 'com.dprtmnt.takeover', name: 'D/PRTMNT TAKEOVER', hidden: false });

  // Stopped: hide needs the platform; list reads the data directory itself.
  await platform.stop();
  assert.equal((await cli(['template', 'hide', 'com.dprtmnt.chat'], withPort)).code, 69);
  const offline = JSON.parse((await cli(['template', 'list', '--json'], env)).stdout);
  assert.equal(offline.find((r) => r.id === 'com.dprtmnt.takeover').hidden, false);
});

test('admin UI: Settings → Templates hides a built-in template from New overlay; Templates tags it Hidden and puts it back', { skip: browserSkip, timeout: 180000 }, async (t) => {
  const platform = await start(t, dirs(t));
  const setup = await fetch(`${platform.url}/api/v1/setup`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ code: platform.auth.setupCode, username: 'juan', password: PASSWORD }) });
  assert.equal(setup.status, 201);
  const browser = await launchBrowser(t);
  const page = await browser.open(`${platform.url}/#/login`, { width: 1280, height: 900 });
  await page.waitFor('document.querySelector("input[name=username]")', 15000);
  await page.eval(`(() => {
    document.querySelector('input[name=username]').value = 'juan';
    document.querySelector('input[name=password]').value = ${JSON.stringify(PASSWORD)};
    document.querySelector('form').requestSubmit();
  })()`);
  await page.waitFor('location.hash.startsWith("#/live") && document.querySelector("[data-view] h1")', 15000);
  const go = async (route, ready = 'true') => {
    await page.eval(`location.hash = ${JSON.stringify(`#${route}`)}`);
    await page.waitFor(`!document.querySelector("[data-view] > .loading") && document.querySelector("[data-view] h1") && (${ready})`, 15000);
  };
  const box = 'document.querySelector("[data-view] input[name=\'list-com.dprtmnt.takeover\']")';

  // Settings → Templates: every built-in template, ticked; unticking saves at once.
  await go('/settings/templates', box);
  assert.equal(await page.eval(`${box}.checked`), true);
  assert.equal(await page.eval('!!document.querySelector("[data-view] input[name=\'list-dev.skp.diagnostic\']")'), true, 'the other built-in ones are there too');
  await page.eval(`${box}.click()`);
  await page.waitFor(`!${box}.disabled && [...document.querySelectorAll(".toast span")].some((s) => s.textContent.includes("hidden from the new-overlay list"))`, 10000);
  assert.equal((await listed(platform))['com.dprtmnt.takeover'].hidden, true);
  assert.match(await page.eval(`${box}.closest('label').innerText`), /Hidden: not offered under New overlay/);

  // Overlays → New overlay doesn't offer it; the others are there.
  await go('/overlays', '[...document.querySelectorAll("[data-view] button")].some((b) => b.textContent.trim() === "New overlay")');
  await page.eval('[...document.querySelectorAll("[data-view] button")].find((b) => b.textContent.trim() === "New overlay").click()');
  await page.waitFor('document.querySelector("dialog select[name=template]")', 10000);
  const offered = await page.eval('[...document.querySelectorAll("dialog select[name=template] option")].map((o) => o.value)');
  assert.ok(!offered.includes('com.dprtmnt.takeover'), offered.join());
  assert.ok(offered.includes('com.dprtmnt.chat'), offered.join());
  await page.eval('document.querySelector("dialog").close()');
  await sleep(100);

  // Templates: still in the gallery, tagged Hidden, with a way back.
  const card = '[...document.querySelectorAll("[data-view] article.card")].find((c) => c.querySelector("h2").textContent.trim() === "D/PRTMNT TAKEOVER")';
  await go('/templates', card);
  assert.match(await page.eval(`${card}.innerText`), /Hidden[\s\S]*Not offered under Overlays → New overlay/);
  await page.eval(`[...${card}.querySelectorAll("button")].find((b) => b.textContent.trim() === "Show in the new-overlay list").click()`);
  await page.waitFor(`![...${card}.querySelectorAll(".badge")].some((b) => b.textContent.trim() === "Hidden")`, 10000);
  assert.equal((await listed(platform))['com.dprtmnt.takeover'].hidden, false);
  assert.deepEqual(page.problems.filter((p) => !p.startsWith('network:')), []);
});

// Behind a proxy that serves the platform under a path (SKP_BASE_PATH; Relay Pro serves it at
// /studio/): the setting, which requests are answered for that path (only a trusted proxy's, with
// X-Forwarded-Prefix set to it), the overlay URLs and redirects it moves, the admin UI's own base
// (the page's path), and the UI signing in through such a proxy in a real browser. Directly on its
// port the platform stays at / as before.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import path from 'node:path';
import { startPlatform } from '../src/app.js';
import { ConfigError, loadConfig } from '../src/config.js';
import { forwardedFrom, prefixOf } from '../src/http/base-path.js';
import { BASE, basePathOf, url } from '../src/ui/api.js';
import { browserSkip, launchBrowser } from './cdp.js';
import { DIAG, defer, memoryLogger, tempDir } from './helpers.js';

const PASSWORD = 'correct horse battery staple';
const PREFIX = '/studio';
const CLIENT = '192.168.1.10'; // the person, on the proxy's network

function config(t, env = {}) {
  const root = tempDir(t);
  return loadConfig({ argv: ['--port', '0'], env: { SKP_DATA_DIR: path.join(root, 'data'), SKP_CONFIG_DIR: path.join(root, 'config'), ...env } });
}

async function start(t) {
  const { log } = memoryLogger();
  const platform = await startPlatform(config(t, { SKP_EXPOSURE: 'lan', SKP_HOST: '127.0.0.1', SKP_TRUST_PROXY: '127.0.0.1', SKP_BASE_PATH: PREFIX }), { log, scrypt: { N: 1024 } });
  defer(t, () => platform.stop());
  return platform;
}

// A proxy like Relay Pro's (relay/server/src/studio/proxy.ts): /studio/… with the prefix taken
// off, and /o/, /sdk/, /media/ as they are; the platform's own Host, the Origin when it is the
// proxy's own, and who the client is. paths: every path the proxy was asked for.
async function proxyTo(t, platform, { prefix = PREFIX } = {}) {
  const target = new URL(platform.url);
  const paths = [];
  const server = http.createServer((req, res) => {
    paths.push(req.url.split('?')[0]);
    const at = req.url === PREFIX || req.url.startsWith(`${PREFIX}/`) || req.url.startsWith(`${PREFIX}?`) ? 'studio' : /^\/(o|sdk|media)\//.test(req.url) ? 'root' : undefined;
    if (!at) {
      res.writeHead(404).end();
      return;
    }
    const own = `http://${req.headers.host}`;
    const headers = { ...req.headers, host: target.host, 'x-forwarded-for': CLIENT, 'x-forwarded-proto': 'http', 'x-forwarded-host': req.headers.host };
    if (headers.origin === own) headers.origin = target.origin;
    if (at === 'studio' && prefix) headers['x-forwarded-prefix'] = prefix;
    const forwarded = http.request({ host: target.hostname, port: target.port, method: req.method, path: at === 'studio' ? req.url.slice(PREFIX.length) || '/' : req.url, headers }, (up) => {
      res.writeHead(up.statusCode, up.headers);
      up.pipe(res);
    });
    forwarded.on('error', () => res.destroy());
    req.pipe(forwarded);
  });
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  defer(t, () => new Promise((resolve) => { server.close(resolve); server.closeAllConnections(); }));
  return { url: `http://127.0.0.1:${server.address().port}`, paths };
}

// A GET with the path exactly as written (fetch would resolve its dot segments).
function rawRequest(base, rawPath) {
  const u = new URL(base);
  return new Promise((resolve, reject) => {
    const req = http.request({ host: u.hostname, port: u.port, path: rawPath, method: 'GET' }, (res) => {
      res.resume();
      res.on('end', () => resolve({ status: res.statusCode, headers: res.headers }));
    });
    req.on('error', reject);
    req.end();
  });
}

test('SKP_BASE_PATH: a path like /studio, with a trusted proxy to serve it; none by default', (t) => {
  assert.equal(config(t).basePath, '');
  assert.equal(config(t, { SKP_TRUST_PROXY: '127.0.0.1', SKP_BASE_PATH: '/studio' }).basePath, '/studio');
  assert.equal(config(t, { SKP_TRUST_PROXY: '127.0.0.1', SKP_BASE_PATH: '/a/b-c' }).basePath, '/a/b-c');
  assert.equal(config(t, { SKP_TRUST_PROXY: '127.0.0.1', SKP_BASE_PATH: '/' }).basePath, '', '"/" is none');
  for (const bad of ['studio', '/studio/', '/stu dio', '/a/../b', '//studio', '/studio?x=1']) {
    assert.throws(() => config(t, { SKP_TRUST_PROXY: '127.0.0.1', SKP_BASE_PATH: bad }), (e) => e instanceof ConfigError && /SKP_BASE_PATH must be a path like \/studio/.test(e.message), bad);
  }
  assert.throws(() => config(t, { SKP_BASE_PATH: '/studio' }), (e) => e instanceof ConfigError && /set SKP_TRUST_PROXY/.test(e.message));
});

test('forwardedFrom: only a trusted proxy, only with X-Forwarded-Prefix equal to SKP_BASE_PATH', () => {
  const req = (client, headers) => ({ client, headers });
  const proxied = { ip: CLIENT, https: true, proxied: true };
  const headers = { 'x-forwarded-prefix': '/studio', 'x-forwarded-host': 'Overlay.Example.com:8443' };
  assert.deepEqual(forwardedFrom(req(proxied, headers), '/studio'), { prefix: '/studio', origin: 'https://overlay.example.com:8443' });
  assert.equal(prefixOf(req(proxied, headers), '/studio'), '/studio');
  // Not from a trusted proxy (anyone can send the headers), no prefix set, or another one.
  assert.equal(forwardedFrom(req({ ip: CLIENT, https: false, proxied: false }, headers), '/studio'), undefined);
  assert.equal(forwardedFrom(req(proxied, headers), ''), undefined);
  assert.equal(forwardedFrom(req(proxied, { ...headers, 'x-forwarded-prefix': '/other' }), '/studio'), undefined);
  assert.equal(forwardedFrom(req(proxied, { 'x-forwarded-host': 'overlay.example.com' }), '/studio'), undefined);
  assert.equal(prefixOf(req(proxied, {}), '/studio'), '');
  // A forwarded host that isn't one: the prefix holds, the origin is unknown.
  assert.deepEqual(forwardedFrom(req(proxied, { ...headers, 'x-forwarded-host': 'evil.example/x?' }), '/studio'), { prefix: '/studio', origin: undefined });
  // The first of a list a chain of proxies joined.
  assert.equal(prefixOf(req(proxied, { 'x-forwarded-prefix': '/studio, /x' }), '/studio'), '/studio');
});

test('the admin UI\'s base is its page\'s path: "" at /, the prefix behind a proxy', () => {
  assert.equal(basePathOf('/'), '');
  assert.equal(basePathOf('/studio/'), '/studio');
  assert.equal(basePathOf('/a/b/'), '/a/b');
  assert.equal(basePathOf(undefined), '');
  assert.equal(BASE, '', 'no page here (node): at /');
  assert.equal(url('/api/v1/system/info'), '/api/v1/system/info');
  assert.equal(url('//elsewhere.example/x'), '//elsewhere.example/x', 'never prefixes another host');
  assert.equal(url('https://overlay.example.com/x'), 'https://overlay.example.com/x');
});

test('through the proxy at /studio/: the UI, its files, setup and the API; overlay URLs at the address the person used', async (t) => {
  const platform = await start(t);
  const proxy = await proxyTo(t, platform);

  // The app and its files, by relative URLs.
  const index = await fetch(`${proxy.url}/studio/`);
  assert.equal(index.status, 200);
  const html = await index.text();
  for (const file of ['ui/app.js', 'ui/styles.css', 'ui/icon.svg']) {
    assert.match(html, new RegExp(`"${file.replace('.', '\\.')}"`), file);
    assert.equal((await fetch(`${proxy.url}/studio/${file}`)).status, 200, file);
  }
  assert.doesNotMatch(html, /"\/ui\//, 'nothing at the root\'s /ui/');

  // A path that looks like an overlay page's but is the admin UI once routed, passed on by a proxy
  // as it was written: the admin headers, decided on the routed path.
  for (const p of ['/o/%2e%2e/', '/studio/o/%2e%2e/', '/media/%2E%2E/ui/app.js']) {
    const res = await rawRequest(proxy.url, p);
    assert.equal(res.status, 200, p);
    assert.match(res.headers['content-security-policy'] ?? '', /frame-ancestors 'none'/, p);
  }

  // Setup through the proxy: the client is the one the proxy names, on its network.
  const made = await fetch(`${proxy.url}/studio/api/v1/setup`, { method: 'POST', headers: { origin: proxy.url, 'content-type': 'application/json' }, body: JSON.stringify({ code: platform.auth.setupCode, username: 'juan', password: PASSWORD }) });
  assert.equal(made.status, 201);
  const cookie = made.headers.get('set-cookie').split(';')[0];
  const { csrf } = await made.json();
  const signed = { cookie, 'x-skp-csrf': csrf };
  assert.equal((await fetch(`${proxy.url}/studio/api/v1/system/health`, { headers: signed })).status, 200);

  // An overlay's URL: where the person reached the proxy, which serves /o/ at its root too.
  platform.overlays.create({ slug: 'diag', template: DIAG, settings: {} });
  const answer = await (await fetch(`${proxy.url}/studio/api/v1/overlays/diag/url`, { headers: signed })).json();
  const first = new URL(answer.urls[0].url);
  assert.equal(first.origin, proxy.url);
  assert.equal(first.pathname, '/o/diag');
  assert.equal((await fetch(first)).status, 200, 'the overlay page, through the proxy');

  // Directly on the port: as before, the address the request came to.
  const direct = await (await fetch(`${platform.url}/api/v1/overlays/diag/url`, { headers: signed })).json();
  assert.equal(new URL(direct.urls[0].url).origin, platform.url);
  const index2 = await fetch(`${platform.url}/`);
  assert.match(await index2.text(), /<script type="module" src="ui\/app\.js"><\/script>/);
});

test('a proxy that doesn\'t say its prefix moves nothing: overlay URLs keep the platform\'s address', async (t) => {
  const platform = await start(t);
  const proxy = await proxyTo(t, platform, { prefix: '' });
  const made = await fetch(`${proxy.url}/studio/api/v1/setup`, { method: 'POST', headers: { origin: proxy.url, 'content-type': 'application/json' }, body: JSON.stringify({ code: platform.auth.setupCode, username: 'juan', password: PASSWORD }) });
  assert.equal(made.status, 201);
  const signed = { cookie: made.headers.get('set-cookie').split(';')[0] };
  platform.overlays.create({ slug: 'diag', template: DIAG, settings: {} });
  const answer = await (await fetch(`${proxy.url}/studio/api/v1/overlays/diag/url`, { headers: signed })).json();
  assert.equal(new URL(answer.urls[0].url).origin, platform.url.replace('localhost', '127.0.0.1'));
});

test('the admin UI in a browser behind the proxy at /studio/: signs in, every request under /studio/', { skip: browserSkip, timeout: 120000 }, async (t) => {
  const platform = await start(t);
  const proxy = await proxyTo(t, platform);
  const made = await fetch(`${proxy.url}/studio/api/v1/setup`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ code: platform.auth.setupCode, username: 'juan', password: PASSWORD }) });
  assert.equal(made.status, 201);

  const browser = await launchBrowser(t);
  const page = await browser.open(`${proxy.url}/studio/`, { width: 1280, height: 900 });
  await page.waitFor('location.hash.startsWith("#/login") && document.querySelector("input[name=username]")', 15000);
  await page.eval(`(() => {
    document.querySelector('input[name=username]').value = 'juan';
    document.querySelector('input[name=password]').value = ${JSON.stringify(PASSWORD)};
    document.querySelector('form').requestSubmit();
  })()`);
  await page.waitFor('location.hash === "#/live" && !document.querySelector("[data-view] > .loading")', 15000);
  const before = page.problems.length; // the signed-out session check before it (a 401) is expected
  for (const route of ['/overlays', '/connections', '/settings/about']) {
    await page.eval(`location.hash = ${JSON.stringify(`#${route}`)}`);
    await page.waitFor(`location.hash.startsWith(${JSON.stringify(`#${route}`)}) && !document.querySelector("[data-view] > .loading")`, 15000);
    // Connections opens its live events once drawn: wait for that request to reach the proxy
    // before moving on (it can come a moment after the page shows, more so under load).
    if (route === '/connections') {
      const until = Date.now() + 15000;
      while (!proxy.paths.includes('/studio/api/v1/events') && Date.now() < until) await new Promise((r) => setTimeout(r, 50));
    }
  }
  assert.equal(await page.eval('location.pathname'), '/studio/');
  assert.deepEqual(page.problems.slice(before), [], 'no console error or CSP violation');
  const outside = proxy.paths.filter((p) => !p.startsWith('/studio/') && !/^\/(o|sdk|media)\//.test(p) && p !== '/favicon.ico');
  assert.deepEqual(outside, [], 'the UI asks for nothing outside /studio/');
  assert.ok(proxy.paths.includes('/studio/api/v1/auth/login'), 'signed in through /studio/');
  assert.ok(proxy.paths.includes('/studio/api/v1/events'), 'live events (Connections) through /studio/');
});

// Template sources (04 §4.13): where new versions of a template come from, so a template can be
// updated remotely and the platform picks the update up by itself. A source is a GitHub
// repository's releases, or an https URL that always serves the current package.
//
//   store collection "template_sources"   one record per source (id src_…)
//
// The running platform checks every source every templateCheckMinutes (60 by default), and
// `skp template update` checks now. A new release is downloaded (https only, at most 100 MiB, in
// 2 minutes), validated and installed beside the versions already there: installing changes no
// running overlay (04 §4.10). Then, with autoUpgrade "safe" (the default), each overlay on an
// older version of that template moves to the new one when the upgrade needs no confirmation:
// the same major version, nothing the operator set or a show may name dropped, no migrate.js to
// run (04 §4.10). The rest wait for the operator (`skp overlay upgrade`), and the log says so.
// "off" only installs. Every install and upgrade it makes is in the audit log.
//
// From a GitHub release it takes the attached file named (a release's download link names one),
// else the one named like the file this source installed before (miami-or-bust-1.0.0.zip, then
// miami-or-bust-1.1.0.zip), else the attached .skp (else a .zip), or failing all of them the
// release's source zip, which works for a repository with template.json at its root. A source
// whose releases carry a tag prefix (overlay-v1.0.0: "overlay-v") follows only releases with
// that prefix, so a repository that releases other things too can be followed.
//
// One repository can hold several templates, each released under its own tag prefix
// (takeover-v1.3.0, gta-v1.0.0): it is followed once per prefix, and a source is named by its
// repository and prefix ("github:owner/name#takeover-v"; owner/name alone while it is followed
// once). A source with no prefix takes no release whose tag starts with another source's prefix,
// and where a prefix is the start of a longer one (takeover-v, takeover-vertical-v) the longer
// one's source takes the tags that start with it.
//
// Trust: what a source installs is code from whoever controls it (04 §4.1). The first release
// fixes the template id a source may install; a later one with another id is refused, so a
// repository can't take over another template's overlays. A GitHub token (the one saved in
// Settings → Integrations, else SKP_GITHUB_TOKEN; for private repositories) is sent to
// api.github.com only, never to a host a download is redirected to.
import { randomBytes } from 'node:crypto';
import { lookup } from 'node:dns/promises';
import { createWriteStream, rmSync } from 'node:fs';
import { isIP } from 'node:net';
import path from 'node:path';
import { Readable, Transform } from 'node:stream';
import { pipeline } from 'node:stream/promises';
import { newId } from '../ids.js';
import { isPrivateAddress, pinnedFetch } from '../net.js';
import { trimNotes } from './notes.js';
import { compareVersions, TemplateError, validateTemplate } from './registry.js';
import { ZipError } from './zip.js';

export const SOURCE_LIMITS = Object.freeze({
  bytes: 100 * 1024 * 1024, // a package's own limit (04 §4.1)
  downloadMs: 120000,
  apiMs: 30000,
  apiBytes: 1024 * 1024, // a release's JSON
  redirects: 5,
  firstCheckMs: 30000, // after the platform starts, so a check never competes with startup
});
export const AUTO_UPGRADE = ['safe', 'off'];
const COLLECTION = 'template_sources';
const API = 'https://api.github.com';
const OWNER = /^[A-Za-z0-9](?:[A-Za-z0-9-]{0,38})$/;
const NAME = /^[A-Za-z0-9._-]{1,100}$/;
const TAG = /^[^\s~^:?*[\\\u0000-\u001f\u007f]{1,128}$/; // eslint-disable-line no-control-regex
const ASSET = /^[^/\\\u0000-\u001f\u007f]{1,255}$/; // eslint-disable-line no-control-regex
// Where an operator gives the platform a GitHub token (the admin UI's route, 08).
export const CONNECT_GITHUB = 'Settings → Integrations → GitHub';

// fix: what the operator can do about it, for a client to offer ("connect-github": Settings →
// Integrations → GitHub).
export class SourceError extends Error {
  constructor(message, code, fix) {
    super(message);
    this.name = 'SourceError';
    this.code = code;
    if (fix) this.fix = fix;
  }
}

// Who GitHub is asked as: { token, from: 'saved' | 'env', login? } or { from: 'none' }. github: a
// function answering that (templates/github.js: the token saved in Settings → Integrations first,
// then SKP_GITHUB_TOKEN); token: a token as it is (SKP_GITHUB_TOKEN), when there is no github.
export function authOf({ github, token } = {}) {
  const a = typeof github === 'function' ? github() : undefined;
  if (a?.token) return a;
  return token ? { token, from: 'env' } : { from: 'none' };
}

// A release tag's prefix before its version ("overlay-v1.0.0" → "overlay-v"), when it says more
// than "v": the releases a source follows. Undefined for "v1.0.0", "1.0.0" or no version.
export function tagPrefixOf(tag) {
  const m = /^(.*?)\d+\.\d+/.exec(String(tag ?? ''));
  return m && !/^v?$/i.test(m[1]) ? m[1] : undefined;
}

// A release file's name with its version taken out ("miami-or-bust-1.0.0.zip" →
// "miami-or-bust-*.zip"): how a later release's file is recognised.
export const assetPattern = (name) => String(name).replace(/v?\d+(?:\.\d+)+/g, '*');

// "owner/repo", "owner/repo@tag", "github:owner/repo[@tag]" or a github.com repository or release
// URL → { kind: 'github', repo, tag? }; a release file's download link
// (github.com/owner/repo/releases/download/<tag>/<file>) → { kind: 'github', repo, tag, asset },
// which works for a private repository too (through the API, with the token); any other https
// URL → { kind: 'url', url }.
export function parseSource(input) {
  const s = String(input ?? '').trim();
  if (!s.includes('://')) {
    const m = /^(?:github:)?([^/@\s]+)\/([^/@\s]+?)(?:\.git)?(?:@(.+))?$/.exec(s);
    if (!m || !OWNER.test(m[1]) || !NAME.test(m[2]) || m[2] === '.' || m[2] === '..') {
      throw new SourceError(`"${s}" is not a GitHub repository (owner/name, or owner/name@tag) or an https URL.`, 'bad-source');
    }
    if (m[3] !== undefined && !TAG.test(m[3])) throw new SourceError(`"${m[3]}" is not a release tag.`, 'bad-source');
    return { kind: 'github', repo: `${m[1]}/${m[2]}`, ...(m[3] !== undefined ? { tag: m[3] } : {}) };
  }
  let url;
  try { url = new URL(s); } catch { throw new SourceError(`"${s}" is not a GitHub repository (owner/name) or an https URL.`, 'bad-source'); }
  if (url.protocol !== 'https:') throw new SourceError('Only https URLs are accepted: a package is code, and must not be changed on the way.', 'not-https');
  if (url.username || url.password) throw new SourceError(`Put no credentials in the URL; for a private GitHub repository, connect GitHub (${CONNECT_GITHUB}).`, 'bad-source', 'connect-github');
  if (url.hostname === 'github.com' && !url.search && !url.hash) {
    const parts = url.pathname.split('/').filter(Boolean);
    if (parts.length === 2) return parseSource(`${parts[0]}/${parts[1]}`);
    if (parts.length >= 5 && parts[2] === 'releases' && parts[3] === 'tag') return parseSource(`${parts[0]}/${parts[1]}@${decodeURIComponent(parts.slice(4).join('/'))}`);
    if (parts.length >= 6 && parts[2] === 'releases' && parts[3] === 'download') {
      let asset;
      try { asset = decodeURIComponent(parts.at(-1)); } catch { asset = ''; }
      if (!ASSET.test(asset)) throw new SourceError(`"${s}" names no release file.`, 'bad-source');
      return { ...parseSource(`${parts[0]}/${parts[1]}@${decodeURIComponent(parts.slice(4, -1).join('/'))}`), asset };
    }
  }
  return { kind: 'url', url: url.href };
}

// What names a source to follow or a followed one: a source (parseSource) and, after "#", a tag
// prefix ("owner/name#takeover-v"; "owner/name#" names the one with none). { source, tagPrefix? }.
// A tag pinned with @ keeps any "#" in it, and a URL's "#" is the URL's.
export function parseSourceRef(input) {
  const s = String(input ?? '').trim();
  const hash = s.includes('://') ? -1 : s.indexOf('#');
  if (hash < 0 || s.slice(0, hash).includes('@')) return { source: parseSource(s) };
  const source = parseSource(s.slice(0, hash));
  const tagPrefix = s.slice(hash + 1);
  if (tagPrefix && !TAG.test(tagPrefix)) throw new SourceError(`"${tagPrefix}" is not the start of a release tag.`, 'bad-source');
  return { source, tagPrefix };
}

// How a source is shown and matched: github:owner/repo[@tag][#prefix], or the URL. A prefix is
// part of it for a repository followed for its new releases (not one pinned to a tag).
export function describeSource(source) {
  if (source.kind !== 'github') return source.url;
  if (source.tag !== undefined) return `github:${source.repo}@${source.tag}`;
  return `github:${source.repo}${source.tagPrefix ? `#${source.tagPrefix}` : ''}`;
}

// Whether a release tag is for the source with this tag prefix ('' for none), beside the other
// sources of the same repository (their prefixes): it starts with the prefix, and with no other
// source's longer one (takeover-v and takeover-vertical-v: takeover-vertical-v1.0.0 is the
// second's). With no prefix, every tag but those of the others.
export function ownsTag(prefix, tag, others = []) {
  const p = prefix || '';
  const t = String(tag);
  return t.startsWith(p) && !others.some((q) => q && q !== p && q.length > p.length && t.startsWith(q));
}

// Addresses a download must never reach unless the owner allows it (07 §7.11): this machine,
// the local network, link-local (cloud metadata) and other non-public ranges (net.js).
export { isPrivateAddress };

// A host a download may go to: its addresses, looked up, are all public, unless the owner allowed
// private ones (SKP_ALLOW_PRIVATE_DOWNLOADS). This refuses early, with a clear message. The default
// fetch (net.js pinnedFetch) checks again in the lookup it connects with, so a DNS-rebinding host
// can't answer this check with a public address and the connection with a private one; a fetch
// passed in (a test hook) has only this check.
async function checkHost(hostname, net) {
  if (!net || net.allowPrivate) return;
  const host = hostname.replace(/^\[|\]$/g, '');
  let addresses;
  if (isIP(host)) addresses = [host];
  else {
    try {
      addresses = (await net.lookup(host)).map((a) => a.address);
    } catch (err) {
      throw new SourceError(`${host} could not be found (${err.code || err.message}).`, 'unreachable');
    }
  }
  const inside = addresses.find(isPrivateAddress);
  if (inside) {
    throw new SourceError(`${host} is a private or local address (${inside}); downloads go to the public internet only, unless the owner sets SKP_ALLOW_PRIVATE_DOWNLOADS=true.`, 'private-address');
  }
}
export const defaultLookup = (host) => lookup(host, { all: true });

// One request, following redirects by hand: every hop must be https and public (checkHost), and
// a token goes to api.github.com only (a release download redirects to a storage host with its
// own signature). method and body: a POST (GitHub's device sign-in), which is never redirected.
export async function request(fetchFn, url, { headers = {}, token, signal, max = SOURCE_LIMITS, net, method, body }) {
  let current = url;
  for (let hop = 0; hop <= max.redirects; hop++) {
    let target;
    try { target = new URL(current); } catch { throw new SourceError('The server sent a link that is not a URL.', 'bad-response'); }
    if (target.protocol !== 'https:') throw new SourceError(`The download was sent to ${target.protocol}//${target.host}; only https is followed.`, 'not-https');
    await checkHost(target.hostname, net);
    const h = { 'user-agent': 'skp-platform', ...headers };
    if (token && target.hostname === 'api.github.com') h.authorization = `Bearer ${token}`;
    let res;
    try {
      res = await fetchFn(target.href, { headers: h, redirect: 'manual', signal, ...(method ? { method } : {}), ...(body !== undefined ? { body } : {}) });
    } catch (err) {
      if (err?.code === 'EPRIVATE') throw new SourceError(`${err.message}; downloads go to the public internet only, unless the owner sets SKP_ALLOW_PRIVATE_DOWNLOADS=true.`, 'private-address');
      throw failure(err, signal, `${target.host} could not be reached`, 'unreachable');
    }
    if ([301, 302, 303, 307, 308].includes(res.status)) {
      const location = res.headers.get('location');
      await res.body?.cancel().catch(() => {});
      if (method && method !== 'GET') throw new SourceError(`${target.host} redirected a ${method}; it isn't followed.`, 'bad-response');
      if (!location) throw new SourceError(`${target.host} redirected without saying where.`, 'bad-response');
      current = new URL(location, target).href;
      continue;
    }
    return res;
  }
  throw new SourceError(`More than ${max.redirects} redirects.`, 'bad-response');
}

export async function readJson(res, signal, max, bytes = max.apiBytes) {
  let text;
  try {
    text = await readLimited(res, bytes);
  } catch (err) {
    throw failure(err, signal, 'GitHub\'s answer was cut off', 'unreachable');
  }
  try { return JSON.parse(text); } catch { throw new SourceError('GitHub answered with something that is not JSON.', 'bad-response'); }
}

// What a failed request becomes: a SourceError as it is; an abort, "timeout" or "stopped" (the
// platform shutting down), by the signal's reason; anything else `code`, with what went wrong.
function failure(err, signal, what, code) {
  if (err instanceof SourceError) return err;
  if (signal?.aborted) {
    return signal.reason?.name === 'TimeoutError'
      ? new SourceError(`${what}: it took too long.`, 'timeout')
      : new SourceError('Stopped (the platform is shutting down).', 'stopped');
  }
  return new SourceError(`${what} (${err.cause?.code || err.code || err.message}).`, code);
}

async function readLimited(res, max) {
  const chunks = [];
  let size = 0;
  for await (const chunk of Readable.fromWeb(res.body)) {
    size += chunk.length;
    if (size > max) throw new SourceError('The answer is larger than expected.', 'bad-response');
    chunks.push(chunk);
  }
  return Buffer.concat(chunks).toString('utf8');
}

const GITHUB_JSON = Object.freeze({ accept: 'application/vnd.github+json', 'x-github-api-version': '2022-11-28' });
// A source with a tag prefix reads the repository's releases, newest first, a page at a time (the
// most GitHub gives in one), until one is its own: in a repository with several templates, the one
// released most often can push the others' newest release past the first page. At most
// RELEASE_PAGES pages are read (1000 releases).
export const RELEASES_PER_PAGE = 100;
export const RELEASE_PAGES = 10;
// A page of releases is bigger than one release (each carries its notes): 4 times a release's
// limit for 30 of them, as much per release for a page of 100.
const LIST_BYTES = (max) => Math.ceil((max.apiBytes * 4 * RELEASES_PER_PAGE) / 30);
// Whether GitHub says there is a page after this one (its Link header); without the header, a full
// page may have one.
const hasNext = (res, count) => {
  const link = res.headers.get('link');
  return link ? /<[^>]*>\s*;\s*rel="?next"?/i.test(link) : count >= RELEASES_PER_PAGE;
};

// A failed answer from GitHub's API, in words that say what to do. A 404 (or a 403 that isn't
// the rate limit) on a release is either a release that isn't there or a repository this token
// (or no token) can't see: GitHub answers the same for a private repository as for none. whatRelease:
// the release asked for ('release "v1.0.0"'); then the repository itself is asked for, and if it
// can be read, the release is what's missing.
async function githubProblem(fetchFn, res, { repo, auth, whatRelease, signal, max, net }) {
  await res.body?.cancel().catch(() => {});
  if ((res.status === 403 || res.status === 429) && res.headers.get('x-ratelimit-remaining') === '0') {
    const reset = Number(res.headers.get('x-ratelimit-reset'));
    const until = reset ? ` until ${new Date(reset * 1000).toISOString()}` : ' for now';
    return auth.token
      ? new SourceError(`GitHub's limit on requests from this address is used up${until}. Try again then.`, 'rate-limited')
      : new SourceError(`GitHub's limit on requests from this address is used up${until}. Connecting GitHub (${CONNECT_GITHUB}) raises it.`, 'rate-limited', 'connect-github');
  }
  if (res.status === 401) {
    return new SourceError(auth.from === 'saved'
      ? `GitHub refused the token saved for @${auth.login || 'your account'}: it expired or was revoked. Connect GitHub again (${CONNECT_GITHUB}).`
      : `GitHub refused the token in the server's environment (SKP_GITHUB_TOKEN): it expired or was revoked. Connect GitHub (${CONNECT_GITHUB}) to use another one.`, 'unauthorized', 'connect-github');
  }
  if (res.status === 404 || res.status === 403) {
    if (whatRelease && await readable(fetchFn, repo, { auth, signal, max, net })) return new SourceError(`${repo} has no ${whatRelease}.`, 'no-release');
    return noAccess(repo, auth);
  }
  return new SourceError(`GitHub answered ${res.status}.`, 'bad-response');
}

// "This repository is private or the GitHub token can't read it", and why, for whoever asks as auth.
export function noAccess(repo, auth) {
  const why = auth.from === 'saved'
    ? `The token for @${auth.login || 'your account'} can't read ${repo}: give it access to this repository (or check the name).`
    : auth.from === 'env'
      ? `The token in the server's environment (SKP_GITHUB_TOKEN) can't read ${repo}: give it access to this repository, or connect GitHub (${CONNECT_GITHUB}) with a token that can.`
      : `Without a token only public repositories can be read, and ${repo} isn't one (or doesn't exist). Connect GitHub (${CONNECT_GITHUB}) with a token that can read it.`;
  return new SourceError(`This repository is private or the GitHub token can't read it. ${why}`, 'no-access', 'connect-github');
}

async function readable(fetchFn, repo, { auth, signal, max, net }) {
  try {
    const res = await request(fetchFn, `${API}/repos/${repo}`, { headers: GITHUB_JSON, token: auth.token, signal: anySignal(signal, max.apiMs), max, net });
    await res.body?.cancel().catch(() => {});
    return res.ok;
  } catch {
    return false;
  }
}

// The release a GitHub source points at: its tag; else, with a tag prefix or other sources of
// the same repository (others: their prefixes), the newest published release whose tag is this
// source's (ownsTag), read page by page (listedRelease); else the latest published one.
// { unchanged } when the ETag says nothing changed, else { tag, etag, download: { name, url,
// size, accept } }. The file: the one source.asset names, else one named like `pattern`
// (assetPattern of what was installed before), else the .skp, else a .zip, else the source zip.
async function githubRelease(fetchFn, source, { auth = { from: 'none' }, etag, pattern, tagPrefix, others = [], signal, max = SOURCE_LIMITS, net }) {
  const token = auth.token;
  const listed = source.tag === undefined && Boolean(tagPrefix || others.length);
  let body;
  let found;
  if (listed) {
    found = await listedRelease(fetchFn, source, { auth, etag, tagPrefix, others, signal, max, net });
    if (found.unchanged) return found;
    body = found.release;
  } else {
    const deadline = anySignal(signal, max.apiMs);
    const url = source.tag !== undefined
      ? `${API}/repos/${source.repo}/releases/tags/${encodeURIComponent(source.tag)}`
      : `${API}/repos/${source.repo}/releases/latest`;
    const headers = { ...GITHUB_JSON };
    if (typeof etag === 'string') headers['if-none-match'] = etag;
    const res = await request(fetchFn, url, { headers, token, signal: deadline, max, net });
    if (res.status === 304) {
      await res.body?.cancel().catch(() => {});
      return { unchanged: true, etag };
    }
    const whatRelease = source.tag !== undefined ? `release "${source.tag}"` : 'published release';
    if (!res.ok) throw await githubProblem(fetchFn, res, { repo: source.repo, auth, whatRelease, signal, max, net });
    body = await readJson(res, deadline, max);
    found = { etag: res.headers.get('etag') || undefined };
  }
  if (!body || typeof body !== 'object' || typeof body.tag_name !== 'string') throw new SourceError('GitHub\'s answer has no release in it.', 'bad-response');
  const assets = (Array.isArray(body.assets) ? body.assets : []).filter((a) => a && typeof a.name === 'string');
  const packages = assets.filter((a) => /\.(skp|zip)$/i.test(a.name)).sort((a, b) => (a.name < b.name ? -1 : 1));
  const ending = (ext) => packages.find((a) => a.name.toLowerCase().endsWith(ext));
  let asset;
  if (source.asset !== undefined) {
    asset = assets.find((a) => a.name === source.asset);
    if (!asset) throw new SourceError(`Release "${body.tag_name}" of ${source.repo} has no file named "${source.asset}".`, 'no-release');
  } else {
    asset = (pattern && packages.find((a) => assetPattern(a.name) === pattern)) || ending('.skp') || ending('.zip');
  }
  let download;
  if (asset) {
    // With a token, the asset's API URL (which works for private repositories too, and redirects
    // to a signed link the token never goes to); without one, its public download link.
    const assetUrl = token ? asset.url : asset.browser_download_url;
    if (typeof assetUrl !== 'string') throw new SourceError('GitHub\'s answer has no link for the release\'s package.', 'bad-response');
    download = { name: asset.name, url: assetUrl, size: Number(asset.size) || undefined, accept: token ? 'application/octet-stream' : undefined };
  } else {
    if (typeof body.zipball_url !== 'string') throw new SourceError('The release has no .skp or .zip attached and no source zip.', 'bad-response');
    download = { name: 'source zip', url: body.zipball_url };
  }
  return { tag: body.tag_name, etag: found.etag, download, notes: trimNotes(typeof body.body === 'string' ? body.body : '') };
}

// One ETag per page read: a string for one page, a list for more, none if a page had none.
const etagOf = (etags) => (!etags.every(Boolean) ? undefined : etags.length === 1 ? etags[0] : etags);

// The newest published release whose tag is this source's, from the repository's releases a page
// at a time, newest first: it stops at the first page that has one, at the last page, or after
// RELEASE_PAGES. Its ETag is one per page read up to the one that had it (a string for the first
// page alone, as before; a list for more). Checked again, each of those pages is asked for with its
// ETag: all of them unchanged (304s, which GitHub doesn't count against its rate limit) is
// { unchanged }. A page that changed is read, and the search goes on from it: the pages before it
// are as they were, so the release isn't on them. Each page has the time limit one request has.
async function listedRelease(fetchFn, source, { auth, etag, tagPrefix, others, signal, max, net }) {
  const known = Array.isArray(etag) ? etag.filter((e) => typeof e === 'string') : typeof etag === 'string' ? [etag] : [];
  const etags = [];
  for (let page = 1; page <= RELEASE_PAGES; page += 1) {
    const headers = { ...GITHUB_JSON };
    const ask = page <= known.length ? known[page - 1] : undefined;
    if (ask) headers['if-none-match'] = ask;
    const url = `${API}/repos/${source.repo}/releases?per_page=${RELEASES_PER_PAGE}${page > 1 ? `&page=${page}` : ''}`;
    const deadline = anySignal(signal, max.apiMs);
    const res = await request(fetchFn, url, { headers, token: auth.token, signal: deadline, max, net });
    if (res.status === 304 && ask) {
      await res.body?.cancel().catch(() => {});
      etags.push(ask);
      // The page the release was found on is unchanged (and no page before it has a release of
      // this source's, changed or not): nothing to do but keep the pages' ETags as they are now.
      if (page === known.length) return { unchanged: true, etag: etagOf(etags) };
      continue;
    }
    if (!res.ok) throw await githubProblem(fetchFn, res, { repo: source.repo, auth, whatRelease: 'published release', signal, max, net });
    const list = await readJson(res, deadline, max, LIST_BYTES(max));
    if (!Array.isArray(list)) throw new SourceError('GitHub\'s answer has no releases in it.', 'bad-response');
    etags.push(res.headers.get('etag') || '');
    const release = list.find((r) => r && !r.draft && !r.prerelease && typeof r.tag_name === 'string' && ownsTag(tagPrefix, r.tag_name, others));
    if (release) return { release, etag: etagOf(etags) };
    if (!list.length || !hasNext(res, list.length)) break;
  }
  const theirs = others.filter((q) => q !== tagPrefix && q.length > (tagPrefix || '').length && q.startsWith(tagPrefix || ''));
  const besides = theirs.length ? ` but those of ${theirs.map((q) => `"${q}"`).join(', ')}, which other sources follow` : '';
  throw new SourceError(tagPrefix
    ? `${source.repo} has no published release whose tag starts with "${tagPrefix}"${besides}${etags.length >= RELEASE_PAGES ? ` in its newest ${RELEASE_PAGES * RELEASES_PER_PAGE}` : ''}.`
    : `${source.repo} has no published release but those of the other sources that follow it (tags starting with ${others.map((q) => `"${q}"`).join(', ')}).`, 'no-release');
}

// A repository's releases, newest first, for choosing one to install (and a check that the token
// can read it): { repo, private, releases: [{ tag, name, publishedAt, prerelease, draft,
// assets: [{ name, size }] }] } (the first `limit`; assets: the .skp and .zip files). Throws the
// clear "private, or the token can't read it" for a repository it can't see.
export async function githubReleases(input, { auth = { from: 'none' }, fetch, lookup: lookupFn = defaultLookup, allowPrivate = false, signal, limits, limit = 30 } = {}) {
  const fetchFn = fetch || pinnedFetch({ lookup: lookupFn, allowPrivate });
  const max = { ...SOURCE_LIMITS, ...limits };
  const net = { lookup: lookupFn, allowPrivate };
  const source = typeof input === 'string' ? parseSource(input) : input;
  if (source.kind !== 'github') throw new SourceError('That is a link, not a GitHub repository (owner/name).', 'bad-source');
  const deadline = anySignal(signal, max.apiMs);
  const info = await request(fetchFn, `${API}/repos/${source.repo}`, { headers: GITHUB_JSON, token: auth.token, signal: deadline, max, net });
  if (!info.ok) throw await githubProblem(fetchFn, info, { repo: source.repo, auth, signal, max, net });
  const meta = await readJson(info, deadline, max);
  const res = await request(fetchFn, `${API}/repos/${source.repo}/releases?per_page=${limit}`, { headers: GITHUB_JSON, token: auth.token, signal: deadline, max, net });
  if (!res.ok) throw await githubProblem(fetchFn, res, { repo: source.repo, auth, signal, max, net });
  const list = await readJson(res, deadline, max, LIST_BYTES(max));
  if (!Array.isArray(list)) throw new SourceError('GitHub\'s answer has no releases in it.', 'bad-response');
  const text = (v) => (typeof v === 'string' ? v : undefined);
  const releases = list.filter((r) => r && typeof r.tag_name === 'string').map((r) => ({
    tag: r.tag_name,
    name: text(r.name) || r.tag_name,
    publishedAt: text(r.published_at) || text(r.created_at) || null,
    prerelease: Boolean(r.prerelease),
    draft: Boolean(r.draft),
    assets: (Array.isArray(r.assets) ? r.assets : []).filter((a) => a && typeof a.name === 'string' && /\.(skp|zip)$/i.test(a.name))
      .map((a) => ({ name: a.name, size: Number(a.size) || 0 })),
  }));
  // Newest first: a draft (not published yet) on top, as GitHub lists it.
  const when = (r) => (r.draft ? Number.MAX_SAFE_INTEGER : Date.parse(r.publishedAt) || 0);
  releases.sort((a, b) => when(b) - when(a));
  return { repo: typeof meta?.full_name === 'string' ? meta.full_name : source.repo, private: Boolean(meta?.private), releases };
}

// Downloads to a file in dir, refusing more than the limit: { file, size, etag, lastModified },
// or { unchanged } when a conditional request says the file is the one already seen.
async function download(fetchFn, url, dir, { token, accept, etag, lastModified, signal, max = SOURCE_LIMITS, net }) {
  const headers = {};
  if (accept) headers.accept = accept;
  if (etag) headers['if-none-match'] = etag;
  else if (lastModified) headers['if-modified-since'] = lastModified;
  const file = path.join(dir, `.download-${randomBytes(6).toString('hex')}`);
  const deadline = anySignal(signal, max.downloadMs);
  try {
    const res = await request(fetchFn, url, { headers, token, signal: deadline, max, net });
    if (res.status === 304 && (etag || lastModified)) {
      await res.body?.cancel().catch(() => {});
      return { unchanged: true };
    }
    if (!res.ok || !res.body) {
      await res.body?.cancel().catch(() => {});
      throw new SourceError(`The download answered ${res.status}.`, 'download-failed');
    }
    const declared = Number(res.headers.get('content-length'));
    if (declared > max.bytes) {
      await res.body.cancel().catch(() => {});
      throw new SourceError(`The package is larger than ${mib(max.bytes)}.`, 'too-large');
    }
    let size = 0;
    const cap = new Transform({
      transform(chunk, _enc, done) {
        size += chunk.length;
        if (size > max.bytes) done(new SourceError(`The package is larger than ${mib(max.bytes)}.`, 'too-large'));
        else done(null, chunk);
      },
    });
    await pipeline(Readable.fromWeb(res.body), cap, createWriteStream(file, { flags: 'wx', mode: 0o644 }));
    if (!size) throw new SourceError('The download was empty.', 'download-failed');
    return { file, size, etag: res.headers.get('etag') || undefined, lastModified: res.headers.get('last-modified') || undefined };
  } catch (err) {
    rmSync(file, { force: true });
    throw failure(err, deadline, 'The download failed', 'download-failed');
  }
}

// A signal that aborts with `signal` or after ms.
export function anySignal(signal, ms) {
  const timeout = AbortSignal.timeout(ms);
  return signal ? AbortSignal.any([signal, timeout]) : timeout;
}

const mib = (bytes) => (bytes >= 1024 * 1024 ? `${Math.round(bytes / 1024 / 1024)} MiB` : `${bytes} bytes`);

function tooLarge(rel, max) {
  if (rel.download.size > max.bytes) throw new SourceError(`The release's package is larger than ${mib(max.bytes)}.`, 'too-large');
}

// Fetches one package from a source, once, for `skp template install <source>`: { file, origin,
// label } (the caller installs it, then removes the file). github / token: who GitHub is asked as
// (authOf). allowPrivate: the owner's SKP_ALLOW_PRIVATE_DOWNLOADS. lookup and limits: test hooks.
export async function fetchPackage(input, { dir, github, token, fetch, signal, limits, lookup: lookupFn = defaultLookup, allowPrivate = false } = {}) {
  // The default connects only to the address it checked (net.js pinnedFetch).
  const fetchFn = fetch || pinnedFetch({ lookup: lookupFn, allowPrivate });
  const max = { ...SOURCE_LIMITS, ...limits };
  const net = { lookup: lookupFn, allowPrivate };
  const source = typeof input === 'string' ? parseSource(input) : input;
  if (source.kind === 'github') {
    const auth = authOf({ github, token });
    const rel = await githubRelease(fetchFn, source, { auth, signal, max, net });
    tooLarge(rel, max);
    const got = await download(fetchFn, rel.download.url, dir, { token: auth.token, accept: rel.download.accept, signal, max, net });
    return { file: got.file, origin: { kind: 'github', repo: source.repo, tag: rel.tag, asset: rel.download.name }, label: `${source.repo}@${rel.tag}`, tag: rel.tag, etag: rel.etag };
  }
  const got = await download(fetchFn, source.url, dir, { signal, max, net });
  return { file: got.file, origin: { kind: 'url', url: source.url }, label: source.url, etag: got.etag, lastModified: got.lastModified };
}

// Errors a release won't grow out of by itself: until the source publishes something else, it
// isn't downloaded again (an unchanged release costs one small request, 04 §4.13).
const LASTING = new Set(['invalid', 'wrong-template', 'id-taken', 'reserved-id', 'version-exists', 'too-large']);

// The sources the platform follows. record(action, details) writes the audit log. onAir(overlayId):
// whether the overlay's show is live (an upgrade reloads its pages, so it waits). github / token:
// who GitHub is asked as, read at every check (authOf: a token saved meanwhile is used at the
// next one). allowPrivate: the owner's SKP_ALLOW_PRIVATE_DOWNLOADS. limits and lookup: test hooks.
export function createTemplateSources({ store, templates, overlays, log, github, token, fetch, record = () => {}, limits, onAir = () => false, lookup: lookupFn = defaultLookup, allowPrivate = false }) {
  const fetchFn = fetch || pinnedFetch({ lookup: lookupFn, allowPrivate });
  const max = { minuteMs: 60000, ...SOURCE_LIMITS, ...limits };
  const net = { lookup: lookupFn, allowPrivate };
  let chain = Promise.resolve();
  let timer = null;
  let stopped = false;
  const stopping = new AbortController();

  function* all() {
    for (let after = ''; ;) {
      const page = store.list(COLLECTION, { after, limit: 1000 });
      yield* page;
      if (page.length < 1000) break;
      after = page[page.length - 1].id;
    }
  }

  // A repository's name, as GitHub matches it (any case).
  const sameRepo = (a, b) => String(a).toLowerCase() === String(b).toLowerCase();
  // Where a source reads from, without its tag prefix: the same repository and pinned tag (or
  // none), or the same URL.
  const sameWhere = (a, b) => a.kind === b.kind && (a.kind === 'github' ? sameRepo(a.repo, b.repo) && a.tag === b.tag : a.url === b.url);
  // The other sources that follow new releases of the repository `d` follows (none for a pinned
  // tag or a URL), and their tag prefixes: the releases `d` leaves to them.
  const siblings = (d, id) => (d.kind === 'github' && d.tag === undefined
    ? [...all()].filter((o) => o.id !== id && o.data.kind === 'github' && o.data.tag === undefined && sameRepo(o.data.repo, d.repo))
    : []);
  const prefixesBeside = (d, id) => siblings(d, id).map((o) => o.data.tagPrefix).filter(Boolean);
  // How to name a source on the command line or in a request: owner/name#prefix ("#" alone: the
  // one with none) for a repository followed more than once.
  const refOf = (d) => (d.kind === 'github' && d.tag === undefined ? `${d.repo}#${d.tagPrefix || ''}` : describeSource(d));

  // By id, or by what was followed (owner/repo, github:owner/repo, the URL), with "#prefix" for
  // one of the sources of a repository followed once per tag prefix. owner/repo alone names the
  // source of it while there is one; with several it is ambiguous, and says how to name each.
  function find(ref) {
    const byId = typeof ref === 'string' && ref.startsWith('src_') ? store.get(COLLECTION, ref) : undefined;
    if (byId) return byId;
    let named;
    try { named = parseSourceRef(ref); } catch { return undefined; }
    const { source, tagPrefix } = named;
    const found = [...all()].filter((o) => sameWhere(o.data, source)
      && (tagPrefix === undefined || source.kind !== 'github' || source.tag !== undefined || (o.data.tagPrefix || '') === tagPrefix));
    if (found.length > 1) {
      throw new SourceError(`${String(ref).trim()} is followed ${found.length} times, once per tag prefix: name one, as ${found.map((o) => refOf(o.data)).join(' or ')} (or by its id).`, 'ambiguous');
    }
    return found[0];
  }

  // A warning to show on a source, or undefined: one with no tag prefix, of a repository other
  // sources follow with two or more prefixes, takes only the releases none of them take. That
  // is rarely what was meant; it is said, and nothing is refused for it.
  function warningOf(doc) {
    const d = doc.data;
    if (d.kind !== 'github' || d.tag !== undefined || d.tagPrefix) return undefined;
    const others = prefixesBeside(d, doc.id);
    if (others.length < 2) return undefined;
    return {
      code: 'no-tag-prefix',
      message: `${d.repo} is followed once per template, with the tag prefixes ${others.map((q) => `"${q}"`).join(', ')}; this source has none, so it installs only releases whose tags start with none of them. To have it follow one template, stop following it and follow ${d.repo} again with that template's tag prefix.`,
    };
  }

  // A source as clients see it: its record, its tag prefix (null for none) and any warning.
  function view(doc) {
    const warning = warningOf(doc);
    return { id: doc.id, ...doc.data, tagPrefix: doc.data.tagPrefix ?? null, ...(warning ? { warning } : {}) };
  }

  // claim: a template id this source may take over although it is installed from elsewhere (the
  // operator's own choice: `follow … --template <id>`). tagPrefix: follow only releases whose tag
  // starts with it ("overlay-v"; also owner/name#overlay-v); left out, it comes from the newest
  // version already installed from this repository (installed from overlay-v1.0.0: "overlay-v")
  // that isn't another source's (claim: of that template), else from the first release this
  // source installs. Its file's name, without the version, is remembered the same way, for
  // picking the file of later releases. A repository is followed once per tag prefix: following
  // it again with the same prefix (or none again) is "exists".
  function add(input, { autoUpgrade = 'safe', actor = 'cli', claim, tagPrefix } = {}) {
    if (!AUTO_UPGRADE.includes(autoUpgrade)) throw new SourceError(`autoUpgrade must be one of ${AUTO_UPGRADE.join(', ')}.`, 'bad-option');
    if (claim !== undefined && (typeof claim !== 'string' || !/^[a-z0-9]+(\.[a-z0-9-]+){2,}$/.test(claim))) throw new SourceError(`"${claim}" is not a template id.`, 'bad-option');
    if (tagPrefix === '' || tagPrefix === null) tagPrefix = undefined;
    if (tagPrefix !== undefined && (typeof tagPrefix !== 'string' || !TAG.test(tagPrefix))) throw new SourceError('tagPrefix is the start of a release tag, like "overlay-v".', 'bad-option');
    const { source, tagPrefix: named } = parseSourceRef(input);
    if (named && tagPrefix !== undefined && named !== tagPrefix) throw new SourceError(`Two tag prefixes were given ("${named}" and "${tagPrefix}"); give one.`, 'bad-option');
    const given = tagPrefix ?? (named || undefined);
    if (given !== undefined && (source.kind !== 'github' || source.tag !== undefined)) {
      throw new SourceError('A tag prefix picks among a GitHub repository\'s new releases; a link or a source pinned to one tag has none.', 'bad-option');
    }
    const { asset, ...where } = source;
    const known = {};
    if (source.kind === 'github') {
      if (asset !== undefined) known.assetPattern = assetPattern(asset);
      // What is installed from this repository, newest first: with a prefix, what it releases;
      // without, what no other source of it follows; with a claim, that template only.
      const others = source.tag === undefined ? siblings(source) : [];
      const theirs = new Set(others.map((o) => o.data.templateId).filter(Boolean));
      const prefixes = others.map((o) => o.data.tagPrefix).filter(Boolean);
      const before = templates.list().filter((t) => {
        const from = t.receipt?.source;
        if (from?.kind !== 'github' || !sameRepo(from.repo, source.repo)) return false;
        if (claim !== undefined) return t.id === claim && (given === undefined || ownsTag(given, from.tag, prefixes));
        if (source.tag !== undefined) return true;
        return !theirs.has(t.id) && ownsTag(given, from.tag, prefixes);
      }).sort((a, b) => compareVersions(b.version, a.version))[0]?.receipt.source;
      if (source.tag === undefined) {
        const prefix = given || tagPrefixOf(before?.tag);
        if (prefix) known.tagPrefix = prefix;
      }
      if (!known.assetPattern && before?.asset && before.asset !== 'source zip') known.assetPattern = assetPattern(before.asset);
    }
    const record = { ...where, ...known };
    const label = describeSource(record);
    const taken = [...all()].find((o) => sameWhere(o.data, record) && (record.kind !== 'github' || record.tag !== undefined || (o.data.tagPrefix || '') === (record.tagPrefix || '')));
    if (taken) {
      const again = record.kind === 'github' && record.tag === undefined
        ? ` To follow another template released from ${record.repo}, give its release tag prefix (like "takeover-v" for takeover-v1.3.0).`
        : '';
      throw new SourceError(`${taken.data.label} is already followed.${again}`, 'exists');
    }
    return store.put(COLLECTION, newId('src'), { label, ...where, ...(asset !== undefined ? { asset } : {}), ...known, autoUpgrade, ...(claim ? { claim } : {}), addedAt: new Date().toISOString(), actor });
  }

  function remove(ref) {
    const doc = find(ref);
    if (!doc) throw new SourceError(`${ref} is not followed.`, 'not-found');
    store.delete(COLLECTION, doc.id);
    return doc;
  }

  function update(doc, changes) {
    const current = store.get(COLLECTION, doc.id);
    if (!current) return doc; // removed meanwhile
    const data = { ...current.data, ...changes };
    for (const k of Object.keys(data)) if (data[k] === undefined) delete data[k];
    return store.put(COLLECTION, doc.id, data);
  }

  // Where an installed version came from, and whether that is this source (the same repository
  // or URL, whatever tag it pins).
  const sameOrigin = (from, d) => !!from && ((from.kind === 'github' && d.kind === 'github' && sameRepo(from.repo, d.repo)) || (from.kind === 'url' && d.kind === 'url' && from.url === d.url));
  // Two sources that may both install one template: the same URL, or the same repository where
  // one of them is pinned to a tag (owner/name@v1.2.0 followed, then owner/name for what comes
  // after). Two that follow new releases of one repository do so with their own tag prefixes,
  // for their own templates.
  const shareTemplate = (a, b) => (a.kind === 'github' && b.kind === 'github' && sameRepo(a.repo, b.repo) && (a.tag !== undefined || b.tag !== undefined))
    || (a.kind === 'url' && b.kind === 'url' && a.url === b.url);
  const originOf = (t) => {
    const s = t.receipt?.source;
    if (!s || templates.fromPlatform(t)) return 'the platform';
    if (s.kind === 'github') return `github:${s.repo}`;
    if (s.kind === 'url') return s.url;
    return `a package (${s.name || 'a file'})`;
  };

  // Whether this source may install template `id` (its first release decides what it installs):
  // never one that ships with the platform, never one another source installs, and not one
  // installed from elsewhere unless the operator said so (04 §4.13: a repository can't take over
  // another template's overlays).
  function claimProblem(doc, id) {
    const d = doc.data;
    const versions = templates.versions(id);
    if (versions.some((t) => templates.fromPlatform(t))) return `${id} ships with the platform; a source can't publish versions of it.`;
    const other = [...all()].find((o) => o.id !== doc.id && o.data.templateId === id && !shareTemplate(o.data, d));
    if (other) return `${id} already comes from ${other.data.label}; one template has one source.`;
    if (d.claim === id) return undefined;
    const foreign = versions.find((t) => !sameOrigin(t.receipt?.source, d));
    if (foreign) return `${id} is already installed from ${originOf(foreign)}. To have this source update it, follow it with --template ${id}.`;
    // From this repository, but from a release that isn't this source's (another tag prefix's,
    // a longer sibling prefix's, or, for one with no prefix, a sibling's): another template's.
    if (d.kind === 'github' && d.tag === undefined) {
      const others = prefixesBeside(d, doc.id);
      const elsewhere = versions.find((t) => typeof t.receipt?.source?.tag === 'string' && !ownsTag(d.tagPrefix, t.receipt.source.tag, others));
      if (elsewhere) {
        const whose = d.tagPrefix ? `which isn't one of this source's ("${d.tagPrefix}…")` : 'which another source of it follows';
        return `${id} is installed from ${d.repo}'s release ${elsewhere.receipt.source.tag}, ${whose}. To have this source update it, follow it with --template ${id}.`;
      }
    }
    return undefined;
  }

  // Checks one source (ref) or all of them, one at a time. Resolves with one result per source:
  // { source, id, tag?, unchanged?, installed?: { id, version, build, noop, warnings },
  //   upgraded: [], waiting: [], error?: { code, message } }. Never rejects for a source's own
  // failure; with nothing followed, resolves with [].
  function check(ref, { force = false } = {}) {
    const run = chain.then(async () => {
      if (stopped) throw new SourceError('The platform is shutting down.', 'stopped');
      const docs = ref === undefined ? [...all()] : [find(ref)];
      if (ref !== undefined && docs[0] === undefined) throw new SourceError(`${ref} is not followed.`, 'not-found');
      const results = [];
      for (const doc of docs) {
        if (stopped) break;
        results.push(await checkOne(doc, force));
      }
      return results;
    });
    chain = run.catch(() => {});
    return run;
  }

  async function checkOne(doc, force) {
    const d = doc.data;
    const result = { source: d.label, id: doc.id, upgraded: [], waiting: [] };
    const checkedAt = new Date().toISOString();
    // A release that failed for good (it isn't a template, it claims another one, …) is what the
    // conditional request compares against, so it isn't fetched again until something changes.
    // The other sources of this repository's tag prefixes: their releases aren't this one's.
    const others = prefixesBeside(d, doc.id);
    // A release that failed for good but is another source's now (followed since, with its own
    // prefix) is no reason to skip what this one has.
    const stale = d.failed?.release !== undefined && d.kind === 'github' && d.tag === undefined && !ownsTag(d.tagPrefix, d.failed.release, others);
    const known = force ? {} : stale ? { release: d.release } : d.failed || { etag: d.etag, lastModified: d.lastModified, release: d.release };
    let seen = {};
    let file;
    const unchanged = async () => {
      update(doc, { checkedAt, ...(d.failed && !stale ? {} : { error: undefined, failed: undefined }) });
      if (d.failed && !stale) return { ...result, tag: d.failed.release, unchanged: true, error: d.error };
      return { ...result, tag: d.release, unchanged: true, ...(await upgradeOverlays(doc, { pendingOnly: true })) };
    };
    try {
      const dir = templates.downloadDir;
      if (!dir) throw new SourceError('Templates can\'t be installed here: another process holds the data directory.', 'read-only');
      let origin;
      let label;
      if (d.kind === 'github') {
        const auth = authOf({ github, token });
        const rel = await githubRelease(fetchFn, d, { auth, etag: known.etag, pattern: d.assetPattern, tagPrefix: d.tagPrefix, others, signal: stopping.signal, max, net });
        if (rel.unchanged || (!force && rel.tag === known.release && (d.version || (d.failed && !stale)))) {
          // The same release, its notes edited since (a new ETag): keep the new notes.
          if (rel.etag && (!d.failed || stale)) update(doc, { etag: rel.etag, ...(rel.notes?.length && rel.tag === d.release ? { notes: rel.notes } : {}) });
          return await unchanged();
        }
        // `tag` is the one a source may pin; the tag prefix and the file's name, learnt from the
        // first release, pick the releases and files after it.
        // notes: the release's, trimmed (notes.js), for the OBS plugin's CTD Overlays dock.
        seen = { release: rel.tag, etag: rel.etag, notes: rel.notes.length ? rel.notes : undefined };
        if (d.tag === undefined && !d.tagPrefix && tagPrefixOf(rel.tag)) {
          // Learnt: it is part of the source's name from now on (github:owner/name#overlay-v).
          seen.tagPrefix = tagPrefixOf(rel.tag);
          seen.label = describeSource({ ...d, tagPrefix: seen.tagPrefix });
        }
        if (!d.assetPattern && rel.download.name !== 'source zip') seen.assetPattern = assetPattern(rel.download.name);
        result.tag = rel.tag;
        tooLarge(rel, max);
        ({ file } = await download(fetchFn, rel.download.url, dir, { token: auth.token, accept: rel.download.accept, signal: stopping.signal, max, net }));
        origin = { kind: 'github', repo: d.repo, tag: rel.tag, asset: rel.download.name };
        label = `${d.repo}@${rel.tag}`;
      } else {
        const got = await download(fetchFn, d.url, dir, { etag: known.etag, lastModified: known.lastModified, signal: stopping.signal, max, net });
        if (got.unchanged) return await unchanged();
        file = got.file;
        seen = { etag: got.etag, lastModified: got.lastModified };
        origin = { kind: 'url', url: d.url };
        label = d.url;
      }
      let checked;
      try {
        checked = validateTemplate(file);
      } catch (err) {
        if (!(err instanceof ZipError)) throw err;
        throw new SourceError(`The release's file isn't a template package: ${err.message}`, 'invalid');
      }
      if (checked.errors.length) {
        throw new SourceError(`The package has ${checked.errors.length} problem${checked.errors.length === 1 ? '' : 's'}: ${checked.errors.slice(0, 3).map((e) => e.message).join(' ')}`, 'invalid');
      }
      const { id, version } = checked.manifest;
      if (d.templateId && id !== d.templateId) {
        throw new SourceError(`This source installs ${d.templateId}, but this release is ${id}; a source can't switch templates (follow the new one on its own).`, 'wrong-template');
      }
      if (!d.templateId) {
        const problem = claimProblem(doc, id);
        if (problem) throw new SourceError(problem, 'id-taken');
      }
      const { template, noop, warnings } = templates.install(file, { actor: 'updater', name: label, origin });
      result.installed = { id, version, build: template.build, noop, warnings };
      if (!noop) {
        log.info('template installed from its source', { source: d.label, template: `${id}@${version}`, build: template.build });
        record('template.update', { source: d.label, release: seen.release, template: `${id}@${version}`, build: template.build });
      }
      // What 04 §4.11 has to show: the warnings, for releases nobody watched install.
      for (const w of warnings) log.warn('a template release has a warning', { source: d.label, template: `${id}@${version}`, code: w.code, path: w.path, message: w.message });
      // Only a version that is new to this source moves overlays; the same one again (a URL with
      // no validators, a new tag on the same package) never undoes an operator's revert.
      const fresh = version !== d.version;
      const saved = update(doc, { templateId: id, version, checkedAt, error: undefined, failed: undefined, ...seen, ...(seen.release ? { notesVersion: version } : {}) });
      Object.assign(result, await upgradeOverlays(saved, { pendingOnly: !fresh, announce: fresh }));
    } catch (err) {
      if (!(err instanceof SourceError || err instanceof TemplateError)) log.error('checking a template source failed', { source: d.label, err });
      const error = { code: err.code || 'failed', message: err.message, ...(err.fix ? { fix: err.fix } : {}) };
      result.error = error;
      if (error.code !== 'stopped') {
        log.warn('a template source could not be checked', { source: d.label, code: error.code, err: error.message });
        const failed = LASTING.has(error.code) && (seen.etag || seen.lastModified || seen.release) ? { release: seen.release, etag: seen.etag, lastModified: seen.lastModified } : undefined;
        update(doc, { checkedAt, error: { ...error, at: checkedAt }, ...(failed ? { failed } : {}) });
      }
    } finally {
      if (file) rmSync(file, { force: true });
    }
    return result;
  }

  // Moves this source's overlays to the version it last installed, when that is the newest
  // installed version (a release older than what is installed never moves an overlay back), the
  // version they are on came from this source (or the operator let it claim the template), and
  // the upgrade needs no confirmation and runs no migrate.js (04 §4.10). An overlay whose show is
  // live waits, and is kept as pending: it moves at the first check after. pendingOnly: only those
  // (nothing new arrived: anything else stays where the operator left it, a revert included).
  // announce: log why the others wait (once, when the version arrives).
  async function upgradeOverlays(doc, { pendingOnly = false, announce = false } = {}) {
    const d = doc.data;
    const upgraded = [];
    const waiting = [];
    const pending = [];
    const id = d.templateId;
    const version = d.version;
    const newest = id && templates.versions(id)[0];
    if (d.autoUpgrade === 'off' || !newest || newest.version !== version) return { upgraded, waiting };
    const was = new Set(d.pending || []);
    for (const o of overlays.list()) {
      const pin = o.data.template;
      if (pin.id !== id || compareVersions(pin.version, version) >= 0) continue;
      if (pendingOnly && !was.has(o.id)) continue;
      const own = templates.get(pin.id, pin.version);
      if (d.claim !== id && own && !sameOrigin(own.receipt?.source, d)) continue; // installed from elsewhere since
      const slug = o.data.slug;
      const wait = (why, run, level = 'warn') => {
        waiting.push({ overlay: slug, from: pin.version, to: version, why });
        if (announce) log[level]('a template update waits', { overlay: slug, from: pin.version, to: version, why, ...(run ? { run } : {}) });
      };
      if (onAir(o.id)) {
        pending.push(o.id);
        wait('its show is live; it moves at the first check after', undefined, 'info');
        continue;
      }
      try {
        const plan = await overlays.upgrade(slug, version, { dryRun: true });
        if (plan.confirm) {
          wait(plan.major ? 'a major version' : 'it drops settings or scenes', `skp overlay upgrade ${slug} --to ${version}`);
          continue;
        }
        if (plan.migrated === 'skipped') {
          wait('it ships a migrate.js, which runs only when you allow it', `skp overlay upgrade ${slug} --to ${version} --run-migrate`);
          continue;
        }
        await overlays.upgrade(slug, version);
        upgraded.push({ overlay: slug, from: pin.version, to: version });
        log.info('overlay upgraded to its template\'s new version', { overlay: slug, from: pin.version, to: version, source: d.label });
        record('overlay.upgrade', { overlay: slug, from: pin.version, to: version, source: d.label, automatic: true });
      } catch (err) {
        wait(err.message);
      }
    }
    update(doc, { pending: pending.length ? pending : undefined });
    return { upgraded, waiting };
  }

  // Sources stored before a repository could be followed once per tag prefix are named without
  // their prefix ("github:owner/name" for one that learnt "overlay-v"); the name is rewritten once,
  // with the prefix. Nothing else about them changes. Not where the data is only looked at.
  if (templates.downloadDir) {
    for (const doc of [...all()]) {
      const label = describeSource(doc.data);
      if (doc.data.label !== label) update(doc, { label });
    }
  }

  return {
    add,
    remove,
    list: () => [...all()],
    get: find,
    view,
    check,
    // Checks every source after firstCheckMs, then every `minutes` (0: never).
    start(minutes) {
      if (!minutes || stopped) return;
      const next = (ms) => {
        timer = setTimeout(() => {
          check().catch(() => {}).finally(() => { if (!stopped) next(minutes * max.minuteMs); });
        }, ms);
        timer.unref?.();
      };
      next(max.firstCheckMs);
    },
    // Stops checking; a check in progress is abandoned (what it downloaded is removed). Resolves
    // once it has.
    stop() {
      stopped = true;
      clearTimeout(timer);
      stopping.abort();
      return chain;
    },
  };
}

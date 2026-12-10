// Behind a proxy that serves the platform under a path (SKP_BASE_PATH; Relay Pro serves it at
// /studio/ and strips the prefix before forwarding). Such a request is answered for that path only
// when all of these hold, so nobody else can move the platform's links or redirects:
// - it came from a trusted proxy (SKP_TRUST_PROXY, net.js clientOf: req.client.proxied);
// - the proxy says the prefix it stripped, in X-Forwarded-Prefix, and it is SKP_BASE_PATH exactly.
// Any other request (this port, directly) is at /, as it always was. The admin UI finds its own
// base from the address it was loaded at (ui/api.js), so it needs nothing from here.

// A forwarded host: a name or address with an optional port, as a Host header writes it.
const HOST = /^(\[[0-9a-f:.]+\]|[a-z0-9.-]+)(:\d{1,5})?$/i;

// { prefix, origin } for a request a trusted proxy forwarded from basePath, else undefined.
// prefix: basePath. origin: where the person reached the proxy (X-Forwarded-Proto and
// X-Forwarded-Host, as the proxy wrote them), or undefined when it didn't say.
export function forwardedFrom(req, basePath) {
  if (!basePath || !req.client?.proxied) return undefined;
  if (headerOf(req, 'x-forwarded-prefix') !== basePath) return undefined;
  const host = headerOf(req, 'x-forwarded-host');
  const origin = host && HOST.test(host) ? `${req.client.https ? 'https' : 'http'}://${host.toLowerCase()}` : undefined;
  return { prefix: basePath, origin };
}

// The path prefix links and redirects in an answer take: basePath, or "" (served at /).
export const prefixOf = (req, basePath) => forwardedFrom(req, basePath)?.prefix ?? '';

// A header's single value: the first of a list a proxy chain may have joined with commas.
function headerOf(req, name) {
  const v = req.headers[name];
  if (v === undefined) return undefined;
  return String(Array.isArray(v) ? v[0] : v).split(',')[0].trim();
}

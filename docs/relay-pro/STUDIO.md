# The Studio: Relay runs Overlay

In Relay Pro, CTD Overlay (the **Studio**: overlays, templates, shows, the Live console) runs as a
child process of CTD Relay, the way Relay already runs MediaMTX and FFmpeg. One container, one
address to open; Overlay's code is the same as in `overlay/`. Plan: [docs/PLAN.md](../PLAN.md)
section 1. Code: `relay/server/src/studio/`.

## How it runs

- Once Relay is listening, it starts `node <OVERLAY_DIR>/src/main.js` with its own Node.
- The Studio is **starting** until Overlay answers `GET /healthz` on its port, then **running**.
  If Overlay exits, Relay starts it again after 1 s, then 2, 4, 8, 16 and 30 s at most
  (**restarting**); a run that lasted a minute starts the count again. A configuration error
  (Overlay exits with 78) **stops** it: fix the setting and restart Relay.
- Overlay's log lines go into Relay's log, under `mod: "studio"` (with Overlay's own `component`
  and `context`).
- When Relay shuts down it sends Overlay SIGTERM, and SIGKILL after 10 s. If Relay exits without
  its shutdown (a crash), it sends SIGTERM on its way out; if Relay is killed outright, stopping
  the container ends Overlay with it (in development, a left-over Overlay keeps its port until
  it is stopped).
- **Overlay never affects streaming.** Nothing on the go-live path waits on it; its crash is a
  state on Relay's status, and Relay's `/healthz` stays `ok` (the container is never restarted
  for it).
- `STUDIO=off` turns it off: nothing is started, and `/studio/` answers 503.

State: `GET /api/system/studio` (any signed-in user) gives `{ state, pid, port, restarts,
lastExit: { code, signal, at, uptimeMs }, problem, since }`, with `state` one of `starting`,
`running`, `restarting`, `stopped`, `disabled`. `GET /healthz` adds `"studio": "<state>"`.

## Addresses

| Path on Relay's port (8443) | Goes to Overlay at |
| --- | --- |
| `/studio/…` (admin UI and its API: `/studio/api/v1/…`) | `/…`, with `X-Forwarded-Prefix: /studio` |
| `/studio` | a redirect to `/studio/` |
| `/o/…`, `/sdk/…`, `/media/…` (overlay pages, the SDK, media) | the same path |

Overlay's own port, **4848**, stays published: OBS on the LAN keeps opening overlays at
`http://<server>:4848/o/…` (overlay URLs are permanent). Overlay's admin UI also still works
there, at `/`.

What the proxy does (`studio/proxy.ts`):

- Forwards over loopback (`127.0.0.1:<OVERLAY_PORT>`) as raw HTTP: bodies stream (uploads over
  Relay's 1 MiB body limit), Server-Sent Events arrive as they are sent, and a client that goes
  away closes its upstream request. Overlay uses no WebSockets.
- Takes off: hop-by-hop headers (and those the client's `Connection` header names, but never an
  end-to-end one such as `Authorization` or `Cookie`: [SIGN-IN.md](SIGN-IN.md)), the client's `X-Forwarded-*`/`Forwarded`/`X-Real-IP`/`Via`,
  every `x-relaypro-*`, every `x-skp-*` except `x-skp-csrf` and `x-skp-filename` (Overlay's own
  client headers), and Relay's session cookie (`ctd_session`).
- Sets: `Host` to Overlay's own address; `Origin` to Overlay's own when it was Relay's own, scheme
  and host (else it is left as it was, and Overlay refuses it); `X-Forwarded-For`/`-Proto`/`-Host`
  as Relay saw the client (Relay's `TRUST_PROXY` applies; through the Cloudflare tunnel the scheme
  is `https` and the client is Cloudflare's visitor, else `192.0.2.1`: [SIGN-IN.md](SIGN-IN.md) →
  Tunnel visitors); then `studioRequestHeaders()` (`studio/identity.ts`):
  on `/studio/`, Relay's signed identity header for the signed-in person (section 2,
  [SIGN-IN.md](SIGN-IN.md)).
- Answers with Overlay's own headers (its CSP, CORS on overlay pages), not Relay's. Overlay picks its
  admin headers or an overlay page's on the path as it routes it (`/o/%2e%2e/` is the admin UI, with
  its CSP and `frame-ancestors`), on its own port and behind any proxy alike.
- Overlay down: **502** `{ "error": "…", "code": "studio_unavailable", "studio": { "state",
  "restarts" } }`. Studio off: **503** `{ "code": "studio_disabled" }`. A path that leaves its
  prefix after `..` is resolved: **404**.
- `/studio/…` needs a Relay sign-in (signed out: a page load goes to `/login?next=/studio/…`, an
  API call gets Relay's 401; Overlay's own `skp_pat_` tokens on `/studio/api/` pass through for
  Overlay to check, except to its setup, sign-in, session and account routes). `/o/`, `/sdk/` and `/media/` need none. One sign-in:
  [SIGN-IN.md](SIGN-IN.md).

Overlay behind the prefix: with `SKP_BASE_PATH=/studio`, a request its trusted proxy
(`SKP_TRUST_PROXY`) forwards with `X-Forwarded-Prefix: /studio` has its redirects under
`/studio/`, and the overlay URLs it gives are at the address the person reached Relay at
(`X-Forwarded-Host`), where Relay serves `/o/` too. The admin UI loads its files by relative
URLs and sends its API calls under its own page's path, so it works at `/` and at `/studio/`
alike. Overlay sees the real client address, so its LAN-only rules hold: with
`SKP_EXPOSURE=lan`, someone reaching Relay from the internet gets Overlay's "local network only",
except on a request Relay signed for a signed-in person (section 2: Relay has authenticated them,
through its tunnel too).

## Settings

On Relay (Relay Pro's container):

| Variable | Default | What |
| --- | --- | --- |
| `STUDIO` | on | `off` (or `false`, `0`, `no`) turns the Studio off |
| `OVERLAY_DIR` | `./overlay`, else `../overlay`, from Relay's working directory | Where Overlay is (`src/main.js` in it); `/app/overlay` in the image, the repository's `overlay/` when Relay runs from `relay/` |
| `OVERLAY_PORT` | `4848` | Overlay's own port (`SKP_PORT`) |
| `RELAY_INTERNAL_PORT` | `0` (a free port picked at each start) | The internal link's loopback-only plain-HTTP listener (`127.0.0.1`, `/api/v1` only), which the Studio's built-in CTD Relay connection uses (docs/PLAN.md §3, relay/docs/API.md §20.2). Never map or forward it |
| `SKP_*` | | Passed on to Overlay as they are (`SKP_HOSTS`, `SKP_PUBLIC_URL`, `SKP_GITHUB_TOKEN`, `SKP_LOG_LEVEL` …), except those Relay sets itself, below |

What Overlay gets (`studio/config.ts`, `studioChildEnv`):

| Variable | Value |
| --- | --- |
| `SKP_DATA_DIR` | `$DATA_DIR/overlay` (made 0700) |
| `SKP_CONFIG_DIR` | `$DATA_DIR/overlay-config` (made 0700): `config.json` and Overlay's master key |
| `SKP_PORT` | `OVERLAY_PORT` |
| `SKP_BASE_PATH` | `/studio` |
| `SKP_TRUST_PROXY` | the operator's list, plus `127.0.0.1,::1` |
| `SKP_EXPOSURE` | `lan` unless set |
| `SKP_HOST` | `0.0.0.0` unless set (the proxy connects to 127.0.0.1, so it must include loopback) |
| `SKP_FFMPEG` | Relay's `FFMPEG_BIN` unless set |
| `SKP_LOG_LEVEL` | from Relay's `LOG_LEVEL` unless set |
| `SKP_HOSTS` | unless set (in Relay's environment or `hosts` in Overlay's `config.json`), what Relay knows: the OBS ingest host setting, `LAN_HTTP_HOST`, this machine's LAN addresses (not inside a container), the public address' host; LAN ones first (`studio/hosts.ts`, read at every start). Overlay builds the overlay URLs it shares with CTD OBS for them |
| `SKP_RELAY_IDENTITY_FILE` | `$DATA_DIR/overlay-config/relay-identity.key` (0600): the identity header's secret; turns on Overlay's managed mode ([SIGN-IN.md](SIGN-IN.md)) |
| `SKP_RELAY_INTERNAL_URL` | `http://127.0.0.1:<RELAY_INTERNAL_PORT>/api/v1`: Relay's API on the internal link. With the next one, Overlay keeps the connection **CTD Relay (built in)**, following every profile, with no pairing (`overlay/src/connectors/builtin-relay.js`; a non-loopback address is a startup error) |
| `SKP_RELAY_INTERNAL_TOKEN_FILE` | `$DATA_DIR/overlay-config/relay-internal.token` (0600): the built-in token "Relay Pro Studio (built in)" Relay issues at startup. Overlay re-reads it when Relay answers 401 and every 30 s; delete it and restart Relay to rotate the token |

Nothing else of Relay's environment reaches Overlay (only `PATH`, `HOME`, `TZ`, locale and the
like): Relay's own secrets stay with Relay. More variables for Overlay are added in `main.ts`,
in `studioChildEnv` (functions read at every start).

Moving over from regular CTD Overlay: `relay-pro import` puts its `/data` in `$DATA_DIR/overlay`
and its `/config` (with its master key) in `$DATA_DIR/overlay-config`, and makes its paired CTD
Relay connection the built-in one ([MOVING-OVER.md](MOVING-OVER.md)).

## Ports

| Port | What |
| --- | --- |
| 8443 | Relay's web UI and API; the Studio under `/studio/`; `/o/`, `/sdk/`, `/media/` |
| 4848 | Overlay's own port, published for OBS on the LAN (`OVERLAY_PORT`). Never forwarded on the router |
| `RELAY_INTERNAL_PORT` | Loopback inside the container only (the internal link); never published |

## Running it

- From the repository: `cd relay && npm run dev` starts Relay, which finds `../overlay` and runs
  it. Open `http://localhost:8443/studio/` (with `TLS_MODE=off`) and sign in to Relay: the Studio
  opens as that person (Relay's setup code is the only one).
- The image: `docker build -t relay-pro .` from the repository root (the root `Dockerfile`:
  Relay's image with Overlay copied to `/app/overlay`; nothing is installed for it). Publish 4848
  besides Relay's ports: the root `docker-compose.yml` (`docker compose up -d --build`) and
  `deploy/truenas/relay-pro.yaml` do.

## Tests

- `relay/server/src/studio/*.test.ts` (Vitest): the supervisor with a stand-in child, the
  proxy, the settings.
- `relay/server/src/studio/studio.e2e.test.ts`: Relay's app with the real Overlay (a few
  seconds). `SKIP_STUDIO_E2E=1` skips it.
- `overlay/test/base-path.test.js` (`node --test`): `SKP_BASE_PATH`, and the admin UI signing in
  through a proxy at `/studio/` in a real browser.

# Relay Pro: the plan

**Relay Pro** is CTD Relay and CTD Overlay as one product: one install, one address, one sign-in,
and one connection for CTD OBS and the phone app, which get everything from it. Regular Relay and
regular Overlay are sunset once Relay Pro has run real shows. Juan's brief, 2026-12-10:

- **Simple when you don't need power, powerful when you do.** For TAKEOVER: say "these acts at
  these times", and the rest happens. When a stream goes live, Relay Pro finds the show it
  belongs to (go-live at 9:30, a show scheduled for 9:35: the same night) and runs it.
- **CTD OBS connects to one server** and gets everything there: overlays, scenes, the show. OBS
  tells it when it records or stops, with a plain webhook too.
- **No port forwarding** for anything: OBS, the phone app, remote access.
- **Move over from regular Relay and Overlay**: users, connections and platform API keys, and the
  overlays with their URLs.
- Later: CTD's own platform API keys in release builds, so people download it and sign in.

It is built on the two codebases as they are, not rewritten (docs/PLAN-relay-merge.md, under
overlay/docs, has the reasoning): Relay's TypeScript server is the front door; Overlay's
dependency-free JavaScript runs beside it as a process Relay Pro supervises.

## Layout

| Path | What |
| --- | --- |
| `relay/` | CTD Relay (TypeScript, Fastify, React): streaming, platforms, chat, the hub CTD OBS and the phone connect to. Its history comes with it. |
| `overlay/` | CTD Overlay (plain JavaScript, no npm packages): overlays, templates, shows, the Live console. Its history comes with it. |
| `docs/` | Relay Pro's own documents: this plan, then the guide. |
| `.github/workflows/ci.yml` | Both halves' tests on every push and pull request. |

Each half keeps its own tests, conventions and AGENTS.md. Work in one half follows that half's
rules; the joints between them (section 1) are Relay Pro's.

## Sections

Each section is a module: built, micro-reviewed and tested when it is done; the whole is audited
at the end (section 8).

### 0. Foundation (done first, by the senior)
Both trees on one branch with their history; root README, this plan, CI for both halves.

### 1. One server: Relay supervises Overlay (`relay/server/src/studio/`)
**Status: built, in review** (branch `rp/s1-one-server`): the supervisor, the proxy (`/studio/`,
`/o/`, `/sdk/`, `/media/`), Overlay's `SKP_BASE_PATH`, the root `Dockerfile`. How it runs, its
settings and ports: [relay-pro/STUDIO.md](relay-pro/STUDIO.md).
- Relay Pro starts Overlay as a child process (`node overlay/src/main.js`) on loopback, with its
  data under `DATA_DIR/overlay` and its key under `DATA_DIR/overlay-config`; restarts it with
  backoff; its health on Relay's status. A crash in Overlay never stops a stream.
- Overlay's admin pages and API are reached through Relay's port under `/studio/` (proxied over
  loopback, WebSockets and SSE included). Overlay learns a base path (`SKP_BASE_PATH=/studio`).
- Overlay pages (`/o/…`) keep working at the addresses OBS already has (hard rule: overlay URLs
  are permanent): Overlay's own port (4848) stays published, and `/o/` is also served through
  Relay's port.
- One image: Relay's Dockerfile, with Overlay copied in and the supervisor as part of Relay.

### 2. One sign-in (Overlay's managed mode)
- People sign in to Relay Pro once. Relay passes who they are to Overlay with a signed header,
  over loopback only, with a secret it writes to a file only the two processes read. The header
  is stripped from every request before Relay adds its own; Overlay refuses it from anywhere else.
- Roles: Relay admin → Overlay admin (the one who set Relay Pro up is the owner), operator →
  operator. Overlay's own sign-in is off in managed mode, except a break-glass owner sign-in
  from the LAN. API tokens of each half keep working.
- **Status: built, in review (branch rp/s2-one-sign-in).** Relay: `relay/server/src/studio/identity.ts`
  (the `x-relaypro-identity` header, HMAC-SHA256 over user id, name, role, owner, a session hash,
  issue/expiry 30 s apart, a one-time id, the method and path; its secret in
  `$DATA_DIR/overlay-config/relay-identity.key`, 0600, named to Overlay in `SKP_RELAY_IDENTITY_FILE`),
  `/studio/` behind Relay's sign-in (`routes.ts`, back to the Studio after `/login`). Overlay:
  managed mode (`overlay/src/auth/relay-identity.js`, `auth/index.js`): users by Relay user id,
  no setup code, break-glass owner sign-in from the LAN, the LAN-only rule lifted for signed
  requests only, `X-SKP-CSRF` kept (derived from the Relay session). Guide:
  [relay-pro/SIGN-IN.md](relay-pro/SIGN-IN.md).

### 3. One connection for CTD OBS and the phone
- Overlay links to Relay over loopback with a token Relay issues at startup: no pairing. Relay's
  hub then has the overlays, scenes, addresses and summary at once, as CTD OBS reads them today
  (docs/API.md §9): the plugin needs no change to work.
- OBS recording and streaming: Relay already takes them from the plugin (§10). Add a plain
  webhook for anything else (an OBS script, Advanced Scene Switcher, a Stream Deck):
  `POST /api/v1/hooks/obs/<secret>` with `{ "recording": true }` or `{ "streaming": false }`,
  a secret per profile, made and revoked in Settings.
- The Relay app list and the Live page show one product, not two apps.
- OBS never has a port opened: the CTD OBS plugin dials out (OBS uplink, API §12.3); the plugin side lives in the CTD OBS repo and needs its owner.
  - **Relay side built** (branch `rp/obs-uplink`): `GET /api/v1/apps/{appId}/obs/uplink`
    (`obs:write`, `relay/server/src/api/obs-uplink.ts`), preferred over dialling OBS for the phone's
    OBS socket relay and Test connection; dialling stays as the fallback. API 1.21.
- **Status (branch `rp/s3-one-connection`): built and tested; the app list / Live page wording is
  not done.**
  - Relay: `relay/server/src/studio/internal-link.ts`. At startup (main.ts, after listen) Relay
    issues or reuses the token "Relay Pro Studio (built in)" (every profile; `status:read`,
    `chat:read`, `apps:read`, `apps:write`), writes it to `$DATA_DIR/overlay-config/relay-internal.token`
    (0600), and serves `/api/v1` only on `127.0.0.1:$RELAY_INTERNAL_PORT` (default a free port),
    plain HTTP whatever `TLS_MODE`/`LAN_HTTP`. Chosen over the LAN plain-HTTP port because the operator
    can turn that one off or narrow it (`HTTP_PORT=0`, `LAN_HTTP=off`, `LAN_HTTP_CIDRS`), and over
    the HTTPS port because Overlay would have to pin a certificate. The supervisor (section 1) calls
    `internalLinkEnv()` → `{ SKP_RELAY_INTERNAL_URL, SKP_RELAY_INTERNAL_TOKEN_FILE }`.
  - The token can't be revoked in Settings → API (shown as *built in*, `409 builtin_token`), is
    never superseded by the hub, and is recreated at the next start when its file or row is gone
    (rotate: delete the file, restart).
  - Overlay: `overlay/src/connectors/builtin-relay.js`. With both variables set it makes (or brings
    up to date) one "CTD Relay (built in)" connection following every profile; it can't be deleted
    or paired, its address/token/pin/profile are Relay Pro's, the rest is the operator's. The token
    file is re-read when Relay answers 401 and every 30 s. A non-loopback URL is a startup error.
  - OBS webhook: `POST /api/v1/hooks/obs/<secret>` (relay `server/src/api/obs-webhook.ts`, admin
    routes `server/src/http/routes/obs-webhooks.ts`, card in Settings → OBS), docs/API.md §20.
  - Tests: Relay `studio/internal-link.test.ts`, `api/obs-webhook.test.ts`, and
    `studio/one-connection.e2e.test.ts` (real Relay API + real Overlay: no pairing, overlays in the
    hub, webhook → Overlay's `obs.recording`); Overlay `test/builtin-relay.test.js`.

### 4. Shows that find their stream (Overlay)
- **Acts on the overlay's own page** (issue #34): a TAKEOVER overlay takes "these acts at these
  times"; a show is made for it behind the scenes when it has none.
- **The nearest show**: when a Relay profile goes live, the show it belongs to is found by
  itself: one fed by that profile, else the one whose go-live is nearest (within 90 minutes, not
  already live, tonight's). Its go-live moves to the real one (9:30 instead of 9:35), REC starts
  from 0:00 (as #32 does), the countdown ends, and the timeline's times stay as typed. Said on
  Live, undone in one tap. A setting per show, on by default for new shows; off keeps today's
  behaviour.
- **Status: built** (branch `rp/s4-shows-find-stream`): Acts tonight on a TAKEOVER overlay's page
  (`overlay/src/ui/acts-tonight.js`); the nearest show (`overlay/src/shows/find-stream.js`, the
  rule in `overlay/docs/standard/09-timeline.md` §9.1), `findsStream` on POST/PATCH /shows and
  `--finds-stream`; Live's line with Undo and "Use this show" for two shows as near
  (`overlay/src/ui/found-stream.js`). Guide: `overlay/docs/GUIDE.md` §4 and §6,
  `overlay/docs/RUNNING.md`. Waiting for review.

### 5. No port forwarding
- Remote access through an outbound tunnel the server opens itself: Cloudflare Tunnel built in
  (`cloudflared` in the image; paste the tunnel token in Settings → Remote access, or set
  `TUNNEL_TOKEN`). Relay Pro then uses the tunnel's address for the phone's QR code, remote
  overlays and OBS away from home; nothing is forwarded on the router.
- OBS on the LAN connects out to the server (it already does). **Remote OBS video goes over a
  forwarded SRT port** (8890/udp, and 5000/udp for SRTLA), encrypted with Relay's SRT passphrase
  (on by default; Settings → OBS setup → SRT encryption, relay/docs/SRT.md → Encryption). **RTMP
  1935 is never forwarded.** Everything else (web UI, API, the phone, the OBS socket relay,
  overlays) stays on the Cloudflare tunnel.
- Without a tunnel, everything still works on the local network.
- **Status (branch `rp/s5-no-port-forwarding`): built, in review.** `cloudflared` 2026.11.2 pinned
  and checksum-verified (image + `setup-tools`); `relay/server/src/tunnel/` supervises it (token in
  its environment, redacted logs, restart with backoff, status from its JSON log including the
  dashboard's public hostnames); a dedicated loopback listener (`TUNNEL_PORT`, 8090) whose requests
  are internet traffic for every trust decision; Settings → Remote access (token write-only,
  encrypted; `TUNNEL_TOKEN` wins; public address; status; checklist); `services.publicBaseUrl()`
  falls back to the tunnel's hostname; `TLS_MODE=auto` skips Let's Encrypt while a token is set.
  Guide: [relay-pro/REMOTE-ACCESS.md](relay-pro/REMOTE-ACCESS.md). The tunnel carries HTTP and
  WebSockets, not RTMP/SRT: OBS streaming from outside the LAN uses the forwarded, encrypted SRT
  port above (branch `rp/srt-passphrase`: one SRT passphrase per install, MediaMTX
  `srtPublishPassphrase` / `srtReadPassphrase`, in every SRT address Relay shows).

### 6. Moving over from Relay and Overlay
- `relay-pro import --relay <Relay's /data> --overlay <Overlay's /data> --overlay-config
  <Overlay's /config>`: Relay's database and master key become Relay Pro's (users, profiles,
  destinations, platform accounts and their API keys, API tokens); Overlay's data and key move
  under Relay Pro's data directory as they are, so overlays, templates, shows and their URLs and
  keys carry over. Nothing is changed in the old directories. A dry run says what it will do.
- The TrueNAS move: a new app with the imported datasets; the old apps stopped, not deleted.
- **Status: built, in review (branch rp/s6-import).** `relay/server/src/import.ts` (the command:
  `relay-pro import` in the image, `npm run import` from `relay/`) and `relay/server/src/moveover/`.
  Databases copied with `VACUUM INTO` (opened immutable when closed cleanly: nothing is written
  beside them; one in use is refused unless `--live`); everything else copied with its mode; both
  master keys carried and checked to decrypt before anything is written; a newer schema of either
  half refused; `--dry-run` (sizes, counts), `--force` (a `pre-import-<time>/` backup), a staging
  directory moved into place only when complete. The two links become one: Overlay's old paired
  CTD Relay connection becomes the built-in one (its id and bindings kept), others turned off; in
  Relay its pairing token is revoked and its `ctd-overlay` app removed. Guide, TrueNAS steps and
  rollback: [relay-pro/MOVING-OVER.md](relay-pro/MOVING-OVER.md).

### 7. CTD's own platform keys (later; design only now)
- Release builds carry CTD's OAuth client IDs (Twitch, YouTube, Kick…) so people sign in with
  the platform instead of making developer apps. Secrets that can't ship in a build go through
  a small CTD sign-in service. Design first; no code until Juan has the keys. **Design:
  [relay-pro/PLATFORM-KEYS.md](relay-pro/PLATFORM-KEYS.md).**

### 8. Audit
Once sections 1–6 are in: a full review of the joints (proxy, identity header, tunnel, webhook,
import), the hard rules of both halves, a real show on a copy of the data, and the deploy and
rollback steps.

## How the work runs
- One branch per section off `relay-pro`, named `rp/s<n>-<what>` (git refuses `relay-pro/…` beside the `relay-pro` branch), one pull request each, into `relay-pro` (not `main`).
- Micro-review on each pull request (the diff and its tests); the section's tests and a short
  check when its module is done; the full audit (section 8) at the end.
- `relay-pro` moves to its own repository when Juan creates one (Needs Juan).

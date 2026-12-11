# Plan: merging CTD Overlay into CTD Relay (roadmap "Relay F5")

Status: **built as Relay Pro** (the repository's `docs/PLAN.md`, sections 1–6, merged in #38–#46;
the audit's fixes in #48 and #49). This document stays as the reasoning; where the built thing
differs, `docs/PLAN.md` and `docs/relay-pro/` are right. Written 2026-11-29 from `ctd-overlay`
0.25.0 and `ctd-relay` 0.2.120 (read-only). It is a step toward one product, **CTD Server**. Nothing here is decided until Juan
and the CTO say so in the hub.

## 1. Where we start

| | CTD Relay | CTD Overlay |
| --- | --- | --- |
| Job | Multistreaming (MediaMTX + FFmpeg), merged chat, platform drivers (some through Playwright), the hub other apps register with | Overlays for OBS browser sources: templates, shows, scenes, the Live console, the template platform (`skp/1`) |
| Code | TypeScript 7, Fastify, React 19 + Vite SPA, npm dependencies, a build step | Plain JavaScript ES modules, **no runtime npm packages**, no build step |
| Storage | SQLite `/data/app.db`; browser profiles and certificates under `/data` | SQLite `skp.db` in `/data`; master key alone in `/config` (kept apart on purpose) |
| Auth | Users (admin, operator), Argon2id, optional TOTP, scoped API tokens, pairing for apps | Users (owner, admin, operator, viewer), scrypt, TOTP, scoped tokens, a local CLI token |
| Network | HTTPS on 443 (Let's Encrypt IP certificate or BYO), 80 for HTTP-01, 1935 RTMP (LAN only) | 4848, `SKP_EXPOSURE=local|lan|public`, public through a tunnel (`SKP_PUBLIC_URL`) |
| Ships as | `ghcr.io/itslimitlezz/ctd-relay`, a TrueNAS app | `ghcr.io/itslimitlezz/ctd-overlay`, a second TrueNAS app (UID/GID 568) |
| Talks to the other | Hub API: apps, profiles, events (SSE), overlay summaries (§9.5) | A CTD Relay connection: pairs, registers, follows every profile, sends its summary |

Both are AGPL-3.0 and Node 24 with `node:sqlite`, so the licence and the runtime don't stand in
the way.

## 2. What "merged" means here

One TrueNAS app, one image and one address to sign in at, with one set of users. OBS keeps working
without being touched. It does **not** mean one codebase in one language on day one. The first
merge puts Overlay inside Relay's container and behind Relay's door. Merging the code further is
a later choice, made only if it pays.

## 3. What moves, what stays

**Moves into Relay's image and app:**
- Overlay's server, run as a child process that Relay supervises, the way Relay already runs
  MediaMTX and FFmpeg. It stays plain JS and is copied into the image at a pinned Overlay tag.
- Overlay's admin pages and API, reached through Relay's HTTPS port under a path prefix such as
  `/overlay/`. Relay proxies the requests over loopback.
- The Overlay ↔ Relay link: today it is pairing over the LAN. In the merged image it becomes a
  loopback link with an internal token that Relay issues at startup. Nothing to pair.

**Stays as it is:**
- Overlay's code, its tests, the `skp/1` standard, the template kit and the `skp` CLI.
- Overlay's data and key files: its own `data` and `config` datasets, mounted into the merged app
  at `/data/overlay` and `/config/overlay`. No data is migrated, so rolling back is safe.
- Overlay URLs. `/o/<slug>?key=…` must keep working at the address OBS already has: the hard rule
  "overlay URLs are permanent" (standard 11). See §6.
- Relay's media path, drivers and chat. The merge touches none of them.

## 4. Data and auth

- **Data:** two databases side by side, at first and possibly for good. Merging them buys little:
  the data barely overlaps, apart from users. It would also cost a format change that can't be
  rolled back by swapping the image line.
- **Identity:** Relay becomes where people sign in. Overlay runs in a "managed" mode in which it
  accepts a signed identity header from Relay. Only from loopback, and only with a secret Relay
  writes at startup to a file only the two processes can read. It never accepts the header from
  outside.
  - Accounts are matched by username at their first sign-in through Relay.
  - Role mapping: Relay admin → Overlay admin. Overlay's single owner is the Relay admin who ran
    setup. Relay operator → Overlay operator.
  - Overlay's *viewer* role has no Relay equivalent yet. Either Relay gains one (a contract change
    in Relay, hub AGENT-REQUESTS) or viewers keep their Overlay sign-in.
- **Passwords:** not migrated. The hashes differ (Argon2id vs scrypt), and moving them would mean
  keeping a weaker or mixed hash around. In managed mode Overlay's own sign-in turns off, except
  for a break-glass owner sign-in on the LAN.
- **Tokens:** Stream Deck and bot tokens made in Overlay keep working, with Overlay's scopes. New
  ones could later come from Relay with `overlay:*` scopes. Neither replaces the other in this
  plan.
- **Secrets:** each keeps its own master key. Overlay's stays in its own `/config` dataset, apart
  from its data.

## 5. The template platform

- Templates are code that runs in OBS and in the admin previews. None of the rules change: a
  sandbox CSP and an opaque origin for overlay pages, https-only downloads, private addresses
  blocked unless the owner allows them, and a followed source can't take over another template's
  overlays.
- **Origin:** Relay's admin UI and its session cookie live on Relay's origin. Overlay pages
  (`/o/…`) and template files (`/o/<slug>/t/<build>/…`) should keep an origin of their own: their
  own port, or a separate hostname. The sandbox already gives them an opaque origin, but a second
  wall costs nothing. Previews in Relay's UI load in `<iframe sandbox="allow-scripts">` as they do
  today.
- **GitHub token:** template sources keep using Overlay's saved GitHub token. A single token in
  Relay's settings is a later convenience, not part of the merge.
- **Headless validation:** Relay's image already ships Chromium for Playwright. Overlay's install
  check ("renders under `?mock=1`") could use it, which would turn on a check that is skipped
  today on the NAS. Optional.

## 6. Addresses, OBS and the CTD OBS plugin

- OBS sources point at Overlay's LAN address (`http://<nas>:4848/o/…`) or its public HTTPS one. The
  merged app keeps **publishing port 4848** and serving `/o/…` there unchanged, for as long as any
  source uses it. The plugin's dock already gets both addresses from Relay. Once it adds new
  sources at the merged address, old sources can move over at their own pace. They are never
  forced.
- The public tunnel (`SKP_PUBLIC_URL`) keeps pointing at Overlay's listener until it is moved on
  purpose.
- The plugin talks to Relay already. In the merged app, Relay answers for Overlay too: the same
  `apps`, `overlays` and `overlay-summary` routes, filled by the in-process link. Lucia's side
  should need no change, apart from showing one server instead of two.

## 7. Deploy and rollback

1. A new image, **`ctd-server`**: Relay's image plus Overlay at a pinned tag. Both CIs keep
   running. The merged image's CI also runs Overlay's suite and its media tests, plus a smoke test
   of the proxy and the managed sign-in.
2. On TrueNAS, the Relay app's image line moves to `ctd-server`, with two more host-path mounts
   (Overlay's `data` and `config` datasets) and port 4848.
   - The **separate Overlay app is stopped, not deleted.**
   - Snapshots of both apps' datasets come first, with both apps stopped.
3. **Rollback:** the Relay app's image line goes back to `ctd-relay` and the Overlay app is started
   again. The datasets are the same files, untouched by any format change, so the snapshots are
   only a second line of defence.
4. Only while nothing is live, with Juan's OK, run by the Mac Runner from the Apps page: the same
   rules as today.

## 8. Order of work

Each step ships on its own and can be stopped after.

1. **Hub decision and contracts.** Entries in AGENT-REQUESTS for the managed-mode identity header,
   the internal link and the viewer role, agreed by both owners.
2. **Overlay: managed mode** (built: on when `SKP_RELAY_IDENTITY_FILE` names the shared-secret file;
   the base path is `SKP_BASE_PATH`):
   - a base path for the admin pages and API behind a prefix;
   - the loopback-only identity header with the shared-secret file;
   - its own sign-in off, apart from break-glass;
   - tests.
   Overlay alone keeps working unchanged.
3. **Overlay: internal Relay link.** It registers over loopback with a token from a file,
   reusing the CTD Relay connector without the pairing. Tests with a fake Relay.
4. **Relay:** a supervisor entry for the Overlay child, the proxy route, the identity header and
   the image build that copies Overlay at a tag (contract files are the maintainer's: proposals,
   not edits).
5. **Relay UI:** Overlay's pages reached from Relay's navigation (a link into the proxied admin
   pages, which already work on a phone). No React rewrite.
6. **`ctd-server` image, CI and a dry run** on a copy of the datasets on the PC, then one show on
   it with the old apps kept for rollback.
7. **Retire the separate Overlay app** after a few shows: unpublish nothing, keep the image
   buildable.

## 9. Risks

- **Overlay URLs break:** a hard rule, and every show depends on it. Mitigation: port 4848 and
  `/o/…` stay exactly as they are, and a test in the merged image opens an overlay at its old
  address.
- **A crash takes down both:** today a crashed Overlay doesn't stop a stream, and in one container
  a container restart stops both. Mitigation: Overlay stays a separate child process. Relay
  restarts it with backoff and never restarts itself for it. Its health shows on Relay's status.
- **The identity header is spoofed:** that would be a full takeover. Mitigation: loopback only, a
  secret file, and the header stripped from every proxied request before Relay adds its own.
  Tests for each.
- **The no-dependency rule meets Relay's npm tree:** Overlay keeps running its own code with no
  packages; Relay's dependencies stay in Relay. Mitigation: no imports across the line. The two
  talk over HTTP on loopback.
- **Two release trains in one image:** a bad Overlay release would block a Relay fix. Mitigation:
  `ctd-server` pins an Overlay tag, and bumping it is its own reviewed change.
- **TLS:** Relay's IP certificates are short-lived (about 6 days), and the tunnel serves Overlay's
  public address. Mitigation: leave the tunnel on Overlay's listener until it is moved on purpose.
- **Another ffmpeg:** Relay's image ships a pinned static FFmpeg build, not the Alpine 8.1.x that
  Overlay's phone-video conversion is tested on (its BT.709 colour tags depend on the ffmpeg
  version). Mitigation: Overlay's media tests run in the merged image against Relay's ffmpeg. If
  they fail, the conversion is fixed, or Overlay's own ffmpeg is kept.
- **Image size and startup time:** these grow a little. Overlay has no dependencies, so the cost is
  mostly its templates. Both images already run as UID/GID 568 (TrueNAS's apps user), so the
  mounted datasets need no change of owner.

## 10. What I would not do

- Rewrite Overlay in TypeScript or its admin pages in React. It costs months, brings back
  dependencies, and the pages already work on a phone.
- Merge the two databases, or migrate passwords, as part of the merge.
- Change overlay URLs, keys or the overlay port, or make OBS sources move.
- Run Overlay in Relay's process (as a Fastify plugin). One crash or a blocked event loop would
  then stop the stream.
- Do it in one release. Each step above ships alone, and the separate apps keep working until the
  last one.
- Share one master key, or put Overlay's `/config` on Relay's `/data` dataset.

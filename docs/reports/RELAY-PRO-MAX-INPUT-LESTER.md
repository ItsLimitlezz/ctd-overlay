# Relay Pro Max: input from Lester (server software)

For the CTO, 2026-12-16. Input for the plan, not a plan. Read from Relay-Pro `main` (f0df651) and
the published image `sha-b58e131`. Where I did not check something, it says **guess** or **not
checked**. No addresses, keys or tokens here.

## Short version

- Hosting OBS as a third child process is the easy part: Relay's supervisor is already generic, and
  the OBS uplink means a server-side OBS can look like any other OBS to the Live apps. No contract
  has to break.
- The hard part is CPU. On Juan's server, by Relay's own encoder test, one 1080p30 x264 encode is
  about 73 % of what one encoder managed; two (landscape and vertical) is over the line by Relay's
  own guard, before OBS composites a single frame or renders a browser source without a GPU.
  **Nobody should promise "remote" on that box until it is measured.** That measurement is my
  phase 0.
- Unlike Overlay, OBS is on the go-live path. Overlay crashing never touches streaming. OBS
  crashing on the server takes the stream with it. That changes what "supervised child" has to mean.
- Hybrid mode (server plus CTD OBS on the production machine) is what Relay Pro already is. It
  should stay the default and the recommended mode on CPU-only servers.

## 1. Relay Pro today, and OBS as a third child

### What runs

One container, one process tree under `tini`, user 568:568 (TrueNAS "apps"):

| Process | Started by | Role |
| --- | --- | --- |
| Relay (Node 24, Fastify) | container | Front door: web UI, API, sign-in, orchestrator, chat, secrets, SQLite |
| MediaMTX | Relay | Ingest: RTMP, SRT; publish hooks to Relay |
| FFmpeg, one per live destination | Relay | Push to each platform, `-c copy` unless a destination has transcoding on |
| srtla_rec | Relay | Bonded SRT receiver, only when bonding is used |
| cloudflared | Relay | Optional tunnel, off by default |
| Chromium (Playwright) | Relay | Platforms without an API; runs with `--no-sandbox` |
| Overlay ("the Studio", Node) | Relay | Overlays, templates, shows, Live console |

### How the Studio is supervised (`relay/server/src/studio/`)

- Started once Relay listens: `node <OVERLAY_DIR>/src/main.js`.
- **starting** until `GET /healthz` on its port answers 200, then **running**.
- On exit: restart after 1 s, doubling to 30 s; a run of a minute resets the delay. Exit code 78
  (configuration error) stops it for good.
- Stop: SIGTERM, then SIGKILL after 10 s.
- Its log lines go into Relay's log under `mod: "studio"`.
- Its environment is built from a short allow-list plus `SKP_*`. Relay's own secrets never reach it.
- Its state is on `GET /api/system/studio` and in `/healthz`, and it never fails Relay's health
  check. Nothing on the go-live path waits on it.
- `STUDIO=off` turns it off.

The supervisor takes a command, arguments, an environment function, a readiness check and a backoff.
Nothing in it is specific to Overlay. A third child reuses it as it is.

### Proxy, sign-in, internal link

- Relay forwards `/studio/…` (prefix stripped) and `/o/`, `/sdk/`, `/media/` to Overlay over
  loopback. `/studio/` needs a Relay sign-in; Relay adds a signed identity header and Overlay trusts
  it only from loopback and only with the shared key file ("managed mode").
- Overlay reaches Relay's API on a loopback-only listener with a built-in token Relay issues at
  start. No pairing.

### Ports, image, data

| Port (container) | What |
| --- | --- |
| 8443, 8080 | Relay HTTPS, and HTTP for certificates and the LAN |
| 1935 | RTMP ingest, LAN only |
| 8890/udp | SRT, encrypted with a passphrase by default |
| 5000/udp | SRTLA, only for bonded senders |
| 4848 | Overlay's own port, for OBS on the LAN; never forwarded |
| internal link | loopback only, never published |

- Image: `ghcr.io/itslimitlezz/relay-pro`, amd64 and arm64, base `node:24-bookworm-slim`.
  Compressed size, read from the registry: **721 MB amd64, 715 MB arm64**.
- Data: one folder, `/data`. Relay's database (schema 4), master key and certificates at the top;
  `overlay/` and `overlay-config/` for the Studio (schema 3, its own master key).

### The OBS connection today

- **Uplink (preferred):** the CTD OBS plugin dials out to
  `GET /api/v1/apps/{appId}/obs/uplink` (subprotocol `ctd-obs-uplink.1`) and keeps one WebSocket
  open. Relay opens obs-websocket sessions over it. OBS's password never leaves the OBS computer.
  One uplink per app id (a second one replaces the first), at most 4 uplinks, 32 sessions each.
- **Dial-in (fallback):** Relay connects to OBS's WebSocket on the LAN with a stored password.
- **Phones:** `GET /api/v1/obs/socket`, obs-websocket 5 passed through unchanged.
- **Scenes on air:** `POST /api/v1/hooks/obs/:secret`.

### What a third child would look like

- **Supervision:** the same supervisor, with `OBS=off` as the default. Ready when obs-websocket on
  loopback answers its Hello. Liveness from `GetStats` (render lag, skipped and dropped frames),
  which also gives the dashboard a real "the server can't keep up" signal.
- **Not like Overlay in one way:** OBS is the source of the stream. A restart drops the feed.
  **Not checked:** how long Relay holds a live open when its feed disappears; if there is no hold,
  an OBS crash ends the live on every platform. Max needs a hold, a slate, or both, before it is
  safe to rely on.
- **Control path:** two options.
  1. Run Lucia's plugin inside the server's OBS and let it dial the uplink over the internal link.
     The server's OBS is then just another OBS to Relay, the phones and the Studio. No new contract.
  2. Relay dials obs-websocket on `127.0.0.1` itself (the dial-in path that exists), with a
     password it generates and keeps in `/data/obs/` (0600).
  I would start with 2 for the supervisor's own checks and use 1 for everything the plugin already
  does (adding overlay sources, reporting scenes). Lucia decides whether 1 is realistic.
- **Proxy:** OBS has no web page, so there is nothing like `/studio/` to forward. What people need
  instead is a web control surface (scenes, sources, audio, preview) on Relay's pages, talking
  obs-websocket through Relay. obs-websocket stays on loopback and is never a published port.
- **A screen for OBS's own window:** scenes have to be built somewhere. Either they are built on a
  desktop CTD OBS and sent to the server, or the server offers OBS's window in the browser (a VNC
  page behind admin sign-in). The second is a large new attack surface. I would not ship it in a
  first version.
- **Data:** `/data/obs/` for OBS's profile, scene collections and plugin settings, made 0700 like
  the Studio's folders. Its environment gets the same allow-list treatment.
- **One menu:** the "one interface" work in progress now defines the menu once in `relay/shared`
  and serves it from `GET /api/pro/shell`. A Production section for OBS lands there, shown only
  when OBS is on, the same way the Studio's items are.

## 2. Media path inside one box

| Option | How | For | Against |
| --- | --- | --- | --- |
| **A. OBS → MediaMTX over loopback** (RTMP or SRT) → Relay's pushes copy | OBS encodes each canvas once and publishes to `live/landscape` and `live/vertical`, exactly as a desktop OBS does today | Nothing in Relay changes: go-live on publish, the codec guard, stats, restarts, per-destination transcoding all work as they are. Same path in remote and hybrid modes | One encode per canvas on the server |
| B. OBS streams straight to platforms | OBS's own outputs, one per platform | No middle step | Bypasses Relay's orchestrator, keys, browser platforms, titles and reports. It is a second product inside the first |
| C. Raw frames from OBS to Relay (shared memory or a pipe), Relay encodes | OBS composites only; FFmpeg encodes per destination | One place owns encoding; per-platform bitrates without a second decode | New plumbing on both sides, and it saves no CPU unless several destinations need different encodes. Raw 1080p30 is about 90 MB/s per canvas |

**My recommendation: A, with RTMP on loopback first.** OBS owns compositing and one encode per
canvas. Relay owns restreaming, as now. C is worth another look only if phase 0 shows encoding
inside OBS is the bottleneck.

Inputs go the other way on the same broker: remote cameras and contributors send SRT or SRTLA to
MediaMTX (both exist today), and the server's OBS reads those paths over loopback as media sources.
Each one is a decode on the CPU (**guess:** a fraction of a core for 1080p30 H.264, more for HEVC).

The feed must stay H.264: Relay reads from MediaMTX over classic RTMP, and an HEVC or AV1 feed is
blocked by the codec guard today.

## 3. What Juan's server can do

Facts, from `relay/docs/TRANSCODING.md` (the probe run on the owner's server, 2026-11-18):

- Dual Xeon E5-2690, 32 threads. No working GPU encoder.
- `libx264` at `veryfast`: **3.07× real time at 720p30**.
- By pixel rate that is about 1.36× real time at 1080p30, which Relay's guard counts as **73 %**.
  It refuses 1080p60 (about 147 %).
- 1080×1920 at 30 is the same pixel count as 1920×1080, so the vertical canvas costs the same again.

What follows:

- **One 1080p30 encode: fine.**
- **Two at once (landscape and vertical): 146 % by Relay's own arithmetic.** The guard may be
  pessimistic, because the test measured one encoder and x264 does not use 32 threads well at these
  sizes, so two side by side may each hold real time. That is a **guess** until measured.
- On top of the encodes, none of which the probe covered:
  - OBS composites on a GPU. With none, it runs on software OpenGL. **Guess:** several cores for
    two 1080p30 canvases, and the first thing to fall behind.
  - Every overlay is a browser source. Without a GPU the browser paints on the CPU. **Guess:** up
    to a core each for an animated full-screen overlay.
  - Decoding each incoming camera feed.
  - Everything Relay already runs, including Chromium for browser platforms.
- **My honest read (guess):** 1080p30 landscape alone with a few overlays is likely. Landscape plus
  a 1080×1920 vertical at 30 is uncertain. 60 fps is out. Levers if it falls short: vertical at
  720×1280, a faster preset, fewer animated overlays, or hybrid mode.

Image and architectures:

- Today 721 MB compressed. OBS brings Qt, the embedded browser, software OpenGL and a virtual
  display. **Guess: 1.0 to 1.2 GB compressed.**
- **arm64 (guess, to be checked with Lucia):** as far as I know the OBS project ships no Linux
  arm64 builds, and Debian's own OBS package has no browser source. Debian bookworm's OBS is also
  old (29.x). So the first Max image is likely **amd64 only**, built either from OBS's own packages
  on an Ubuntu base or from source.
- I would keep `relay-pro` as it is (both architectures, no OBS) and build Max as a second image
  from the same Dockerfile, so a server that does not want OBS does not pay for it.

## 4. What breaks or must change

| Area | Change |
| --- | --- |
| API contracts | Nothing has to break. Additive: OBS state (like `/api/system/studio`), start and stop streaming on the server's OBS, the menu entries in `/api/pro/shell` |
| Live apps, `/obs/socket` | Unchanged for one OBS. With two (server and production machine) the phone has to say which one. **Not checked:** how `/obs/socket` picks today when two uplinks are open |
| Uplink | Unchanged. One uplink per app id, so the server's OBS needs its own app id, issued by Relay at start like the Studio's built-in token |
| Go-live | Today a live starts when OBS starts streaming. With OBS on the server, Relay has to press that button itself. New: a hold or slate when OBS restarts (section 1) |
| Database | Keep Relay's schema at 4 so going back is "change the image back", as the transcoding work did |
| Moving from Relay Pro | Additive. Same `/data`, a new `obs/` folder, `OBS=off` by default. No import step |
| TrueNAS app | A second YAML for the Max image: more memory and shared memory, CPU limits that leave room for the pushes. The current app drops all capabilities and sets no-new-privileges; OBS's embedded browser will need its sandbox off, as Relay's Chromium already has |
| Security | Templates are code that will now run on the server inside OBS's browser. The rules stay: a followed source can't take over another template's overlays, https-only downloads, private addresses blocked unless the owner allows. New surfaces: obs-websocket (loopback only), OBS plugins, scene files that name local paths |
| Licences | OBS is GPL-2.0-or-later, shipped as its own program with its notices, as srtla and cloudflared are. My reading, not a legal opinion |

## 5. Phases, risks, effort, and what I need from Lucia

Effort is in working days for one of us with review, and every figure is a **guess**.

| Phase | What ships | Effort |
| --- | --- | --- |
| **0. Measure** | A throwaway container on Juan's server, while nothing is live: OBS without a screen, two canvases, three animated overlays, one SRT camera in, two x264 `veryfast` outputs to MediaMTX. Numbers: CPU, skipped frames, memory, image size. Decides whether "remote" is real on that box and at what settings | 2 days, plus a slot with Juan |
| **1. OBS as a child, off by default** | Max image (amd64), supervised OBS, `/data/obs/`, state on the dashboard, loopback obs-websocket, output to MediaMTX, a scene collection uploaded from a desktop CTD OBS. Phones control it through the socket that exists. You can go live from a phone with a scene that lives on the server | 5 to 7 days |
| **2. Sources** | Camera and guest feeds on MediaMTX become OBS sources; the Studio's overlays are added by the plugin as on a desktop | 5 days |
| **3. Production pages** | Scenes, sources, audio and preview in the one menu; "Go live" presses OBS's button; the hold or slate when OBS restarts | 7 to 10 days |
| **4. Vertical canvas** | The second canvas and its output, if phase 0 says the server can carry it | 3 to 5 days |
| **5. Hybrid, done properly** | Both OBS instances known to Relay, pick one per show, send a scene collection from desktop to server, take over on the server when the production machine drops | 7 to 10 days |
| **Later** | GPU encoding where there is one, arm64 if it turns out to be possible | open |

Risks, worst first:

1. **CPU.** The whole remote mode on Juan's server depends on a number nobody has measured.
2. **OBS without a screen.** OBS wants a display and a graphics context. A virtual display with
   software rendering works in principle (**guess**) and is slow.
3. **A crash is an outage.** Section 1. Needs the hold or slate before anyone relies on it.
4. **Building scenes with no window.** Without an answer, remote mode can run a show but not make one.
5. **The plugin on Linux.** Lucia's call. If it does not build for Linux, phases 2 and 5 change.
6. **Image size and build time**, and losing arm64 for the Max image.
7. **A bigger attack surface** on a server that is on the internet: an embedded browser, plugins,
   scene files.

What I need from Lucia:

1. Is CTD OBS a plugin for stock OBS, or its own build? Which OBS versions does it need?
2. Does it build and run on Linux, on amd64 and arm64?
3. Has it ever run without a screen? What does it need from the display and from audio?
4. How is the vertical canvas made: its own, or another plugin?
5. Can the plugin take Relay's address and token from a file or the environment, with no pairing
   dialog, so the server can set it up by itself?
6. Scene collections: are they portable between machines (media paths, fonts, capture devices)?
7. Which obs-websocket requests do the Live apps use, so the Production pages cover the same ground?
8. Any measured CPU cost per browser source, with and without a GPU.

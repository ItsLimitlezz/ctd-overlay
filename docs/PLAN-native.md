# Plan: CTD Relay native on macOS and Windows (roadmap F4)

**Status:** plan only, no code. Written 2026-11-29 for Relay 0.2.120.
**Goal:** a streamer installs Relay on the Mac or Windows PC next to OBS, without Docker or a NAS. It starts with the machine, updates itself, and behaves like the TrueNAS install.

## Where we are

- Relay is a Node 24 app (Fastify, `node:sqlite`, `crypto.argon2`) plus three helper binaries: **MediaMTX** (RTMP/SRT ingest, LL-HLS), **FFmpeg** (pushes, thumbnails, transcoding) and, since 0.2.110, **srtla_rec** (bonded SRT).
- The platform logins that have no API (Instagram, TikTok, X, Facebook profile) are driven by **Playwright Chromium**.
- Production runs as one multi-arch Docker image (amd64/arm64) on TrueNAS.
- **From source**, Relay already runs on Windows and Linux (docs/DEVELOPMENT.md):
  - `npm run setup-tools` downloads pinned, checksummed MediaMTX + FFmpeg for `linux-x64`, `linux-arm64` and `win32-x64`;
  - Playwright installs its own Chromium;
  - paths come from `DATA_DIR` (default `./data`).
- **macOS works for development only:** `setup-tools` has no pinned builds there and tells you to `brew install ffmpeg mediamtx`.

So "native" is mostly packaging and operations, not a rewrite.

## What blocks it today

| Area | Today | What native needs |
| --- | --- | --- |
| **MediaMTX** | Pinned static builds for Linux and Windows x64; none for macOS; none for Windows arm64 | Pinned, checksummed builds for `darwin-arm64`, `darwin-x64` and `win32-x64` (MediaMTX publishes all three). Windows arm64 can run the x64 build under emulation. |
| **FFmpeg** | Pinned BtbN builds for Linux and Windows x64; macOS uses Homebrew | A pinned macOS build (e.g. a static universal build, or one we build in CI) with the same encoders, so transcoding's encoder probe means the same thing. Licence: the GPL FFmpeg build must ship with its source offer, as in the image. |
| **srtla_rec** | Linux only: upstream uses `epoll`, built in the Dockerfile | **macOS:** port its event loop to `kqueue`/`poll`, or run it only where it builds and show "SRTLA isn't available on this machine" (Relay already does this when the binary is missing). **Windows:** needs a port (no `epoll`, different sockets). Recommend: no SRTLA on native at first. |
| **Browser automation** (Playwright Chromium) | Installed by `npx playwright install chromium`, ~150 MB, into the user's cache | Ship or download Chromium on first run into Relay's own folder. Sign-in sessions are stored encrypted in `DATA_DIR`, so that part carries over. A visible window for a login challenge works natively: an improvement on the NAS. |
| **Node runtime** | The user installs Node 24.7+ | Bundle Node with the app: Node's single-executable application, or ship `node` next to the code. Don't depend on a system Node. |
| **Paths** | `DATA_DIR=./data`, tools in `./tools` | Per-OS folders: macOS `~/Library/Application Support/CTD Relay`, Windows `%LOCALAPPDATA%\CTD Relay` (data) and `%ProgramFiles%` or per-user (app). Keys (`master.key`) stay in the data folder with user-only permissions. Optionally the OS keychain later. |
| **Services and autostart** | Docker restarts the container | macOS: a per-user `launchd` agent (starts at login, restarts on crash). Windows: a per-user scheduled task or a Windows service. A small tray / menu-bar app shows status, opens the web UI and quits. |
| **Ports and firewall** | Mapped on the TrueNAS Apps page | The OS firewall prompt on first listen (Windows Defender, the macOS application firewall). RTMP 1935 on a desktop clashes with other tools; keep the port setting and say plainly when it is taken (Relay does that for SRT already). |
| **TLS** | `TLS_MODE=auto` with a self-signed certificate or Let's Encrypt | Works as is. On a desktop, `TLS_MODE=off` on localhost is reasonable for the local UI; keep HTTPS for other devices. |
| **Updates** | Juan changes the image tag on the Apps page | A signed auto-update: macOS (notarised app, Sparkle-style feed) and Windows (signed installer, update feed). It must keep the database rollback rule: never a schema the previous version can't open. It must never update while live. |
| **Code signing** | None needed for Docker | An Apple Developer ID and notarisation for macOS; an Authenticode certificate for Windows. Without them the OS warns or blocks. **This is a cost and an account Juan must own.** |
| **CPU** | The NAS strains on Twitch Dual Format | A streaming PC is busy with OBS. Passthrough stays the default; transcoding stays off by default and is guarded by the existing CPU check. Hardware encoders (VideoToolbox, NVENC, QSV) become available and are picked up by the existing encoder probe. |

## Order of work

1. **Tools for every target, in CI.** Pin MediaMTX and FFmpeg for `darwin-arm64`, `darwin-x64` and `win32-x64`, with checksums, in `setup-tools`. Run the real-tool end-to-end tests (`e2e:srt`, `smoke`) on GitHub's macOS and Windows runners. This proves the pieces before any packaging.
2. **Per-OS paths and a "desktop" config profile.** Default data and tools folders per OS, `TLS_MODE` defaults for localhost, and plain messages for ports that are taken. No behaviour change in Docker.
3. **Bundled runtime.** Ship Node with the app, and download Playwright Chromium on first run into Relay's folder, with a progress screen.
4. **Start and stop.** launchd agent and Windows task/service; a tray / menu-bar helper (status, open UI, quit, start at login). Clean shutdown that ends pushes and MediaMTX, like the container's.
5. **Installers and signing.** A `.dmg` (notarised) and an `.msi`/`.exe` (signed). First-run screen: data folder, ports, firewall note.
6. **Auto-update.** A signed update feed, staged rollout, the rollback rule kept, and no update while a session is live (Relay knows).
7. **SRTLA on macOS** (kqueue port, upstreamed if possible), then Windows if there is demand.

Steps 1–2 are small and useful on their own: they make the source install solid on all three systems. Steps 3–6 are the real packaging project.

## Risks

- **Signing and notarisation** need paid accounts and keep them current; an expired certificate breaks updates.
- **FFmpeg on macOS:** no official static builds; we may have to build it ourselves in CI (time, licences: the GPL build needs its source offer).
- **Browser automation** is the most fragile part on any OS. Chromium versions change, and platform pages change. Native doesn't make this worse, but a desktop user sees failures sooner.
- **Two installs, one network:** a native Relay on the PC and the TrueNAS Relay must not both claim the same profiles or ports. A clear "this machine" name in the UI and in pairing.
- **Support load:** firewalls, antivirus quarantining FFmpeg or MediaMTX, sleep mode ending a stream. Each needs a plain message.
- **Desktop CPU:** OBS and Relay compete. Passthrough keeps Relay near zero; transcoding on the same PC needs the CPU guard to count OBS's load too.

## Recommendation

- **Do steps 1–2 now** (a release or two). They cost little, catch OS bugs in CI, and make "run from source" reliable on macOS and Windows.
- **Hold steps 3–6** until Juan decides there is a real user for a desktop Relay. That is Juan's own second machine or a customer, since today's production is the NAS. Signing accounts must be in place first.
- **Leave SRTLA out of native** at first, with the existing "isn't available on this machine" message.
- **Mac first, then Windows.** Juan's sender is a MacBook, and macOS needs the fewest ports (MediaMTX and FFmpeg exist; SRTLA is the only real port).

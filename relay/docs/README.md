# CTD Relay docs

What each guide is for. In the web UI, "extra feeds" are what the API and addresses call *guest
feeds* (`/guest/<slot>`, `/guest-feeds`).

## Running Relay

| Guide | For |
| --- | --- |
| [INSTALL-TRUENAS.md](INSTALL-TRUENAS.md) | Installing and updating on TrueNAS: backups, the Apps page, rollback |
| [OBS-SETUP.md](OBS-SETUP.md) | Sending the Landscape and Vertical feeds from OBS |
| [PLATFORMS.md](PLATFORMS.md) | Each platform's setup and limits (Twitch, YouTube, Kick, Facebook, X, Instagram, TikTok, custom RTMP) |
| [SECURITY.md](SECURITY.md) | Ports, keys, logins, what is stored where, what never to forward |
| `RELEASE-vX.Y.Z.md` | The runbook for each release: what changes, backup, update, verify, rollback |

## Features

| Feature | Guide | For |
| --- | --- | --- |
| Extra feeds | [GUEST-FEEDS.md](GUEST-FEEDS.md) | Extra video into Relay (a remote guest, a second camera, another computer) for CTD OBS to use, never sent to platforms by itself |
| Routes | [GUEST-FEEDS.md → Routing](GUEST-FEEDS.md#routing-sending-an-extra-feed-on) | **Send this feed to…**: an extra feed to a custom RTMP server, or in as a profile's Landscape/Vertical feed |
| Pull link | [GUEST-FEEDS.md → Pull link](GUEST-FEEDS.md#pull-link-watch-a-feed-in-obs-or-vlc-without-a-server), [PULL-LINK.md](PULL-LINK.md) | An address to watch a feed in a second OBS (Media Source) or VLC; PULL-LINK.md has the measured delay and the low-delay Media Source settings |
| SRT | [SRT.md](SRT.md) | Ingest and pull links over UDP (one port), with the same keys as RTMP, encrypted with the server's SRT passphrase; the router step; latency and measured delay |
| SRTLA | [SRTLA.md](SRTLA.md) | Bonded cellular senders (BELABOX, Moblin) into any feed; the extra UDP port |
| Feed previews | [PREVIEW.md](PREVIEW.md) | Thumbnails and **Watch** in the web UI |
| Stream issues | [API.md §17](API.md#17-issues-alerts-when-a-feed-a-stream-or-a-scene-has-a-problem-v116) | What raises an issue and when it clears; the dashboard's issues strip, card badges and 7-day history; §17.7 is the history |
| Permissions | [API.md §2](API.md#2-authentication), §9.3 and §9.3.1 | Scopes, pairing an app, and adding scopes to an app's existing token (approve in Settings → API) |
| Feed timing | [API.md §19](API.md#19-feed-timing-v118) | Per-feed timestamps, transit and jitter for CTD OBS to line feeds up |
| Reports | [REPORTS.md](REPORTS.md) | Stream reports: viewers, chat, leaderboards, issues, the Excel export |
| Transcoding | [TRANSCODING.md](TRANSCODING.md) | Per-destination re-encoding: off by default, CPU-first, and its limits |
| Spotify | [SPOTIFY.md](SPOTIFY.md) | Now playing and chat song requests |

## For other CTD apps and developers

| Guide | For |
| --- | --- |
| [API-QUICKSTART.md](API-QUICKSTART.md) | The shortest path to calling Relay from another app |
| [API.md](API.md) | The full external API (v1): routes, events, scopes, errors, changelog |
| [LIVE-MOBILE-INTEGRATION.md](LIVE-MOBILE-INTEGRATION.md) | How CTD Live mobile connects |
| [ARCHITECTURE.md](ARCHITECTURE.md) | How the server is put together |
| [CONTRACTS.md](CONTRACTS.md) | The files other code depends on, and storage conventions |
| [DEVELOPMENT.md](DEVELOPMENT.md) | Building, testing (including the real-tool end-to-end scripts) and releasing |
| [PLAN-native.md](PLAN-native.md) | Plan for running Relay natively on macOS and Windows without Docker (roadmap F4) |

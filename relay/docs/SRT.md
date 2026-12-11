# SRT: ingest and pull links over UDP

Relay's bundled MediaMTX also listens for **SRT** on one UDP port (`SRT_PORT`, default **8890**).
It carries the same feeds with the same keys as RTMP:

- **Ingest:** OBS (or FFmpeg, Larix, …) sends a profile's Landscape/Vertical feed or an extra feed
  over SRT instead of RTMP.
- **Pull link:** an OBS Media Source (or FFmpeg/VLC) reads a feed over SRT with that feed's Pull link
  read key.

SRT is **encrypted** with the server's SRT passphrase (on by default, see [Encryption](#encryption)):
every SRT address Relay shows carries it, and a sender or player without it is refused.

Everything after ingest works the same whichever protocol published the feed. Feed state, the codec
guard, thumbnails, the live preview (LL-HLS), destination pushes and guest routes all read from
MediaMTX. Media: H.264 + AAC in MPEG-TS, passed through (nothing is transcoded).

Bonded senders (BELABOX, Moblin: several cellular/Wi-Fi links at once) use **SRTLA** on its own UDP
port (default 5000), which Relay forwards into this SRT listener: see [SRTLA.md](SRTLA.md).

## Server setup

1. **Map the UDP port** in the app's port mapping, 1:1:
   - **TrueNAS:** Apps → CTD Relay → Edit, add `8890:8890/udp` under ports. The YAML in
     `deploy/truenas/` already has it.
   - **Docker Compose:** `"8890:8890/udp"` (already in `docker-compose.yml`).
2. **Router:** forward **UDP 8890** (and **UDP 5000** for SRTLA, [SRTLA.md](SRTLA.md)) to the server,
   and **only those**, when a sender or reader is outside your LAN (OBS away from home, a remote
   guest, a second studio). **Never forward 1935** (RTMP): it is not encrypted and is for the LAN
   only. The web UI and the apps use Relay's own HTTPS (TCP 443 and 80 forwarded, with its Let's
   Encrypt certificate), or the optional Cloudflare tunnel instead (Settings → Remote access,
   [REMOTE-ACCESS.md](../../docs/relay-pro/REMOTE-ACCESS.md)). On a LAN, forward nothing.
   Forwarding needs a public IPv4 on the router's WAN side: behind CGNAT (WAN address in
   `100.64.0.0/10`, or not the one the internet sees) no forward reaches the server.
3. **Keep SRT encryption on** (Settings → OBS setup → SRT encryption, the default) whenever UDP 8890
   or 5000 is forwarded.
4. To use another port, set `SRT_PORT` and map that port instead. `SRT_PORT=0` turns SRT off.

When SRT can't work, Relay says so in plain words wherever it would show an SRT address (OBS setup,
guest ingest details, Pull link), and RTMP works as before:

- `SRT_PORT=0`: "SRT is turned off on this server".
- The UDP port is already taken on the machine: Relay checks at start, turns SRT off and logs a
  warning. MediaMTX, and with it RTMP, still starts.
- The port is not mapped in Docker: Relay can't see this from inside the container. The addresses
  are shown, but nothing outside reaches them. If OBS can't connect, check the mapping first.

## Addresses

The key goes inside SRT's `streamid`. Placeholder: `relay.example.com` stands for your server's
address. The SRT addresses use **the same host as the RTMP ones**: the Ingest host setting (Settings →
General → Ingest host) when it is set, else the host your browser used to open Relay. When the
sender or the player is on another network, that has to be the public name. Open Relay through its
public name, or set the Ingest host to it, and forward the UDP port on the router.

| What | Address |
| --- | --- |
| OBS → Relay, profile feed | `srt://relay.example.com:8890?streamid=publish:live/landscape:key=<landscape key>&latency=500000&passphrase=<passphrase>` |
| another profile | `…streamid=publish:live/<slug>/landscape:key=<its key>…` |
| a guest | `…streamid=publish:guest/<slot>:key=<guest key>…` |
| Pull link (read) | `srt://relay.example.com:8890?streamid=read:<path>:key=<read key>&latency=500000&passphrase=<passphrase>` |

`&passphrase=` is there while SRT encryption is on (URL-encoded; the passphrase Relay generates is 32
letters, digits, `-` and `_`, so it reads the same). With encryption off the addresses end at
`latency=…`.

You don't have to build these by hand. Relay shows them with your keys in:

- Settings → OBS setup → "Low delay: SRT"
- a guest's **Copy ingest details**
- the Pull link panel → "SRT pull link"

**From outside your network** the address must name your home connection, not a Cloudflare tunnel's
hostname if you use one (it carries HTTP only, and Relay never uses its hostname for RTMP/SRT): a DNS name of your own that
points at your public IP **without** Cloudflare's proxy (grey cloud, or a dynamic-DNS name), or the
public IP itself, e.g. `srt://203.0.113.7:8890?streamid=…`. Set it as the Ingest host, or keep the
Ingest host on the LAN address for RTMP and swap only the host in the SRT address you paste into the
remote OBS (everything after `:8890` stays the same).

### OBS: send over SRT

Settings → Stream → Service **Custom…** → **Server** = the SRT address. Leave **Stream Key** empty.
The address already has the passphrase (`…&passphrase=…`): OBS hands every option in the URL to
libsrt, so there is nothing else to fill in. OBS's own SRT format is exactly this:
`srt://host:8890?streamid=…&passphrase=…`.

### OBS: watch a pull link over SRT

1. Sources → + → **Media Source**, then untick **Local File**.
2. Paste the SRT pull link into **Input** (it carries the passphrase).
3. Set **Input Format** to `mpegts`.

FFmpeg, ffplay and `srt-live-transmit` take the same URL: `passphrase` is their query option too
(`ffmpeg -i "srt://relay.example.com:8890?streamid=read:…&passphrase=…" …`). VLC needs the
passphrase in its own SRT setting (Preferences → Input/Codecs → Access modules → SRT → Passphrase).

### Latency

`latency=` is SRT's receive buffer. FFmpeg's libsrt, and OBS which uses the same URL options, read it
in **microseconds**, so `latency=500000` means 500 ms. SRT holds each packet that long so lost
packets can be resent. The rule of thumb is about 4× the round trip.

- **Internet:** `500000` (500 ms), the default in every address Relay shows. Senders and players
  are often on another network, through a forwarded UDP port. On a good link (low round trip, no
  loss) you can go lower, e.g. `300000`. Raise it toward `800000` if the picture breaks up.
- **LAN** (sender and Relay, or Relay and player, on the same network): `150000` (150 ms) is
  enough.

Each end can set its own value. The sender → Relay hop and the Relay → player hop are separate, so
use the LAN value only on the hop that is really on the LAN.

Each SRT hop has its own buffer (sender → Relay, Relay → reader). MediaMTX keeps a floor of about
120 ms on its side, so values below that don't lower the delay much through Relay (see below).

## Encryption

SRT has a built-in encryption: sender and receiver share a **passphrase** (10–79 characters), and
every packet is AES-encrypted with a key derived from it. Relay uses one passphrase per install:

- **On by default**, for new installs and when an existing install updates to this version. An
  install that had SRT before gets a new passphrase on update, so **every SRT sender and every SRT
  pull link has to be updated** with its new address from Relay: Settings → OBS setup says so in a
  banner until you press *Got it*. RTMP is not affected.
- **Settings → OBS setup → SRT encryption** (admin): the passphrase, masked, with *Show* and *Copy*;
  **Regenerate passphrase** (asks first: the old one stops working at once, every SRT sender and pull
  link has to be updated); the **on/off switch**.
- **Off** is only for an old sender that can't encrypt. SRT then crosses the internet in the clear,
  and the stream key in the streamid is the only lock. The passphrase is kept, so turning it back on
  restores the same addresses.
- Generated: 32 random base64url characters (192 bits). Stored encrypted with Relay's other secrets
  (secrets scope `srt`, key `passphrase`); on/off in the setting `srt.encryption`. Never logged
  (the log redactor also hides any `passphrase=` value).
- MediaMTX gets it as `srtPublishPassphrase` and `srtReadPassphrase` in `pathDefaults` (MediaMTX
  v1.21.2), so every path has it: profile feeds, other profiles' feeds, extra feeds. A sender without
  it is closed with "passphrase not provided by client", a wrong one with "invalid passphrase"; the
  key check in Relay's auth hook still applies on top. `mediamtx.yml` is written `0600`.
- **Changing it** (on, off, regenerate) is applied to the running MediaMTX through its control API
  (no restart). MediaMTX then recreates every path, which **drops every incoming feed for a moment,
  RTMP too** (OBS reconnects by itself). So Relay refuses the change while a feed is coming in
  (`409 feeds_live`, "Stop the feeds first") and offers **Apply anyway**. If the control API doesn't
  answer, Relay restarts MediaMTX with the new config.
- **Key length:** the sender picks it (OBS and FFmpeg default to AES-128; `pbkeylen=32` for AES-256
  also works), and MediaMTX follows the sender. Relay's addresses don't set `pbkeylen`.
- **SRTLA:** `srtla_rec` forwards the sender's SRT packets as they are, so a bonded stream is
  encrypted from BELABOX/Moblin all the way to MediaMTX. Give BELABOX/Moblin the passphrase
  ([SRTLA.md](SRTLA.md)).
- **Relay's own readers** (destination pushes, thumbnails, the feed probe, the live preview, guest
  routes, feed timing) read from MediaMTX over loopback RTMP or HLS, never SRT (since 0.2.110), so
  they need no passphrase.
- **Extra feeds:** a guest sending over SRT gets the same passphrase as you (it is per install). If a
  guest shouldn't keep it, regenerate it after the show (and update your own senders).

Checked with the real binaries by `npm run e2e:srt-passphrase` (FFmpeg over SRT and SRTLA: with the
passphrase accepted, without or with a wrong one refused; pull link reads; regenerate at runtime;
off).

## Security

- The key in the `streamid` is the credential, exactly like RTMP's `?key=`. Every SRT publish and
  read goes through Relay's auth hook with the same rules:
  - Ingest keys publish (profile feeds and guest slots).
  - Only a feed's Pull link read key reads, and only while that link is on.
  - An ingest key never reads, and a read key never publishes. Every other read is Relay's own
    (loopback only, over RTMP or HLS: since 0.2.110 never over SRT, because SRTLA forwards remote
    senders from loopback; [SRTLA.md](SRTLA.md) → Security).
- The Pull link reader cap (`PULL_LINK_MAX_READERS`) counts RTMP and SRT readers together. Rotating
  the key or turning the link off disconnects SRT readers too.
- With encryption on (the default) the passphrase is a second lock and the packets are encrypted
  ([Encryption](#encryption)). An address from Relay holds both the key and the passphrase: treat it
  like a password.
- Never forward 1935 (RTMP). Forward 8890/udp (and 5000/udp for SRTLA) only when someone outside
  your LAN needs it, and only with encryption on.

## Measured delay (2026-11-25)

`npm run e2e:srt` measures how late each frame arrives. The publisher writes the frame number into
the picture as 16 black/white bands and stamps the time it sends the frame. The reader decodes the
number and stamps the arrival.

Test setup: x264 `zerolatency`, no B-frames, 1 s keyframes, 30 fps. All on one machine (loopback,
no packet loss). The numbers are the steady-state median.

The RTMP rows don't use the SRT latency; their small differences between columns are run-to-run
noise.

| Path | latency=500 ms (default) | latency=150 ms (LAN) | latency=20 ms |
| --- | --- | --- | --- |
| RTMP → RTMP, direct, no Relay (baseline) | 137 ms | 137 ms | 107 ms |
| **RTMP → Relay → RTMP pull** | **137 ms** | **137 ms** | **139 ms** |
| SRT → SRT, direct, no Relay (baseline) | 704 ms | 353 ms | 223 ms |
| **SRT → Relay → SRT pull** | **1242 ms** | **544 ms** | **485 ms** |
| RTMP → Relay → SRT pull | 704 ms | 353 ms | 324 ms |
| SRT → Relay → RTMP pull | 676 ms | 293 ms | 297 ms |

Over the internet, add the network's own transit time to each hop. With SRT on both hops (sender →
Relay → player), the delay is about two latency buffers plus about 0.2 s. At the default 500 ms that
is about 1.2 s. With `latency=300000` on a good link, expect roughly 0.8 s.

What this says:

- **Relay itself adds almost nothing.** RTMP through Relay is as fast as RTMP straight from the
  publisher to the reader. MediaMTX copies packets and doesn't buffer.
- **On a clean network SRT is not faster than RTMP.** Each SRT hop adds its latency buffer, and
  MPEG-TS adds a little on top. SRT pays off on lossy links (Wi-Fi, the internet). There TCP-based
  RTMP stalls and builds up delay that never goes away, while SRT's delay stays at what you set.
- So **seconds of delay in an OBS Media Source come from the player or the network**, not from
  Relay. A Media Source with no FFmpeg options starts about 5.5 s behind on an SRT pull link (1.35 s
  on RTMP) and keeps that delay: see [PULL-LINK.md](PULL-LINK.md) for the measurement and the best
  OBS settings. The player buffers at start-up and never drops to catch up; RTMP over a lossy internet link
  adds its own build-up. Things to try on the reading OBS:
  - keep **Network Buffering** at 0 MB;
  - send 1 s keyframes (a reader starts at a keyframe);
  - restart the Media Source after the feed is up (it starts closer to live);
  - set the Media Source's **FFmpeg Options** to exactly
    `fflags=nobuffer probesize=32768 analyzeduration=0` and **Input Format** to `mpegts` (measured in
    [PULL-LINK.md](PULL-LINK.md); smaller or larger probes gave no picture on SRT).

Glass-to-glass (camera to screen) can't be measured from the cloud. Measure it on the LAN with a
clock on screen.

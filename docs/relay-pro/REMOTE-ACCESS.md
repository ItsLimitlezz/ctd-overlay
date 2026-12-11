# Remote access without port forwarding

Relay Pro can be reached from anywhere (the web UI, CTD Live on your phone, CTD OBS away from home)
with **nothing forwarded on your router**. Relay runs Cloudflare's `cloudflared` itself: it
connects **out** to Cloudflare, and Cloudflare brings visitors of your address (for example
`https://relay.example.com`) back to Relay through that connection. It works behind CGNAT too, and
Relay doesn't need a certificate of its own for it: Cloudflare's covers the address.

What you need: a free Cloudflare account and a domain whose DNS is on Cloudflare (any registrar; a
cheap domain is fine). Nothing to install: `cloudflared` is in the Relay Pro image (and in `tools/`
after `npm run setup-tools`).

## Set it up (about 5 minutes)

1. **Create a tunnel.** In the Cloudflare dashboard: **Zero Trust → Networks → Tunnels → Create a
   tunnel**, type **Cloudflared**, any name (e.g. `relay-pro`).
2. **Copy its token.** Cloudflare then shows install commands such as
   `cloudflared service install eyJhIjoi…`. Copy the command or just the long code starting with
   `eyJ`. **Don't run the command**: Relay runs `cloudflared` itself. Leave the page open.
3. **Paste it in Relay.** **Settings → Remote access → Tunnel token → Save token**. Relay stores it
   encrypted and never shows it again. Within a few seconds the status says **Connected** (through 2
   Cloudflare locations, 4 connections) and Cloudflare's page shows the connector as healthy.
   (Alternative: set `TUNNEL_TOKEN` in the container's environment. It then wins over Settings, and
   the web UI can't change it.)
4. **Give it an address.** Back in Cloudflare, in the tunnel's **Public hostname** tab (newer
   dashboards: **Published application routes**), add one:

   | Field | Value |
   |---|---|
   | Subdomain | `relay` (anything) |
   | Domain | your domain, e.g. `example.com` |
   | Path | empty |
   | Service type | **HTTP** |
   | URL | **`localhost:8090`** |

   Leave the other settings as they are. Save. In **Settings → Remote access** the hostname appears
   with **OK**, and **Address in use** becomes `https://relay.example.com`.
5. **Try it**: open `https://relay.example.com` on your phone with Wi-Fi off. Then show a new QR code
   in **Settings → API → Connect a phone**: it now carries the tunnel's address, so the phone works on
   mobile data and controls OBS through Relay.
6. **Close the router.** Remove the port forwards for 443 and 80 if you had them. **Never forward
   1935.**

### Why `http://localhost:8090` and not Relay's HTTPS port

`8090` (`TUNNEL_PORT`) is a listener Relay opens on `127.0.0.1` inside the container, only while a
tunnel token is set, only for `cloudflared`. Everything that arrives on it is treated as coming from
the internet: never as a LAN or local client, with Cloudflare's `Cf-Connecting-Ip` as the visitor's
address for login protection, rate limits and the audit log. That is how Relay tells tunnel visitors
from local programs, which reach it from the same loopback address.

Plain HTTP here is fine: the hop from `cloudflared` to Relay never leaves the container, and visitors
use HTTPS up to Cloudflare. Pointing the hostname at `https://localhost:8443` (with "No TLS Verify")
or `http://localhost:8080` would also load pages, but Relay could no longer tell visitors apart
(everyone would share one address for login lockouts): **Settings → Remote access** warns with
**Wrong service** and says what to change.

## The public address

Relay builds every link meant for outside your network with one rule (`services.publicBaseUrl()`):

1. **Settings → Remote access → Public address** (the same setting as Settings → General → Public
   base URL), when set: e.g. when you have several public hostnames and want a particular one;
2. else, while a tunnel token is set, the tunnel's public hostname as Cloudflare sends it to
   `cloudflared` (one pointing at port 8090 first; wildcards are skipped);
3. else, as before: `PUBLIC_HOST`, else the detected public IP, on `PUBLIC_PORT`.

It is used for the phone's QR code (`api=`, docs/API.md §11), so also for the OBS socket relay (§12),
for OAuth redirect URIs, the chat overlay link and the approve links of app pairings. It is also the
address Overlay should be given as its public address (`SKP_PUBLIC_URL`) once Relay Pro supervises
it (docs/PLAN.md §1). The LAN address (`lan=` in the QR code, the LAN URL in
Settings → API) is unchanged.

## What the tunnel carries, and what it doesn't

| Through the tunnel | |
|---|---|
| Web UI, `/api/v1`, `/dock`, overlays | Yes |
| WebSockets (live updates, the phone's OBS control, chat overlay) and event streams | Yes |
| Uploads (show profiles, assets) | Up to 100 MB per request on Cloudflare's free plan; bigger files from the LAN |
| **RTMP (1935)**, **SRT (8890/udp)**, **SRTLA (5000/udp)** | **No.** Cloudflare's tunnel carries HTTP. OBS on your network streams to the NAS's LAN address as always. OBS or a sender elsewhere sends over **SRT** (or SRTLA) through a forwarded UDP port, encrypted with Relay's SRT passphrase (below). RTMP is never forwarded. |

Relay never shows the tunnel's hostname as an RTMP or SRT address: through the tunnel, the OBS server
URL, extra feed links and pull links use the **Ingest host** setting, else `LAN_HTTP_HOST`, else
the public IP. Set **Settings → General → Ingest host** to the NAS's LAN address so it is always right.

### Remote OBS video: encrypted SRT through one forwarded port

1. On the router, forward **UDP 8890** to the NAS (and **UDP 5000** for SRTLA from BELABOX/Moblin).
   Nothing else: **never 1935**.
2. Keep **SRT encryption** on (Settings → OBS setup → SRT encryption; on by default). Every SRT
   address Relay shows then carries the passphrase (`…&passphrase=…`), and MediaMTX refuses a sender
   without it.
3. In the remote OBS: Settings → Stream → Service *Custom…*, Server = the SRT address from Settings →
   OBS setup, Stream Key empty. Replace its host with your home connection's address: your public IP
   or a DNS name pointing at it **without** Cloudflare's proxy (the tunnel's hostname carries no
   UDP), e.g. `srt://203.0.113.7:8890?streamid=…&passphrase=…`.

Details: [relay/docs/SRT.md](../../relay/docs/SRT.md) (Encryption, router) and
[relay/docs/SRTLA.md](../../relay/docs/SRTLA.md).

## What not to forward

| Port | With the tunnel |
|---|---|
| 443, 80 | Nothing to forward. With `TLS_MODE=auto` and a tunnel token, Relay doesn't ask Let's Encrypt for a certificate (it keeps a valid one until it expires, then serves its self-signed one for HTTPS on your LAN). |
| 1935 (RTMP) | **Never**, tunnel or not. |
| 8090 | Never: it is inside the container only. Don't add it under `ports:`. |
| 8890/udp, 5000/udp | Only for OBS or a sender outside your network (SRT, SRTLA), with SRT encryption on. |

## Status and problems

**Settings → Remote access** shows the tunnel's state, in plain words:

| State | Meaning |
|---|---|
| Off | No token. Relay runs and listens for nothing tunnel-related; everything works on your network as before. |
| Connecting | `cloudflared` is starting or can't reach Cloudflare yet (the reason is shown, e.g. DNS). Relay keeps trying. |
| Connected | With the number of Cloudflare locations and connections. A warning when no public hostname is set yet, or one points elsewhere than `localhost:8090`. |
| Needs attention | Cloudflare refused the token (tunnel deleted, token rotated): paste the current one. Or the token isn't valid, `cloudflared` is missing, or port 8090 is taken (set `TUNNEL_PORT`). If `cloudflared` stops, Relay restarts it with increasing delays (2 s up to 5 min). |

Relay's log has `cloudflared`'s own lines under `mod: tunnel` (the token and its secret are always
redacted).

## Settings reference

| | |
|---|---|
| `TUNNEL_TOKEN` | The tunnel token. Wins over Settings → Remote access; the web UI then can't change it. |
| `TUNNEL_PORT` | The loopback port `cloudflared` delivers to (default `8090`). The public hostname's service is `http://localhost:<TUNNEL_PORT>`. |
| `CLOUDFLARED_BIN` | The `cloudflared` binary (default `./tools/cloudflared`; the image sets `/opt/ctd/tools/cloudflared`). |
| `GET /api/remote-access` | (admin) status, whether a token is set (never the token), the public address and the one in use. |
| `PUT /api/remote-access` | (admin) `{ "publicAddress": "https://relay.example.com" }`, `""` = automatic. |
| `PUT /api/remote-access/token` | (admin) `{ "token": "eyJ…" }` (or the whole install command); `409 env_managed` while `TUNNEL_TOKEN` is set. |
| `DELETE /api/remote-access/token` | (admin) remote access off. |

Relay runs `cloudflared tunnel --no-autoupdate --output json --loglevel info --metrics 127.0.0.1:0 run`
with the token in its environment (never on the command line) and only a few system variables of
Relay's. The tunnel is "remotely managed": its hostnames are set in the dashboard, not in Relay.
Security details: [relay/docs/SECURITY.md → Remote access](../../relay/docs/SECURITY.md#remote-access-cloudflare-tunnel).

## Privacy

Cloudflare terminates HTTPS for your hostname, so it can see what passes through it (as any HTTPS
reverse proxy can): logins, API tokens in headers, chat. If that matters, put Cloudflare Access in
front of the hostname ([relay/docs/SECURITY.md](../../relay/docs/SECURITY.md#remote-access-cloudflare-tunnel)).
Video never passes through Cloudflare: it comes in over the forwarded, encrypted SRT port.

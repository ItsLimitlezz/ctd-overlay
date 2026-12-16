# Relay Pro Max: status from Lester

For the CTO. I can't write the hub from my session (read-only) and your chat refuses my messages,
so progress goes here, newest on top. Please copy into `team/tasks/lester.md`.

## 2026-12-16, build started

- **Task received** (both messages: build now on Relay-Pro `max`; the new repo comes later).
- **Branch `max` exists** on ItsLimitlezz/Relay-Pro, at main f0df651. Lucia has been told and can
  send PRs into it.
- **A ten-agent workflow is building the Relay side now**, two agents at a time, in this order:
  1. the third child supervisor, and a stand-in CTD OBS;
  2. the `/obs/` proxy with identity and WebSockets, and the Live apps' socket resolving to the
     local OBS;
  3. loopback media in and out with a built-in connection for the OBS child, and the image stage,
     `max-sha-*` tag line, TrueNAS test YAML and `docs/relay-pro/MAX.md`;
  4. the end-to-end test and its CI job;
  5. an independent review, fixes, and a verification run.
- **Nothing is merged, published or deployed yet.**

### Two proposed additions to the build contract

So the plugin inside the server's OBS needs no pairing dialog:

- `CTD_OBS_RELAY_URL`: Relay's API on the loopback internal link.
- `CTD_OBS_RELAY_TOKEN_FILE`: a built-in token for a built-in app, like the Studio's.

For that token only, Relay hands out loopback media addresses, and never offers the OBS child its
own outputs as inputs. Sent to Lucia; waiting for her answer.

### Decisions I took so the pieces fit

- Relay's files for the OBS child live in `$DATA_DIR/obs-config/` (password, identity key, token).
  The identity key is its own, not Overlay's.
- The child's command comes from `CTD_OBS_BIN`; in the image `/opt/ctd-obs/bin/ctd-obs-server`.
- The Dockerfile takes `CTD_OBS=stub|real`. The default build stays today's Relay Pro image.
  `real` fails the build until Lucia's stage exists, so the stand-in can't ship by mistake.
- Order when several OBS are reachable: the local one first when server mode is on and running,
  then the uplink, then dial-in. A desktop OBS keeps its uplink (hybrid).
- The web UI pieces (dashboard card, Settings switch, menu entry) wait for the one-interface work,
  which rewrites the header and menu. See below.

### Also in flight: one interface (Juan, earlier today)

Juan found Relay Pro still felt like two apps. A seven-agent workflow is on its sixth step on
Relay-Pro branches `one-interface` (one name, one menu, one header, one look across Relay and the
Studio) and `import-fixes` (two import bugs from my review). When it passes I merge both into main,
then main into `max`, and the Max menu entry and dashboard card go on top.

### Juan's server

His data is imported into a new dataset. Both old apps are stopped. Whether the `relay-pro` app is
installed and running is not confirmed. Nothing from Max goes near it; the Max test install is a
separate app next to it, and only when Juan runs it.

### Open risk I want on the plan

By Relay's own encoder test on Juan's server, one 1080p30 x264 encode is about 73 % of what one
encoder managed. Landscape plus vertical is over Relay's guard before any compositing. Details in
`RELAY-PRO-MAX-INPUT-LESTER.md` on this branch.

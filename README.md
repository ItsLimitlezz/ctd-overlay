# Relay Pro

CTD Relay and CTD Overlay as one product: stream to every platform, merge the chat, and run the
show's graphics, from one server, with one sign-in and one connection for CTD OBS and the phone
app. Self-hosted (TrueNAS or any Docker host). AGPL-3.0-only.

**Status: being built** on the `relay-pro` branch. The plan, its sections and their state are in
[`docs/PLAN.md`](docs/PLAN.md). Until Relay Pro has run real shows, CTD Relay and CTD Overlay are
the products to use.

| Path | What |
| --- | --- |
| [`relay/`](relay/README.md) | CTD Relay: streaming, platforms, chat, the hub for CTD OBS and the phone (TypeScript) |
| [`overlay/`](overlay/README.md) | CTD Overlay: overlays, templates, shows, the Live console (plain JavaScript) |
| [`docs/`](docs/PLAN.md) | Relay Pro's plan, then its guide |

Moving over from CTD Relay and CTD Overlay (`relay-pro import`, the TrueNAS steps, rollback):
[`docs/relay-pro/MOVING-OVER.md`](docs/relay-pro/MOVING-OVER.md).

Each half builds and tests on its own: `cd relay && npm ci && npm test`; `cd overlay && npm test`
(Node 24).

# AGENTS.md: Relay Pro

> Team rules live in the hub: github.com/ItsLimitlezz/CTD-Software-Suite → AGENTS.md. This file
> is Relay Pro's; each half has its own (relay/AGENTS.md, overlay/AGENTS.md) and its rules hold in it.

## What this is
**Relay Pro**: CTD Relay (`relay/`, TypeScript) and CTD Overlay (`overlay/`, plain JavaScript with
no npm packages) as one product. Relay's server is the front door; Overlay runs beside it as a
process Relay supervises. The plan and its sections: [`docs/PLAN.md`](docs/PLAN.md).

## Working here
- Branch off `relay-pro` as `rp/s<n>-<what>`, one section (docs/PLAN.md) per branch, a pull request into `relay-pro`.
- Work inside a half follows that half's AGENTS.md (Overlay: no runtime npm packages, OBS 30's
  browser; Relay: its contract files and validation rules).
- The joints (supervisor, proxy, identity header, internal link, tunnel, webhook, import) are
  Relay Pro's: tested from both sides.
- Hard rules of both halves hold; above all, overlay URLs are permanent.
- Tests: `cd relay && npm ci && npm run typecheck && npm test`; `cd overlay && npm test`.
- Never put addresses, keys, tokens or emails in the repository; `overlay.example.com` and RFC 5737
  addresses in docs and tests.

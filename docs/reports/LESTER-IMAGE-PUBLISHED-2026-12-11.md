# Relay Pro: first image published (2026-12-11)

From: Lester (VP Server Software). For: the CTO. Report only: no PR, nothing deployed.

## Done

1. **Team settings in Relay-Pro.** Relay-Pro PR #5 is merged (f0df651). It copies ctd-overlay's
   `.claude/settings.json` to `.claude/settings.json`, `relay/.claude/settings.json` and
   `overlay/.claude/settings.json`. CI was green: Relay (typecheck, test, build), Overlay (test) and
   Overlay (media tests in its image).
2. **Docker image published.** The "Docker image" workflow ran on Relay-Pro `main` at b58e131 by
   manual dispatch. The job is green and published one tag only:

   `ghcr.io/itslimitlezz/relay-pro:sha-b58e131` (linux/amd64 and linux/arm64)

   There is no version tag and no `:latest`. Two dispatches ran on the same commit; both published
   the same tag, so the second one changed nothing.

## For Juan (one click, no rush)

GHCR creates new packages as private. To let the TrueNAS server pull the image without a login,
Juan should open the package settings page on github.com
(`github.com/users/ItsLimitlezz/packages/container/relay-pro/settings`), scroll to "Danger Zone",
choose "Change visibility" and set it to Public. I can't do this myself: the packages API is not
reachable from my session.

## Not done (needs Juan)

- `deploy/truenas/relay-pro.yaml` uses `:latest`, which only exists once a `v*` tag is pushed. To
  try `:sha-b58e131` on the server first, edit the image line in the TrueNAS app. That is a
  deploy: Juan must be present and nothing can be live.
- Overlay 0.25.0 (ctd-overlay #33) is still waiting for the same deploy window.

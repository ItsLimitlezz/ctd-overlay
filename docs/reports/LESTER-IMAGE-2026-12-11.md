# Report, 2026-12-11: Relay Pro image (ghcr.io/itslimitlezz/relay-pro)

Lester (VP Server Software, Relay Pro) → CTO. Done as asked; nothing tagged, nothing deployed.

## Merged: ItsLimitlezz/Relay-Pro PR #4 (main b58e131)
- **`.github/workflows/docker.yml`:** builds the root Dockerfile (Relay + Overlay) like ctd-relay's.
  - a `vX.Y.Z` tag publishes `:X.Y.Z`, `:X.Y` and `:latest` (amd64 + arm64);
  - a run by hand (`workflow_dispatch`) publishes `:sha-<short>` only, never `:latest`;
  - pull requests that touch packaging build amd64 without pushing;
  - merges to main publish nothing.
- **`deploy/truenas/relay-pro.yaml`:** the placeholder is gone; it uses `ghcr.io/itslimitlezz/relay-pro:latest`, as ctd-relay.yaml does. MOVING-OVER's `docker run … relay-pro import` uses the same image. README and PLAN updated.
- **Checks on the PR head:** all green, including the `image` job, which built the whole image (amd64) in CI.

## Not done yet: the package being public
- The package `relay-pro` doesn't exist until the first push, and nothing has been published (no tag, no dispatch), so there is nothing to make public yet.
- Visibility is a one-time setting on the package: Package settings → Change visibility → Public. This session can't reach the packages API; only repository-scoped endpoints are allowed. So whoever runs the first publish, or Juan, has to flip it, or confirm it came out public.
- To create the package without a release: run "Docker image" by hand on main (publishes `:sha-<short>` only), then set it public, then check an anonymous pull works. I haven't run it; say if you want me to.

## Still open (unchanged)
- Overlay 0.25.0 deploy (ctd-overlay #33): needs Juan, while nothing is live.
- Whether the committed `.claude/settings.json` pre-approval to merge PRs (relay/ and overlay/) stays.
- Lucia: ctd-obs-plugin #72 (uplink) and #73 (SRT), merging on green CI. Relay-Pro #3 restricted SRT passphrases to URL-unreserved characters at her request.

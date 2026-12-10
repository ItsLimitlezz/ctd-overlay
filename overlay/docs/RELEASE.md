# Releasing CTD Overlay

A release is a version in `package.json`, a Git tag `vX.Y.Z` on `main`, and the container image
`ghcr.io/itslimitlezz/ctd-overlay:X.Y.Z` (no `v`) built from that tag. TrueNAS runs the image.
Who does what (hub `TEAM.md`): the SR checks and merges; the Mac Runner tags, builds and deploys
with Juan's OK. Never deploy while a show is on.

## 1. Before the tag

- `main` has the release: version bumped per the hub's CONVENTIONS, and a `CHANGELOG.md` entry.
- CI is green **on `main`**: run it by hand (Actions → CI → Run workflow → `main`), or
  `gh workflow run ci.yml --repo ItsLimitlezz/ctd-overlay --ref main`. Both jobs must pass:
  `test` (the full suite on Ubuntu) and `image` (the media tests inside the image itself, on the
  ffmpeg it ships).

## 2. Tag and build the image

```bash
git tag -a v0.25.0 <merge commit> -m "CTD Overlay 0.25.0"
git push origin v0.25.0
```

The tag push starts **Container image** (`.github/workflows/image.yml`). It checks that the tag
matches `package.json`, builds linux/amd64 + linux/arm64, smoke-tests the image (`/healthz`, then
the media tests inside it) and pushes `:0.25.0`, `:0.25` and `:sha-<short>`.

If no run shows up under Actions within a minute, start it by hand **on the tag**. (Until
2026-11-24 GitHub created runs in this repository only for "Run workflow"; #24 got the first run
from a pull request, and a tag push is still to be seen.)

```bash
gh workflow run image.yml --repo ItsLimitlezz/ctd-overlay --ref v0.25.0
gh run list --repo ItsLimitlezz/ctd-overlay --workflow image.yml --limit 1   # then: gh run watch <id>
```

(or Actions → Container image → Run workflow → "Use workflow from" → Tags → `v0.25.0`). A run on
the tag makes the same tags as a push. Then check both platforms are there:

```bash
docker buildx imagetools inspect ghcr.io/itslimitlezz/ctd-overlay:0.25.0   # linux/amd64 and linux/arm64
```

## 3. Deploy on TrueNAS

0. **Nothing is live.** CTD Overlay's Live page shows no stream **On air** and no show on its live
   scene, and CTD Relay has no profile streaming. If one is, stop here and deploy after the show.
1. **Note the image running now** (Apps → Installed → ctd-overlay → Edit → Image), for the
   rollback. Example: `ghcr.io/itslimitlezz/ctd-overlay:0.15.10`.
2. **Before:** note what Relay shows for CTD Overlay (online, and its number of overlays and
   scenes), to compare after.
3. **Stop the app** (Apps → Installed → ctd-overlay → Stop), so the snapshot holds a database
   nobody is writing.
4. **Snapshot the app's datasets.** Datasets → the app's dataset (the parent of its `data` and
   `config` datasets) → Data Protection → Create Snapshot, **Recursive**, named `pre-0.25.0`.
5. **Change the image line, and only that, on the Apps page.** Apps → Installed → ctd-overlay →
   Edit → Image tag → `0.25.0` → Save. Leave the environment variables, ports and storage as they
   are. Don't install `deploy/truenas.yml` again: that is the first-install template, and a new
   install is a new app. Then **Start** it if it isn't running.
6. **Check.** Apps → ctd-overlay is **Running**; its Logs have `starting` with
   `"version":"0.25.0"` and no `"level":"error"` lines; the admin pages load and Settings → About
   says 0.25.0. In CTD Relay, CTD Overlay shows **online** with the same number of overlays and
   scenes as before. The overlays in OBS come back by themselves (their URLs don't change).

Keep the snapshot until Juan has streamed on the new version.

## 4. Roll back

1. Apps → Installed → ctd-overlay → Edit → Image tag → the previous one (step 3.1) → Save, and
   start it if it isn't running.
2. Only if it then won't start, or the data looks wrong (a release whose CHANGELOG says the data
   moved to a new format): stop the app, Datasets → the app's dataset → Data Protection → Manage
   Snapshots → `pre-0.25.0` → Rollback (on `data` and `config`), and start it again on the
   previous image. Anything changed since the snapshot is lost.

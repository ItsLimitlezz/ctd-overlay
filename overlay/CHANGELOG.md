# Changelog

CTD Overlay's versions, newest first (numbering: the hub's CONVENTIONS). How a release is made and
deployed: [`docs/RELEASE.md`](docs/RELEASE.md). Versions before 0.15.10 are described in their pull
requests (0.10.0: #21 and #22; 0.15.0: #23).

## 0.25.0 (2026-11-29): built-in templates can be hidden

A feature added (+0.10.0): the largest change in this release. No data moves to a new format, so
rolling back to 0.15.10 needs only the image line (docs/RELEASE.md §4).

- **Hide built-in templates from the new-overlay list** (#25). Settings → Templates lists the
  templates that come with CTD Overlay, each with **Show in the new-overlay list** (on by
  default). A hidden one isn't offered under Overlays → New overlay. Nothing is deleted: it stays
  installed and in Templates (tagged **Hidden**, with **Show in the new-overlay list** to put it
  back), the overlays on it keep running and upgrading, and its own page still makes one. Also
  `PATCH /api/v1/templates/<id>` `{ "hidden": true|false }` (the list gives `bundled` and
  `hidden`), and `skp template hide|unhide <id>`. Templates you installed are uninstalled instead.
- **A template source finds its release past the newest 30** (#26). A source with a tag prefix
  read only a repository's newest 30 releases, so in a repository with two templates (takeover-v…
  and gta-v…), about 30 releases of one hid the other's newest and its source said "no release".
  It now reads 100 a page until a page has one with its prefix, at most 10 pages, with an ETag per
  page: an unchanged check is one 304 per page.
- **Templates → Automatic updates says what each source updates** (#27), as the CTD OBS plugin's
  Overlays dock does: `owner/name · takeover-v → Takeover - DPRTMNT (installed v1.3.0, latest
  v1.4.0)`.
- **Release steps** (docs/RELEASE.md): check nothing is live first, stop the app before the
  snapshot, and check Relay shows CTD Overlay online with the same counts afterwards.

## 0.15.10 (2026-11-24): fixes

- **Phone video is tagged BT.709 again on ffmpeg 8.** Since ffmpeg 7.1, ffmpeg takes a clip's
  colour tags from its pictures, over `-color_primaries` and `-color_trc`. On ffmpeg 8 (the image
  ships 8.1.3) a converted clip came out with its matrix tagged and its primaries and transfer not,
  so a player had to guess them. The tags now go on the pictures as well, with the range, so every
  converted clip says BT.709, limited range, on ffmpeg 6, 7 and 8.
- **Clips in other colours are converted to BT.709, not only tagged.** An SDR clip whose file names
  other colours (BT.601 from an older Android phone, P3, BT.2020) is converted with zscale; full
  range and RGB clips are converted by the scaler. iPhone HDR is tone-mapped as before. Without
  zscale (or if zscale refuses the clip's colours) it is converted without, and tagged all the same.
- **Admin UI: a button pressed before its page finished loading keeps the focus.** Shows' "New
  show", pressed by keyboard while the list was still loading, gave the focus to the page when its
  dialog closed. Seen as a flaky browser test under load.
- **The image's ffmpeg is the one CI tests.** The Dockerfile pins Alpine 3.24 (ffmpeg 8.1.x), and CI
  and the image build run the media tests inside the built image.
- **Image builds:** a `vX.Y.Z` tag (pushed, or chosen when the workflow is run by hand) builds and
  pushes `:X.Y.Z` and `:sha-<short>`; the tag must match `package.json`. Pushes to `main` no longer
  build (prod builds only, per the hub's build policy); run the workflow by hand on `main` for
  `:latest`.

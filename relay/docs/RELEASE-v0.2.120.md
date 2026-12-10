# Release runbook: CTD Relay 0.2.120 (low-delay Pull link settings, includes SRTLA)

Updates a TrueNAS install from **0.2.100** (`:0.2.100`, API 1.18) to **0.2.120**. 0.2.120 contains
all of **0.2.110** (SRTLA, never tagged on its own), so this is **one deploy**: follow the
[0.2.110 runbook](RELEASE-v0.2.110.md) step by step with the image `:0.2.120` instead of `:0.2.110`,
and add the check in "What else to verify" below. If the server isn't on 0.2.100 yet, do the
[0.2.100 runbook](RELEASE-v0.2.100.md) first.

Placeholders as in the other runbooks. Never paste real addresses, keys, tokens or pairing codes into
notes, tickets or chats.

Version: **`0.2.100` → `0.2.120`** (tag `v0.2.120`; `v0.2.110` doesn't need a tag). Never a Major bump.

## What changes (on top of 0.2.110)

| Area | Change | Effect on an existing install |
|---|---|---|
| Pull link card | Under each Pull link address (RTMP and SRT): the exact OBS **Media Source settings** to use, ready to copy (FFmpeg Options `fflags=nobuffer probesize=32768 analyzeduration=0`, Input Format, Network Buffering 0 MB, hardware decoding), a one-line why, and a **Check your delay** help (the five-minute clock test). "Copy with steps" includes the settings. | Display only. |
| Docs | [PULL-LINK.md](PULL-LINK.md): the Media Source options measured with the real MediaMTX and FFmpeg. **The `probesize=32` it recommended before gives no picture at all; it now says `probesize=32768`.** | Anyone who set `probesize=32` from the old page should change it. |
| External API | Unchanged from 0.2.110: **1.19**. | None. |

**Ports** (from 0.2.110): map **5000 → 5000 UDP** on the app (SRTLA) and keep **8890 → 8890 UDP**
(SRT). Forward UDP 5000 on the router for bonded senders. Never forward 1935.

**Database:** no change (schema v4, reports r1, guest feeds g2, issue history h1). Rollback = image
`:0.2.100` (or older); all open the database.

## What else to verify

After the 0.2.110 runbook's checks (with `/healthz` showing `0.2.120`):

- On an extra feed or a profile feed, turn its **Pull link** on. Under the address the card shows
  "Media Source settings (low delay)" with **FFmpeg Options**
  `fflags=nobuffer probesize=32768 analyzeduration=0` and a Copy button. The SRT pull link shows
  the same, with Input Format `mpegts`. **Check your delay** opens the clock test.
- In a second OBS, in **test mode only**: a Media Source with those settings plays the Pull link.
  Turn the Pull link off again afterwards.

## For the release owner

Tag the merge commit named in the report:

```sh
git checkout <commit> && grep '"version"' package.json   # 0.2.120
git tag v0.2.120 && git push origin v0.2.120
```

The tag builds `:0.2.120` (amd64 + arm64). That is also the first arm64 build of the SRTLA stage.

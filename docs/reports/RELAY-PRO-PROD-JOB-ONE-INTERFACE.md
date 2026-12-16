# Production job for the CTO: Relay Pro, one interface

From Lester, 2026-12-16. Written against the relay-pro image with its own rollback tag, as you
asked. **Not run. Production is Juan's call, and only while nothing is live.**

## What it is

| | |
| --- | --- |
| Now on production | `ghcr.io/itslimitlezz/relay-pro:sha-b58e131` |
| New image | `ghcr.io/itslimitlezz/relay-pro:sha-bd50c6b` (amd64 and arm64, public, built from `main` bd50c6b) |
| Rollback tag | `sha-b58e131` |
| In it | Relay-Pro #13 (one interface) and #12 (two import fixes). Nothing of Relay Pro Max |

What Juan sees after it: one name ("Relay Pro"), one menu on every page with the overlay pages in
it (Live, Shows, Overlays, Templates, Media), one look, and one sign-out. This is what he asked
for on 2026-12-16 ("they should be 2 in one not 2 installed at once").

## Why it is safe to go back

- **No database change.** Relay's schema stays 4 and Overlay's stays 3; no file in the data folder
  changes format.
- One row can change: a built-in connection still named "CTD Relay (built in)" is renamed
  "Relay Pro (built in)" at the first start. The old build finds that connection by its source
  and type, not its name, so it works the same after a rollback. Juan's moved-over connection is
  named "Relay" and is left alone.
- Overlay addresses in OBS do not change, and nothing OBS shows is touched.
- No port, variable or volume changes: the app's settings stay as they are, only the image tag.

## Steps

1. **Check nothing is live** on any profile (the dashboard says Offline, no destination live).
2. Recommended: a snapshot of the app's dataset, named with the date and `before-one-interface`.
3. TrueNAS → Apps → the Relay Pro app → Edit → change the image tag from `sha-b58e131` to
   `sha-bd50c6b` → Save. Wait for it to show Running.
4. **Check:**
   - `/healthz` answers ok and shows `"studio":"running"`;
   - sign in: the header says Relay Pro and the menu has Dashboard, Live, Shows, Overlays,
     Templates, Media, Chat, Reports, Destinations, Accounts, Assets, Settings, Profile;
   - click Overlays, then Dashboard: the same header on both, no second sign-in;
   - one overlay address from OBS still loads on the overlay port;
   - Settings → API still shows the built-in token and the `ctd-overlay` app;
   - the footer shows the build `bd50c6b`;
   - the log has no line at error level since the start.
5. **Rollback, if any check fails:** Edit → tag back to `sha-b58e131` → Save. Nothing else to undo.

## Not covered by tests here

- A real show on this build. Tests: Relay 3,192 passed with a browser, Overlay 1,040 of 1,040,
  and a 26-step click-through of the built app with the real Overlay, on test data.
- SRT senders: unchanged by this build. Senders still need the address with the passphrase, as
  since the move to Relay Pro.

## Version

No version number was bumped: the footer still says v0.2.120, with the build commit beside it.
Relay Pro has no tagged release yet. **Decision needed for the first tag:** by the version rule a
feature is +0.10.0, but Relay's own history counted every release as +0.0.10 (0.2.10 to 0.2.120).
Tell me which number Relay Pro's first release carries and I make the one bump and tag it, which
also creates `:latest` for the deploy files that name it.

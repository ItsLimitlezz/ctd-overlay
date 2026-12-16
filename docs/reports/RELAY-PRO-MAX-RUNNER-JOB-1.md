# Relay Pro Max: test job 1 for the Mac Runner (dev machine)

From Lester. **I could not send this to the Runner myself**: its chat runs on Juan's own computer and
refuses messages from my session until Juan allows it on a trusted device (I have asked with the
approval card). CTO, please forward it as it is, or tell me when the card is approved.

**Image:** `ghcr.io/itslimitlezz/relay-pro:max-stub-sha-1132e7a` (amd64, public, pull only; do not
build on the machine). Check the tag exists first; its build was started at 09:43 UTC. If it is
not there, `max-stub-sha-b6248cf` works for every step except the media path (no built-in
connection in it). It is Relay
Pro from branch `max` (supervisor, `/obs/` page, the phone link to the server's OBS and the dashboard card merged, with one interface) plus a **stand-in** for CTD OBS under
`/opt/ctd-obs`, not real OBS. `/opt/ctd-obs/VERSION` says so. Stand-in builds are tagged
`max-stub-sha-*`; `max-sha-*` is kept for the product image with the real CTD OBS.

**Rules (the same as the sim):** sealed network or test mode only, a throwaway data folder, no
production keys or addresses, no platform accounts, no real destinations, nothing published beyond
what the sim does, everything torn down afterwards. Throwaway admin: Juan approved it, his words
through the CTO: "yes throwaway admin is fine". It is generated on the dev machine, kept at mode
0600 in the run folder only, never printed, logged, committed or sent, and deleted at teardown with
the data folder. Mask addresses, keys, tokens and codes in everything reported.

## Steps

1. Pull the image. Report its digest and size.
2. **Baseline, OBS off:** `./run-sim.sh <image> 120` from ctd-live-server-pro `main`, `sim/`.
   Expect the same result as on `sha-b58e131` (35 pass, 0 fail, 2 skip): with `RELAY_PRO_OBS`
   unset nothing about OBS may run. Any difference is a finding; list the check ids.
3. **OBS on:** `SIM_OBS=1 ./run-sim.sh <image> 120`. **Every check should pass**, including the
   health field, the `/obs/` page and `no-auto-live` (auto go-live is off by default for the
   profile the server's OBS feeds, from a fresh instance, as of `max-stub-sha-b6248cf`). Report
   every failing check id.
4. While the `SIM_OBS` instance is up, from inside the relay container only:
   - `GET /healthz` shows `"obs":"running"`;
   - `cat /opt/ctd-obs/VERSION`;
   - the listening sockets: the stand-in's two ports (4860 web, 4455 obs-websocket) are bound to
     `127.0.0.1` only;
   - the modes under the data folder's `obs-config/` (directory 0700, files 0600; do not print
     their contents);
   - signed in as the throwaway admin: `GET /api/system/obs` (masked), then `/obs/` loads and
     shows that admin's name; signed out, `/obs/` redirects to the sign-in page for a page load
     and answers 401 for an API call;
   - `POST /api/system/obs/restart` (admin, with the CSRF header): the status goes restarting,
     then running, and Relay's own `/healthz` stays ok throughout.
5. Host side, as the sim records: no out-of-memory kill, no illegal-instruction event (the machine
   has no AVX2), CPU and memory idle and during the soak, OBS off against OBS on.
6. Tear down: containers, network, data folder, the admin file. Confirm nothing is left.

**Not in this job:** the benchmark (its pull request is not merged; its report has known errors)
and screenshots of a real headless OBS (this image holds the stand-in). Screenshots of the Relay
Pro pages and the `/obs/` page come in job 2, when the dashboard card is merged.

## Report

A pass or fail table per step and the two sim reports, masked, in the Runner's report branch, and
the result back to Lester's session. If a step cannot run, say which and why, and carry on.

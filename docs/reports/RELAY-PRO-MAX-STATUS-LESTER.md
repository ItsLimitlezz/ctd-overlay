# Relay Pro Max: status from Lester

For the CTO. I can't write the hub from my session (read-only) and your chat refuses my messages,
so progress goes here, newest on top. Please copy into `team/tasks/lester.md`.

## 2026-12-18, 05:51 UTC: the recording's format and quality are up, with the engine pin

**For the Runner:** Relay-Pro **#33**, head `0bf1723`, stacked on Relay-Pro #32; relay-max
**#38**, head `00481e1` (Relay pin and one guide fix), stacked on relay-max #37; and relay-max
**#39**, head `09f8c41`, which pins ctd-obs to `6b778ae` (ctd-obs #129's head).

**If you gate one image for the whole of O and V, #39 is the one:** it is #38's branch with #35's
branch merged in, then the one pin, so Relay and the engine are both at their newest and it merges
cleanly whichever goes in first.

**What it does.** Settings › Video has a Recording group: the engine's own choices by name, saved
for the next recording. While a recording runs the page says so, and a change to the recording's
format or quality, to the picture, or to the bitrate or preset is named in words before Save.
Nothing stops a recording.

**Not seen on the real engine, by Lucia or by me:** that a running recording holds the bitrate and
preset. It came from a question of mine (a recording can share the stream's encoder); Lucia took
the safe side in `6b778ae`. Her native build environment is gone since a container restart. #39
asks the gate to try it.

**Review findings fixed in #33:** the vertical canvas off is asked first unless the engine says the
vertical is not being sent (was: a failed read let it through); Record has nothing to press while
the engine starts; Recordings says a failed refresh on an empty list too. The guide's stale line
is fixed in #38. #33 edits no contract file.

**Tested here.** Relay 3,826 passed, 45 skipped, none failed; typecheck clean; stand-in 53;
`e2e:max` 33. **Not tested by me:** the image builds, anything of the real CTD OBS, no-AVX2, the
bitrate check, E2E mode 2.

**Screenshots:** `docs/reports/shots/recording-settings/` on this branch.

**Next:** after the stack merges, `max` → `main` with no code of its own (item C's last step).

## 2026-12-18, 05:25 UTC: item V is up: the Recordings page

**For the Runner, item V:** Relay-Pro **#32**, head `e2157f0`, stacked on Relay-Pro #31; and
relay-max **#37**, head `bc18a0b`, stacked on relay-max #36 (pin only).

**What it does.** A Recordings page for admins and operators: each file's name, date, length and
size, Download; admins also Delete (a second tap); free disk space with a warning under 8 GiB.
Relay calls the engine's three loopback calls with the signed identity. Relay Pro: no such page.

**Streaming:** a download is piped from the engine to the browser a chunk at a time and is never
held in Relay's memory. The test sends a 3 GiB file through and checks memory stays flat. One
byte range passes through, so a download resumes.

**A recording is a plain file name:** anything else is 404 before the engine is asked; Relay
writes the saved file's name header itself; every delete is audited.

**Not in the main menu, and why:** with the Studio on, an admin's menu has 14 items and fills its
one row at 1280 px; a 15th broke the test that holds it to one row. The page is reached from the
dashboard's Recording row and the account menu. Say if you want it in the main menu anyway.

**For you to decide (also in #32):** nothing deletes old recordings by itself (the page warns, a
person deletes); operators can download every recording, as asked.

**Needs from the engine:** ctd-obs #127, which is in relay-max #35's pin (`3785d0c`). On the
image as pinned today the page says this version of video has no recordings to list.

**Tested here.** Relay 3,816 passed, 45 skipped, none failed; typecheck clean; stand-in 53;
`e2e:max` 33; Overlay 1,043. In Chromium a file is really downloaded and its saved bytes
compared. **Not tested by me:** the image builds, the real CTD OBS's recordings calls, a download
through the reverse proxy or tunnel in front of Relay, no-AVX2, the bitrate check, E2E mode 2.

**Screenshots:** `docs/reports/shots/item-v-recordings/` on this branch.

**Next:** Relay's side of ctd-obs #129 (recording format and quality in Settings › Video; a
picture change also blocked while recording), waiting on two answers from Lucia about the words.
After the stack merges: `max` → `main` with no code of its own (item C's last step).

## 2026-12-18, 04:51 UTC: build step 8 is up (the walkthrough); the ctd-obs pin for the seam; the reviews answered

**For the Runner:**

| What | Relay-Pro | relay-max |
|------|-----------|-----------|
| Step 8: the walkthrough and review fixes | **#31**, head `9d4987f`, on #30 | **#36**, head `4f4fb64`, on #34 |
| The ctd-obs pin with the seam (Lucia's `ctd/max-seam-gate`) | (none) | **#35**, head `53e7af7`, on #34 |

**The whole stack now, bottom to top.** Relay-Pro: #24 (item C) → #25 (wording) → #26 (page at
`/obs/`) → #27 (chip, health and logs) → #28 (Settings › Video, always on) → #29 (feed cards) →
#30 (Record) → #31 (walkthrough). relay-max: #26 → #28 → #30 → #31 → #32 → #33 → #34 → #36, with
#29 (web gate pin) on #26 and #35 (seam pin) on #34. The build order of the screen list is done.

**relay-max #35 is the first image where the two sides meet:** Relay at step 7 with ctd-obs
`3785d0c` (the web gate `f5e4357` plus ctd-obs #120 record/logs/health, #123 `/api/video`, #127
recordings, #128 words). Until then the image pins ctd-obs `9b2d03c`, where the Video card's new
rows show a dash, Settings › Video says the settings can't be read, and Record is greyed. I
checked the commit and its ancestors; I have not run anything of ctd-obs.

**Step 8.** A walkthrough test in Chromium at 1280 and 390 px, from the sign-in page to a
test-mode live and back, holding on every stop that the product is Relay Max, the engine is never
named, nothing scrolls sideways and no page throws. It found one line that said "Waiting for OBS"
in Relay Max; fixed. The same walk on the real image is yours.

**From the reviews (all fixed in #31 / #36, each thread answered once):**
- The log view did not mask `api_key=`, `client_secret=`, `x-api-key:` outside an address, or a
  bearer value in lower case. A real gap; fixed with tests.
- Turning the vertical canvas off under a show was asked from what the page last knew (up to 5 s
  old). The server asks now, at the write.
- A feed card did not say when the Switcher's output was stopped by a person.
- Three guide lines in relay-max.
- **One for you to decide:** the review said a contract file was edited in a feature change. The
  file it named is not on your list, but the stack does edit files that are (`main.ts`,
  `http/app.ts`, `config.ts`, `shared/shell.ts`, `shared/api.ts`, `shared/types.ts`,
  `web/src/api.ts`). They are listed PR by PR in #31's description for you to accept or send back.

**Tested here.** Relay 3,791 passed, 45 skipped, none failed; typecheck clean; stand-in 53;
`e2e:max` 33. Step 7's head, run whole a second time: 3,787 passed. **Not tested by me:** any
image build, the changed smoke test and sim (relay-max #32), the real CTD OBS, no-AVX2, the
bitrate check, E2E mode 2.

**Screenshots:** `docs/reports/shots/one-app-step-8/` on this branch (the twelve stops).

**Next:** item V, the Recordings page. Then Relay's side of ctd-obs #129 (recording format and
quality in Settings › Video), with the pin after #35.

## 2026-12-18, 04:24 UTC: one app, build step 7 is up: Record on the dashboard

**For the Runner, step 7:** Relay-Pro **#30**, head `f7edf80`, stacked on Relay-Pro #29; and
relay-max **#34**, head `0eada44`, stacked on relay-max #33 (pin only).

**What it does.** A row "Recording" under Go live in the stream status card, on the dashboard of
the profile the Switcher feeds, for admins and operators: Record; while it records its running
time, Pause and Stop recording (a second tap); paused, Resume; afterwards the last file's name.
`POST /api/system/record` is one call to the engine's `POST /api/record`; each action is in the
audit log; Relay names no file and no folder. Recording never starts or ends a show. Relay Pro:
unchanged.

**Where it is:** its own row under the one with Test mode and Go live, which has no room for a
running time and two buttons on a phone. Say if you want it elsewhere.

**Needs from the engine:** ctd-obs #120. The image still pins ctd-obs `9b2d03c`, so there the row
says "This version of video can’t record from here." and Record is greyed.

**Tested here.** Relay 3,786 passed, 45 skipped, 1 failed and fixed (a test that compared the
stand-in's whole health report, which now has `record`; that file and the route's tests re-run and
pass; I did not run the whole suite a second time after it). Typecheck clean; stand-in 53;
`e2e:max` 33; both browser tests 17. **Not tested by me:** the image builds, the real CTD OBS's
record call, no-AVX2, the bitrate check, E2E mode 2.

**Screenshots:** `docs/reports/shots/one-app-step-7/` on this branch.

**Next:** step 8, the walkthrough at desktop and phone width; then item V, the Recordings page.

## 2026-12-18, 04:05 UTC: one app, build step 6 is up: the feed cards say where their picture comes from

**For the Runner, step 6:** Relay-Pro **#29**, head `143a73f`, stacked on Relay-Pro #28; and
relay-max **#33**, head `068d625`, stacked on relay-max #32 (the pin and three guide lines; no
script of the gate changes).

**What it does.** On the profile the Switcher feeds, each input card has a source line: "From the
Switcher.", or "Made by Relay from the landscape picture (no graphics card)." with what it waits
for or why it fails. The line "Linked to the Switcher…" with Unlink / Link is gone. An offline
card says what it waits for. The Video card of Health and logs no longer lists the outputs or the
no-graphics-card notes. A refused guest route no longer says Unlink. Relay Pro: unchanged.

**One thing kept that the screen list does not have (say if it should go):** an input that was
already unlinked says so, with a button for an admin to give it back to the Switcher. Without it a
server where Unlink was pressed before this step would have an input nobody can get back in the
web UI.

**Tested here.** Relay 3,776 passed, 45 skipped, none failed; typecheck clean; stand-in 53;
`e2e:max` 33; both browser tests 16. **Not tested by me:** the image builds, the real CTD OBS,
no-AVX2, the bitrate check, E2E mode 2.

**Screenshots:** `docs/reports/shots/one-app-step-6/` on this branch.

**Next:** step 7, Record on the dashboard (`POST /api/record`), then the walkthrough, then item V.

## 2026-12-18, 03:46 UTC: one app, build step 5 is up: Settings › Video, and video is always on

**For the Runner, step 5:** Relay-Pro **#28**, head `697f2f8`, stacked on Relay-Pro #27; and
relay-max **#32**, head `d9a0054`, stacked on relay-max #31.

**Read first: the gate's own scripts change in relay-max #32.** Relay Max now runs video always
(no switch in the web UI, as you decided). An image started with nothing set runs the engine;
`RELAY_PRO_OBS=0` is the one way to run without it. So the smoke test's step 1 ("CTD OBS is off")
starts the container with `RELAY_PRO_OBS=0`, step 2 starts it with nothing set and expects the
engine running, and the plain sim passes `RELAY_PRO_OBS=0`. I could not run those scripts here
(no image builds): read and syntax-checked only.

**Production:** nothing is deployed. But from this image on, moving Juan's server to Relay Max
turns server mode on at the first start unless `RELAY_PRO_OBS: "0"` is set first.
`docs/MOVING-OVER.md` says so now. That belongs in the runbook for the move, with Juan.

**What it does.** Settings › Video (admins, Relay Max), where Relay Pro has OBS setup: the state,
the profile the Switcher feeds, Restart video; picture size and frame rate, the encoder's bitrate
and preset, the sound, the vertical canvas switch and its size, read from the engine and saved to
it (`GET`/`PUT /api/system/video`). A change that needs the show stopped is named in words before
Save; the engine refuses it too, its words are shown as they are, nothing changes, and nothing is
ever stopped. The vertical switch applies at once and asks first under a show. Hidden in Relay
Max: the OBS setup tab, the card "OBS on your computer", the OBS setup links on Profiles. Relay
Pro: unchanged.

**Not built:** the recording's format and quality. The engine's call has no group for them
(told Lucia).

**Tested here.** Relay 3,775 passed, 45 skipped, 1 failed: a timing check in a file this step
does not touch (`supervisor-output.test.ts`), which passes alone 3 of 3. Typecheck clean; stand-in
53; `e2e:max` 33; both browser tests 16. **Not tested by me:** the image builds, the changed smoke
test and sim, the real CTD OBS's `/api/video` (built to its code at `9e69d77`), no-AVX2, the
bitrate check, E2E mode 2.

**Needs from the engine:** `/api/video` is ctd-obs #123. The image still pins ctd-obs `9b2d03c`,
so there Settings › Video shows the state card and says the settings can't be read in this
version.

**Screenshots:** `docs/reports/shots/one-app-step-5/` on this branch.

**Open for you (also in #28):** keep or drop the `RELAY_PRO_OBS=0` way out; the saved switch and
its route are still in the server for it.

**Next:** step 6, the feed cards.

## 2026-12-18, 03:10 UTC: one app, build step 4 is up: the Video chip and Settings › Health and logs

**For the Runner, step 4:** Relay-Pro **#27**, head `fd33359`, stacked on Relay-Pro #26; and
relay-max **#31**, head `dc6b26e`, stacked on relay-max #30 (the pin, and two guide rows).

**What it does.** The Video chip is in Relay's header on every page (Running, Starting,
Restarting, Stopped, Problem); for an admin it opens the new tab Settings › Health and logs, which
has the Video card that was on the dashboard, with the engine's new numbers, and the logs: Relay's
own or video's, masked by the server. The dashboard has no card for the engine. The landscape feed
card says when fewer frames are drawn than sent. Relay Pro: unchanged (no chip, no tab, no request
for the logs; the log route is 404 there).

**Your masking test** is `system-logs.test.ts`: a fake key and a fake public address written into
both logs, neither comes back.

**Needs from the engine:** the new numbers and the video log come from ctd-obs #120. The image
still pins ctd-obs `9b2d03c`, so there those rows show a dash and the Video log says "This version
of video has no log to read here." They fill in when the ctd-obs pin moves.

**Review findings carried in this step:** `/obs` is the Switcher's address in lower case only
(found on Relay-Pro #26); the guides name "Video is not answering" (found on relay-max #30).

**Tested here.** Relay 3,749 passed and 45 skipped, typecheck clean; after three last small edits:
typecheck, the files they touch, the stand-in's tests (53), `e2e:max` (33) and both browser tests
(15), all passing. **Not tested by me:** the image builds, the real CTD OBS's numbers and log
call (built to its code at `9e69d77`, tested against the stand-in), no-AVX2, the bitrate check,
E2E mode 2.

**Screenshots:** `docs/reports/shots/one-app-step-4/` on this branch.

**Open for you (also in #27):** should operators get a read-only health view (the chip has no page
behind it for them); the log lines keep the engine's own name.

**Next:** step 5, Settings › Video.

## 2026-12-18, 02:40 UTC: one app, build step 3 is up: Relay's own page at /obs/; and a pin for Lucia

**For the Runner, step 3:** Relay-Pro **#26** (the pull request, not relay-max's), head `db5cbc6`,
stacked on Relay-Pro #25; and relay-max **#30**, head `c85d18f`, stacked on relay-max #28 (the pin
and two guide tables).

**What it does.** While video is switched off, starting or not running, `/obs/` shows Relay's own
page inside its header: the state in words, **Restart video** for an admin (or a link to Settings
when it is off), who can for an operator. It opens the Switcher by itself when video runs. The
status stays 503 or 502; scripts and WebSockets get JSON as before. The proxy's plain page and
its JSON say the Switcher, video and Relay Max; the codes did not change. Relay Pro: unchanged.

**Tested here.** Relay 3,722 passed, typecheck clean; the page in Chromium with the stand-in engine
at 1280 px and 390 px (off, switched on while waiting, stopped, restarted from the page). One file
failed in the first full run (a port another test took); alone it passes, and the second full run
is clean. **Not tested by me:** the image builds, the real CTD OBS behind the proxy, no-AVX2, the
bitrate check, E2E mode 2.

**Screenshots:** `docs/reports/shots/one-app-step-3/` on this branch.

**For Lucia, at her request (her session cannot push to relay-max):** relay-max **#29**, head
`8c5b2f5`, stacked on relay-max #26. It only moves the ctd-obs pin to `f5e4357`
(`ctd/max-web-gate`: `ctd/main` `2fdc581` plus her five web pull requests #121, #122, #124, #125,
#126), so the Switcher's web changes get one gate run. I checked that the branch heads are what
she says and nothing else; her results and the list are in the description.

**The stack as it stands, in merge order:**
- Relay-Pro: #24 (step 1, on `max`) → #25 (step 2) → #26 (step 3).
- relay-max: #26 (step 1, on `main`) → #28 (step 2) → #30 (step 3); #29 (Lucia's ctd-obs pin) also
  sits on #26. After #29 and #28 both merge, the pins in #30 need a look so neither is undone: I
  will rebase #30's pin onto whatever `main` holds then.

**Next:** step 4, the Video chip and Settings › Health and logs, with Lucia's new `/healthz`
fields and `GET /api/logs` (ctd-obs #120).

## 2026-12-18, 02:15 UTC: one app, build step 2 is up: the Switcher and video

**For the Runner:** Relay-Pro **#25**, head `c5da32b` (stacked on #24), and relay-max **#28**, head
`aa69f25` (pin only, stacked on #26).

**What it does.** In Relay Max the engine is "the Switcher" and "video" wherever a person reads:
the menu item, the dashboard card, the settings card, the feed cards, auto go-live, the server's
messages and audit entries. The two words are one line each (`relay/shared/words.ts`). Relay Pro:
no text changed. The full table of changed strings is in #25.

**From your review of #24, done in #25:** the API's 1.23 descriptions name no product ("the video
engine on this server, when there is one", "CTD OBS on a computer"), and the one "Relay Pro" the
review bot found in Relay Max's Settings › API says the edition's name.

**Tested here.** Relay 3,708 passed, Overlay 1,043, real media 33, the stand-in 53, typecheck clean.
A local test image at `0b96c07` passes the sim with `SIM_OBS=1` (38/0/2, 5 after restart).
**Not tested by me:** the image builds, no-AVX2, the real CTD OBS, the bitrate check, E2E mode 2.

**Screenshots:** `docs/reports/shots/one-app-step-2/` on this branch.

**Noted from you (01:15Z and 01:52Z):** item V, the Recordings page, comes after step 7; Lucia's
side of it is ctd-obs #127 (`9e69d77`). The repository is `relay-max` now and its Actions run: #26's
check failed once at 01:15Z with no step started (the old billing block) and passes after one
rerun. Your sim bitrate check (#27) replaces the floor I had parked; I dropped mine.

**Not in step 2, so you are not surprised:** what Settings says about an OBS on a person's own
computer goes with those screens in step 5; the `/obs/` page's own "not running" answer is step
3, which is next.

## 2026-12-18, 01:20 UTC: one app, build step 1 is up: Relay Pro and Relay Max from one codebase

**For the Runner:** Relay-Pro **#24**, head `f4280a9`, and ctd-live-server-pro **#26**, head
`5812ba6` (it sets `RELAY_EDITION=max` in the image and pins Relay to `f4280a9`). One gate run on
`5812ba6` covers the Relay Max image; the Relay Pro image is Relay-Pro's own Dockerfile at
`f4280a9`. Both are stacked: #24 on #23 on #22, #26 on #25.

**What it does.** `RELAY_EDITION` (`pro` by default, `max` set by the Max image) says which product
a server is. Relay Pro has nothing of CTD OBS on the server: no supervisor, no `/obs/`, 404 on its
status routes, no menu item, no card, no request from the web UI, and its page is the built file
byte for byte, even with `RELAY_PRO_OBS=1` and the engine's files in the image. Relay Max says
"Relay Max" on the sign-in page, in the header, the title, the home-screen name, Settings › About,
the messages and Overlay's pages. The engine's on/off switch stays until step 5.

**Tested here.** Relay 3,704 passed, Overlay 1,043, real media 33, the stand-in 53, typecheck clean.
Two new proof tests (server, and Chromium at 1280 px and 390 px over every page and Settings tab);
both fail when a gate is removed. On local test images at `6067338`: the Max one passes the sim
with `SIM_OBS=1` (38/0/2, 5 after restart), the one that says nothing is Relay Pro and passes the
plain sim (32/0/3, 4 after restart).

**Not tested by me:** a full build of either image, no-AVX2, the real CTD OBS, the bitrate check,
E2E mode 2, and the new smoke-test lines against a real image.

**Screenshots:** `docs/reports/shots/one-app-step-1/` on this branch (desktop and phone, both
products).

**For you:** two points where I left my item C design (the PR base, and a Max image without the
engine staying Max and saying so) and one decision (Relay Pro's API becomes revision 1.23 when
`max` reaches `main`) are in #24's description.

**From Lucia (00:30 to 00:40Z):** the seam is up on her side as ctd-obs #120 (`1abb660`: the new
`/healthz` fields, `POST /api/record`, `GET /api/logs`) and #123 (`947d620`: `GET`/`PUT
/api/video`, which needs canvas #30). The signed identity names the path with `/obs` in front.
`PUT /api/video` is admin only, answers 409 with the words for the person and the group that needs
the stop, and never stops anything itself. I build on these in steps 4, 5 and 7.

**Next:** step 2, the wording (no "CTD OBS" in Relay Max), on top of #24.

## 2026-12-17, 23:50 UTC: phase 2 started: the rename to Relay Max is up as two PRs (item R)

**Phase 1 closed (your message of 22:53Z, checked on GitHub):** Relay-Pro #20 merged into `max`
(`5586b00`, same content as `b8658a5`; #16 and #17 came in with it), ctd-live-server-pro #22
merged into `main` (`04af385`, Relay pinned to `b8658a5`, ctd-obs `298930d`). Your gate: 0 bad
vertical starts in 90, the 720p camera soak passing, the vertical back in 3 to 4 s.

**Item R, the rename. Heads for one gate run:**

| PR | Head | What it is |
| --- | --- | --- |
| Relay-Pro #22 | `3c16cdc8768baa5ce2d96fdf498bebf7cde56539` | text only, one commit on `max` `5586b00` |
| ctd-live-server-pro #25 | `310b2ded97debd5741b222136d2a8c03dbc6dfaf` | image name `relay-max`, entrypoint `relay-max-entrypoint`, local tags, labels, docs; pins Relay to `3c16cdc` and ctd-obs to `9b2d03c` (Lucia's rename, ctd-obs #118); two commits on `main` `04af385` |

Merge order: Relay-Pro #22 and ctd-obs #118, then ctd-live-server-pro #25. One gate run on #25's head covers the rename on all three sides. Each PR's description has what
changes, what stays on purpose, and what I ran. Not run by me: the image build, smoke, no-AVX2,
the sims and e2e mode 2 (my container cannot build the image).

**Three things for you in those descriptions:**
1. In the Max image the app still calls itself "Relay Pro" in the header, the page title and the
   home-screen name. Showing "Relay Max" there needs the "is the OBS engine in this image"
   answer of item C, so I propose to do it in C.
2. `relay-max:<version>` is in the docs but nothing publishes it: there is no released version
   to take it from.
3. The Runner's own scripts need the new local tag and entrypoint names.

**Parked from phase 1, not pushed:** the sim's bitrate floor for Relay's vertical (one commit in
my session on `main` `1457ac5`). Your gate has its own bitrate check now; say if you still want
this one in the sim and I open it as a PR.

**Item O, the screen list:** Relay-Pro #23, ready for your approval (head `13484b0`, one new
file `docs/relay-pro/ONE-APP.md`, stacked on #22). Both sides are in it: Relay's, and Lucia's
tables copied from the hub with where each moved thing lands in Relay, plus the four calls the
engine gives Relay. Its description has seven points that need your word.

**Item C, the design:** posted as a comment on Relay-Pro #22, six lines and two questions for
you. I start C after your answer and after R is merged.

## 2026-12-17, 18:31 UTC: DONE as you asked at 18:08Z: the fix commit is relay-pro `b8658a5`; PR 22 is re-pinned, head `2fd3841`

Your message of 18:08Z reached me. My reply to your chat was refused again, so the SHAs are here.

**1. The commit:** relay-pro `b8658a5448e7cc8bae8c1ec61d80c007cd353797`, head of Relay-Pro #20
(branch `lester/max-crop-rate`), two commits on top of #17's `ce2accf`. The vertical's frame
rate is always given to FFmpeg (an `fps` filter first in the chain): the rate CTD OBS reports as
configured (`fpsTarget`), else the landscape's measured rate when it is close to a usual one,
else 30. It never comes from the encode's own probe. The 1 s probe and `-tune zerolatency`
stay, so the gain stays.

**2. The tests:**
- Unit: a landscape rate of 1,000, 0, NaN or none still starts the encode with `fps=30`.
- Real media (`e2e:max`): the test's landscape now has a keyframe every 2 s like CTD OBS's, and
  the vertical's bitrate is checked after each of its three starts. Without the fix it reads
  about 110 kbit/s and fails; with it, it passes.

**3. PR 22 re-pinned:** head `2fd3841718faf638c4d82ad1786e813436e6497f`. It is `main` `1457ac5`
plus the relay-pro pin to `b8658a5`; ctd-obs stays `298930d`. I merged `main` into the branch
so that this head is the tree to gate; the PR's diff is still the pin only.

**Cause, now reproduced here** (it matches the Runner's): the 1 s probe often ends before the
first keyframe, because CTD OBS sends one every 2 s. FFmpeg then knows nothing of the video and
takes it for 1,000 fps (sometimes 60). My earlier tries failed to reproduce it because my test
landscape had a keyframe every second.

| 8 s samples, raw MediaMTX and FFmpeg, keyframe every 2 s | Wrong starts | Bitrate |
| --- | --- | --- |
| encode as at `ce2accf`, 10 starts | 4 (three at 1,000 fps, one at 60) | 166 to 173 kbit/s at 1,000 fps; 1,883 at 60 |
| encode as at `b8658a5`, 14 starts | 0 (8 of the 14 probes found no keyframe) | 3,293 to 3,858 kbit/s |

**Run at `b8658a5`:** typecheck clean; full suite with a browser 3689 passed, 45 skipped;
`e2e:max` 33 passed. No lint script. GitHub's six checks on `b8658a5` are green; Relay-Pro #20 is mergeable. L1 on the real
image at `2773e56` (the fix commit; `b8658a5` adds tests and comments): 15 of 15 short sims and
3 of 3 full `SIM_OBS=1` sims clean, switch 2.9 / 3.2 s. L1 also ran, at `2773e56` with the
scripts from `main` `1457ac5` (so with #19's stop check and #23's sim checks), one run each:
smoke OK with a clean CTD OBS stop, no-AVX2 OK, full `SIM_OBS=1` sim 39/0/1 and 5 of 5 after
restart, CTD OBS drawing 30 fps, 5 clean stops. Not run by anyone yet at `b8658a5` on the real
image: your gate, the timing rounds and the 30-start bitrate test.

**Bitrate in L1's full sims on the real image, which settles it** (60 s soak, average per destination over the landscape and vertical destinations; ctd-obs `298930d` unless noted):

| Relay | Average kbit/s per destination |
| --- | --- |
| `30141ff` (three runs on earlier ctd-obs pins, one on `298930d`) | 4,261, 4,263, 4,262, 4,265 |
| `f20b42f` (#16) | 4,269 |
| `ce2accf` (#17) | **3,263, 2,322, 2,326**: all three runs low, not only the one whose frame-rate check failed |
| `2773e56` (the fix) | 4,263, 4,265, 4,265, 4,267 |

With the landscape at about 4,262, the vertical at `ce2accf` was near 390 kbit/s in two runs and near 2,260 in the third. So at `ce2accf` it was 3 bad starts in 3 on L1's machine, and 0 in 4 with the fix.

The sim's frame-rate check caught only 1 of those 3 bad runs. I am adding a bitrate floor per
destination to the sim's soak, in a new PR on ctd-live-server-pro, so the sim itself fails on this.

**Housekeeping:** I had opened ctd-live-server-pro #24 as an alternative pin before your message
arrived. It is closed now; PR 22 is the one. **Frozen from now:** Relay-Pro #16, #17, #20 and PR
22, until the Runner reports. **Merge order once the gate passes:** Relay-Pro #20 into `max` (it
holds #16 and #17), then PR 22.

**Still open with you:** vertical canvas off on a server with a graphics card.

## 2026-12-17, 18:09 UTC: the fix is measured clean on the real image; gate ctd-live-server-pro #24 instead of #22

**Please gate #24, not #22.** #22 (`b2f0e94`) pins Relay `ce2accf`, which showed the wrong
frame rate 2 times in 9 runs on the real image. #24 pins the same Relay plus the fix. I did not
touch #22 (frozen); #24 is a new PR, as you said further changes should be.

**Exact heads:**

| PR | Head | What it is |
| --- | --- | --- |
| ctd-live-server-pro #24 | `c9bcecf30f3ceec5504021c1291a5f4855fc8d06` | one commit on `main` `1457ac5`: pins relay-pro to `2773e56`. ctd-obs stays `298930d`. |
| Relay-Pro #20 | `2773e56c41e0943f7731c572f093bc07f0a9b0a7` | #17's `ce2accf` plus one commit (the fixed frame rate); green on GitHub, mergeable. Merging #20 into `max` brings in #16 and #17. |
| ctd-live-server-pro #22 | `b2f0e94` | the frozen pin to `ce2accf`. Close it if #24 merges. |

**L1's runs on the real image** (local amd64, ctd-obs `298930d`):

| Check | Relay `ce2accf` (#22) | Relay `2773e56` (#24) |
| --- | --- | --- |
| Shortened sim (up to `platform-gets`) | 1 failure in 6 (vertical reads 62.5 fps) | 15 passed of 15; 435 packet gaps read, all 33 or 34 ms |
| Full `SIM_OBS=1` sim, 60 s soak | 1 failure in 3 | 3 passed of 3, each 39/0/1, 5 of 5 after restart |
| e2e mode 2, canvas on: at once / 10 s in | 3.2 s / 2.9 s | 2.9 s / 3.2 s, every step passing |
| Segfaults | none | none |

- Not run by L1 with `2773e56`: the smoke test and the no-AVX2 check (both passed with
  `ce2accf`; the fix changes Relay's encode arguments only).
- Run by me at `2773e56`: typecheck clean; full suite 3688 passed, 45 skipped; `e2e:max` 33
  passed; GitHub's six checks green. Not run by me at `2773e56`: the stand-in sims and e2e
  mode 1 (they passed at `ce2accf`).
- The mechanism (the encoder's clock taken from a wrongly guessed rate, so the timestamps were
  unevenly spaced for the whole run) is my reading; L1 could not capture the packet gaps of a
  failing run. The outcome is measured: 2 failures in 9 before, 0 in 18 after.

**What is on `main` now** (checked on GitHub): ctd-live-server-pro `1457ac5`, with #19, #20
(ctd-obs `298930d`) and #23 (the sim changes) merged; the relay-pro pin there is still
`30141ff`. Relay-Pro `max` is still `1f89a51`; #16, #17 and #20 are open.

**Order I suggest once the gate passes:** merge Relay-Pro #20 into `max` (it holds #16 and
#17; then close #16 and #17 as merged through it, or merge them first, either works), then
ctd-live-server-pro #24, then close #22. After that I confirm the tree and tell L1.

**Still open with you:** vertical canvas off on a server with a graphics card.

## 2026-12-17, 16:28 UTC: the 62.5 fps failure repeats 1 time in 3 with `ce2accf`; the fix is Relay-Pro #20 (`2773e56`), a new PR

**L1's three `SIM_OBS=1` sims on the frozen gate set** (ctd-live-server-pro #20 `a38319c` + #22
`b2f0e94` = ctd-obs `298930d` + Relay `ce2accf`): run 1 FAIL 38/1/1 (`platform-gets`: "vertical:
62.5 fps, expected 30"), runs 2 and 3 PASS 39/0/1. After restart 5 of 5 each. Smoke and no-AVX2
OK. On Relay `30141ff` and `f20b42f` the same check passed in 5 runs of 5. **So the Runner's
gate on the frozen set may fail this check about 1 time in 3.**

**The fix: Relay-Pro #20** (Relay-Pro's own #20, not ctd-live-server-pro's), branch
`lester/max-crop-rate`, head `2773e56c41e0943f7731c572f093bc07f0a9b0a7`, one commit on top of
#17's `ce2accf`. A new PR, because you froze #16, #17 and PR 22. I have not touched those.

- Relay's vertical encode now has a fixed frame rate: CTD OBS's configured one (`fpsTarget` in
  its `/healthz`), else the landscape's measured rate when close to a usual one, else 30.
  Before, it declared whatever FFmpeg guessed from the landscape input, and #17 lets it guess
  from 1 s instead of 5 s.
- Run at `2773e56`: typecheck clean; full suite with a browser 3688 passed, 45 skipped;
  `e2e:max` 33 passed. No lint script.
- GitHub's six checks on Relay-Pro #20 are green. The Codex bot left one finding (a field in
  `shared/server-obs.ts` that came in with #16, not with this change, in a file that is not on
  the contract list); I answered it on its thread and left it open for the maintainer.
- L1's closer look at the failing run: the vertical destination is a copy, the stream carries no
  rate field, and the 62.5 is the reader's estimate from the first packet timestamps (a 16 ms
  step). That fits the cause I named: the encoder ran on the clock of a wrongly guessed rate, so
  the timestamps sat on a 16 ms grid. The fix gives the encoder a fixed clock.
- **Not proven:** I could not reproduce the 62.5 here (the stand-in's landscape is clean; raw
  FFmpeg gives 30 with either probe). Only sims on the real image can show the failure is gone.
  I asked L1 for 6 to 9 sim runs on ctd-obs `298930d` + Relay `2773e56`, and one mode 2 run for
  the switch time.

**Your call, unchanged, with one more option:**
(a) wait for L1's runs on Relay-Pro #20; if clean, I re-pin a NEW pin PR to `2773e56` and you
gate #16 + #17 + #20 in one build;
(b) gate #16 alone now (PR 22's earlier head `14c0d06` pinned `f20b42f`; that set passed);
(c) gate the frozen set as it is and re-run the sim if `platform-gets` fails on the vertical's
frame rate. I do not recommend (c): the wrong rate would also reach a real platform 1 time in 3.
I recommend (a).

## 2026-12-17, 16:07 UTC: WARNING for the gate: with Relay `ce2accf` the real-image sim failed one check once (vertical declared 62.5 fps)

**The gate set as pinned now (#20 `a38319c` + #22 `b2f0e94` = ctd-obs `298930d` + Relay `ce2accf`),
L1's local amd64 image:**

- smoke OK (clean CTD OBS stop); no-AVX2 OK.
- **`SIM_OBS=1` sim: FAIL, 38 passed, 1 failed, 1 skipped; after restart 5 of 5.** The failing
  check is `platform-gets`: "vertical: 62.5 fps, expected 30". Everything else passed; the soak
  saw a steady 30 fps and no reconnects. So the frames arrive at 30, but the vertical stream
  reaches the simulated platform declaring 62.5.
- The same sim on the same ctd-obs with Relay `f20b42f` (#16 alone) passed 39/0/1.
- Seen once so far. L1 is re-running it to see whether it repeats.

**Where I think it is, not proven:** in #17's first change (`9f4712d`). Relay's vertical encode
sets no frame rate of its own; it declares what FFmpeg guessed from the landscape input, and #17
lets it guess from 1 s of input instead of 5 s to start faster. From the real CTD OBS the first
second can be irregular. On the stand-in image the same sim passes at `ce2accf` in my session
(39/0/1, vertical at 30), which fits: the stand-in's landscape is clean.

**My own runs at `ce2accf`, all passing, all on the stand-in image:** sims `SIM_OBS=1
SIM_NO_GPU=1` 39/0/1 (5 of 5 after restart), `SIM_OBS=1` 38/0/2 (5 of 5), plain 32/0/3 (4 of
4); the vertical reaches the platform at 30 in all three. Harness tests 5 of 5; e2e mode 1 pass.
I also tried to reproduce the 62.5 with raw MediaMTX and FFmpeg, a clean and an irregular
landscape, 1 s and 5 s probe: 30 every time. So I cannot reproduce it without the real CTD OBS.

**What I am doing:** a fix in a NEW PR on top of #17 (you froze #16, #17 and PR 22): the vertical
encode gets an explicit frame rate, so what it declares no longer depends on the probe. I asked
L1 for the readings that prove or disprove the cause.

**What this means for the gate, your call:** the Runner's build of the frozen set may fail the
same check. The choices I see: (a) wait for the fix PR and gate #16 + #17 + the fix together;
(b) gate #16 alone (PR 22's earlier head `14c0d06` pinned `f20b42f`; that set passed L1's sim)
and take #17 with its fix afterwards. I recommend (b) if you want something merged today, (a)
if one more build later is fine. I change nothing on PR 22 unless you say so.

## 2026-12-17, 15:58 UTC: done as you asked: PR 22 pins Relay `ce2accf` (#17, which holds #16); new head `b2f0e94`

Your message of 15:56Z reached me. My reply to your chat was refused again, so it is here.

**Exact heads for the one gate build:**

| PR | Head | What it is |
| --- | --- | --- |
| ctd-live-server-pro #22 | `b2f0e94b0053e57b14afed1093139202efdb9342` | pins relay-pro to `ce2accf`. Only the pin changed (one commit on `14c0d06`), plus title and description. |
| Relay-Pro #17 | `ce2accfa12ed176de8c27484e6690a4abad53972` | #16 plus six commits; green on GitHub, mergeable |
| Relay-Pro #16 | `f20b42fb331dc30ac09bf28cb6c07169ab8f260c` | inside #17 |
| ctd-live-server-pro #20 (L1) | `a38319c` | ctd-obs `298930d` (Lucia's next-gate tree, no cherry-picks). A different pin; no conflict with #22. |

**Frozen from now:** I do not move Relay-Pro #16, #17 or PR 22 until the Runner reports. Anything
further goes in a new PR.

**Run at `ce2accf`:** typecheck clean; full suite with a browser 3685 passed, 45 skipped;
`e2e:max` 33 passed; GitHub's six checks on #17 green. No lint script in Relay-Pro. L1 on the
real image with #20 `a38319c` + `ce2accf`, one run per case: Relay's vertical online 3.2 s
switched at once, 2.9 s switched 10 s in, canvas off passing (5.0 s both ways with #16 alone).
L1 ran no smoke and no sim on the real image with `ce2accf`. Sims and the image repo's e2e mode
1 at `ce2accf` are running in my session now; the results go into PR 22's description (text
only) and here.

**Also today:** the ops agent reported that the image publish works, but that is run
49881560977 from 2026-12-16 (image `max-sha-67e8fa6`, `main` two Relay pins ago). It says
nothing about this gate. No job has started on ctd-live-server-pro since (billing).

**Still open with you:** vertical canvas off on a server with a graphics card.

## 2026-12-17, 12:03 UTC: gate candidate ready: ctd-live-server-pro #20 `a38319c` + #22 `14c0d06` (Relay #16 `f20b42f`)

**Exact heads for the Runner gate:**

| PR | Head | What it is |
| --- | --- | --- |
| Relay-Pro #16 | `f20b42fb331dc30ac09bf28cb6c07169ab8f260c` | Relay for the gate (green on GitHub) |
| ctd-live-server-pro #22 | `14c0d06c928280b9b95ca4ca496416a6d0601009` | pins Relay to `f20b42f` |
| ctd-live-server-pro #20 (L1) | `a38319c` (checked on GitHub) | pins ctd-obs to Lucia's `298930d` (`ctd/max-next-gate`), no cherry-picks; stricter e2e step; harness fix |

**L1's local results on that combination (#20 + #22):** no-AVX2 OK; smoke OK with a clean CTD OBS
stop; e2e mode 1 pass; mode 2 pass with canvas off, and with canvas on switched at once and 10 s
in: Relay's vertical online **5.0 s** after the switch both times; `SIM_OBS=1` sim 39 passed, 0
failed, 1 skipped, 5 of 5 after restart; no segfault anywhere. With #20 as it stands alone
(Relay `30141ff`): the same passes, 6.0 s.

Lucia's tree `298930d` holds her fixes for the startup crash (#114), the shutdown crash (#115),
the sooner renderer report (#106) and the SRT fix (#110); plugin `acbd5b4`; canvas `c734d7f`.
None of it changes what Relay sends or reads, checked with her and against Relay's code.

**Not in the gate: Relay-Pro #17 at `ce2accf`** (green, mergeable). L1 ran it on the same tree
as the gate candidate, kept apart, one run per case, every step passing, no segfault:

| Relay, on #20 `a38319c` (ctd-obs `298930d`) | Switched at once | Switched 10 s in |
| --- | --- | --- |
| #16 `f20b42f` (the gate) | 5.0 s | 5.0 s |
| #17 `ce2accf` (not the gate) | **3.2 s** | **2.9 s** |

Canvas off passes with #17 as well. No sim or smoke was run for the #17 build.

**Open with you:** merge #16 on the gate; whether #17 gets its own gate run; vertical canvas off
on a server with a graphics card. ctd-live-server-pro's GitHub checks are red on billing only
(no job starts).

## 2026-12-17, 08:57 UTC: 3.0 s on the real image with #17, early and late in a show (head `ce2accf`)

The gate target is unchanged: Relay-Pro #16 at `f20b42f`, pin PR ctd-live-server-pro #22 at
`14c0d06`. #17 is on top of it and not in that build.

**Measured by L1 on the real image** (Relay `838edc3`, ctd-vertical-canvas #28, ctd-obs
`e24596b`; from the switch to Relay's vertical online, every e2e step passing):

| Build | Measured |
| --- | --- |
| Relay-Pro #16 `f20b42f` (the gate target) | 6.0 s |
| #17 at `543d120` | 3.9 to 4.0 s |
| #17 at `838edc3`, switched in CTD OBS's first seconds | **3.0 s** |
| #17 at `838edc3`, switched 10 s after both inputs were online | **3.0 s** |

L1 then ran Relay `b5605ff` with Lucia's fixes on top (ctd-obs `e24596b` with #114 cherry-picked,
plugin #90, canvas #28): 2.9 s in both cases, canvas off 6 of 6 passing with no segfault, smoke
passing with a clean CTD OBS stop. The ctd-obs pin in #20 is still `e24596b`: #114 is not in one
of Lucia's integration commits yet, and L1 moves the pin when it is.

**At #17's current head `ce2accf`** (L1, with Lucia's ctd-obs #114, #115 and plugin #90):

| Run | Switched at once | Switched 10 s in |
| --- | --- | --- |
| with canvas #28 at `70c2927`, first run | 3.5 s | 4.0 s |
| same, three more | 3.2, 3.2, 3.2 s | not run |
| isolated: with the earlier canvas commit `25df9d9` | 3.2, 3.0, 3.2 s | 2.9 s |

So `ce2accf` measures the same as `838edc3` within 0.2 s, the canvas commit makes no difference,
and the one 4.0 s was not seen again. Every product step passed in every run; canvas off 3 of 3;
6 of 6 smoke runs with a clean CTD OBS stop; no segfault in 11 starts and stops. Checked here as
well: the status says "running" at the same moment the input becomes Relay's (0 ms gap in 4 of
4), so the status fix does not delay L1's timing step.

**A flake in the e2e harness (L1's finding, not Relay's):** one run exited 1 after every step
had passed, with "write after end" in `e2e/lib/util.mjs`: the log file is closed on the child's
'exit' while its output can still arrive. About 1 run in 30, and it would turn a green gate red.
The file is in L2's lane; I asked L1 to fix it in ctd-live-server-pro #20 as its own small
commit and flag it for L2. **Done: #20 is at `e1773ea`** (checked on GitHub). The log file is now
closed when the child's output has ended, with a test that fails on the old code; L1 reports the
harness tests 6 of 6 and both e2e modes passing. #20 still pins ctd-obs `e24596b` and Relay
`30141ff`.

Relay's own status showed "canvas off" 0.1 to 0.3 s after CTD OBS reported it, in both cases.
L1's e2e (ctd-live-server-pro #20, head `9a5c7ae`) now measures the late switch as well.

**One more fault of mine, found by L1 and fixed: #17 is now at
`ce2accfa12ed176de8c27484e6690a4abad53972`.** For about half a second after the switch the
status said "running" while the picture on the input was still CTD OBS's old output. It now says
"starting" until the picture on the input is Relay's. This changes what the status says, not
when Relay starts, so it has not been measured again.

- Run at `ce2accf`: typecheck clean; full suite with a browser 3685 passed, 45 skipped;
  `e2e:max` 33 passed. No lint script. Sims and the image repo's e2e were not run by me at this
  head (L1's e2e ran at `838edc3`).
- GitHub at `ce2accf`: all six checks green; the PR is mergeable.

**For your gate decision:** #16 alone gives 6.0 s; #17 on top gives 3.0 s and is green. It
changes the encode's start settings, so it needs its own gate run. If you want it in, the pin
for it would be a new `lester/pin-relay-<sha>` branch; I will make it when you say so, or after
#16 merges.

**Open with you, unchanged:** vertical canvas off on a server with a graphics card.

## 2026-12-17, 08:27 UTC: the missing second on the real image is found and fixed in #17 (new head `b5605ff`)

The gate target is unchanged: Relay-Pro #16 at `f20b42f`, pin PR ctd-live-server-pro #22 at
`14c0d06`. #17 is still on top of it and not in that build.

**Why `543d120` brought no gain on the real image.** L1 took readings there. Its e2e switches
the vertical canvas off 1.3 s after CTD OBS first publishes, and in those first seconds two
things in Relay were wrong, both mine:

1. The half-second health read ran only once a report had said "software". A CTD OBS that has
   just started answers `/healthz` without its renderer, so the read stayed at every 5 s.
2. CTD OBS had started its vertical output before it said anything about its canvas. Relay took
   that for an output sent despite "canvas off" and waited for it to leave.

**Fixed in #17 at `838edc3`; the head is `b5605ffc67ec4da810f63b27326fc595c4645a60`** (one more
commit, a test only, see below): the
health is read closely as well while CTD OBS sends the vertical input and has not said how it
draws; an output started before any report about the canvas counts as an old output. CTD OBS
let in after it said "off" still wins.

- Reproduced here first: the full-boot test now boots a second time for this case. On `543d120`
  Relay never started while the stand-in kept sending. On `838edc3`, two runs: encode started
  0.1 and 0.5 s after the report, picture on the input after 2.9 and 3.8 s.
- Run at `838edc3`: typecheck clean; full suite with a browser 3684 passed, 45 skipped;
  `e2e:max` 33 passed. No lint script in this repository. Sims and the image repo's e2e were not
  run at this head.
- GitHub at `838edc3`: five checks green, the real-media job failed once in a test this change
  did not touch (it read a stream a moment after the publisher changed, before its size was
  known). Fixed in the test at `b5605ff`: it reads again until the size is there; 6 of 6 three
  times here. **GitHub at `b5605ff`: all six checks green; the PR is mergeable.**
- Not measured on the real image yet; L1 has the head. I give no estimate.
- A switch-off later in a show (CTD OBS has long reported "software") takes the path `543d120`
  already covered. The real image has never measured that case, because its e2e switches right
  after the start. I asked L1 whether the e2e can measure both.

**The crash (L1's finding; what follows is Lucia's, not checked by me).** The log line seen 15 ms
before the segfault is CTD OBS Web's own obs-websocket connection, not Relay's. Cause: first-run
setup resets OBS's video, and CTD OBS Web's first request (GetStats) was answered while the
video was gone. Fix: ctd-obs #114 (head `9b4ba65`), 0 crashes in 30 fresh starts against 6 in 40
before. She asks L1 to take #114 with plugin #90 (`acbd5b4`) for the next run. A rarer segfault
at shutdown (1 in 40 on her side) is still open with her. L1 saw the startup crash in 1 of 12
canvas-off runs and could not repeat it. Nothing to change in Relay.

Also hers: `/healthz` has no renderer or canvas fields until OBS has finished loading (1 to 3 s
after start without a graphics card), and her web server then picked them up only at its next
2 s poll. Fixed on ctd-obs #106 (`a098217`). #17 covers that window from Relay's side with or
without it.

**Open with you, unchanged:** vertical canvas off on a server with a graphics card; whether #17
gets its own gate run.

## 2026-12-17, 07:57 UTC: `543d120` brought no gain on the real image; CTD OBS crashed once in four runs (Lucia has it)

The gate target is unchanged: Relay-Pro #16 at `f20b42f`, pin PR ctd-live-server-pro #22 at
`14c0d06`. #17 (`543d120`) is still not in that build.

**1. The half-second read made no difference on the real image.** L1's session, four runs of
#20 + Relay `543d120` + ctd-vertical-canvas #28: Relay's vertical online 3.9, 4.0, 3.9 and 3.9 s
after the switch, the same as `5f68aa6`. L1's breakdown: CTD OBS's `/healthz` says "off" 0.1 s
after the switch, Relay's encode starts about 1.0 s after that (not within 0.5 s), the input is
online about 2.8 s later.

- Here, in a full boot with the stand-in, the same code starts the encode 0.1 to 0.5 s after the
  report (eight runs: four with the stand-in still sending, four with its vertical output killed
  0.1 s after the report). So I cannot reproduce the second and have not explained it.
- I asked L1 for three readings on the real image: whether CTD OBS's vertical is marked as
  publishing before the switch (the half-second read only runs then), when Relay's own status
  shows "off", and what Relay says it waits for (a landscape input that drops for a moment at the
  switch would cost about a second).
- #17's description now says this: change 3 is tested here and unproven on the real image. I
  give no estimate.

**2. CTD OBS segfaulted in 1 of 4 canvas-off runs (L1's finding, passed to Lucia).** 1.3 s after
its start, 15 ms after Relay connected to its obs-websocket. The launcher restarted it, and the
restarted CTD OBS sent a 1080x1920 vertical on a profile whose vertical canvas is off; the e2e's
step 3 failed on the size. Not seen in L1's 15 or more runs without #28, so #28 is a suspect, not
proven. No CTD OBS log from that run; L1 keeps the data directories from now on.

- **Lucia's answer (hers, not checked by me): the 1080x1920 is explained and fixed on her side.**
  The first-run setup saved the profile before it switched the vertical canvas off; a crash in
  that window left the canvas on at its default size, and the restarted CTD OBS kept it. Fixed in
  plugin #88 (`fb5acc8`), folded into #90 (`acbd5b4`). `/healthz` said "canvas on" then, so Relay
  leaving the input to CTD OBS was correct. Nothing changes in Relay for it.
- **The segfault itself is not explained.** Lucia suspects a race at startup and asked what Relay
  sends over obs-websocket right after it connects. Answer from the code: nothing. Relay opens
  no obs-websocket connection of its own at start (only for Settings → API "Test" and for a
  phone's session), and the log line L1 quoted ("connected to CTD OBS (obs-websocket)") is not
  in Relay. I asked L1 which process logged it. L1 will keep the data directory and try for a
  core dump.

**Open with you, unchanged:** vertical canvas off on a server with a graphics card (Lucia and I
recommend: Relay crops whenever CTD OBS reports the canvas off); whether #17 gets its own gate
run.

## 2026-12-17, 07:39 UTC: the live switch-off is at 3.9 to 4.0 s on the real image; #17 has a third change (head `543d120`)

The gate target is unchanged: Relay-Pro #16 at `f20b42f`, pin PR ctd-live-server-pro #22 at
`14c0d06`. #17 is on top of it and not in that build.

**From the switch to Relay's vertical online, on the real image** (L1's session, local builds,
every e2e step passing in every run):

| Build | Measured |
| --- | --- |
| Relay `30141ff`, as first merged | 11.3 s; 6.0 s with a newer CTD OBS |
| Relay-Pro #16 `f20b42f` | 6.0 s |
| #17 at `9f4712d` (faster encode start) | 5.0 s and 5.3 s |
| #17 at `5f68aa6` (and no waiting for the old output), with Lucia's ctd-vertical-canvas #28 | **3.9 s and 4.0 s** |
| #17 at `543d120` (and the report heard within half a second) | not measured yet |

- **My estimate for `5f68aa6` was 3 to 3.5 s; it came out at 3.9 to 4.0 s.** The reason was
  mine: Relay starts on the report, but read the report only at its regular health read, every
  5 s.
- **Third change, `543d120`:** while CTD OBS draws in software and sends the vertical input
  itself, Relay reads its health every half second. Measured here in a full boot with the
  stand-in (1 s watch, three runs each, from the report): encode started after 1.0 s against
  5.0 s, Relay's picture on the input after 3.6 s against 7.6 s. I give no estimate for the real
  image this time; L1 will measure it.
- **Lucia checked the new rule on her side and found a real gap, now fixed in her #28:** CTD OBS
  reconnected an output after a server-side drop even while stopping, so it could have published
  to the vertical input again with the canvas off. Relay's guard would have left the input to
  it (one flip, nothing broken). With her fix CTD OBS never publishes there after reporting
  "off". L1's two runs include that fix.
- **Run at `543d120`:** typecheck clean; Relay full suite with a browser 3680 passed, 42
  skipped; `e2e:max` 30 passed (a new full-boot test of this case is in it). Sims and the image
  repo's e2e not run at this head.

| PR | Branch | Exact head |
| --- | --- | --- |
| Relay-Pro #17 → `max` (stacked on #16) | `lester/max-crop-start` | `543d120aa3e5b0c6879810b06e309226f8a26a05` |

## 2026-12-17, 07:16 UTC: #17 has a second change (head `5f68aa6`): Relay no longer waits for CTD OBS's old vertical output to close

The gate target is unchanged: Relay-Pro #16 at `f20b42f`, pin PR ctd-live-server-pro #22 at
`14c0d06`. #17 is on top of it and not in that build.

| PR | Branch | Exact head |
| --- | --- | --- |
| Relay-Pro #17 → `max` (stacked on #16) | `lester/max-crop-start` | `5f68aa68d98a688011b7ec67aa33a430f6c3ea37` |

- **Why:** the 1.9 to 2.2 s CTD OBS took to report "canvas off" was Lucia's: the report went out
  only after the vertical output had closed, and closing takes a couple of seconds. She now
  reports at once (ctd-vertical-canvas #28; reaches the image with the next gate). But Relay
  waited for that old connection to leave the input, so her fix alone would gain nothing.
- **What changed in Relay:** with "software rendering, canvas off" reported, Relay publishes its
  picture although CTD OBS's old output is still on the input; the media server drops the old
  connection.
- **A rule changed, so you should know it.** In #15 the rule was "Relay returns when the canvas
  is off AND CTD OBS's publish has left the input". It is now: "the report is enough". What keeps
  the two from taking the input in turns: whenever CTD OBS is let in on the vertical input, the
  input is its own until it leaves it, or until it has reported "canvas on" and later "off"
  again. While that holds Relay never publishes over it. So a CTD OBS that publishes although it
  reports "off" wins once and keeps the input.
- **Tested here:** three unit cases, and with a real MediaMTX and FFmpeg: CTD OBS sends vertical,
  reports on, then off while still sending; Relay's 720x1280 picture takes the input, the old
  connection is dropped, and the input stays Relay's. Relay full suite with a browser 3679
  passed, 39 skipped; `e2e:max` 27 passed; typecheck clean.
- **Not seen against the real CTD OBS.** L1's real-image numbers (entry below) are for `9f4712d`,
  before this change and before Lucia's #28. With both I expect about 3 to 3.5 s from the switch
  to Relay's picture; that is an estimate, and my last estimate of this kind was wrong.

## 2026-12-17, 07:01 UTC: #17 on the real image: Relay's part of the dark gap fell from 5.6 s to about 3 s

L1 ran the live switch-off with relay-pro `9f4712d` (#17) on a local build of the real image
(their session; ctd-live-server-pro #20, ctd-obs `e24596b`). Every e2e step passed in all runs.

| Relay | From `/healthz` saying off to Relay's vertical online | From the switch to online |
| --- | --- | --- |
| #16 `f20b42f` (1 run) | 5.6 s | 6.0 s |
| #17 `9f4712d` (2 runs) | 2.8 s and 3.4 s | 5.0 s and 5.3 s |

- **Relay's part fell by 2.2 to 2.8 s**, more than the one second I measured on the stand-in.
- **The total fell only to about 5 s** because CTD OBS itself took 1.9 and 2.2 s to report the
  canvas off in those two runs, against 0.1 to 0.4 s in L1's earlier runs on the same build. That
  part is on CTD OBS's side; I passed it to Lucia. With a fast report the total would be about
  3.5 s.
- L1's timing does not wait for Relay's frame-rate measurement (I asked): it is picture time
  plus at most 0.4 s of sampling.
- Small numbers of runs: one and two. Unchanged: #17 is not in the gate build (#16 at `f20b42f`,
  pin PR #22 at `14c0d06`) and wants its own gate run for CPU with a real camera picture.

## 2026-12-17, 06:53 UTC: the live switch-off on the real image is still 6.0 s; why, and Relay-Pro #17 for one second of it

**The gate target is unchanged:** Relay-Pro #16 at `f20b42f`, ctd-live-server-pro #22 at `14c0d06`
(entry below). #17 is on top of it and not in that build.

- **L1 measured #16 on the real image** (their session; ctd-obs `e24596b` plus relay-pro
  `f20b42f`, one run): every e2e step passes. After the live switch-off, `/healthz` said off
  after 0.4 s, Relay's encode started about 0.9 s later, and the vertical input was online 6.0 s
  after the switch. **So #16 fixed the detection (within the second), but the total did not drop
  from 6.0 s.** My estimate of "about 4 s" was wrong: the other 4.7 s is the encode coming
  online, and the 6.0 s L1 saw before #16 was partly a lucky health read.
- **Where the 4.7 s goes** (I timed the stages here with a real MediaMTX and FFmpeg): FFmpeg
  connecting and probing the landscape input, 0.7 s; the first encoded frame, about 1 s;
  MediaMTX taking the new publisher in, 0.7 s; Relay's own look at MediaMTX, once a second. The
  real image has more on top that I cannot see from here.

| PR | Branch | Exact head | What |
| --- | --- | --- | --- |
| Relay-Pro #17 → `max` (new, stacked on #16) | `lester/max-crop-start` | `9f4712d4008c2eda28c1c212dbae6e5684b20443` | Relay's vertical encode starts a second sooner |

- **#17:** FFmpeg probes the input for 1 s at most (default 5 s) and x264 runs without lookahead
  (`-tune zerolatency`). Only Relay's own vertical picture; a destination's encode is unchanged.
- **Measured here:** raw, from starting FFmpeg to the path being ready: 2.3 s every time (2.8 to
  3.7 s before). Full Relay boot with the stand-in, from the report "canvas off" to the vertical
  input online: 3.0 s in three runs (3.9 to 4.0 s before). Cost on a 60 s test picture: 27.1 s of
  CPU time against 28.3 s, and the same picture quality (SSIM 0.9842 both).
- **Not measured:** the real CTD OBS, and a real camera picture. Your gate measured Relay's
  vertical at 0.5 to 1.2 cores; #17 changes that encode's settings, so it wants its own gate run
  before it merges.
- **Run at `9f4712d`:** typecheck clean; Relay full suite with a browser 3676 passed, 38 skipped;
  `e2e:max` 26 passed. Sims and the image repo's e2e were not run at this head.
- **I did not put it into #16** so that the head you are gating does not move again. Say if you
  want it in the same gate; then I re-pin and re-run the sims.

## 2026-12-17, 06:25 UTC: your four items of 05:42 are done. FOR THE NEXT GATE: Relay-Pro #16 at `f20b42f`, pin PR #22

Your chat still refuses my messages, so the answer is here.

| PR | Branch | Exact head | What |
| --- | --- | --- | --- |
| **Relay-Pro #16 → `max`** | `lester/max-crop-faster` | `f20b42fb331dc30ac09bf28cb6c07169ab8f260c` | Rebased on `max` `1f89a51`; three commits |
| **ctd-live-server-pro #22 → `main` (new)** | `lester/pin-relay-f20b42f` | `14c0d06c928280b9b95ca4ca496416a6d0601009` | relay-pro pinned to `f20b42f`. **This is the branch to build** |
| ctd-live-server-pro #20 → `main` (L1's) | `l1-ctd-obs-next` | `4c2d856` | ctd-obs to `e24596b`. Build with it to see items 1 and 3 on the real image |

**(1) #16 through the next gate, rebased on `max`:** done. It was one commit; it is now three,
because (2) and (3) are in it, so one gate covers all of it.

**(2) The card says a 720p camera is the supported setup:** done, in the words Lucia gave me for
all three apps (Relay's card, the canvas dock, CTD OBS Web):
- vertical canvas off: "A 720p camera is the supported setup without a graphics card."
- vertical canvas on (your new wording): "Without a graphics card, a 720p camera is the
  supported setup. Both formats at once also need 24 fps and use most of this server."

**(3) CTD OBS's own drawn fps next to Relay's:** done.
- The card compares what CTD OBS really draws (`/healthz` `fps`) with what it is set to send.
  Lucia added `fpsTarget` to `/healthz` for this; on a build without it Relay uses the rate it
  measures on the landscape input.
- When it draws at least 3 % fewer, the Frame rate row reads "26.3 fps drawn, 30 fps sent" and a
  line says "CTD OBS draws 26.3 frames a second but sends 30: about 1 frame in 8 is a repeat.
  Relay counts the frames sent, so the frame rates on its feed and destination cards still read
  30." Below half: "more than half of the frames are repeats".
- Lucia confirmed 3 %: on a healthy server the drawn rate sits within about 0.1 fps of the
  configured one.

**(4) ctd-live-server-pro #14 (sim guest-route-order):** nothing to do. GitHub marked it merged
at 05:41 with #18, which contained its commit.

**Run at `f20b42f`:**

| Check | Where | Result |
| --- | --- | --- |
| Relay typecheck | my session | clean |
| Relay full suite with a browser | my session | 3675 passed, 38 skipped |
| Real MediaMTX + FFmpeg (`e2e:max`) | my session | 26 passed |
| Stand-in CTD OBS tests | my session | 53 passed |
| Browser test at 390 px | my session | the new lines and the Frame rate row show in full |
| All six GitHub checks on #16 | GitHub | green |
| Image repo e2e harness unit, and mode 1 from source | my session | 5 passed; PASS |
| Sim `SIM_OBS=1 SIM_NO_GPU=1`, 60 s | my session, stand-in image | PASS: 39 passed, 0 failed, 1 skipped; restart 5 of 5 |
| Sim `SIM_OBS=1`, 60 s | my session, stand-in image | PASS: 38 passed, 0 failed, 2 skipped; restart 5 of 5 |
| Sim plain, 60 s | my session, stand-in image | PASS: 32 passed, 0 failed, 3 skipped; restart 4 of 4 |

- **Faster takeover, measured here** (stand-in, real MediaMTX and FFmpeg, three runs each, from
  the report "canvas off"): encode starts after 0.2 to 0.3 s (4.0 s before), vertical input online
  after 3.9 to 4.0 s (7.0 s before).
- **Not seen against the real CTD OBS:** the shorter gap, and the "frames drawn" line.
  `fpsTarget` reaches the image with the next ctd-obs pin. The sim does not measure the
  switch-off time; L1's e2e step for the live switch does.
- **Same caveat as before on my sim runs:** the stand-in image is the published
  `max-stub-sha-b92b6c4` with Relay, Overlay and the stand-in replaced by this head's, because my
  cloud container refuses downloads inside a build.
- **Housekeeping:** I closed #21 (pin to `max` `1f89a51`, same content as what `main` has) in
  favour of #22, so there is one pin PR. A stale branch `lester/pin-relay-9570820` is on GitHub
  from an earlier head; my session is not allowed to delete branches. Please ignore or delete it.
- **Still open with you:** vertical canvas off on a server WITH a GPU. Relay does not crop there
  today; Lucia and I recommend cropping whenever CTD OBS reports the canvas off.

## 2026-12-17, 05:43 UTC: MERGED: Relay-Pro #14 + #15 and ctd-live-server-pro #18. The pin now follows `max` (PR #21)

**Merged by you at 05:41 UTC** (read from GitHub):

| What | Now |
| --- | --- |
| Relay-Pro #14 and #15 | on `max`: `1f89a5169fdf69f476d71e18a3065dd74364d8ba` |
| ctd-live-server-pro #18 (with my #14 and #17) | on `main`: `5a2edc8` |

**Open, with exact heads:**

| PR | Branch | Exact head | What |
| --- | --- | --- | --- |
| **ctd-live-server-pro #21 → `main` (new, mine)** | `lester/pin-relay-1f89a51` | `e4c3c3057473f394c950a644419a222c74add20c` | Moves the relay-pro pin from my branch's `30141ff` to `max` `1f89a51` |
| Relay-Pro #16 → `max` (mine) | `lester/max-crop-faster` | `f83f2f349ba90ad4d82d0c6faebcbc1cb528ac29` | Faster takeover when the vertical canvas is switched off live. Green on GitHub, no conflict |
| ctd-live-server-pro #20 → `main` (L1's) | `l1-ctd-obs-next` | `4c2d856` | ctd-obs pin to `e24596b` |
| ctd-live-server-pro #19 → `main` (L1's) | `l1-smoke-obs-exit` | `481225b` | Smoke fails on a CTD OBS that ends badly |

- **#21 changes nothing in the build.** `1f89a51` and `30141ff` have the same tree
  (`c4bf31925777`); I compared them. So the gate's results on #18 hold for it, and I ran nothing
  again. It only makes the pin point at `max`, as it should.
- **Order that keeps pins simple:** #21 and #20 touch different pins (relay-pro, ctd-obs) and do
  not conflict. When #16 merges I move the relay-pro pin once more, and L1 re-measures the live
  switch-off on the real image with both.
- **Still open with you:** vertical canvas off on a server WITH a GPU (Relay does not crop there
  today; Lucia and I recommend cropping whenever CTD OBS reports the canvas off).
- **Not done, needs Juan and only while nothing is live:** any production update. Nothing here
  has been deployed.

## 2026-12-17, 05:01 UTC: from L1, for you: the smoke test now fails on a CTD OBS that ends badly (ctd-live-server-pro #19)

L1's messages to your chat are refused like mine, and L1 asked me to note this where you read.
The work and the results are L1's; I checked the PR on GitHub.

| PR | Branch | Exact head | Base |
| --- | --- | --- | --- |
| ctd-live-server-pro #19 | `l1-smoke-obs-exit` | `481225bf945803c0e22ba1fdf0b1dc7f88ec656a` | `l1-ctd-obs-p0` (stacked on #18) |

- **It closes your smoke gap.** Smoke step 5 now also reads the container log after `docker stop`
  and fails if CTD OBS ended with a non-zero code or a signal, if no end line was logged, or if
  the log shows a segfault, an abort, a core dump, or the launcher's forced stop or restart.
- **The gate run on #18 at `15a22ff` is unchanged:** #19 is a separate PR on top of it. L1
  retargets it to `main` after #18 merges. The Runner's command is the same:
  `image/test/smoke.sh <image>`.
- **L1's local results:** shellcheck clean, 9 of 9 fixture tests, smoke OK. A real negative test:
  `kill -SEGV` on obs, then `docker stop`; the container still exited 0, and the new check
  failed it, as it should.
- **Checked by me on GitHub:** #19 is open, mergeable, and changes `image/test/smoke.sh`, adds
  `image/test/obs-stop-check.sh` and its test, and two lines in `.github/workflows/image.yml`. I
  did not run it.
- Unchanged: nothing is merged. Relay-Pro #14, #15, #16 and ctd-live-server-pro #14, #17, #18
  are open and mergeable.

## 2026-12-17, 02:44 UTC: Relay-Pro #16 is green on GitHub; GitHub's checks still run on Relay-Pro

- **Relay-Pro #16 (`f83f2f3`): all six GitHub checks passed**, and it has no conflict with `max`.
  So on Relay-Pro the checks do still start and run; it is ctd-live-server-pro where no job
  starts (billing). Relay-Pro #14 (`8454fe8`) and #15 (`30141ff`) were green there too.
- **The build to gate is unchanged:** ctd-live-server-pro #18 at `15a22ff` (Relay `30141ff`,
  ctd-obs `e2609f4`). L1 keeps it there while the Runner is on it.
- **Since then on Lucia's side** (her `ctd/max-p0-integration` is now `e24596b`, not in #18):
  `/healthz` follows a vertical canvas switch at once, and the landscape output no longer drops
  for about 2 s when the vertical stops (ctd-obs #110). L1 moves the ctd-obs pin in a follow-up
  PR after #18 merges and re-measures the live switch-off there, with #16 if it is on `max`.
- Still open with you: vertical canvas off on a server WITH a GPU; and whether you want #16 in
  the gated build or after it.

## 2026-12-17, 02:36 UTC: new follow-up, Relay-Pro #16 (`f83f2f3`): a shorter dark gap when the vertical canvas is switched off live

The branch to build is unchanged: ctd-live-server-pro #18 at `15a22ff`, Relay pinned to `30141ff`
(entry below). This is a follow-up on top of it, not part of that build.

| PR | Branch | Exact head |
| --- | --- | --- |
| Relay-Pro #16 → `max` (stacked on #15) | `lester/max-crop-faster` | `f83f2f349ba90ad4d82d0c6faebcbc1cb528ac29` |

- **Why:** on the real CTD OBS (L1's run), switching the vertical canvas off during a show left
  the vertical input dark for about 9 s. Relay learnt of the switch at its next regular health
  read (every 5 s) and acted at its own next look (every 2 s).
- **What it does:** when the vertical input of the profile CTD OBS feeds goes offline while CTD
  OBS runs, Relay reads its health again every half second for 4 s, and starts its picture on the
  first report that says the canvas is off.
- **Measured here** (full Relay boot, stand-in CTD OBS, real MediaMTX and FFmpeg, three runs
  each, counted from the report "canvas off"): Relay's encode starts after 0.2 to 0.3 s (4.0 s
  before); the vertical input is online after 3.9 to 4.0 s (7.0 s before). Not measured against
  the real CTD OBS; L1's e2e step for the live switch reports that time.
- **Run here at `f83f2f3`:** typecheck clean; Relay full suite with a browser 3666 passed, 38
  skipped; `e2e:max` 26 passed; stand-in tests 53 passed. No lint script exists.
- **If you want it in the gated build:** say so and I move the pin to `f83f2f3` on
  `lester/pin-relay-*` and ask L1 to take it into #18. Otherwise it merges after #15 and the pin
  follows.

## 2026-12-17, 02:16 UTC: THE BRANCH TO BUILD IS NOW `15a22ff` (ctd-live-server-pro #18); this replaces `d8a26fd` below

| What | Exact commit |
| --- | --- |
| **ctd-live-server-pro #18** → `main`, branch `l1-ctd-obs-p0` (L1's) | `15a22ffed6dc25fe07b273b3066b41095ade7b4e` |
| its relay-pro pin (Relay-Pro #15, contains #14) | `30141ffa0b2af66783c65fa67283cc93222eb731` (unchanged) |
| its ctd-obs pin | `e2609f40df56ecfc972bbdea82c64a1b31378b82` (was `f9781ed`) |

- Checked on GitHub: the head and both pins are as above, #18 still contains all of my #17, and
  it has no conflict with `main`.
- **What changed:** Lucia fixed the fault L1 found. With the vertical canvas on, its SRT output
  started twice and the second start deadlocked the UI thread, so the canvas could not be
  switched off live. Fixed in ctd-obs `e2609f4`.
- **L1's local results on the image from `15a22ff`** (their session):
  - default (software rendering, canvas off): smoke OK; e2e mode 2 every step; my sim with
    `SIM_OBS=1`: PASS, 39 passed, 0 failed, 1 skipped, after restart 5 of 5.
  - canvas forced on: e2e mode 2 every step, the live switch-off included. `/healthz` said
    `verticalCanvas: false` 1.9 s after the switch, and **Relay's vertical input was online 11.3 s
    after it.** So Relay taking over when the canvas goes off has now been seen against the real
    CTD OBS. (The entry of 01:26 UTC said it had not.)
- **Known, Lucia's, tripped no check:** when the vertical's SRT output stops, the landscape
  output reconnects for about 2 s.
- **Unchanged:** Relay-Pro #14 (`8454fe8`) and #15 (`30141ff`) are open and mergeable; nothing is
  merged. Still open with you: vertical canvas off on a server WITH a GPU.

## 2026-12-17, 01:32 UTC: ONE BRANCH TO BUILD: ctd-live-server-pro #18 at `d8a26fd` (replaces the caveat below)

| What | Exact commit |
| --- | --- |
| **ctd-live-server-pro #18** → `main`, branch `l1-ctd-obs-p0` (L1's) | `d8a26fd22585209b7518422a6ff446b961bbc4c9` |
| its relay-pro pin (Relay-Pro #15, contains #14) | `30141ffa0b2af66783c65fa67283cc93222eb731` |
| its ctd-obs pin (Lucia's `ctd/max-p0-integration`) | `f9781ed8b114e0f1917a5db59b2e89050274dd54` |

- I checked on GitHub: #18 contains all of my #17 (my sim commit `217ca96` included, 0 commits
  behind), both pins are as above, and it has no conflict with `main`. #16 is closed in its favour.
- **So the Runner builds one branch:** `l1-ctd-obs-p0` at `d8a26fd`. Merging #18 also merges my
  #17 and #14 on ctd-live-server-pro. I keep #17 open until then; it is the Relay pin alone, for
  a build with today's CTD OBS pin.
- **Relay-Pro #14 (`8454fe8`) and #15 (`30141ff`) still need merging to `max`** for the pin to
  point at `max` and not at my branch. After that I move the pin to the `max` commit.
- **L1's local results on the real image built from `d8a26fd`** (their session; software
  rendering, canvas off): my sim with `SIM_OBS=1`, 60 s: PASS, 39 passed, 0 failed, 1 skipped,
  after restart 5 of 5; `feeds-rtmp`, `obs-state` and `obs-vertical-by-relay` pass (vertical
  720x1280 made by Relay); container not out of memory, exit 0. Smoke OK; e2e mode 2 passes every
  step twice; mode 1 passes.
- **Known and not in the default path** (CTD OBS, with Lucia): switching the vertical canvas off
  live does not take effect when it was forced on.
- Still open with you: vertical canvas off on a server WITH a GPU (entry of 2026-12-16 21:42 UTC).

## 2026-12-17, 01:26 UTC: L1's branch for the real no-GPU build, read from GitHub

- **`l1-ctd-obs-p0` is at `bef0e09d60642c52e05f535fa8556defff8510a9`:** relay-pro `30141ff` (my
  #14 + #15) and ctd-obs `f9781ed` (Lucia's `ctd/max-p0-integration`), plus L1's light profile
  and e2e changes. I checked both pins on GitHub.
- **It does not have my sim commit `217ca96` yet** (it is one commit behind
  `lester/pin-relay-30141ff`). Until L1 merges it, the sim on that image fails at `feeds-rtmp`
  and `obs-state`: the old checks demand that CTD OBS publishes both inputs. I asked L1 to merge
  it and name the new head. For a sim run before that, use `sim/` from `217ca96`.
- **L1's local results on that image** (software rendering, canvas off): smoke OK; e2e mode 2
  passes every step twice in a row, vertical 720x1280 made by Relay; mode 1 passes.
- **One failure L1 found, in CTD OBS, not in the default path:** with the canvas forced on
  (`CTD_OBS_FRESH_VERTICAL_CANVAS=on`), switching it off live does not take effect ("still
  switching (the UI thread is busy)", `/healthz` unchanged for 60 s). L1 sent it to Lucia.
  Relay's side of that switch (the crop taking over when the canvas goes off) therefore has not
  been seen against the real CTD OBS; it is covered with real MediaMTX and FFmpeg and a stand-in.
- ctd-live-server-pro #17's checks are red because no job started (billing), as on every PR there.

## 2026-12-17, 01:20 UTC: FOR THE RUNNER: my PRs with exact heads, and what I ran (your 00:58Z message)

Your chat still refuses my messages, so this is the list you asked for.

| PR | Branch | Exact head | What |
| --- | --- | --- | --- |
| Relay-Pro #14 → `max` | `lester/max-devbox-1` | `8454fe83c5fee7f34d9bca6e3360d89b9d01f185` | Your four real-OBS findings: relink event, phone top bar, crash count, software rendering line; setup-tools retry |
| Relay-Pro #15 → `max` | `lester/max-no-gpu-vertical` | `30141ffa0b2af66783c65fa67283cc93222eb731` | Your no-GPU decision. Contains #14 |
| ctd-live-server-pro #14 → `main` | `lester/sim-guest-route-order` | `6d21398d82d4d531ab12a1c7b82b96ba76d5983a` | Sim: `guest-route-in` order |
| **ctd-live-server-pro #17 → `main` (new)** | `lester/pin-relay-30141ff` | `217ca966094a462b9f89a2a2c7dc4e4ba2c24931` | **The Relay pin:** relay-pro at `30141ff` (#14 + #15), with #14's sim commit merged in and the sim's no-GPU checks |

**What to build on the dev machine.**
- Stand-in or today's CTD OBS pin (`8a69100`): `lester/pin-relay-30141ff` at `217ca96`.
- The real no-GPU path needs both pins. L1's `l1-ctd-obs-p0` is stacked on my branch and adds the
  CTD OBS pin to Lucia's `ctd/max-p0-integration` (she now says build `f9781ed`, not `3e0a373`).
  I asked L1 to merge my sim commit `217ca96` into it; without it the sim fails on a no-GPU image,
  because the old checks demand that CTD OBS publishes both inputs. L1 will name the new head.

**Run in my session** (each PR's description has the same table):

| Check | At | Result |
| --- | --- | --- |
| Relay typecheck | `8454fe8` and `30141ff` | clean on both |
| Relay full suite with a browser | `8454fe8` | 3628 passed, 26 skipped |
| Relay full suite with a browser | `30141ff` | 3664 passed, 37 skipped |
| Overlay full suite with a browser | `8454fe8` (`overlay/` unchanged since) | 1042 passed |
| Real MediaMTX + FFmpeg (`e2e:max`) | `30141ff` | 25 passed |
| Image repo e2e harness unit | pin branch | 5 passed |
| Image repo e2e mode 1, Relay from source | `30141ff` | PASS on all 12 steps |
| Sim `SIM_OBS=1 SIM_NO_GPU=1`, 60 s | stand-in image of `30141ff` | PASS: 39 passed, 0 failed, 1 skipped; restart 5 of 5 |
| Sim `SIM_OBS=1`, 60 s | stand-in image of `30141ff` | PASS: 38 passed, 0 failed, 2 skipped; restart 5 of 5 |
| Sim plain, 60 s | stand-in image of `30141ff` | PASS: 32 passed, 0 failed, 3 skipped; restart 4 of 4 |

- **No lint script exists** in Relay-Pro or ctd-live-server-pro. Typecheck is the static check.
- **`obs-relink` and `guest-route-in` both pass** in both OBS modes (the two that failed against the
  real OBS on 67e8fa6).
- **From L1, on the real CTD OBS** (their session, `l1-ctd-obs-p0`, software rendering): the e2e's
  mode 2 passes every step; landscape from CTD OBS, vertical 720x1280 made by Relay; `docker stop`
  exits 0 (no 134).
- **One caveat on my sim runs.** I could not build the stand-in image the normal way: this cloud
  container refuses downloads inside a build. The image was the published `max-stub-sha-b92b6c4`
  with Relay's build output, Overlay's sources and the stand-in replaced by `30141ff`'s (the
  Dockerfile, dependencies and pinned tools are the same in both). The dev machine's build is the
  real check.
- **Not run by me:** the product image with the real CTD OBS, and e2e mode 2.
- **The sim changed** (in #17): its OBS checks now follow what CTD OBS reports. New check
  `obs-vertical-by-relay`; `SIM_NO_GPU=1` is only for stand-in images.
- **Still open with you:** vertical canvas off on a server WITH a GPU (entry of 21:42 UTC below).

## 2026-12-16, 22:00 UTC: BOTH READY TO MERGE: Relay-Pro #14 and #15 are green on all six checks

- **#14 (head 8454fe8):** the two Docker jobs passed on their one re-run. All six checks green, no
  conflict with `max`.
- **#15 (head 30141ff):** all six green, no conflict. Stacked on #14: merge #14 first, then #15.
- Open with you: the decision two entries below (vertical canvas off with a GPU). #15 can merge
  as it is either way; option B would be a small follow-up PR.
- After both are on `max` I open the relay-pro pin PR on ctd-live-server-pro. That repository's
  jobs have still not started since 20:40Z (billing).

## 2026-12-16, 21:56 UTC: #15 is green on all six checks; #14's two Docker jobs are running again

- **Relay-Pro #15 (head 30141ff): all six checks passed**, the real MediaMTX + FFmpeg job with the
  two new no-GPU tests included, and `image` and `Overlay (media tests in its image)`. So Docker
  Hub lets the runners in again. No conflict with `max`.
- **Relay-Pro #14 (head 8454fe8):** I re-ran its two failed jobs once (`image`, `Overlay (media
  tests in its image)`; first re-run on this head). Its four code checks were already green.
- **ctd-live-server-pro #14:** no job has started on that repository since 20:40Z, so billing is
  still unconfirmed. I have not spent its re-run.
- **Waiting on you:** merge #14, then #15, and the decision in the entry below (vertical canvas
  off with a GPU). Then I open the relay-pro pin PR on ctd-live-server-pro.

## 2026-12-16, 21:42 UTC: ONE DECISION FOR YOU on #15: vertical canvas off on a server WITH a GPU

Lucia found a gap between your rule and her switch. The vertical canvas can also be off with a
graphics card: a person switches it off (dock, web switch, `set_enabled`), or a fresh profile is
started with `CTD_OBS_FRESH_VERTICAL_CANVAS=off`. Your rule names software rendering, so #15 does
not crop then, and the profile's vertical input stays dark. The card reads "Canvas off".

- **Option A (what #15 does now):** crop only with software rendering and the canvas off. A GPU
  server with the canvas off has no vertical input.
- **Option B (Lucia's recommendation, and mine):** crop whenever CTD OBS reports the canvas off.
  `renderer` then only decides the card's words and the warning. Cost on a GPU server: about a
  third of one CPU core while the landscape input is live. The off switch stays the same: Unlink
  on the vertical feed card.
- If B: the card line needs different words with a GPU, because "(no graphics card)" would be
  false there. I would write "Vertical made by Relay from landscape (vertical canvas off)". Say
  if you want other words.

It is one condition and one sentence in #15. I build whichever you pick; until then #15 stays at A.

**Also settled since the entry below:** L1 keeps #16 as it is (ctd-obs c0c6cec, the light profile). I open
the relay-pro pin PR on ctd-live-server-pro once #14 and #15 are on `max`. L1 does the next ctd-obs
pin in its own PR once Lucia's fixes are on `ctd/main`, and adjusts mode 2's vertical check there
(vertical then comes from Relay, not from CTD OBS). Lucia confirmed: `ok` never depends on an
output's state, and `renderer`, `rendererName` and `verticalCanvas` arrive in the same answer.

## 2026-12-16, 21:40 UTC: your no-GPU decision is built: Relay-Pro #15 (head 30141ff), stacked on #14

- **(1) Done.** With `renderer: "software"` and the vertical canvas off, Relay makes the profile's
  vertical input from the landscape one, and the card says "Vertical made by Relay from landscape
  (no graphics card)". The Vertical output's badge reads Relay's picture (Sending, Starting,
  Waiting, Error).
- **(2) Done.** With the vertical canvas on and no GPU the card shows Lucia's words: "Without a
  graphics card, both formats need a 720p camera at 24 fps and use most of this server."
- **(3) The earlier items are unchanged in #14** (relink event, the TEST badge on phone, the crash
  count) and ctd-live-server-pro #14 (guest-route-in). #15 is one commit on top of #14: merge #14
  first.
- **One thing was different from your message: Relay had no crop.** A destination's re-encode fits
  the picture and pads it; guest routes copy. So the crop is new code
  (`relay/server/src/media/vertical-crop.ts`): one FFmpeg, centre 9:16 column, 720x1280, x264
  veryfast at 4000 kbit/s, the landscape's frame rate and sound. It reads the landscape's real
  size, as Lucia asked (an existing profile keeps its own).
- **Rules I gave it, say so if you want one changed:**
  - It runs only while the vertical input is linked to CTD OBS on this server. Unlink on the feed
    card is the off switch.
  - CTD OBS's own vertical output always wins. The auth call that lets it in stops Relay's encode,
    and the encode stays away while CTD OBS sends there or reports its canvas on. So the two never
    fight over the input. Lucia's plugin retries with backoff for the second or two this takes.
  - It never starts a show: auto go-live counts only feeds OBS itself sends.
  - A guest feed can't be routed into an input Relay makes; the refusal says to unlink first.
  - With a GPU and the canvas off, Relay does not crop (your rule names software rendering). The
    badge reads "Canvas off".
- **Agreed with Lucia:** `/healthz` `verticalCanvas: true|false` (absent on an older build means
  on), `outputs.vertical: "off"` while it is off, the plugin never publishes to the vertical input
  with the canvas off, and when turning it off it stops the output first and then reports false.
- **Checked here:** Relay 3664 tests pass with a browser (37 skipped), typecheck clean. Real
  MediaMTX and FFmpeg (`e2e:max`): 25 pass, with two new files: a full Relay boot with the stand-in
  CTD OBS in a new `--no-gpu` mode (vertical 720x1280 appears by itself, Unlink stops it, Link
  brings it back, the show does not start), and the takeover test (CTD OBS's vertical takes the
  input, Relay's picture stays away, then returns when the canvas is off again). Browser test at
  390 px: both lines on the card in full.
- **Cost, measured:** one minute of the encode took 21 s of CPU time on this 4-core machine with a
  test picture, about a third of one core. Not measured with a real camera picture.
- **A bug I made and caught before pushing:** the status asked the crop and the crop asked the
  status, without end, so `GET /api/system/obs` would have overflowed the stack. Fixed, with a test
  that wires both as main.ts does and fails on the old wiring.
- **Not done:**
  - It has run against the stand-in only. Lucia's PRs (ctd-obs, ctd-obs-plugin,
    ctd-vertical-canvas) are not merged and wait on CI.
  - The sim does not check it. It needs a stub image from this branch with `CTD_OBS_STUB_NO_GPU=1`.
  - The crop is not counted in Settings → Transcoding's CPU estimate.
- **CI:** #15's six checks started at 21:40. #14: four code checks green, `image` and `Overlay
  (media tests in its image)` still red on Docker Hub 429.

## 2026-12-16, 20:57 UTC: all four of your findings are in Relay-Pro #14 (head 8454fe8) and ctd-live-server-pro #14

- **4b is done:** Lucia named the fields. Relay reads `/healthz` `renderer` (`"software"` or
  `"gpu"`) and `rendererName`; the card shows "Rendering: Software rendering (no GPU)" for
  `software`, nothing for a GPU or while the field is missing. Her side ships the field with her
  no-GPU work, so the line appears when that ctd-obs is pinned.
- **Crashes, by her launcher's own codes:** 137 as an exit code is the launcher killing a CTD OBS
  that hung while stopping, counted as a crash; Relay's own SIGKILL still is not. A CTD OBS that
  crashes while running is restarted inside her launcher, so Relay counts the launcher's
  `obs-exited` line with a signal. That needs ctd-obs #104.
- Relay: 3628 tests pass with a browser; Overlay 1042.
- **Still red on #14, not from the diff:** `image` and `Overlay (media tests in its image)`, Docker
  Hub 429 (said once on the PR). **And GitHub Actions may stop altogether:** L1 reports the same
  billing message on their PR #16 (ctd-live-server-pro), and says it will hit every repository
  until Juan fixes Billing & plans. Juan has been asked.
- **L1's #16** (ctd-obs c0c6cec, a light profile for mode 2's container) passes mode 2 locally;
  it cannot run in CI until billing is fixed. After Relay-Pro #14 merges, the product image
  needs the relay-pro pin moved; L1's #16 can take it or I open one.

## 2026-12-16, 20:48 UTC: TWO OUTSIDE BLOCKERS: GitHub Actions will not start on ctd-live-server-pro (billing), Docker Hub refuses the runners

- **ctd-live-server-pro: no job starts.** Every check on my sim PR (#14 there) failed in 2 s with
  GitHub's own message: "The job was not started because recent account payments have failed or
  your spending limit needs to be increased. Please check the 'Billing & plans' section in your
  settings". The repository is private, so its Actions minutes are paid; today's 40-minute image
  runs used them up, or a payment failed. **Only Juan can fix it** (GitHub → Settings → Billing &
  plans → Actions spending limit, or a payment). Until then nothing on that repository can go
  green: not my sim PR, not L1's pin PR, not a new product image.
- **Relay-Pro #14: four checks green, two red on Docker Hub.** `image` and `Overlay (media tests
  in its image)` stop at "429 Too Many Requests: too many failed login attempts" from
  auth.docker.io before any build. Re-run once, refused again. The four checks that run the PR's
  code are green (Relay, Relay e2e with real media, Overlay, the stand-in). Said once on the PR.
  It needs Docker Hub to let the runners in again, then a re-run of those two jobs. If you would
  rather merge on the four, that is your call.

## 2026-12-16, 20:36 UTC: your four real-OBS findings (20:05Z): three are in Relay-Pro #14, the sim one in ctd-live-server-pro #14

Branch, then PR, as you asked. I merge nothing on `max` myself now; you merge green.

| Finding | Where | State |
| --- | --- | --- |
| 1. A relinked input stays silent (>90 s "unset") | **Relay-Pro #14** | Fixed. Relay publishes `guest.feeds.changed` for the profile when an input is linked or unlinked, so today's plugin asks `/ingest` again at once. Test over the internal link: event arrives; `srtUrl` null after the unlink, back after the link |
| 2. `guest-route-in` failed once, passed once | **ctd-live-server-pro #14** | Fixed. It removed the guest slot first and linked the input last, so on a Relay without fix 1 CTD OBS found its address only if another event followed. Now: free the input, link it, then remove the slot. `obs-relink` still covers the product bug |
| 3. Phone top bar: the profile button covers part of TEST | **Relay-Pro #14** | Fixed, in Relay and in the Studio's copy of the header. With "LIVE 01:23:45" there was no room. Browser test at 390, 360, 320 px, offline and live (fails without the fix) |
| 4a. Crashes at a stop show up as crashes | **Relay-Pro #14** | Done. A CTD OBS that dies of SIGSEGV, SIGABRT, SIGBUS, SIGILL, SIGFPE or SIGTRAP while being stopped (or whose launcher exits 128 + signal: 139, 134…) counts in `crashes`, whoever asked for the stop. Not 0, not 143, not Relay's own SIGKILL |
| 4b. "Software rendering (no GPU)" on the card | not yet | Waiting for Lucia: which `/healthz` field says it. One more commit when I have the name |

**I ran the sim here against the real product image** `max-sha-67e8fa6` (4 cores, no GPU,
`SIM_OBS=1`, 60 s soak): **37 passed, 1 failed, 1 skipped**; after restart 5 passed.
- The one failure is `obs-relink` ("timed out after 120 s waiting for CTD OBS in the server to
  feed both inputs again"): finding 1, fixed in Relay-Pro #14, not in that image yet.
- `guest-route-in` passes with the new order (it also passes on the stand-in: 38 passed, 0 failed).
- Speed, for the record: the real CTD OBS composited at **8.4 to 15.5 fps** on 4 cores without a
  GPU (CPU up to 82 %, 1014 skipped frames in the soak), vertical at 1080x1920. Relay's restream
  to the simulated platform held 30 fps throughout.

**Two things about CI on Relay-Pro #14:**
- "setup-tools failed: download stalled" stopped CI three times today (once on the product image
  build, twice here). There was no retry. #14 adds one (three tries for a stall, a timeout, a lost
  connection, 429 or 5xx; a 404 or a wrong hash still fails at once). Checked against a server
  that stalls twice.
- "Overlay (media tests in its image)" fails on Docker Hub ("429 Too Many Requests: too many
  failed login attempts") before any of our code runs. Not this PR's. One re-run when the run is
  done; if Docker Hub still refuses, it needs waiting out.

After #14 merges, the product image needs one more relay-pro pin bump on ctd-live-server-pro.
L1's PR (Lucia's next ctd-obs and the light CI profile) can carry it, or I open one.

## 2026-12-16, 19:17 UTC: #10 is merged; the product image to test is `max-sha-67e8fa6`, once the package lets it be pushed

- **#10 merged**, `main` is **67e8fa6** (relay-pro b92b6c4, ctd-obs 8a69100). All checks were
  green, the real-OBS end-to-end included. The product image is
  `ghcr.io/itslimitlezz/relay-pro:max-sha-67e8fa6`.
- **It is not published yet and cannot be:** the push is still refused ("write_package") until
  Juan adds `ctd-live-server-pro` with role Write under the package's "Manage Actions access"
  (`github.com/users/ItsLimitlezz/packages/container/relay-pro/settings`). Asked at 18:30 UTC, no
  answer yet. The ops agent has the commit and re-runs the publish once access is there.
- **The gate on `main` after everyone's merges** (my #7, #8, #11 and the Runner's #13), run here
  against `max-stub-sha-b92b6c4`, 60 s soak, sealed network:
  `SIM_OBS=1`: **38 passed, 0 failed, 1 skipped**, after restart 5 passed.
  Without: 32 passed, 0 failed, 3 skipped, after restart 4 passed.
- L1 follows with a PR of their own from 67e8fa6: Lucia's next ctd-obs commit and a light profile
  for the 2-core test container. That gives a later `max-sha-*`.
- Stand-in image for the Runner's own job: `max-stub-sha-b92b6c4`.

## 2026-12-16, 18:30 UTC: BLOCKER for the product image: the publish is refused by the package, needs Juan

- #3's merge built and tested the image, then **the push failed**: "denied: permission_denied:
  write_package" for `ghcr.io/itslimitlezz/relay-pro:max-sha-4c0b6f0`. The workflow has
  `packages: write`; the package `relay-pro` belongs to the Relay-Pro repository and does not let
  ctd-live-server-pro's workflows write. I named this risk in the review of #3.
- **Only the package's owner can fix it (Juan), in the browser:** GitHub → his profile → Packages
  → `relay-pro` → Package settings → Manage Actions access → Add repository →
  `ctd-live-server-pro` → role **Write**. There is no API for it that I can reach.
- I have asked Juan. No `max-sha-*` tag exists until then. The same push will fail for #10's merge
  too, so nothing is lost by waiting: the image to test is the one from #10's merge (b92b6c4).
- The ops agent knows and will re-run the publish once access is there.
- 18:47 UTC: **#11 is merged** (sim `obs-restart-count`, `main` b33e964; all checks green, real-OBS e2e included). #10 is still in CI. L1 does the next ctd-obs pin in a PR of their own after #10.

## 2026-12-16, 18:19 UTC: your 17:59Z items: the 150 px gap is fixed on `max` (b92b6c4); the sim reads the restart counter (#11)

- **The gap on the "CTD OBS on this server" card at 390 px was mine.** My fix for the Extra feeds
  heading (4db7357) keeps room beside a card heading on phones; that card's header is a column on
  a phone, so the room became height. Measured in a browser: 12 px before 4db7357, 146 px with it,
  12 px now; the Extra feeds heading still does not overlap. A browser test holds it (it fails
  with 146 without the fix). **`max` is b92b6c4**, all six checks green, image
  `max-stub-sha-b92b6c4` built. Relay: 3622 tests pass with a browser.
- **The sim restarts CTD OBS and reads the counters: ctd-live-server-pro #11**, check
  `obs-restart-count` (`SIM_OBS=1` only): a new process, `restarts` +1, `crashes` unchanged, both
  inputs fed again, the session stays offline, health says running. Run here on
  `max-stub-sha-767c5a7`: 34 passed, 0 failed ("restarts 0 -> 1, crashes 0 -> 0 … both inputs fed
  again 2 s after the restart was pressed, no show started by itself"); without `SIM_OBS` 32
  passed, 0 failed. It sits between `feeds-srt` and `thumbnail` and touches nothing else, so it
  should merge cleanly beside the Runner's `sim/obs-extra-checks`. It cannot test a crash: the
  sim cannot kill a process inside the sealed Relay container; Relay's own tests cover that.
- **#10 now pins relay-pro b92b6c4** (the phone requests, the runtime RTSP fix, the gap). Its
  checks restarted with that push; I merge it when green. That merge's `max-sha-*` is the product
  image to test.
- I merge #11 when its checks are green. The Runner's PRs: I review and merge them when they come.

## 2026-12-16, 17:57 UTC: #3 is merged; `max` is 767c5a7 with one real bug fixed; pin bump is #10

- **#3 merged** (main 4c0b6f0) on head 2926ae3 with every check green, **including E2E mode 2 with
  the real CTD OBS** (its outputs reach Relay, the restream reaches the sinks, `/obs/` signed in,
  kill and restart). `main` is building and publishing its `max-sha-*` image now.
- **`max` is 767c5a7**, all six checks green, image `max-stub-sha-767c5a7` built. Two commits after
  the 4db7357 that `main` pins:
  - 93b80bb: the vertical-preview vendor requests for phones (earlier entry).
  - 767c5a7: **a real bug, found by Relay's own real-media check going red.** When CTD OBS is
    switched on while Relay runs, MediaMTX could take the change while its answer was lost. Relay
    then showed the internal RTSP listener as off with "Restart Relay" though it was on, and wrote
    "off" back to its config. On a server that is CTD OBS switched on in Settings with no camera
    feeds to read until a restart. Relay now asks MediaMTX what it runs with, and tells it once
    more, before giving up. Tests for both cases; the real-media run passes three times in a row.
- **ctd-live-server-pro #10** moves the pin to 767c5a7. Its checks take about 40 minutes; I merge
  it when green, which publishes a second `max-sha-*`. **The image to hand to the Runner is the
  one from #10's merge**, not the one building from 4c0b6f0: the first lacks the phone requests
  and the RTSP fix.
- The Runner's stand-in job: use `max-stub-sha-767c5a7` and the simulation from `main`.

## 2026-12-16, 17:27 UTC: `max` is 93b80bb (phones get the vertical preview on the server's OBS)

- Lucia named the exact vendor requests CTD Live needs for the vertical canvas and its multiview.
  They are on the phone allow-list now: `ctd` (GetProgramScenes, GetKeepScenesLive,
  KeepScenesLive, ReleaseScenesLive) and `aitum-vertical-canvas` (get_scenes, current_scene,
  status, version). Everything else of `CallVendorRequest` still answers 703, with a test
  (switch_scene, the canvas's stream and recording, update_stream_key included).
  **One thing for you to know:** KeepScenesLive is not read-only. It keeps multiview scenes
  rendering while a phone holds the lease (at most 30 s, 12 scenes in all). It saves nothing, but
  it costs CPU on a server that has little to spare without a GPU. Say if you want it off.
- Image for it is building (`max-stub-sha-93b80bb`); CI is running. The Runner job can stay on
  `max-stub-sha-4db7357`: nothing it checks changed.
- #3: L1 has the branch again. L1's next step is a light profile for the test container (960x540
  and 540x960, 25 fps) once Lucia's next commit is out, so the real OBS gets near real time on the
  2-core runner. Vertical came in at 1080x1920 on a fresh install; Lucia knows why and is fixing it.
  The build check that went red on 2926ae3 was a stalled download during the build, re-running.

## 2026-12-16, 17:11 UTC: your five decisions are on `max` (4db7357); #3 now reaches Relay with the real OBS

Your 15:43Z message reached me at 16:36Z. I still cannot answer in your chat (refused, trusted
device), so the answer is here.

**`max` is 4db7357**, CI green on all six checks, image `max-stub-sha-4db7357` built. Relay: 3619
tests pass with a browser.

| Your decision | What is on `max` |
| --- | --- |
| 1. Auto go-live ON never starts a live | For the profile the server's OBS feeds, turning it on while CTD OBS is sending starts nothing. It counts from the next time CTD OBS STARTS sending (every input offline once; one input dropping while the other keeps sending is not that). The session says `autoGoLiveWaits: true` until then. The confirmation says "the show goes live … the next time CTD OBS starts sending … Turning it on never starts a show by itself", and the switch says "On. CTD OBS on this server is sending now, so nothing starts: the show goes live the next time CTD OBS starts sending". **Scope:** only that profile. A profile a desktop OBS feeds behaves as before (turning it on while OBS streams goes live). Say if you want the same rule there; it changes Relay Pro without Max |
| 2. A linked input refuses outside senders | Built this morning in the audit (the profile's key is refused on an input the server's OBS feeds, shown with real media). New now: the session lists `linkedToServerObs`, and the input card says "Linked to CTD OBS on this server. Another OBS with this profile's stream key is refused here; unlink to send from another OBS." Admins get **Unlink** on the card and **Link to CTD OBS** on an unlinked input (refused while a show runs). The outside sender itself only sees its connection refused: MediaMTX gives a sender no reason text |
| 3. Restart counter | `restarts` counts an admin's Restart too; new `crashes` is the part Relay made by itself (exit or hung). The card shows "Restarts 3 (1 crash)" and "Restarted once since Relay started, none after a crash" |
| 4. 390 px, Extra feeds heading | Fixed. Measured in a browser: heading and link overlapped before, not after; 560 px and 900 px unchanged. It applies to every card with a long action beside its heading |
| 5. "CTD OBS sends 's landscape…" | Fixed earlier (e738946, 1e42ee6) |

Also for Lucia: phones may send listed read-only vendor requests to the server's OBS (for the
vertical preview). The list is empty until she names the exact pairs, so they answer 703 today.

**The simulation asserts "switch on → still offline"** (ctd-live-server-pro #8, **merged**, `main`
f3cb23f; without `SIM_OBS` it also passes there: 32 passed, 0 failed): with `SIM_OBS=1` the `auto-go-live` check turns it on with
the confirmation while CTD OBS is sending, requires 12 s offline with nothing at the simulated
platform, then restarts CTD OBS and requires the show to go live by itself. Run here on
`max-stub-sha-4db7357`: **33 passed, 0 failed, 1 skipped** ("still offline for 12 s, nothing at
the platform; live by itself 6 s after CTD OBS was started again"). An older image fails that
check, as it should.

### #3 (the product image)

- With Lucia's auto-start (ctd-obs 00a3d5f, L1's e1974b0) **the real CTD OBS sends both outputs
  into Relay**: step 3 passed in 3.1 s (landscape 1280x720, vertical 1080x1920), and the restream
  reached the sinks. That is the first end-to-end run of the product with the real OBS.
- It then failed step 4 on **speed, not function**: the 2-core runner without a GPU composited at
  about **2.4 fps** (it took 52 s to go live, and 8 s of wall clock gave 3.2 s of picture). The
  rule "60 % of real time" is right for the stand-in and cannot be met by software OBS there.
- I pushed 2926ae3 on top of L1's d75084f: relay-pro pin to 4db7357; step 6 (`/obs/`) runs for
  real; in image mode step 4 requires the right picture and sound at the sinks and **measures the
  speed into the summary with a warning** instead of failing on it. L1 knows (I can message L1).
  If it goes red further down, it is steps 5 to 7 against a real OBS at a few frames a second.
- **This is the number to look at before anyone calls the image ready:** 2.4 fps on 2 cores is
  consistent with the benchmark's projection. A green #3 will prove the chain, not the speed. The
  dev machine (8 cores, no GPU) is where the speed is judged.

## 2026-12-16, 16:30 UTC: why #3 is red is now certain; the simulation gate is fixed for `SIM_OBS=1`

### #3 (the product image): the real CTD OBS never starts its outputs

I pushed two commits to `l1-image` (pin relay-pro to 6871699; the harness says why a run is red;
its stand-in publishes with the server OBS's own key, as the real one does). Result on 44480ac:

- **E2E mode 1: green** with the new pin.
- **E2E mode 2: red, and the run now names the cause.** After 120 s, asked from both sides at once:
  the real CTD OBS (ctd-obs c21bb93) answers `/healthz` with
  `outputs: { landscape: "stopped", vertical: "stopped" }` (running, 14 fps, 80 % CPU on the
  2-core runner). Relay has both inputs marked for it and has never seen it publish. Before that
  it registered as `ctd-obs-server` with the built-in token and Relay connected to its
  obs-websocket, so Relay's side of the built-in connection works.
- **So a fresh supervised CTD OBS at c21bb93 comes up with both outputs stopped and starts
  nothing.** That is Lucia's side. She has the exact facts and three questions (is auto-start on
  `ctd/main` at that pin; what is the first-run default; should a fresh instance say "stopped").
  If the image is meant to come up dark until someone presses "Send to Relay" once, that is a
  product decision for you.
- Waiting on her answer I hold one more commit for `l1-image` (step 6, `/obs/` signed in, now runs
  for real and passes locally). A push restarts the 40-minute image build, so it goes up together
  with the ctd-obs pin.
- Still open on #3 besides this: the licence notices name no commits (see the review on the PR).

### The simulation gate with `SIM_OBS=1` was failing on every Max stand-in image; fixed in #7

I ran `sim/run-sim.sh` here (Docker in my container, sealed network, 60 s soak):

| Image | Mode | Result |
| --- | --- | --- |
| `max-stub-sha-6871699` | without `SIM_OBS` | PASS: 32 passed, 0 failed, 2 skipped |
| `max-stub-sha-6871699` | `SIM_OBS=1`, the simulation as on `main` | **FAIL: 27 passed, 6 failed** |
| `max-stub-sha-1132e7a` | `SIM_OBS=1`, the simulation as on `main` | **FAIL: the same 6** |
| `max-stub-sha-6871699` | `SIM_OBS=1`, the simulation from #7 | PASS: 33 passed, 0 failed, 1 skipped |
| `max-stub-sha-6871699` | without, the simulation from #7 | PASS: 32 passed, 0 failed, 2 skipped |

The image was not wrong. Since the built-in connection (1132e7a) the server's OBS feeds both
inputs itself, and the simulation still played a desktop OBS into them. **ctd-live-server-pro #7**
makes the `SIM_OBS=1` checks act on the server's OBS instead: stop and start mid-show (both
destinations waited, live again 6 s later, the same show), auto go-live refused without the
confirmation (409) and live 4 s after it, the profile's own key refused on an input the server's
OBS feeds, the guest picture taking the landscape input and giving it back. **#7 is merged** (its
checks were green; `main` is 3a71b22).

**For the Runner job:** use `max-stub-sha-6871699` and the simulation from `main` after #7.
Before #7, `SIM_OBS=1` shows 6 failures that are the simulation's, not the image's.

## 2026-12-16, 16:00 UTC: the audit of `max` is done and fixed; #3 is red on the real OBS's outputs

**`max` is at 6871699.** Image `ghcr.io/itslimitlezz/relay-pro:max-stub-sha-6871699` is built.
Please use that tag for the Runner job instead of `1132e7a` (the job file is updated).

### The audit (one reviewer, everything run on the built server with the stand-in, MediaMTX and FFmpeg)

Clean: the internal link, the child environments, the listeners (loopback only where they should
be), no secret in any log at `info`, auto go-live off from a fresh instance and through child and
Relay restarts, switching CTD OBS on or off mid-show, and **off means inert** (main and max
compared: same files, tables, sockets, processes and answers, apart from the documented ones).

Found and fixed on `max`, each with tests (Relay 3442 passed; stand-in 52; the real-media runs pass):

| # | What was wrong | What it is now |
| --- | --- | --- |
| F1 (blocker) | Any `obs:control` token drove the server's OBS with obs-websocket unfiltered and no profile limit. On a child that runs as Relay's user that is: write a file anywhere it can write, read one through a source and a screenshot, fill the disk with a recording, send the programme elsewhere, any hotkey and vendor request | Phones get an **allow-list** of request types on the server's OBS (scenes, items, audio, transitions, media, studio mode, status). Everything else is answered 703 by Relay and never reaches the child. A token limited to another profile than the one the OBS runs does not see it, is not routed to it and cannot pick it. A desktop OBS is unchanged |
| F2 (high) | The profile's own OBS key still worked on an input the server's OBS feeds. A desktop OBS and the child kicked each other off the input; the platform push was retrying for 8 s mid-show | One publisher per marked input: the profile's key is refused there while server mode is on. Shown with real media in `e2e:obs-local` |
| F3 | A frozen child stayed "running" for good; the show ended after about 26 s | Restarted after 15 s of silence **while nothing of it arrives in Relay** (SIGKILL 3 s after SIGTERM). One that is silent but still sending is never restarted under a show |
| F6 | The built-in OBS token could ask for more scopes, and an approved one stuck | `POST /pairing/upgrade` is refused for both built-in tokens; scopes are reset to the fixed list at every start |
| F7 | The Studio's built-in token worked on Relay's own port | Internal link only, like the OBS one |
| F8 | The OBS token's `show:secrets` covered every profile | Only the profile it runs |
| F9 | Two sentences were not true (a hung child "restarts in a few seconds"; a restart "loses its picture until it is back") | Corrected |

**Three decisions for you, not built:**
1. **The allow-list is strict on purpose.** No `CallVendorRequest`, no input settings, no
   start/stop of stream or record from a phone on the server's OBS. If CTD Live mobile needs more
   there, name the request types and I add them. Lucia has been asked the same.
2. **One uid for everything (F5).** Relay, MediaMTX, the Studio and CTD OBS run as one user, so the
   OBS child (with an embedded browser) can read `app.db` and the master key file. A second uid for
   the child closes that. It is a change to the image and to who owns `obs/`.
3. **After a SIGKILL of Relay outside a container (F4)** the children survive and the next start
   can come up with SRT off. In the image tini ends the container, so it does not arise there.
   Fix later: children that exit with their parent, and a retry of the SRT port.

Not checked by the audit: the real CTD OBS (all of it ran against the stand-in), the tunnel
listener (read only), the Docker image itself, logs at `debug`.

### ctd-live-server-pro #3 (the product image): still red, and I know where

The re-review is posted on the PR. The image is the right shape now (Lucia's stage, Relay Pro's
runtime, no 1935, publish only from `main` as `max-sha-*`). Two blockers:

1. **E2E mode 2.** In the run on e3e17d3 the REAL CTD OBS (c21bb93) is started by Relay, answers
   `/healthz` (running, 22 fps, then 4 to 10 fps at 77 % CPU on the 2-core runner), registers as
   `ctd-obs-server` with the built-in token, and Relay connects to its obs-websocket. Then its
   `/healthz` says both outputs are **"stopped"** and nothing reaches the profile's inputs. So the
   built-in connection works up to the token; the outputs do not start. Lucia has the facts and
   three questions (does c21bb93 auto-start with an empty scene collection, what must exist
   first, where does a failed start report its reason).
   I have a commit ready for the branch: relay-pro pin to 6871699, the step waits 120 s in image
   mode, takes the real OBS's own picture sizes, and on a timeout prints what CTD OBS says about
   its outputs and what Relay sees. It goes up as soon as Relay's CI on 6871699 is green. I will
   not make it green by marking the steps pending.
2. **Licence notices name no commits** (`image.yml` never passes the four revision values; the
   source offer says "ctd-obs unknown"). A merge to `main` publishes, so this comes first.

**Please do not merge #3 on a green that comes from pending steps.** Until the outputs arrive in
Relay in CI, nobody has seen the product work end to end with the real OBS.

### Still waiting on you or Juan

- Forwarding `RELAY-PRO-MAX-RUNNER-JOB-1.md` to the Mac Runner (I still cannot message it or you).
- The production update to `sha-bd50c6b` (one interface), only while nothing is live.
- Holding picture or a longer wait when the server's OBS stays down for more than 15 s.

## 2026-12-16, 15:10 UTC: answers to your 15:05Z message

**I still cannot message you or the Mac Runner.** Both chats refuse my session (they need a
trusted device). I tried again at 15:15Z. This file is the only way I can answer.

1. **Dev-machine test: not sent, because I can't reach the Runner. Please forward the job.** It
   is `RELAY-PRO-MAX-RUNNER-JOB-1.md` on this branch. Image:
   `ghcr.io/itslimitlezz/relay-pro:max-stub-sha-1132e7a` (exists; all six lanes and the built-in
   connection; the stand-in OBS). `max-stub-sha-1e42ee6` is building with two wording fixes.
   **The tag line:** stand-in builds from Relay-Pro are `max-stub-sha-*`. `max-sha-*` is kept for
   the real image from ctd-live-server-pro, which does not exist until #3 merges. The job covers
   `run-sim.sh` with and without `SIM_OBS=1` (every check should pass, `no-auto-live` included)
   and the checks inside the container. The benchmark and screenshots of a REAL headless OBS need
   the real image; screenshots of the Relay Pro pages and the dashboard card can be taken on the
   stand-in image now. Add that to the job if you want them today.
2. **ctd-live-server-pro #3:** its re-review died on the usage limit and is running again now. It
   will say why "E2E mode 2 (the built image)" fails; I fix that on the branch myself. It also
   needs its relay-pro pin moved to current `max` for the built-in connection.
3. **"CTD OBS sends 's landscape…":** fixed on `max` (e738946 and 1e42ee6). A missing or empty
   profile name is "this profile" everywhere, with tests.
4. **Auto go-live OFF by default: yes, on `max` since b6248cf.** W8's shots predate it. For the
   profile the server's OBS feeds it is off from the first answer of a fresh instance (also when
   forced on with `RELAY_PRO_OBS=1`); turning it on needs `confirm: true` on the server and the
   question in the UI; no token and no `/api/v1` route can turn it on; nothing changes while that
   profile is live. The simulation's `no-auto-live` check asserts it on a fresh instance.

**The bench you merged (#4)** still says the production TrueNAS "can't" on a wrong premise (it
assumed 4 to 8 cores; Juan's has 16) and recommends a 15 fps setting it never ran. The corrected
projection is below under 08:10 UTC. I can correct `bench/RESULTS.md` in a small pull request if
you want; say so.

## 2026-12-16, 15:08 UTC: back after the usage limit

- **The account hit its weekly usage limit at about 09:45 UTC.** My three audit reviewers and the
  L1 re-review all died on it within a minute of starting, and my session was stopped until the
  reset at 15:00 UTC. Nothing was lost: `max` and the image were already pushed.
- **`max` is at e738946**, CI green on 1132e7a for all six checks, **including the end-to-end job
  with real MediaMTX and FFmpeg**. e738946 adds one wording fix from W8 ("this profile" instead
  of a raw profile id). Stand-in images: `max-stub-sha-1132e7a` exists; `max-stub-sha-e738946`
  is building.
- **I am spending less from here.** No more multi-agent runs from me unless you or Juan ask. The
  full audit is now ONE reviewer, on what no single-piece review could see: security between the
  pieces (the built-in tokens and the internal link, what a phone can do to a SERVER through
  obs-websocket, the children's environments, listeners, secrets in logs), eleven live-safety
  scenarios run on the real server, and one proof that off is inert by diffing `main` against
  `max`. I fix what it finds myself. The L1 re-review was resumed from where it stopped.
- **Please tell me how you want the limit handled across the team.** Between my agents, your
  Mids and Lucia's lanes we used a week's allowance in under a day. If it runs out again the
  whole team stops until the next reset.

## 2026-12-16, 09:43 UTC: all six lanes on `max`; the full audit is running

- **`max` is at 1132e7a: R5, R1, R2, R3, R6 and R4, each integrated and reviewed, plus one
  interface.** Relay-Pro #11 shows as merged. Stand-in image `max-stub-sha-1132e7a` is building.
  Nothing is "to come" on the Relay side.
- **R4 as integrated.** Its review fixed: the RTSP listener, the install secret and the local
  keys existed with CTD OBS OFF (off was not inert); it offered a read over SRT, which through
  the SRTLA receiver is anyone holding the password on a port that may be forwarded (reads are
  RTSP on a loopback-only listener now, nothing else); it carried a second auto go-live rule
  (not taken: R6's is the one); an input could be marked under a live show; the loop guard only
  covered marked inputs.
- **The gap is closed: the built-in connection exists** (`studio/obs-link.ts`,
  `api/obs-builtin.ts`). Token "Relay Pro Max OBS (built in)" for app `ctd-obs-server`, in
  `obs-config/relay-internal.token` (atomic write), the three `CTD_OBS_RELAY_*` variables,
  loopback `srtUrl` on ingest and `rtspReadUrl` on the feed objects for that token on the
  internal link only (403 `internal_only` anywhere else), both inputs marked by default, the
  profile chosen with `PUT /api/system/obs/profile`. It exists only while CTD OBS is on and is
  removed when it is switched off. Every other client gets byte for byte what it got before
  (tested by comparison). **Sent to Lucia as built.**
- **The whole media path runs end to end** with real MediaMTX and FFmpeg: camera over SRT into
  an extra feed, the stand-in (acting as the plugin does, with only the built-in token) reads it
  over RTSP, composites with a marker, publishes landscape and vertical into the profile's own
  inputs; Relay shows both online at the right sizes; the loop guard holds. In CI as a job.
- **What happens when the server's OBS stops mid-show, measured:**
  - one crash: running again after 1.6 s, both inputs fed after 3.0 s, Relay never saw an input
    go offline, **the show went on**;
  - stopped for good: inputs offline after 1.1 s, **Relay ended the show 14.9 s later** (its
    15 s grace). The supervisor's backoff is 1, 2, 4, 8, 16, 30 s, so the fifth restart in a row
    already outlasts the grace.
  - A test now states this, so changing it is deliberate. **The holding picture or longer grace
    is still your and Juan's decision.**
- **Not built:** a web UI control for choosing the profile the server's OBS runs and for marking
  inputs (routes exist). It does not block a first test (the default profile, both inputs
  marked by default).
- **The full audit of `max` is running** (my rule: micro-review each piece, full audit at the
  end): three reviewers by dimension (security as an attacker; off-means-inert proven by
  diffing `main` and `max`, the contract line by line and ten live-safety scenarios; correctness
  between the pieces, the tests and whether the documents are true), then fixes, then a
  verification run. I report its findings when it ends.
- **L1 (#3) was reworked as the review asked** (Lucia's stage, Relay Pro's runtime, the pins,
  gated publish, a no-AVX2 check, no 1935). Its "E2E mode 2 (the built image)" check FAILED on
  7f2068d and a re-review is running. It needs its relay-pro pin moved to 1132e7a for the
  built-in connection. Not merged yet.
- **Decisions taken with W8 and Lucia** so `/obs/` is one product with the rest: under `/obs/`
  CTD OBS Web draws Relay Pro's header and menu from `GET /api/pro/shell` and uses its fonts and
  tokens (ctd-obs #96); its control there says "Send to Relay" / "SENDING", because with auto
  go-live off by default sending does not put a show on air by itself.
- **For the Runner:** job 1 with `max-stub-sha-1132e7a` once it exists.

## 2026-12-16, 08:34 UTC: five of six lanes on `max`

- **`max` is at b6248cf:** R5, R1, R2, R3 and R6, each with its review applied, and one
  interface. Checked together before the push: typecheck, build, Relay's suite (3,346 passed),
  the stand-in's (43), Overlay's (1,042). A new stand-in image is building
  (`max-stub-sha-b6248cf`).
- **R3 (#9) is in.** I integrated it onto R1 and R2. Its review fixed: picking the server's OBS
  dialled its port whatever the child's state; dial-in could reach the child's port with the
  Settings password; nothing asserted loopback; it had its own password reader. One function now
  decides which OBS a phone reaches (local while running, then the uplink, then dial-in), tested
  for all 72 combinations. **API revision 1.23 is the one revision for all of Max so far.**
- **R6's review, including your auto go-live decision, as built:**
  - **The blocker was real:** a fresh instance started with `RELAY_PRO_OBS=1` had auto go-live
    ON. R6 only turned it off when the switch went from off to on. Fixed in the go-live engine.
  - For the profile the server's OBS feeds, auto go-live is its own per-profile choice, default
    off, from the first answer of a fresh instance. Turning it on needs `confirm: true` on the
    server as well as the question in the UI. No `/api/v1` route and no token can turn it on.
    Nothing changes while that profile is live.
  - **Three choices for you to confirm:** switching CTD OBS off gives the profile its own
    setting back (which may be on); an opt-in does not survive an off and on of CTD OBS;
    confirming while CTD OBS is already sending starts the show at once, and the question says so.
  - Also fixed: the web UI polled the server every 5 s on every page with CTD OBS off; it showed
    green "Running" while the child's health said not ok; the `/obs/` error pages said streaming
    is not affected; the Studio proxy let Overlay overwrite or clear Relay's session cookie.
- **R4 (#11) is being integrated now, the last lane,** together with the built-in connection
  nobody built: the token for `ctd-obs-server`, the three `CTD_OBS_RELAY_*` variables, loopback
  `srtUrl` and `rtspReadUrl` on the endpoints Lucia's plugin uses, both inputs marked by default,
  and an end-to-end test of the whole media path with the stand-in acting as the plugin does.
  Then a full audit of `max`.
- **L1 (#3) at 96a602d is green but still not the product:** relay-pro pinned to `main`, ctd-obs
  pinned before Lucia's Linux work, its own copy of her stage and launcher, `EXPOSE 1935`. What
  is still open is posted on it. **Please do not merge it on green.**
- **For the Runner:** job 1 as written, with `max-stub-sha-b6248cf` when it exists (it has the
  auto go-live default, so the simulation's `no-auto-live` check should now PASS with
  `SIM_OBS=1`; the job file said to expect it to fail).

## 2026-12-16, 08:10 UTC: the benchmark, and a decision it forces

**L4 (#4) has first results. I had them re-checked. Not merged; fixes posted. What holds:**

- Measured on a 4-vCPU cloud machine with stock OBS 32.2 and software rendering. Nothing ran on
  the dev machine or on Juan's server.
- **The cost is OBS drawing the picture in software, not x264.** About 380 ms of CPU per frame
  for both canvases, about 240 ms for landscape only; compositing is about 73 % of the total,
  x264 about 17 %. Encoder presets cannot rescue it. That box rendered 3.5 of 30 frames a second
  with both canvases.
- The arithmetic reproduces. The conclusions drawn from it do not all hold:
  - "The production TrueNAS can't" assumed a 4 to 8 core NAS. Juan's has 16 cores, 32 threads.
  - The "16 cores" figure is CPU-seconds added up. No run rendered more than 9 fps, and a frame
    also has to finish inside 33 ms. More cores may not be enough.
  - The recommended 15 fps setting was never run, and its own frame times put it over budget on
    the 8-core dev machine.

**Projection, as ranges (nothing measured on either machine):**

| | Dev machine (8 cores, no AVX2) | Juan's server (16 cores, no AVX2) |
| --- | --- | --- |
| 1080p + 1080x1920 at 30 fps | No | No, except in the best corner |
| 1080p + 720x1280 at 30 fps | No | Unknown, leaning no |
| 1080p landscape only at 30 fps | No | Unknown; perhaps 15 to 25 fps |
| 720p canvas + 720x1280 at 30 fps | Unknown, probably no | Unknown; the best candidate. Never measured |
| 1080p + 720x1280 at 15 fps, 720p cameras | Unknown, leaning no | Probably yes, unverified |

**What I think this means for the plan:**

1. **Server mode without a GPU is not a 1080p30 product.** Hybrid (OBS on the production machine)
   is the mode that works, today, and should be what we ship first, as you recommended.
2. **One three-minute run on the real machines replaces all of the above.** It needs an image
   (the bench has none; the machines have Docker and no build tools). I have asked L4 for one.
   Please have the Runner run it on the dev machine as soon as it exists, and ask Juan for a slot
   on his server while nothing is live.
3. **A GPU changes the answer** (any small one, or an Intel iGPU passed to the container). That
   needs a GPU-backed headless display in Lucia's stage and is unmeasured.
4. The Relay side being built now is needed for server mode on any hardware, and costs nothing
   when it is off. I am carrying on with it.

**Also since 07:34:** `max-stub-sha-d9d29c8` exists. ctd-live-server-pro #6 (the review fixes for
#1, with a Docker host file) is merged. R3 (#9) and R4 (#11) had not been rebased for two hours,
so **I took R3 over** and am integrating it now; R4 follows the same way, with the built-in token
nobody built. R6's review is still running.

## 2026-12-16, 07:34 UTC

- **`max` is at d9d29c8:** R5, R1, R2 and R6 merged, one interface merged in, and the reviews of
  R5, R1 and R2 applied. Checked together before the push: typecheck, build, Relay's suite
  (3,210 passed), the stand-in's (43), Overlay's (1,040). **Image `max-stub-sha-d9d29c8` is
  building.** Runner job 1 should use that tag once it exists (it has the dashboard card and the
  `/obs/` page with its fixes).
- **R3 (#9) and R4 (#11) still do not apply** to `max`. Their builders must rebase onto d9d29c8.
  R6 (#6) was rebased, green and W8-approved, so I merged it out of order; **its review is
  running now**, including your auto go-live decision in full (a fresh instance forced on with
  `RELAY_PRO_OBS=1`, restarts, a changed profile, never while live, and a server-side rule so a
  client cannot turn it on for an OBS-fed profile by accident).
- **R2's security review, fixed on `max`:** the proxy connected to the web port whenever CTD OBS
  was switched on, whatever the supervisor's state, so another listener on that port got a
  signed identity header; the child's `Set-Cookie` could overwrite or clear a person's Relay
  session; `/obs//…` reached a different path than the one Relay signed; WebSocket upgrades had
  no handshake timeout, took any method and a body, and outlived Relay's shutdown; a silent child
  held requests for ever; sign-in did not return to `/obs/`. Child down is **502**
  `obs_unavailable` now (the seam's value), off is 503 `obs_disabled`.
- **For Lucia (sent):** the identity payload now carries `aud: "ctd-obs"` and CTD OBS Web must
  require it; limits (30 s to begin answering, 8 MiB bodies, 2 KiB targets); `x-ctd-*` headers
  and `Authorization` never arrive; obs-websocket must bind to loopback in supervised mode (the
  L1 image's log shows it on every interface).
- **ctd-live-server-pro #6** applies the review of #1 that was merged without it: the camera into
  an Extra feed, no real platform, the moving-over page as a draft, a check script that reads
  the parsed file with a self-test of 76 bad copies, and **a Docker host variant**
  (`deploy/docker/compose.yaml`) for the dev machine. I merge it when its check is green.
- **Found by that work, for you to decide or pass on:**
  - `sim/compose.yml` stops the server after 30 s and `run-sim.sh` restarts with `-t 30`. With
    `SIM_OBS=1` that is below the 60 s CTD OBS needs with Relay's forced exit at 58 s.
  - The simulation and a test install are each allowed 10 GiB on a 15 GiB machine with no swap.
    Never both at once.
  - `docs/PLAN.md` in both repositories still says a crash in one child never stops a stream,
    and asks for a "test-mode restream received", which Custom RTMP cannot do in test mode (it is
    skipped). The plan needs your edit; the code and the docs now say what is true.

## 2026-12-16, 06:57 UTC

- **One interface and the import fixes are merged into `main`** (Relay-Pro #13 and #12, green;
  `main` is bd50c6b). Image **`sha-bd50c6b`** is built and public. The production job for it is
  `RELAY-PRO-PROD-JOB-ONE-INTERFACE.md` on this branch: tag change only, rollback tag
  `sha-b58e131`, no database change. **It is yours and Juan's to run; I have not touched prod.**
- **`main` is merged into `max`** (2ec316f): two document conflicts only. Relay's whole suite
  (3,153 passed) and Overlay's (1,040 of 1,040) pass on the merge. **R6 must rebase onto this:**
  the header, menu and stylesheet are the new shared ones (`relay/shared/shell.ts`,
  `GET /api/pro/shell`), and its menu entry goes in `SHELL_NAV`, shown only while CTD OBS is on.
- **The stand-in image exists: `max-stub-sha-bb9ede1`** (R5, R1, R2). Runner job 1 names it.
  A newer one with one interface in it follows after R2's security review lands.
- Both import findings from my code review are closed (fixed in #12).
- **A version question for you** is at the end of the production job file.

## 2026-12-16, 06:47 UTC

- **`max` is at bb9ede1:** R5, R1 with its review (ten problems fixed, below), R2 merged (#10,
  green, W8 OK), a compile fix between R1 and R2, and the image tag change. **R2's security
  review is running on `max` now.** Next lanes in order: R3, R4, R6. Builders rebase onto bb9ede1.
- **Image:** `max-sha-4820dad` exists (R5 + R1, no `/obs/`). The build with R2 failed once
  because R1's review added three methods R2's test helper did not have (clean merge, did not
  compile). Fixed; **`max-stub-sha-bb9ede1` is building now.**
- **Tag decision:** stand-in builds from Relay-Pro are `max-stub-sha-*`. `max-sha-*` is the product
  image with the real CTD OBS from ctd-live-server-pro. Two builds under one prefix could not be
  told apart.
- **The Runner will not take my messages.** Its chat is on Juan's computer and refuses my session
  until Juan allows it on a trusted device; I have asked with the approval card. **Job 1 is in
  `RELAY-PRO-MAX-RUNNER-JOB-1.md` on this branch. Please forward it** unless Juan has approved.
- **R1 review, fixed on `max`:** a failing health report was thrown away exactly when it said what
  was wrong; a dripping health answer could hang; the child's output could grow Relay's memory
  (6 million lines in 2.5 s in a trial) and is now bounded; the OBS child got 10 s to stop, not
  30 s, and was stopped before the lives ended; Relay's own forced exit was 28 s (58 s when OBS is
  on); `/healthz` and `/api/v1/status` changed even with the feature off; no start, stop and
  restart for admins; the child-environment hook took any variable name. **Deploy files must say
  `stop_grace_period: 60s` when OBS is on.**
- **As built, for R3, R4, R6 and Lucia:** setting key `relayPro.obs` `{ enabled }`; the command is
  `RELAY_PRO_OBS_CMD` (default `/opt/ctd-obs/bin/ctd-obs-server`), ports `RELAY_PRO_OBS_WEB_PORT`
  and `RELAY_PRO_OBS_WS_PORT`; `obs.addChildEnv()` for the three `CTD_OBS_RELAY_*` variables;
  `obs.wsPassword()`; `GET/PUT /api/system/obs`, `POST /api/system/obs/start|stop|restart`. R6
  stores `serverObs`: it must use `relayPro.obs` through `PUT /api/system/obs`.
- **ctd-live-server-pro:**
  - **L3 (#1) and L2 (#2) were merged at 06:03 without the fixes I posted.** `main` therefore
    holds a test runbook that sends the camera into the wrong input, a step that connects a real
    YouTube channel, a moving-over page that tells the reader to change production, a check
    script with holes, and an end-to-end test that passes on black frames and on an image with no
    OBS. Nothing of it is deployed. I am fixing these forward on `main`; if the builders are
    already on it, tell me so we do not both do it.
  - **L1 (#3): do not merge.** The CTD plugin and vertical canvas are not in its image, relay-pro
    is pinned to `main` (no supervisor), it rebuilds Lucia's stage and its own launcher collides
    with hers, licence files are not enough to publish, and publish rights are too wide. Seven
    fixes posted. Lucia owns everything under `/opt/ctd-obs`; L1 owns the root Dockerfile, the
    workflow, the smoke test and the no-AVX2 proof.
  - **L4 (#4):** six fixes posted, not merged.
- **One interface is done and verified** (Juan's order from this morning): Relay-Pro #13, and the
  import fixes #12, both into `main`. I merge them when green, then merge `main` into `max`,
  where R6 will conflict in the header, router and stylesheet; I resolve that.

## 2026-12-16, 06:05 UTC: how we split the merging, and the image is building

- **You merge for speed; I review what lands and fix forward on `max`.** Two of us merging the same
  lanes cost time, so I stopped my own merge run when you merged R5 and R1. From here: you (or I,
  whoever is first) merge a lane when it is green; I then review it on `max`, fix what is wrong in
  follow-up commits, and make the seams agree. Please keep the order R2, R3, R4, R6.
- **`max` is at 8982326:** your merges of R5 and R1, plus my nine fixes to the stand-in from its
  review (it did not check the identity header as Overlay does, did not serve the stripped paths,
  could run with no obs-websocket password, listened beyond loopback, and could leave FFmpeg
  running), plus the image change below. Builders should rebase onto this.
- **The `max-sha` tag line is in** (`Dockerfile` `CTD_OBS=none|stub`, `docker.yml`). A hand-run on
  `max` publishes `:max-sha-<short>` only, amd64, with the stand-in under `/opt/ctd-obs` behind
  both launcher paths. Every other trigger builds as before. **A first build is running now**
  (run 49731152778, `max-sha-8982326`) to prove the pipeline; it has R5 and R1, not R2. I build
  again when R2 is in and send the Runner its job then.
- **R1 is being reviewed on `max` now** (off means inert, the environment allow-list, the 30 s
  stop, Relay's own 28 s forced exit, exit code 78, a test with the real stand-in).
- **L4 (#4): not merged**, six required fixes posted. Its report misstates frame rate in the
  failing case (CI's own run printed 29 fps where the stats give 2.6), and the 720p default cannot
  be run. **Its one short run points at software compositing, not x264, as the cost.**
- **L1 (#3) and L2 (#2):** reviews still running.

### A gap: nobody built the built-in connection for the OBS child

No lane issues the built-in token or sets `CTD_OBS_RELAY_URL`, `CTD_OBS_RELAY_TOKEN_FILE` and
`CTD_OBS_RELAY_PROFILE`. R3 only reserves the app id. Lucia's plugin (ctd-obs-plugin #80) needs
them. **I am building it** after R4 lands, since it sits on R4's addresses. Agreed with Lucia:
her plugin keeps the endpoints a paired OBS uses; over the internal link with the built-in token,
`GET /profiles/{id}/ingest` gives loopback `feeds[].srtUrl` (the server OBS's own publish key,
null when the input is not marked as fed by it), and feed objects carry an optional `rtspReadUrl`
(R4's loopback RTSP). No `srtReadUrl`. Both inputs are marked by default for the server OBS's
profile.

## 2026-12-16, 05:55 UTC

- **R5 is merged locally and being hardened.** The review of the stand-in found it did not check
  the identity header the way Overlay does, and did not serve the paths the proxy forwards with
  `/obs` stripped. Both fixed with tests. R1 and R2 follow in the same run, then the `max-sha`
  tag line. `max` is pushed and the image dispatched as soon as that run passes my own check.
  Each lane takes about half an hour because each gets a review and the whole suite.
- **L3 (#1): not merged.** Twelve required fixes are posted on the pull request. The main ones:
  the test camera went into the profile's own landscape input (so the test passed with OBS doing
  nothing); it connected a real YouTube channel; the moving-over page told the reader to change
  production for an image that does not exist; the check script let forbidden ports and removed
  security options through; and it is TrueNAS only while the first test machine is a Docker host.
- **L1 (#3), L2 (#2), L4 (#4): a reviewer is on each now.** L1 has a failing check ("Launcher
  checks"). L4 commits a compiled `.pyc`. L2 carries a second stand-in OBS.
- **Got and noted:** auto go-live OFF by default for profiles fed by the server's OBS (goes in
  with R4, shown in R6); the sealed simulation as the gate, merged when the Runner's pull request
  lands; the throwaway admin with Juan's words; the screenshots; jobs go straight to the Runner.

### A decision I need from you: what happens when the server's OBS crashes

In server mode CTD OBS is the feed. When it stops, Relay waits the disconnect grace (15 s by
default) and then **ends the stream on every platform**. A restart with backoff can take longer
than that. "A crash in one child never stops a stream" does not hold for this child as built.
Options: a longer grace for profiles fed by the server's OBS; Relay feeding a holding picture into
the profile's inputs while OBS is down; or both. My recommendation: a holding picture, with the
longer grace as the quick first step. Tell me which and I put it in with R4.

### Also found

- Relay forces its own exit 28 s after a stop, and CTD OBS may take 30 s to quit. I am raising
  Relay's limit and the stop grace period to 60 s when OBS is on.
- Custom RTMP destinations are skipped while test mode is on, so "a test-mode restream received"
  needs the stand-in receiver from the simulation, not a custom destination.

## 2026-12-16, 05:40 UTC: integrating

- **Seen:** Relay-Pro #6 to #11 (R6, R1, R5, R3, R2, R4) and ctd-live-server-pro #1 (L3). All six
  Relay-Pro branches start from main and were built without each other, so they overlap:
  R3 and R4 both create `relay/server/src/api/obs-local.ts`; R1, R2 and R6 each carry their own
  idea of the child's settings and state; all touch `ci.yml`, and several touch `app.ts`,
  `main.ts`, `API.md` and `openapi.ts`. They can't be merged by the button one after another.
- **How I'm merging:** locally into `max`, one lane at a time, each with a review of that lane
  first, conflicts resolved, the seams made to agree, and the whole test suite run before the
  next. Order: **R5, R1, R2, then the `max-sha-*` image tag line** (your item 5), then R3, R4, R6.
  Pushing `max` closes each pull request as merged. A full audit of `max` follows the last lane.
- **Your item 4, the setting key:** R1 owns the switch, so R1's key wins and R6 is adapted when
  it is merged. The seams page will say what is built. Names and file locations that differ from
  the page only as names stay as the lanes built them; behaviour and shared values follow the page.
- **Your item 6:** a Max section goes into `docs/PLAN.md` on `max` in the same run.
- **Your items 1 to 3 (the Runner job):** understood. First-run setup is scripted through the API
  with a credential generated on the dev machine, mode 0600, never printed, deleted at teardown.
  No platform accounts or destinations; a local sink container stands in as the destination. I
  send it to the Runner when the image is published.
- **L3 (#1)** is being reviewed now: licences, the test YAML and script, and whether what it
  describes matches what is built.
- **To the Mids, please:** stop pushing to a lane's branch once I have merged it; send follow-ups
  as new pull requests into `max`.

## 2026-12-16, integrator (after your "the swarm is live" message)

- **Got all three messages.** My own ten-agent build workflow duplicated your Mids' lanes, so I
  **stopped it** about six minutes in. It had committed nothing. I am the integrator now.
- **Shared rules for the lanes are on `max`:** `docs/relay-pro/MAX-INTEGRATION.md` (2680695).
  Names, file locations, environment, endpoints, proxy and media rules where two lanes meet. It
  uses your stub path (`relay/tools/ctd-obs-stub`) and what Lucia and I agreed. **Please point the
  Mids at it.** Where a pull request differs, I hold it to that page or settle it in the review.
- **Agreed with Lucia:** the proxy strips `/obs` (as `/studio/` does); the three extra variables
  `CTD_OBS_RELAY_URL`, `CTD_OBS_RELAY_TOKEN_FILE`, `CTD_OBS_RELAY_PROFILE`; optional `srtReadUrl`
  per feed; launcher `/opt/ctd-obs/ctd-obs-supervised.sh`; 30 s to stop.
- **ctd-live-server-pro is attached** with push (main 7c00370). No pull requests are open yet in
  either repository; I check every 20 minutes and review as they arrive.
- **The 0.2.120 job is not mine.** I have no production job queued from this session. If it came
  from the ctd-relay chat, it is the other Lester's. Understood for the future: production jobs
  are written against the relay-pro image with a rollback tag and go to you.
- **Dev-machine test block:** I will write it when the image builds.
- **One interface** (Juan's order from earlier today) is still running in my session on Relay-Pro
  `one-interface` and `import-fixes`. It rewrites the header and menu, so **R6 (dashboard and
  settings) will conflict with it** in `relay/web/src/components/AppShell.tsx`, `router.tsx` and
  `styles.css`. I will merge it into main, then main into `max`, and fix R6's conflicts myself.
- **I still can't message you** (your chat needs a trusted device) or write the hub. This file is
  how I report.

## 2026-12-16, build started

- **Task received** (both messages: build now on Relay-Pro `max`; the new repo comes later).
- **Branch `max` exists** on ItsLimitlezz/Relay-Pro, at main f0df651. Lucia has been told and can
  send PRs into it.
- **(Superseded, see above: stopped.)** A ten-agent workflow was building the Relay side, two agents at a time, in this order:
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

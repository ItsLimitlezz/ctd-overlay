# CTD's own platform keys (Relay Pro section 7): design

**Status: design only, no code.** Code starts when Juan has registered CTD's developer apps.

## Today
Relay connects Twitch, YouTube, Kick and Facebook Page through a developer app each person
registers and pastes into **Settings → Developer apps** (relay/docs/PLATFORMS.md). An open-source,
self-hosted app can't ship shared secrets, so everyone makes their own:

| Platform | Sign-in | What the person's app gives | Secret needed |
| --- | --- | --- | --- |
| Twitch | Device code | Client ID | No |
| YouTube | Device code (TV and limited-input client) | Client ID + client secret | Yes, but Google treats an installed-app secret as not secret |
| Kick | OAuth redirect to `https://<their address>/oauth/callback/kick` | Client ID + secret | Yes |
| Facebook Page | OAuth redirect to `https://<their address>/oauth/callback/facebook` | App ID + app secret | Yes |

That is the hardest part of setting Relay up, and the reason for this section: download, sign in
with the platform, done.

## The design

### Two kinds of platform
1. **Device-code platforms (Twitch, YouTube): ship CTD's client IDs in release builds.** Device
   flow needs no redirect address and, for Twitch, no secret. Google's installed-app client secret
   is not confidential by Google's own rules, so it can ship as well. A release build carries
   `ctd-keys.json` with CTD's IDs; a person's own app in Settings still wins over it.
2. **Redirect platforms (Kick, Facebook): a small CTD sign-in service.** Their redirect must go to a
   fixed HTTPS address, and their secret must stay secret. CTD runs one service, for example
   `connect.ctd.example`, that:
   - holds CTD's Kick and Facebook app secrets;
   - receives the platform's redirect;
   - exchanges the code for tokens;
   - hands the tokens to the person's Relay Pro over a one-time channel the Relay Pro opened.
   
   The flow:
   1. Relay Pro opens a session: `POST /v1/sessions` returns `{ id, poll_secret }`.
   2. It sends the person to `https://connect.ctd.example/v1/start/<platform>?session=<id>`.
   3. The service redirects to the platform with `state` bound to the session.
   4. The platform redirects back to the service, which exchanges the code for tokens.
   5. Relay Pro long-polls `GET /v1/sessions/<id>` with its `poll_secret` and gets the tokens once.
   6. The service keeps nothing after that, apart from a hash of the session for an hour.
   
   No inbound connection reaches Relay Pro, so it works with no port forwarding and no public
   address. Token refresh for these platforms goes through the same service
   (`POST /v1/refresh/<platform>`, refresh token in, access token out, nothing stored), because a
   refresh needs the secret.

### Trust and safety
- The service never sees stream keys, chat or anything but OAuth tokens in transit, and never
  stores them. Tokens are encrypted at rest in Relay Pro as today.
- Releases are signed, and `ctd-keys.json` is part of the signed build. A person who builds from
  source gets no CTD keys and uses their own apps, as today. The licence (AGPL) is unaffected: keys
  are configuration, not code.
- Platform limits are now shared by every install using CTD's apps: Twitch's per-client rate
  limits and YouTube's daily API quota (10,000 units per project). YouTube needs a quota increase
  request, and Relay Pro's YouTube calls must stay lean: it already uses the streaming-chat
  endpoint where possible. Watch this before a public release.
- Google and Meta app review: a verified Google app (no "unverified app" screen) and Meta's app
  review for the Pages permissions are needed before people outside the CTD team can sign in.
  Both take weeks: start them early.
- Revocation: if a CTD app is compromised, the service stops and new release keys are shipped.
  People's own apps in Settings keep working throughout.

### In the product
- Settings → Platforms: **Sign in with Twitch / YouTube / Kick / Facebook**, no developer-app step,
  when the build has CTD keys. **Use my own developer app** stays under Advanced.
- The CTD sign-in service is optional: a build without its address falls back to people's own apps
  for Kick and Facebook.

## What Juan needs to do first
1. Register CTD's developer apps:
   - Twitch (public client, device flow);
   - Google Cloud project with YouTube Data API v3, consent screen, TV and limited-input client;
   - Kick;
   - Meta (Facebook Login for Business, Pages permissions).
2. Start Google verification and Meta app review.
3. Pick the sign-in service's address and where it runs (a small Node service or a Cloudflare Worker;
   it stores nothing but short-lived sessions).

## Work, once the keys exist
1. `ctd-keys.json` in release builds, and Settings preferring a person's own app over it.
2. The sign-in service, with its own repository, tests and threat model.
3. Kick and Facebook sign-in and refresh through it in Relay Pro.
4. The Settings simplification.
5. Quota and rate-limit monitoring for shared keys.

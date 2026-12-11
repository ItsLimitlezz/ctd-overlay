# One sign-in: Relay signs people in, Overlay takes them

In Relay Pro people sign in once, to Relay. Relay passes who they are to Overlay (the Studio) in a
signed header on every request its proxy forwards to `/studio/`, and Overlay takes them as that
user: no second sign-in, no second setup code. Plan: [docs/PLAN.md](../PLAN.md) section 2. Code:
`relay/server/src/studio/identity.ts`, `routes.ts`, `proxy.ts`; `overlay/src/auth/relay-identity.js`,
`overlay/src/auth/index.js` (managed mode).

## What people see

- `/studio/` on Relay's port needs a Relay sign-in. Opening it signed out goes to Relay's sign-in
  page (`/login?next=/studio/…`) and back to the Studio after it. An API call signed out gets
  Relay's `401 { "code": "unauthenticated" }`.
- Signed in, the Studio opens as that person: Relay's admins are Overlay admins, operators are
  operators, and the person who set Relay Pro up (Relay's earliest admin) is Overlay's owner.
- Overlay prints no setup code of its own; Relay's is the only one. Overlay's setup
  (`POST /api/v1/setup`) answers `409 managed`.
- Settings → Account in the Studio says the account is Relay Pro's: its password, two-factor,
  sessions and sign-out are in Relay.
- Overlay pages (`/o/`, `/sdk/`, `/media/`) are not touched: they need no sign-in and carry their
  own keys, on Relay's port and on Overlay's own (4848). Overlay URLs are permanent.

## The header

`x-relaypro-identity: v1.<payload>.<mac>`

| Part | What |
| --- | --- |
| `payload` | base64url of JSON `{ v: 1, uid, name, role, owner, sid, iat, exp, jti, m, p }` |
| `uid`, `name` | Relay's user id and username |
| `role` | `admin` or `operator` (Relay's role) |
| `owner` | the earliest admin: the one who set Relay Pro up |
| `sid` | a hash of the Relay session (not its id or cookie); Overlay derives its CSRF token from it |
| `iat`, `exp` | issued and expires, in ms; 30 s apart |
| `jti` | 16 random bytes: each header is good once |
| `m`, `p` | the method and the path with its query that Overlay is asked for |
| `mac` | base64url of HMAC-SHA256(secret, `"v1." + payload`) |

Relay signs a header only for a request it forwards to `/studio/` from a signed-in person (its
session cookie). Before adding it, the proxy strips every incoming `x-relaypro-*` header, every
`x-skp-*` but Overlay's own two client headers, and Relay's session cookie, so a client can never
send one itself. A client's `Connection` header may name hop-by-hop headers for the proxy to drop,
but never an end-to-end one (`Authorization`, `Cookie`, `Host`, `Origin`, `Content-*`, `If-*`,
`x-skp-*`, `x-relaypro-*`, `X-Forwarded-*`, `Sec-*` and a few more: `connectionMayDrop` in
`proxy.ts`), so Overlay always gets the request Relay's sign-in check decided on (a
`Connection: authorization` can't turn a token request into a cookie one after the check).

Overlay takes a header only when all of these hold; a request with a header that fails any of them
is refused (`401`), never treated as signed out:

- it came from a trusted proxy (`SKP_TRUST_PROXY`, so `req.client.proxied`) **and** the peer is
  loopback (`isLoopback`, IPv4-mapped addresses too): Relay's proxy, not a client on the network;
- its MAC is right (constant-time compare);
- it is in time: issued no later than now (5 s skew), not expired, valid for at most 60 s;
- it names this request: `m` and `p` are the method and the URL Overlay got;
- its `jti` has not been seen before (kept until it expires);
- its claims are well formed (`owner` only with `role: admin`).

The result is kept for the request: an open event stream checked again at each heartbeat stays the
person who opened it. Relay ends such a stream when that person's Relay session ends (sign-out,
expiry, removed user), checked every 30 s.

## The secret

32 random bytes, hex, in `$DATA_DIR/overlay-config/relay-identity.key`, mode 0600 (the directory is
0700). Relay makes it before Overlay's first start and keeps it; Overlay gets its path in
`SKP_RELAY_IDENTITY_FILE` and reads it at startup (a missing or malformed file stops Overlay with
an error on the Studio's status). Overlay reads it again, at most every 5 s, when a MAC doesn't
match. Rotate: delete the file and restart Relay Pro.

## Overlay's managed mode

On when `SKP_RELAY_IDENTITY_FILE` is set (Relay Pro sets it; it requires a loopback address in
`SKP_TRUST_PROXY`, which Relay Pro also sets).

- **Users.** Each Relay user is an Overlay user, found by Relay's user id (`relayId`), never by
  name. It is made the first time Relay sends it (no password), and its role and name follow
  Relay's each time (a name another account has gets `-2`, `-3` …). Overlay's owner from before
  Relay Pro (its own setup, or moved over from regular Overlay) becomes the Relay owner's account.
  If Relay's owner changes (the first admin removed or made an operator), the old owner becomes an
  admin when the new one is first seen, and the one who is no longer Relay's owner gets the role
  Relay gives them: there is never more than one owner, and it is Relay's.
- **Own sign-in off.** `POST /api/v1/auth/login` answers `403 managed`, except **break-glass**: the
  owner, with their Overlay password, from the local network (a private address), for when Relay
  is down. Their session works only from the local network. The owner's break-glass password is
  set on the machine (`skp user password <owner>`), or is the one they had before Relay Pro.
  Sessions of anyone else are refused.
- **API tokens** keep working: Overlay's (`skp_pat_…`) straight on port 4848 and through Relay at
  `/studio/api/` (Relay passes them on without a sign-in, Overlay checks them; LAN-only as before),
  and the command line's local token on the machine. Relay checks only that the header looks like
  one, so it passes a token request on only to routes that need a token: never to Overlay's setup
  (`/api/v1/setup`), its sign-in, session and account routes (`/api/v1/auth/…`) or its OpenAPI
  document, which Overlay serves to anyone. Those need a Relay sign-in (signed out: Relay's `401`);
  the path is matched as Overlay's router reads it (dot segments resolved, segments
  percent-decoded: `tokenMayReach` in `routes.ts`). A Relay user can make Overlay tokens in the
  Studio (they are that user's). Relay's own tokens work on Relay's `/api/v1` as before.
- **The LAN-only rule** (`SKP_EXPOSURE=lan`, Overlay's 403): a request with a valid identity is
  served wherever its client is, since Relay has signed the person in (through the Cloudflare
  tunnel too, section 5). Everything else keeps the rule, requests straight to port 4848 included.
  "The local network" for a client is RFC 1918, loopback, link-local, carrier-grade NAT (100.64/10)
  and IPv6 unique-local only (`isLanClient` in `overlay/src/net.js`), for this rule, setup and the
  break-glass sign-in alike. `0.0.0.0/8`, TEST-NET, `198.18.0.0/15`, multicast, `240.0.0.0/4` and
  NAT64 (`64:ff9b::/96`) are nobody's LAN, though downloads still never go to them
  (`isPrivateAddress`, unchanged).

## Tunnel visitors

Through the Cloudflare tunnel (off by default, section 5) cloudflared reaches Relay over loopback,
on a listener of its own. For the Studio that means:

- **Who the client is.** Relay passes Overlay the visitor's address from Cloudflare's
  `Cf-Connecting-Ip` (`tunnel/trust.ts`) in `X-Forwarded-For`. A missing or unusable header, or
  one that names a LAN or loopback address, becomes **`192.0.2.1`** (RFC 5737 TEST-NET-1;
  `UNKNOWN_TUNNEL_CLIENT`), which Overlay never counts as LAN: an unsigned request from the tunnel
  (an Overlay token, say) gets Overlay's LAN-only 403, and the break-glass sign-in is refused. It
  used to be `0.0.0.0`, which Overlay took for "this machine". Chosen over a separate "from the
  internet" header to Overlay because the address is what Overlay's rules, rate limits and audit
  log already read, and both halves test the joint (`tunnel/trust.test.ts` loads Overlay's
  `isLanClient`). Reserved addresses Cloudflare might pass on (`240.0.0.0/4`, `198.18.0.0/15`,
  NAT64) reach Overlay as they are, and are not LAN there either.
- **Its scheme.** The browser is on `https://<tunnel hostname>` while cloudflared speaks plain HTTP
  to Relay: for a tunnel request the proxy takes the client's scheme as `https`, both to match the
  `Origin` against Relay's own (so the Studio can save) and for `X-Forwarded-Proto` (so the overlay
  links Overlay builds say `https://`).

## CSRF: Overlay's `x-skp-csrf` kept

State-changing requests through Relay still need Overlay's `X-SKP-CSRF` header. For a Relay user its
value is HMAC(secret, `"csrf:" + sid`): `GET /studio/api/v1/auth/session` gives it to the admin UI as
before, and it changes with the Relay session. Kept rather than replaced by Relay's own CSRF check
because:

- Relay's CSRF check covers its own `/api/` only, and Overlay's admin UI already sends
  `X-SKP-CSRF` (and fetches a new one when it is refused): nothing changes in the UI;
- it is a second layer beside Relay's `SameSite=Strict` session cookie and Overlay's Origin check
  (the proxy passes a foreign `Origin` on, and Overlay refuses it), so a same-site page (another
  app on the same host name) still can't make changes;
- the identity header alone can't serve as one: Relay adds it to whatever the browser sends.

## Tests

- Relay (Vitest): `studio/identity.test.ts` (secret file, owner, claims), `studio/routes.test.ts`
  (sign-in asked for, redirect, 401, Overlay tokens and the routes they never reach, a client's
  `x-relaypro-*` stripped, `Connection` never naming end-to-end headers, the tunnel's https, the
  signed header and its role mapping, streams ended at sign-out), `studio/studio.e2e.test.ts` (the
  real Overlay: no setup code, the owner with no second sign-in, roles, CSRF, a forged header; through
  the tunnel listener: a change saves, a token meets the LAN-only rule, no sign-in route for a
  made-up token), `tunnel/trust.test.ts` (what Relay passes on is never LAN to Overlay),
  `web/src/router.test.ts` (back to the Studio after sign-in).
- Overlay (`node --test`): `test/relay-identity.test.js` (forged, expired, replayed, misdirected and
  non-loopback headers; role mapping and the owner; break-glass, refused from reserved addresses;
  tokens; CSRF; the LAN-only rule), `test/net-exposure.test.js` (which client addresses are LAN).

## Open

- A Relay user removed in Relay keeps their Overlay account and its API tokens until the owner
  removes it in the Studio's Users page (Relay doesn't tell Overlay).
- Overlay accounts made in the Studio's Users page can't sign in (managed mode): people are added
  in Relay.
- The owner is worked out as Relay's earliest admin, not stored at setup: if that person is made an
  operator, the next earliest admin becomes Overlay's owner when next seen.

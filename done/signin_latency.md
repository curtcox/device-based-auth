# Sign-in latency (net.client.latency for sign-ins)

Status: **built 2026-12-13** (task `^net-followups`, the last item of
[network_constraints.md](network_constraints.md) §13a). Owner decisions: §7; as built: §8.

## 1. What is missing

An account's sign-in rules (`PUT /api/v1/settings/sign-in-gates` with `net`, per site or
default; network plan §9) take addresses only: `cidrs`, the account's `lists` and `dns` names.
`latency` is refused (`invalid_net`, src/api/sign-in-gates.js), because the plan assumed latency
needs a DPoP key to time and a browser session has none. The same goes for the dashboard's own
rule (done/dashboard_net_rule.md §3).

The key is not needed. What latency measures is this: the server hands out an unpredictable
nonce, and gets it back on the next request, within N ms, from the same caller and address. The
caller can be a session as well as a key. A caller can always seem slower, never faster: it
cannot send back a nonce it has not yet received. This is the same upper bound DPoP timing gives
(network plan §7.1).

## 2. Who signs in

`POST /oauth/authorize` (src/api/oidc.js `oidcAuthorize`) is called by one of:

- **A browser session** (the consent page, frontend/js/authorize.js, signed in with Clerk, a
  passkey or a recovery code). This caller has no DPoP key.
- **A device** (DPoP: the SDK's or the CLI's own sign-in). A grant's latency is already timed for
  these with RTT nonces in proofs (src/auth/dba-net.js), and `auth.device.rtt` is the measurement.

## 3. Design

**Rule.** A sign-in rule may add `latency: { max_rtt_ms, samples? }` beside `addresses` (the
same shape as a grant's `net.client.latency`: max_rtt_ms 1–10000; samples 1–3, default 3, so
the `login` price still covers it, §6). A rule may hold latency without addresses.

**Nonce.** The Worker's existing RTT challenger (dba-net.js `dbaRtt`, keyed off
TOKEN_SIGNING_KEY) issues and checks it. For a device the binding is its `jkt`, as now. For a
session it is `ses:` + SHA-256(session id), and the request's address in both cases. Nonces stay
stateless: issued time, samples taken and best so far are inside the HMAC'd nonce, as now.

**Flow.**
1. The consent page posts `/oauth/authorize` as it does now.
2. `op_sign_in` (account/sign-in.js) gets `rtt` (the measurement, or null). If the site's rule
   has latency and there is no measurement, or it is over `max_rtt_ms` with samples left, it
   answers `{ status: 'rtt_needed', rtt: { max_rtt_ms, samples_left } }`. It stores no code.
3. The Worker answers `401 use_rtt_nonce` with `rtt_nonce` and `rtt`. A device gets the existing
   `use_dpop_nonce` with the nonce as `dpop_nonce`, which the CLI and SDK already answer.
4. The page takes its samples without the account object: `POST /api/v1/rtt { nonce }` (PUBLIC,
   Worker only) checks the nonce against SHA-256 of the session token it was sent with and the
   address, and answers the next nonce, with the sample count and the best time so far inside it.
   No session lookup is needed: the binding only has to match, and `/oauth/authorize`
   authenticates the session for real.
5. The page posts `/oauth/authorize` again with the last `rtt_nonce`. The Worker checks it
   (binding, address, age at most 30 s) and passes `rtt: { rtt_ms, samples }` to `op_sign_in`.
6. A sign-in still over the limit after its samples is refused like an address:
   `net_not_allowed`, "…only within N ms of devicebasedauth.org". The site gets `access_denied`.

**Measurement point.** Each measurement is one round trip from Cloudflare's edge to the browser,
plus the page's own handling of the 401 (a few ms). The page re-posts from a `fetch` handler, with
no rendering in between. The time is to devicebasedauth.org's edge, not to the site: the rule
means "near the edge that answered", as for grants (spec/net-server.md has the site's own check).

**ID token.** `dba_net` gains `rtt_ms` (the best measured) when the rule has latency, beside
`addr_ok`.

**Loosening.** Removing latency or raising `max_rtt_ms` widens the rule, so it waits for the
site's sign-in gates like an address change (netLoosening in account/sign-in.js). Adding latency
or lowering the limit applies at once.

**Cost.** `login` is 18 µ$, with a worst case of 9.83 µ$ (floor 16.0). A timed sign-in adds
one 401 (a Worker request and a call to the account object) and up to 3 Worker-only samples:
about 1.5 µ$, so the floor becomes about 18.4 if the 401 reaches the account object, or 17.7 if
the Worker can answer it alone. SL2 measures this. If the floor goes over 18, `login` would need
a timed variant (§7, decision 3). The counts go in the `login` row (a side file, since
cost-policy.js is at its size limit).

## 4. Clients

- **Consent page** (frontend/js/authorize.js): on `401 use_rtt_nonce`, post again at once with
  the nonce, up to `samples_left` times. While timing it shows "Checking your connection…". On
  `net_not_allowed` it shows the message as for addresses.
- **CLI and SDK**: nothing new (use_dpop_nonce is already handled, up to 5 retries).
- **Dashboard** (Gates page, sign-in rules): a "Within … ms" field per rule, with the measured
  round trip of this browser shown beside it (`GET /api/v1/net-test` already gives it to devices;
  for a session the page times one nonce round trip itself, see §5).

## 5. Pieces

| Step | What | Where |
|------|------|-------|
| SL1 | Accept `latency` in sign-in rules; loosening for it | src/api/sign-in-gates.js, account/sign-in.js |
| SL2 | Session RTT nonces, the 401 / retry, `rtt` into op_sign_in, `dba_net.rtt_ms` | src/auth/dba-net.js, src/api/oidc.js, account/sign-in.js |
| SL3 | Consent page retry; Gates page field; `GET /api/v1/net-test` for sessions (timed by one nonce) | frontend/js/authorize.js, dashboard Gates page, src/api/net-test.js |
| SL4 | Specs (spec/credential.md sign-in settings, OIDC claims), networks guide, cost counts, Playwright | — |

Tests: a unit test per step; Playwright signs in with a rule of `max_rtt_ms: 10000` (passes) and
of 1 ms (refused after the samples), the latter with a page route that delays the re-post.

## 6. Open points

- The dashboard rule (done/dashboard_net_rule.md) checks every dashboard request. Timing each
  one would double every request. If it gets latency, the time would be measured once at the
  dashboard pass (`dashnet:` record, `DASHBOARD_NET_PASS_MS`) and not per request. See §7.
- Rate: `POST /api/v1/rtt` is public and costs one Worker request and an HMAC. It needs the
  same per-address limit as other public routes.

## 7. Owner decisions (2026-12-13: site sign-ins only; `dba_net.rtt_ms`; 18 µ$, ≤3 samples)

1. **Scope.** (a) Site sign-ins only (recommended), or (b) also the dashboard's own rule, timed
   once per dashboard pass.
2. **ID token.** (a) Add `dba_net.rtt_ms` (recommended: sites can log it, and it is no more
   than they can measure themselves), or (b) only `addr_ok`-style `rtt_ok: true`.
3. **Price.** (a) Keep `login` at 18 µ$ with at most 3 samples per sign-in (recommended), or
   (b) allow 5 samples and add a `login_timed` price (about 20 µ$) for sign-ins whose rule has
   latency.

Owner 2026-12-13, after the floor was measured: no timed sign-in fits the 18 µ$ `login` (the
floor allows at most 10.0 µ$ worst case; the timing adds about 1.1), so a timed sign-in is
charged `login_timed`, 20 µ$ at its floor, to the site's owner, with at most 2 samples.

## 8. As built

- Rule: `latency: { max_rtt_ms, samples }`, samples 1–2, **default 1** (as for grants), no
  `reuse_s`; addresses optional. The dashboard's own rule refuses latency.
- Nonces: the Worker's RTT challenger, bound to `signin:<rtt_key>` (a random key the consent
  page chose) and the address; at most 10 s old (the challenger's own limit). The address is the
  binding that matters: a helper elsewhere cannot answer for the page.
- `POST /api/v1/rtt { key, nonce }` (PUBLIC) only rotates a nonce it is given (no unauthenticated
  issuing), refusing past the second sample (`rtt_samples_taken`).
- `op_sign_in` takes `rtt`; returns `rtt_needed` until the samples are taken; a gated sign-in is
  timed only when its request opens (`req.rtt_ms` is kept for the ID token).
- Charging: `login_timed` when the code carries `dba_net.rtt_ms` (src/api/oidc.js); usage counts
  both as logins. Counts: src/utils/cost-policy-sign-in.js.
- Clients: the consent page (frontend/js/authorize.js `timeRoundTrips`); the dashboard's api()
  answers up to 5 nonce challenges and never treats one as a revoked credential. CLI and SDK
  devices answer `use_dpop_nonce` as before.
- Dashboard: the Gates page's "Where sign-ins work" section (frontend/js/dashboard-signin-net.js)
  sets default and per-site rules (ranges, the account's lists, a round-trip limit); host names
  stay API only.

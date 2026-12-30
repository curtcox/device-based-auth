# devicebasedauth.org pricing and cost model

Prices live only in `src/utils/pricing.js`; rates and per-operation resource counts live only in
`src/utils/cost-policy.js`. `src/utils/pricing.test.js` fails if any price drops below its floor,
and `src/cost-counts.test.js` fails if an operation does more work than `OPERATIONS` counts. The
public pricing page and `GET /api/public/config` (`price_table`) read the same constants.

**Generated price list.** `node scripts/generate-prices.mjs` writes `pricing/prices.json` from the
cost model: for each operation its worst-case cost, the band the model allows (the floor, and the
highest price at or under a 50% margin) and the price charged; a test fails when it is stale, and
`GET /api/v1/prices` serves it labeled with the operator and platform (`PRICES_OPERATOR`,
`PRICES_PLATFORM`; PRINCIPLES.md §4.1.6, §4.2.4). The prices themselves are the owner's, set in
`PRICES` within or above the band (owner decision 2026-12-13): CI fails below the floor and warns
above the ceiling (`npm run check:price-ceiling`).

**Approval (STATUS decisions).** Approved by the owner: issue/rotate, renew, online decision,
metered read, token, OpenID Connect sign-in and audience (D6, D11, D15), and the security email
`notice` price (D9). Joined reads (D20, 2026-11-29) use the lowest integer µ$ floor; service issuance/renewal reuse the existing prices, and sibling reads are charged normally. On
2026-12-15 the owner approved the rest as charged: gate requests and confirmations (D13), address
lists and checks (D17), customer CAs, link calls, timed sign-ins and the account export.

Rates are cronly's provider list prices (checked 2026-11-15/16) and hashbin's price-floor sheet.
Re-count `OPERATIONS` whenever a handler adds a Durable Object call or a storage write.

**Free on purpose (proposed):** a credential for tally alone, approved by a person, and confirming
it (at most 5 issued per account per UTC day, `FREE_LEDGER_ISSUES_PER_DAY`). Money moves in tally,
so charging to reach it would lock out an account with no DBA allowance, and tally's operator
before DBA has a tally key.

## Rules

- Money is integer micro-dollars (µ$): $1 = 1,000,000 µ$.
- Prepaid balance, no subscription, held in tally: people top up there (tally's own limits and
  card fee apply) and give DBA an allowance. DBA takes no card payments and keeps no balance of
  its own; it charges against a lease of the allowance (see "Money in tally" below).
- A balance never goes negative: every charge checks funds in the same storage transaction.
  Issuance additionally checks funds **before** allocating a status index or signing.
- **Price-floor test:** `price × 0.92 ≥ 1.5 × ceil(worst-case marginal cost)` (0.92 = revenue kept
  after refunds/disputes; 1.5 = minimum margin), so the floor is `ceil(1.5 × ceil(cost) / 0.92)`.
  Included Cloudflare allowances are ignored.

Joined reads and opt-in hourly cache-only alert checks use `joined_read` (14 µ$). Sibling summary refreshes are charged separately: Hashbin 1¢ per refresh (owner-approved 2026-11-29); Cronly/Subetha normal read prices. Failed refresh attempts are also cached for 60 seconds so polling cannot multiply sibling charges.

Site-event publish tokens (B11 J7) use `event_token` (10 µ$, the lowest integer passing the cost floor), charged to the source site that asks; the site folds it into its own event price. An account event's receipt (`POST /api/v1/joined/event-receipt`, which marks DBA's cached joined summary stale) is `event_receipt` (10 µ$, the lowest integer passing the cost floor), likewise charged to the source site. Event consent reuses `issue`, and its renewal `renew` (only while used within 30 days). Source sites charge their own event fee: Cronly `site_event` 51 µ$, Hashbin 1¢ (owner-approved 2026-11-30, its smallest ledger unit). Publishing itself is paid from the user's subetha balance at subetha's normal message prices, within the consent's monthly budget.

Selected DBA provider-link failure and limit events (B17 VX2) use `provider_event` (17 µ$,
the lowest integer passing D37's family floor). The fee is charged once when an event is queued,
in the link-state transaction, and prepays two delivery attempts within ten minutes, including
fresh publish tokens and signatures. It is separate from the link's monthly token/broker fee cap;
cap refusals stay free and do not enqueue events. Insufficient DBA credit or a full queue skips a
notice. Withdrawal or delivery failure does not refund the staging fee. Subetha publishing is
separate and remains within the consent's publishing budget. No selected type means no event fee.

Operator-paid model calls (B17 VX10 payer `balance`, flag `operator_payers`, off until DBA's own
vendor organizations are registered) cost `broker_fee` plus `ceil(1.64 × list cost) +
operator_tokens` (18 µ$, its floor, which also covers screening an OpenAI call with OpenAI's free
moderation first) for the tokens the vendor reports, with list costs per model in
`OPERATOR_MODELS` (`src/utils/cost-policy.js`): Claude (Anthropic's first-party rates), OpenAI
(gpt-6.2-astra, gpt-6.2-sol, gpt-6.1-terra, gpt-6-luna; Standard tier, dearer above 272K input
tokens, cache writes at the 30-minute rate and 12-hour writes counted twice) and Gemini on Vertex
(gemini-4-neon, -hydrogen, -carbon, -argon at the non-global endpoint rates, which are 10% above
global). The OpenAI and Gemini rates were read from the vendors' pages on 2026-12-02; Gemini 3.x
Flash introductory prices end 2026-12-31, so those models are left out until then. 1.64 × 0.92 keeps more than the 1.5 margin on the
tokens. The most a call can cost is held from the balance first and the rest released after it; a
hold whose usage never arrives is charged in full after 15 minutes. Calls through the user's own
link pay only `broker_fee`; the vendor bills the user.

GitHub secret scanning reports (`POST /api/v1/github/secret-scanning`, GH8, flag
`github_secret_scanning`) are free and the operator's cost: a security service bounded by GitHub's
volume. Each report is one Worker request with a cached key fetch, one AccountDO operation per
leaked DBA key (a revocation, an audit row and an alert) and one signed request per 50 sibling keys.

An operator-paid call carrying inline images or documents (base64 only; at most 20, or 4 images for
OpenAI) is held by the vendor's own free token count rather than its bytes, since a small image or
a short PDF can cost more tokens than it has bytes. It also pays `operator_media` (4 µ$, its floor)
with the fee, for the count and, for OpenAI, one moderation request per image.

`POST /api/v1/openai/moderations` (flag `operator_payers`, OA8) costs `moderation` (10 µ$, its floor)
per call: OpenAI's moderation is free, so the price covers only DBA's own work (the charge, the
operator's workload exchange and one subrequest to OpenAI). Sites use it to screen what their users
publish, such as subetha's topic moderation.

Microsoft Graph and Google event routes (B17 VX4(a), MS4/GO4) each keep a vendor subscription
alive. Creating one is `trust_change` (67 µ$), as a GitHub route. Renewing it is `provider_watch`
(362 µ$, the family floor, set by its costliest member: a Drive file channel renewed every 16
hours), charged at the first renewal of each 30 days, so a route deleted before its first renewal
pays only its creation. Each routed delivery is `provider_watch_event` (20 µ$, the family floor):
`provider_event`'s work plus reading the changed item with the owner's token (the named mail,
event or Drive file, or the route's share of a Graph delta or Calendar sync-token listing). A
listing that finds nothing is not charged. A renewal refused for
balance stops the route; it is not retried.

A Google Directory sync on a workspace link, an Entra group sync on an Azure graph link, or
GitHub's membership reconcile on an organisation installation (B17 VX7 G6, B12 GH7), reads up to
ten named groups (for GitHub: the organisation's members and up to ten teams) once a day and writes
what changed into the Workspace customer's, the tenant's or the organisation's roster. All three
share one implementation and one set of prices. Turning one on is
`trust_change` (67 µ$). Each daily run is `directory_sync` (40 µ$, its floor: the link, the
delegated, app-only or installation token, up to 50 member pages (100 for GitHub), a snapshot of up to 10 000 users read and kept a day) plus
`directory_fact` (28 µ$, its floor) for each membership fact it writes: the roster row, the
registry index, the linked account's record and audit row, and their later deletion. Facts live
three days and are rewritten every other day, so a steady group of n users costs about
40 + 25 × n µ$ every other day and 40 µ$ on the days between. A run is charged before it writes; one
the balance cannot pay stops the sync, and what it wrote lapses within three days.

An import with proxy-asserted provenance (B17 VX12, `POST /api/v1/<vendor>/import`) is priced as
its parts: `provider_proxy` (20 µ$) for each vendor call it makes (two or three: resolve or read
the version, download, check the version again), `provider_proxy_mib` (5 µ$) per started MiB above
the first, and `provenance_sign` (10 µ$) for the statement, so a small file costs 50–70 µ$. Calls
made before a failure are charged, as the proxy charges every call it forwards. Its measured work
stays within the counts of those parts (`src/provider-imports.test.js`).

Combined app budget checks use `app_budget_check` (30 µ$, the minimum integer floor under D20).
Issuance charges the normal 93 µ$ plus the first check; later checks prepay before any sibling
request. The owner chooses daily (default, owner approved 2026-11-29) or hourly checks. Hashbin’s
1¢ per check adds about $0.30 or $7.20 per 30 days respectively. These monitoring charges sit
outside the app’s own grant allowance. Each site still enforces its hard monthly cap between
combined checks; the combined limit can be exceeded during the interval or upstream failures.
Missing DBA funds or joined consent pauses monitoring until an explicit owner resume.

## Unit rates (µ$)

| Resource | µ$ |
|----------|----|
| Worker request | 0.30 |
| Worker CPU ms | 0.02 |
| Durable Object request | 0.15 |
| DO row written (a delete counts as a write) | 1.00 |
| DO row read (measured by the cost monitor; too small to count per operation) | 0.001 |
| DO storage, per KB-month | 0.20 |
| R2 class A (write) | 4.50 |
| R2 class B (read, cache miss) | 0.36 |
| Amazon SES email sent | 100 |

## Prices and worst-case costs

Counts are those in `OPERATIONS`. Every operation a device can ask for with a DPoP proof includes a
**DPoP nonce challenge** (D15): an account's object asks for its own nonce during its first 60 s
after starting, so the device's first request may be answered `401 use_dpop_nonce` and sent again
(1 Worker request, 1 DO request, 2 ms, already in the counts below). Online decisions and security
emails do not include it.

| Operation | Who pays | Counted (per `OPERATIONS`) | Cost µ$ | Floor µ$ | **Price µ$** |
|-----------|----------|----------------------------|--------:|---------:|-------------:|
| Issue a credential (enrollment approval or API) | Issuing account | 4 Worker req, 21 DO req, 27 rows, 93 ms CPU, 6 KB × 13 months, a revoked device's 0.5 KB for the rest of ten years, 1 R2 write — includes a **prepaid revocation** and its webhook deliveries, an enrollment token's check and use counter, Web Push notices, the **deletion of its records** after 13 months, and the nonce challenge | 67 | 111 | **111** |
| Rotate a credential to a new key | Issuing account | Same as issue (new status index, old one revoked) | 67 | 111 | **111** |
| Renew (same key) | Issuing account | 2 Worker req, 6 DO req, 9 rows (incl. month rollover and later deletion of its ledger, receipt and audit rows), 12 ms, 1 KB × 13 months, incl. the nonce challenge | 15 | 27 | **27** |
| Online authorization decision | Audience owner | 1 Worker req, 4 DO req, 7 rows (balance, daily aggregate row, month summary, decision row and its later deletion, and either a usage counter and its deletion or a step-up request and its deletion), 15 ms (incl. notices of a step-up request), 0.5 KB × 3 months | 10 | 18 | **18** |
| Gate request, per gate contacted | Account that owns the gates (the credential's issuer) | 2 Worker req, 4 DO req (the answer: authentication with the rate limit and the account; the alarm that prunes it; the nonce challenge), 9 rows (balance and daily aggregate row; request row; its answer or timeout settlement; an audit row and its deletion after 13 months; the row's deletion when used or pruned; for TOTP and security keys, the gate row's last step or signature counter), 27 ms (Web Push to up to 5 browsers; the notice of an allow by timeout; code and signature checks), 0.5 KB × 13 months | 14 | 25 | **25** |
| Webhook gate request, per webhook gate contacted | Account that owns the gates | As a gate request, plus the signed POST to the service (2 ms) and the transaction recording its outcome (1 row) | 15 | 27 | **27** |
| Duo or Okta Verify gate request, per vendor gate contacted | Account that owns the gates | As a webhook gate request, plus up to 24 status polls, each an alarm wake-up (24 DO req, ~2 ms each) | 19 | 33 | **33** |
| Group gate invite, per member invited (**approved 2026-11-29, B17 G5**) | Account that owns the group gate, on top of the gate request | 2 Worker req, 11 DO req (the invite to the member's account; the settle notice; worst case the member answers from a device: authentication, the invite, the registry and roster re-checks, the asking account's count, the invite marked answered, the nonce challenge; the roster and registry lookups and the charge of the fan-out, counted in full per invite), 12 rows (invite and rate rows and the invite's delete; the request row and an audit row on each side, each deleted after 13 months; balance and daily aggregate; the request row recording the invitees), 17 ms (Web Push to up to 5 browsers; the answer), 2 × 0.5 KB × 13 months. A request to 25 members costs 22 + 25 × 30 = 772 µ$. Approved by the owner 2026-11-29; group gates are on in production (flag `group_gates`, which can turn them off) | 19 | 33 | **33** |
| Confirmation issued (periodic confirmation) | Account that issued the credential (its gates are charged as gate requests) | 2 Worker req, 3 DO req, 5 rows (credential row, balance and daily aggregate row, an audit row and its later deletion), 7 ms (signing), 0.5 KB × 13 months, incl. the nonce challenge | 9 | 17 | **17** |
| Named address list, create or replace, per started 1,000 ranges | Account that owns the list | 3 Worker req, 8 DO req (the request; a debounced publish from the alarm; the list's later free delete with its tombstone and purge; the nonce challenge), 20 rows (list row, chunk of ranges, charge rows, audit rows, alarm, publish bookkeeping, and their later deletion), 15 ms, 44.5 KB × 13 months, 2 R2 writes (the publish and the delete's tombstone) | 149 | 245 | **245** |
| Named address list, each day its published life is extended to 13 months after a create or replace | Account that owns the list | Re-signing every 20 hours (1.2 a day): an alarm wake-up, 2 rows, ~5 ms to sign up to 600 KB, one R2 write | 10 | 18 | **18** |
| Certificate authority created | Account that owns the CA | 2 Worker req, 4 DO req (authentication with the rate limit, the create, the purge's alarm wake-up, the nonce challenge), 13 rows (CA record, charge rows, audit row, purge alarm, and their later deletion), 10 ms (P-256 key, sealing, CSR), 2 KB × 13 months | 20 | 35 | **35** |
| Certificate authority certificate uploaded or renewed | Account that owns the CA | 2 Worker req, 5 DO req (authentication, reading the CA, storing the chain, the purge's wake-up, the nonce challenge), 13 rows, 16 ms (up to 5 certificates parsed and signatures checked), 20 KB × 13 months | 67 | 111 | **111** |
| Provider link call | Account that owns the link | 2 Worker req, 4 DO req (authentication with the rate limit, reading the link, the charge, the nonce challenge), 7 rows (balance, day aggregate with month archive, link month spend, nonce), 24 ms (unsealing the secret, checking input, one vendor subrequest, up to 2 MB of audio passed through) | 9 | 17 | **17** |
| Security email (D9) | Account it is sent to, when it is queued | 3 DO req (up to 3 alarm wake-ups, one per attempt), 15 rows (charge: balance, ledger and receipt rows and their later deletion; queue row and alarm; attempts' rewrites or deletion and next alarms; an audit row and its deletion; the digest's last-sent row), 10 ms (SigV4 signing per attempt), 0.5 KB × 13 months, **1 SES email** (100 µ$; retried only when SES answered that it did not take it, so at most one is billed) | 118 | 195 | **200** |
| Joined balance read (D20) | Caller, including dashboard | 2 Worker requests, 3 DO requests, 5 writes, 17 ms CPU, 6 KB-months of bounded cache; three public deployment opt-in checks and up to three signed sibling requests, each billed separately by its site | 9 | 17 | **17** |
| Metered API read (API key or non-dashboard device) | Caller | 2 Worker req, 5 DO req (authentication with the rate limit, charge, up to two for the read, the nonce challenge), 3 rows (balance, daily aggregate row, month summary), 5 ms | 6 | 12 | **12** |
| Token exchange (≤10-minute bearer token), X.509 client certificate (≤24 h), or an MCP app's token refresh (1-hour access token) | Issuing account | 2 Worker req, 5 DO req, 3 rows (balance, daily aggregate row, month summary), 7 ms, incl. the nonce challenge | 6 | 12 | **12** |
| OpenID Connect sign-in | The site (audience owner) | 3 Worker req, 8 DO req, 6 rows (code put, taken and deleted; balance; daily aggregate row; month summary), 12 ms, incl. the nonce challenge | 10 | 18 | **18** |
| Register or change an audience | Audience owner | 2 Worker req, 6 DO req, 11 rows (incl. later deletions, and turning account changes on or off), 7 ms, 4 KB × 13 months, incl. the nonce challenge | 24 | 43 | **47** |
| Account change sent to one of the owner's audiences (**approved at its floor 2026-12-19**) | Account the change is on, before the first attempt | 5 DO req (4 alarm rounds, the webhook lookup), 11 rows (queued event, charge with day and month rollover, paid row, 3 retries, delete, the audit row of giving up and its deletion), 12 ms, 0.5 KB × 13 months | 15 | 27 | **27** |
| Revocation, offline verification, JWKS, status lists, inspection, enrollment start/poll, attestation challenges, DPoP nonces, dashboard reads | — | Free: prepaid, static, CDN-cached, or rate-limited and behind the cost brake | — | — | **0** |

Audience changes (47 µ$), provider links and trust policies (`trust_change`, 67) and identity
exchanges (`identity_exchange`, 19) sit at the 50% margin ceiling (owner decision 2026-12-15; they
were 100, 100 and 20). Every other price in this table except the security email sits exactly at its floor (the thinnest margin the rule allows). Any upward correction
found when re-counting raises their prices. Online `/authorize` (paid by the site) does not ask for
DPoP nonces (task L12, docs/security/review-log.md).

Month-rollover accounting (D18, 2026-11-27) adds the previously omitted archive write for
renewals, decisions, reads, tokens and sign-ins. Renewals still clear the floor at 25 µ$; the
required floor formula raises decisions/sign-ins to 15 µ$ and reads/tokens to 9 µ$. Counts
are tested across both day and month boundaries on fixed clocks.

### Gate requests (task D13)

A grant with `require.gates` (or `require.step_up`, which is the built-in owner gate) makes each
use wait for an approval (task B7). The gate request is charged to the account whose gates they
are (or, for what a site adds with `extra_gates`, to the site that asked, group and circle invites
included), once per distinct gate DBA contacts, when the request is opened (retries reuse it); the
audience still pays its online decision, and answering is free. If that account cannot pay, DBA
sends nothing and records the gates as `unpaid`: the request still exists, the owner can answer
it from the dashboard, and otherwise each entry waits for its timeout, so an allow-on-timeout
entry then allows and a deny-on-timeout entry denies (confirmed by the owner with D13). A step-up request's rows are paid by the gate price, not the decision price.

A `dba-device` gate learns of requests by polling `GET /api/v1/gate-requests`, a free read like
the dashboard's own lists (rate-limited per account).

### Named address lists (task D17)

A grant can name address lists (`net.client.addresses.lists`, task B10 N3). Each list is
published as a signed document beside the status lists and re-signed about daily, so offline
verifiers can enforce it. A create or replace is charged once per started 1,000 ranges, plus one
day of publishing for each day it extends the list's published life to 13 months from now: a new
list prepays 395 days (about $0.006 for up to 1,000 ranges), and changing it a day later pays one
more day. Deleting is free (prepaid). A list not changed for 13 months stops being re-signed and
expires, which denies every grant naming it. Online decisions read lists through a per-isolate
one-minute cache; the R2 reads on a miss are counted with the other free-path reads under the
cost brake, and the decision price does not include them.

### Why records are deleted after 13 months

Issuing prepays 13 months of storage for what it writes (credential, device, ledger, receipt and
audit rows). Kept longer, those rows would cost money every month with nothing paying for them, so
the account's Durable Object compacts them (`compact()` in `src/durable-objects/account/compaction.js`):
an expired credential goes 13 months after it was issued (and no sooner than 30 days after it
expired), a device once it has no credential left and nothing was issued to it for 13 months, and
audit, charge ledger and receipt rows once they are 13 months old, and revoked API keys and ended
enrollment tokens 13 months after they stopped working (free to make, capped only while active).
Deleting a row is billed like writing one, so issue counts its 6 deletes plus a share of the
compaction alarm (1 DO request, 1 row); renewals and audience changes count the deletes of their
own rows. Compaction runs at most weekly, so one wake-up serves everything that fell due in
between, and stops waking an account that has nothing left to age out. Kept for good: revoked
devices (a revoked key must never return without a recent sign-in; issue prepays ten years of one),
deposits made before the move to tally, the daily aggregate ledger rows and the monthly summaries (one per day or month, not
per operation).

### How the counts are checked

`src/cost-counts.test.js` measures the Durable Object requests and rows each operation really
makes (plus what it prepays for later: pruning and compaction deletes, revocation, webhooks) and
fails when they exceed `OPERATIONS`. Connected MCP apps record their hourly refresh as
`refreshed_at` and keep the refresh digest on the balance row, so a refresh writes no row of its
own; it is charged as a token (12 µ$, about $0.0087 a month for an app connected around the clock).
When the balance can't pay, a subetha.us connector's refresh succeeds at no charge with a two-minute
token marked `unpaid`, which subetha.us refuses to act on (spec/credential.md §6d). The operator bears
that cost, at most about 6 µ$ each, so that a top-up, not a reconnect, is what fixes the client.

The first read of a new day writes yesterday's aggregate ledger rows and saves the rolled balance
row once: one row a day at most, on accounts active the day before, that no operation counts.

### Security notices ride on the issue price

An account owner can turn on security notices for up to 5 browsers (master plan §10): an encrypted
Web Push message when a credential is issued or rotated, an API key or app connection is created,
or an enrollment token is made. Push services charge nothing; each message costs the account's
Durable Object about 2 ms of CPU (a fresh ECDH key, HKDF and AES-GCM; the VAPID signature is
reused for hours), so issue counts 10 ms for five browsers. Ordinary issuances are announced at
most once an hour per account (the next notice says how many were held back); credentials with
`dba:*` actions, rotations of them, reinstated devices, API keys and enrollment tokens are always
announced. The hourly decision is stored on the balance row the charge writes anyway, so it costs
no extra row. Subscribing a browser is free (a signed-in owner only, at most 5, one row).

### Security email is charged per email (D9)

An email costs more than a whole issuance (SES list price $0.10 per 1,000 is 100 µ$; Postmark-class
providers about 1,500 µ$), so "an email per issuance" would break the price-floor rule. Instead
(task S8, D9): takeover-sensitive events are emailed at once (credentials with `dba:*` actions
and their rotations, reinstated devices, API keys and app connections, enrollment tokens, gates
added or removed, sign-in gate changes, new or used recovery codes, raised limits), and other
issuances and rotations at most once an hour, in one digest read from the audit trail when it is
sent. Each email is charged the `notice` price when it is queued, in its own transaction after
the event, and only if the balance covers it: an account that cannot pay, has no verified address
or turned emails off gets none, and the event itself is never refused or charged more. The owner
chooses `security_email`: `all` (default), `sensitive` (no digest) or `off`; turning it down needs a
recent sign-in and sends one last email. 200 µ$ is just above the 191 µ$ floor, leaving room for
SES's per-GB charge on these few-KB messages (owner-approved with SES as the provider, D9).
Queueing a digest reads three rows on every ordinary issuance (address, setting, queued digest;
0.003 µ$), which the issue price absorbs.

### Key attestation adds nothing to the issue price

Android key attestation (B5) is checked when the enrollment starts, which is free and behind the
cost brake: one HMAC for the challenge, then parsing and verifying a 3–5 certificate chain (one
RSA or ECDSA verification per certificate, a few ms of CPU, about 0.1 µ$) and Google's revocation
list, fetched at most once an hour per isolate and cached at the edge. The verified result travels
inside the signed approval ticket, so approval and issuance do no extra work.

### Why aggregate small charges

A separate ledger row per read, decision, token or sign-in would cost 1 µ$ each — as much as the
operation. These charges are summed into today's aggregate on the balance row (one write per
charge, which the balance update needs anyway) and flushed as one ledger row per kind when the day
rolls over. That row is counted once in each operation's cost, as if every operation were the
only one of its day.

### Why issuance is the expensive operation

It carries 13 months of record storage and the full cost of revoking the credential later, so that
revocation is free and always possible, even at a zero balance. That includes telling up to 8
audiences by signed webhook (spec/events.md): four delivery rounds when an endpoint keeps failing.
The revocation shares one outbox row with its webhook deliveries, so the success path writes no
extra rows, and audiences without a webhook cost one registry lookup.

The webhook test button (`POST /api/v1/audiences/{name}/webhook-test`) is charged as a metered
read (12 µ$).

## What customers would pay

| Scenario | Monthly cost |
|----------|-------------:|
| Developer: 5 devices, 30-day credentials renewed monthly | 5 × 27 µ$ = **$0.000135** |
| Small team: 200 devices, 7-day credentials | 200 × 4.3 × 27 µ$ ≈ **$0.02** |
| Agent fleet: 1,000 agents, 1-hour credentials, 24/7 | 1,000 × 720 × 27 µ$ = **$19.44** |
| Site doing 10 M online decisions | 10 M × 18 µ$ = **$180** |
| Script polling the API 1 M times | 1 M × 12 µ$ = **$12** |

$5 of DBA allowance covers about 57,000 issuances, 200,000 renewals, or about 357,000 online decisions.

### Money in tally (2026-12-09)

Balances, deposits and refunds moved to tally, the ledger shared with hashbin.org, cronly.org and
subetha.us (tally `docs/PLAN.md` §6–§7). DBA charges each operation against a lease of the user's
DBA allowance kept in the account's object, and settles with tally in batches. That changes the
floor in three ways:

- **One more row per charge.** Each charge saves the account's meter state (`tally:a:<account>`),
  so every operation in `OPERATIONS` counts one more row written. A paid sign-up's completion
  also loads the new allowance (one more row for issue).
- **tally's share.** The floor rule is now `p × 0.92 ≥ 1.5 × (ceil(cost) + ceil(p × 21 / 10,000))`
  (`LEDGER_SHARE_PER_10000` in `src/utils/pricing.js`). The tally term is 1 µ$ below 477 µ$.
- **Settlement is not per operation.** DBA registers with tally for weekly settlement (or sooner,
  at 1¢ consumed or 1,000 charges) and 30-day leases. A settlement renews the lease, so an
  account renews one inside an action only after a month idle. A settlement costs about five rows
  (one adds the amount to the public books), one tally request and one to SafetyDO per account, at most once a week for a small account; it runs in the
  account's alarm and is not counted per operation.

The new prices: issue 93 (was 89), renew 27 (25), decision 18 (15), read 12 (9), token 12 (9),
login 18 (15), joined read 17 (14), gate 25 (22), webhook gate 27 (23), vendor gate 33 (30),
group invite 33 (30), confirmation 17 (14), address list 245 (242) and 18 a day (15), event token
and receipt 14 (10), provider event 20 (17), provider watch 366 (362) and its events 23 (20),
directory sync 43 (40) and facts 28 (25), app budget check 33 (30), broker fee 23 (20),
provenance signature 12 (10), operator tokens 18 (15) and media 7 (4), moderation 14 (10).

## Margin and break-even

Margin per operation (`price × 0.92 − cost − tally's share`): issue ≈ 34 µ$, renew ≈ 8.8 µ$,
decision ≈ 5.6 µ$, read ≈ 4.0 µ$, token ≈ 4.0 µ$, login ≈ 5.6 µ$. Profit = Σ margins − fixed costs, so it rises with every
operation (master plan principle 6).

Fixed costs specific to devicebasedauth.org, assuming the shared Cloudflare account and LLC (as for
cronly): the domain (~$11/year ≈ $0.92/month) plus Clerk if it ever exceeds 50,000 monthly retained
users. Break-even on $1/month is roughly 29,000 issuances, 113,000 renewals, or 180,000 online
decisions per month.

No price includes a share of them. Since 2026-12-15 fixed costs are recovered by tally's top-up fee
(5% of the credit, at most $5.00; PRINCIPLES.md §4.2.2a), and the margin covers the risk of variable
costs and funds the reserve. tally lists every bill, this domain's $11.20 a year included, in
`costs.fixed` at [`GET /v1/prices`](https://tally.devicebasedauth.org/v1/prices). Checked on
2026-12-16 when the fee went live: 34 of the 43 prices are at their floors, the other nine are under
the 50% ceiling, and none was set to pay for fixed costs, so none changed.

The real figures are public at [/books.html](https://devicebasedauth.org/books.html) and
`GET /api/v1/books`; the reserve they are measured against is in [reserve.md](reserve.md), and each
quarterly review is in [reviews.md](reviews.md).

## Free operations and what metering them would cost

PRINCIPLES.md §4.1.2 lets a cost go unmetered when metering it would cost substantially more than
the use, provided the comparison is written down; §4.1.4 asks for rent on what is kept. This is
that comparison. Worst-case counts live in `FREE_PATHS` (`src/utils/free-paths.js`), at the rates
in `src/utils/cost-policy.js`; `src/free-paths.test.js` measures each path and fails if this table
falls out of date.

Metering one call costs at least **1.15 µ$**: the account's object (1 DO request) and its
meter row (1 row). Most of these callers have no account to charge yet: they are enrolling, signing
up or registering.

| Path | Worst case per call | Metering ÷ call | Routes | Recovered by | Capped by |
|------|---------------------|-----------------|--------|--------------|-----------|
| `inspect` | 0.55 µ$ | 2.1× | `POST /api/v1/inspect` | margin on paid operations | PUBLIC_LIMITER and the cost brake |
| `enrollment_start` | 0.80 µ$ | 1.4× | `POST /api/v1/enrollments` | margin on issue (the approval it leads to) | PUBLIC_LIMITER and the cost brake; nothing stored (a signed ticket) |
| `enrollment_describe` | 0.70 µ$ | 1.6× | `POST /api/v1/enrollments/describe` | margin on issue | PUBLIC_LIMITER and the cost brake |
| `attestation_challenge` | 0.50 µ$ | 2.3× | `POST /api/v1/enrollments/attestation-challenge`, `POST /api/v1/enrollments/tpm-activation` | margin on issue | PUBLIC_LIMITER and the cost brake; stateless |
| `dpop_nonce` | 0.55 µ$ | 2.1× | `POST /api/v1/dpop-nonce` | the nonce challenge counted in every device operation (withNonceChallenge) | the device's own request limit |
| `signup_start` | 0.40 µ$ | 2.9× | `POST /api/v1/signup` | margin on the issue that completes the sign-up | PUBLIC_LIMITER and the cost brake; tally pays for its own checkout |
| `mcp_registration` | 0.40 µ$ | 2.9× | `POST /oauth/register`, `GET /oauth/client` | margin on the token and decision calls an MCP client makes | PUBLIC_LIMITER and the cost brake; stateless (signed client ids) |
| `prices` | 0.34 µ$ | 3.4× | `GET /api/v1/prices`, `GET /api/public/config` | margin on paid operations (§4.2.4 requires the list to be public) | PUBLIC_LIMITER; computed, nothing stored |
| `books` | 0.49 µ$ | 2.3× | `GET /api/v1/books` | margin on paid operations (§4.3.4 asks for the books to be public) | PUBLIC_LIMITER; cached an hour at each edge |
| `secret_scanning_secret` | 4.21 µ$ | — | `POST /api/v1/github/secret-scanning (per DBA secret)` | the operator, as a security service | GitHub's signature (only GitHub can send) and 1,000 secrets a report |

Every path but secret scanning costs less than metering it would, so they stay free and their
cost is recovered from the margin on the paid operations they lead to. A GitHub secret-scanning
report costs more per secret (revoking writes rows), but only GitHub can send one, a revocation it
causes was prepaid when the key or credential was made, and it protects the owner; the operator
bears it. Gate links (`/api/v1/gate-links/*`) are not listed: answering a gate request is paid by
the `gate` price when the request is made.

Pairing (`/api/v1/pairings*`, spec/pairing.md) is free too, and not in the table because a code
stores a row and an alarm (and one more row for its network's list), more than metering would. It lets people in, so an empty balance must
not stop it, like recovery. PUBLIC_LIMITER and the cost brake cap the public calls, and an account may show 60
codes and add 10 devices an hour.

### Records kept without rent

Compaction deletes priced records after 13 months; these stay (estimates at 0.2 µ$ per KB-month):

| Record | Size | Rent | Why kept | Paid by |
|--------|------|------|----------|---------|
| Revoked device | ~0.5 KB | ~0.1 µ$ a month | A revoked key must never come back without a recent sign-in | `issue`, which prepays ten years (10.7 µ$ of its cost) |
| Revoked device made by a workload token exchange | ~0.5 KB | ~0.1 µ$ a month | The same | Exception |
| Daily aggregate ledger row (one per kind of small charge per active day) | ~0.2 KB | ~0.04 µ$ a month | The account's history of reads, decisions and tokens | Exception |
| Monthly summary | ~0.5 KB | ~0.1 µ$ a month | Statements | Exception |
| Deposit made before the move to tally (no new ones) | ~0.3 KB | ~0.06 µ$ a month | Statements | Exception |

The exceptions are the owner's decision (2026-12-15), under §4.1.2: metering them costs more than
they do. Charging rent monthly would cost 1.15 µ$ an account (its alarm and meter row), the rent of
about 29 aggregate rows, and most accounts keep fewer. A busy account that lives for years keeps
more: up to 365 aggregate rows a year for each kind of small charge. Folding ten years of them into
prices was rejected because a single small charge can be the one that writes both a daily row and a
monthly summary: reads and tokens would go from 12 to 40 µ$, and decisions and sign-ins from 18 to
46 µ$. The margin on paid operations covers them.

A workload token exchange (`workload_exchange`, 100 µ$ with a floor of 97) has no room for ten years
of a revoked device. Its devices are revoked only when an owner revokes one by hand.

## Free paths and the cost brake

Free public endpoints (inspection, enrollment start and describe, attestation challenges, TPM
activation, DPoP nonces, gate links, sign-up, MCP client registration) are marked `free: true` in
`API_ROUTES`. They write nothing that is not paid for elsewhere (enrollment requests travel as
signed tickets), are rate-limited per IP by the `PUBLIC_LIMITER` binding (240 a minute, like every
Worker path), and return 503 `cost_brake` while the cost-safety brake is on. The hourly cron runs
the cost monitor daily at 02:07 UTC, and again every hour while its last report is missing, stale
or failed. The brake is on when a day of measured Cloudflare cost × 30 exceeds
`COST_SAFETY_BRAKE_CENTS` (default $25), when the measurement fails, or when no report is newer
than 36 hours; `COST_SAFETY_HARD_STOP=true` forces it on. A year at that limit is the $300 loss
budget ([loss-budget.md](../ops/loss-budget.md)).
Paid operations keep working: they are prepaid with margin.

### Secret provider links (task B19 C5)

Twilio and ElevenLabs have no workload identity federation, so their links hold the owner's own
API secret, sealed. devicebasedauth.org makes each call itself (`POST /api/v1/links/{id}/call`: an
SMS, a call speaking a fixed message, or text to speech) and charges `link_call`, at its floor
(owner decision 2026-12-13), counted in the link's monthly fee cap. The vendor bills its own usage
to the owner's vendor account. Creating a link is `trust_change`, as for every link; verifying is free.

### Timed sign-ins (net-followups)

A user's sign-in rule may limit the round trip to devicebasedauth.org (done/signin_latency.md).
Timing it takes a first `/oauth/authorize` answered `401 use_rtt_nonce` and up to one more sample
(`POST /api/v1/rtt`, Worker only): about 1.1 µ$ more than a sign-in, which `login` (18 µ$, with
9.99 µ$ worst case including `sessions.revoked` signing rounds) cannot absorb. A timed sign-in is
charged `login_timed` instead, at its floor (22 µ$; raised from 20 µ$ for `sessions.revoked`, owner
decision 2026-12-30), to the site's owner like `login`; samples are capped at 2 to keep it there.
Untimed sign-ins stay at `login`.

### Device sign-ins (DP4)

A device that signs in to a site as itself (spec/device-sign-in.md) has its grants decided online first:
the decision's log row and its later delete, a counted use, and the lists and memberships a grant names.
That is about 3.7 µ$ more than a sign-in, which `login` cannot absorb. The site is charged
`login_device` (25 µ$, its floor; approved by the owner 2026-12-20) when it exchanges the code. A refused sign-in costs
nobody anything; a gate it contacts is charged to the account that issued the credential, as always.

### Customer certificate authorities (task B6)

An account can have up to 10 certificate authorities of its own (done/customer_ca_mtls.md): DBA makes
each CA's key and answers a CSR the owner's PKI signs. Creating one (`ca_create`) and uploading or
renewing its signed certificate (`ca_upload`) are each at their floor and each prepay a year of the
record (owner decision 2026-12-13): a CA is deleted a year after its last payment or a year after
its certificate expired, whichever is later. A refused chain is checked before any charge and
costs nothing (its CPU is bounded by the rate limit). Device certificates under a CA stay at the
`token` price.

### Linking a device to its home account (DP1)

A device that links its home account when it enrolls elsewhere (`link_home`, spec/home-links.md)
pays `home_link` (10 µ$, its floor; approved 2026-12-20) with the issue, so devices that do not link pay
nothing more: checking the home rules and adding the held entry (2 DO requests, 1 row, 0.5 KB × 13
months), then either the revocation telling the home account (1 DO request, 1 row) or the home
account's compaction dropping the expired entry. Renewing a linked credential rechecks the rules
within renew's counts. Home rules are `trust_change`; the revocations a tightened rule makes were
prepaid by the issues they revoke. Invitations are signed and not stored, so they are free.

A credential that asks its owner to approve one change (`POST /api/v1/change-requests`) pays
`change_request` (72 µ$, its floor; approved 2026-12-20) when it asks, whatever the answer: the request, the
decision, carrying it out and the rows' later deletes (2 Worker requests, 12 DO requests, 30 rows,
2 KB × 13 months, and up to 10 KiB for a named list's new entries until 30 days after its 4 days at the
longest). Gates it contacts, and an audience or named-list change it makes, are charged as they always are.

A device that asks a phone for its location samples (`dba location receive`, `POST
/api/v1/location-handoffs`) pays `location_handoff` (49 µ$, its floor when built, D37) when it opens the
slot: opening, the phone's one upload, the fetch and the rows' later deletes (3 Worker requests, 5 DO
requests, 13 rows, up to 1 MiB of ciphertext for a day and 2 KB × 13 months). The upload needs no
sign-in and costs nothing more; polling the slot is free, as polling a change request is.

## Open questions for the owner

1. Renew is 3 µ$ above its floor (22) and could go down to it (D6). Recalibrate all prices from a
   month of measured costs (task S3).
2. Clerk monthly retained users are the one per-user cost not tied to an operation. Mitigations in
   place: dashboard sign-in with a DBA browser credential (no Clerk session), and accounts created
   by paying with a device, which never become Clerk users at all (task B9). Built but
   switched off until legal review (D8): closing zero-balance accounts with no live credentials after
   12 idle months. Once on, it costs the operator at most one email (100 µ$) and a few rows per idle
   account, and a row a month per active one; the margin on paid operations covers them.

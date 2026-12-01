# Joined accounts and composite solutions — plan

Status: **in progress** (STATUS B11; decisions D19, D20). Written 2026-11-29 to be picked up
cold. It spans four repos: this one (devicebasedauth.org, "DBA"), `hashbin.org`, `cronly` and
`subetha`, all checked out side by side under the same parent directory. Each sibling keeps its
own plan/STATUS rows for its part; this file is the shared design and the order of work.

## 1. Goal

A person who uses several of the four sites should be able to build one solution out of them
(a static page that publishes to hashbin, schedules with cronly and notifies through subetha;
an agent that does the same) without fighting four separate accounts, four balances, four
consents and four API dialects. Concretely:

1. **Joined accounts.** See every site's balance, spend and status on one DBA page and from one
   DBA API call (and the CLI, MCP and SDK built on it).
2. **Transfers.** Move credit between one's own site balances (owner choice 2026-11-29; D19).
3. **One consent per composite app**, with one budget across sites.
4. **Delegated credentials for jobs**, so a cronly job calls hashbin or subetha with a narrow,
   revocable DBA credential instead of a pasted API key.
5. **A shared event fabric**: the same signed events from every site, deliverable to subetha
   topics and webhooks and able to trigger cronly jobs.
6. **Uniform API conventions** and one discovery document across the four sites.

## 2. Owner decisions taken (2026-11-29)

| Question | Choice |
|----------|--------|
| What is joined | **The DBA account is the hub.** A joined view is one DBA account plus the hashbin, cronly and subetha accounts already linked to it (each site's link is 1:1). No grouping of several DBA accounts. |
| How one API returns all balances | **DBA pulls server-side.** After a one-time consent, DBA holds a read-only *service credential* for the user's linked sites and fetches each site's summary with short-lived access tokens. |
| Money | **View and transfers.** Transfers move credit between the *same person's* balances on different sites. This reopens D5 ("separate balances, no shared wallet"): balances stay separate ledgers, but credit may move between them. Needs D19 (legal/accounting) before it ships. |
| Further phases | Composite-app consent, delegated job credentials, event fabric, uniform conventions. |

## 3. What exists today (survey, 2026-11-29)

| | DBA | hashbin.org | cronly.org | subetha.us |
|-|-----|-------------|------------|------------|
| Account id | DBA account (`acct`) | Clerk user id | Clerk `sub` | `acct_<ulid>` + optional `@handle` |
| Link to DBA | (hub) | `DbaLink` DO + `profile.dba_link`, both must agree | `DbaLinkDO` + `dba-link` row in AccountDO | D1 `dba_links` (1:1), 60 s KV cache |
| Money unit | µ$ | **cents** | µ$ | µ$ (rent accrues in nano-dollars) |
| Balance read | `GET /api/v1/account` (`account:read`) | `GET /api/balance` (`balance:read`) | `GET /api/account` (`read` — also opens jobs, runs, audit) | `GET /v1/balance`, `/v1/account` (admin only; devices 403) |
| History | `/api/v1/transactions` | `/api/balance/history` (`transactions:read`, offset paging) | `/api/transactions` (cursor), `/api/costs` | `/v1/ledger?after=` (seq), `/v1/usage?days=` |
| Read-only account scope a DBA grant can carry | `dba:account:read` | `hashbin:balance:read` ✅ | **none** (`cronly:read` is too broad) | **none** |
| Accepts DBA access tokens (`dba-access+jwt`) | — | yes | yes | yes |
| CORS for DBA-credential requests | yes | any origin | any origin (needs `Authorization: DBA`) | any origin |
| Dry run | `?dry_run=1` | — | `?dry_run=1` | `X-Dry-Run: 1` |
| Cost/balance on responses | `X-DBA-Cost-Microdollars`, `X-DBA-Balance-Microdollars` | — | `cost_microdollars`, `balance_microdollars` in JSON | `x-cost-micros` |
| Outbound events | revocation webhooks (`dba-event+jwt`) | none (hashbin B4 ⬜) | none (left out) | message webhooks (HMAC), Web Push |
| Holds/reservations | reserve-then-charge | none (debit at once) | holds | reserve/settle/release |
| Refund policy (Terms) | refundable less card cost | **no refunds**; balance not transferable except alias sales | refundable less card cost | (check its Terms) |
| OpenAPI / llms.txt / MCP | yes / yes / yes | **none** / **none** / **none** | yes / yes / yes (`balance` tool) | yes / yes / yes (no balance tool) |
| Account export / deletion | export; compaction | soft delete; export by email | none (email) | (check) |

Gaps found while surveying, worth fixing whatever happens to this plan:

- **subetha ignores `limits.spend_usd_per_month`** on DBA grants (only the vendored verify code
  mentions it), although its `docs/static-web-apps.md` says the caveat bounds spend. Fragment Kit's
  services contract relies on that caveat for enforcement. File in subetha.
- cronly has no balance-only scope, so a page that only wants to show a balance must ask for
  `cronly:read`, which also reveals jobs, runs, audit and transactions.
- subetha devices cannot read their own account at all (`/v1/whoami` only).

## 4. Architecture

```
            user's browser / CLI / agent / MCP client
                         │  DBA credential or API key (dba:joined:read)
                         ▼
                  devicebasedauth.org
     GET /api/v1/joined ─┬─ own AccountDO (balance, spend)
                         │  service credential "joined view" (one per DBA account)
                         │  → mint 5-minute access tokens, one audience each
            ┌────────────┼──────────────┐
            ▼            ▼              ▼
   hashbin.org      cronly.org      subetha.us
   GET summary      GET summary     GET summary        (each answers for the local account
                                                        linked to the token's acct)
```

Transfers (§7) add a signed instruction from DBA to two sites. Events (§10) add signed events
from each site, fanned out through subetha.

### 4.1 Service credentials (new credential kind)

The rule "device private keys never reach the server" stays: a service credential has **no
device key at all**. It is a credential record in the user's AccountDO with:

- `kind: "service"`, `purpose: "joined-view"` (later `"transfers"`, `"events"`), the audiences it
  covers, and grants limited to catalog actions flagged `service: true` (§5.1). Issuance refuses
  any other action, so it can never publish, run, spend or sign in.
- a status-list bit like any credential, so revoking it ("Stop sharing balances with
  devicebasedauth.org") stops the siblings honouring its tokens within the status-list TTL, and
  at once where they receive revocation webhooks (B1).
- no `cnf`, never handed out. DBA alone mints **access tokens** from it (spec/credential.md §6
  format: `typ: dba-access+jwt`, one audience, ≤ 5 minutes, same grants and `status`), with a
  new top-level claim `svc: "<purpose>"` and `device: { name: "devicebasedauth.org joined view",
  kind: "service" }`.

Trust does not widen: the siblings already trust whatever the DBA issuer key signs. What changes
is that this power becomes an explicit, visible, revocable record the user consented to, with
read-only grants, instead of something DBA could do silently.

Spec work: credential.md gains `svc` and the `service` device kind; evaluation vectors gain a
service token. **Compatibility:** old verifiers ignore the unknown top-level `svc` claim and
would treat the token as an ordinary access token. That is acceptable only because its grants
are read-only; siblings must still opt in (§5.2) so they do not create a device row (subetha
would charge daily rent for it) or count it as a user's device.

### 4.2 Why pull, not push or browser fan-out

- One API for scripts, the CLI, MCP and pages; the browser fan-out remains possible for pages
  that already hold a multi-audience device credential (the frame, Fragment Kit), and costs
  nothing new.
- Push snapshots would need every site to send events before anything works; events come later
  (§10) and can then invalidate DBA's cache.

## 5. Phase J1 — read-only account summaries on every site

### 5.1 Catalog

Add to `FIRST_PARTY` (`src/services/first-party.js`), bump the registry seed (v5), and mark the
read-only actions a service credential may carry with `service: true`:

| Site | Action | New? | `service` |
|------|--------|------|-----------|
| dba | `dba:account:read` | exists | — (DBA reads its own DO directly) |
| hashbin | `hashbin:balance:read`, `hashbin:transactions:read` | exist | yes |
| cronly | `cronly:account:read` — balance, holds, today/month spend, caps; nothing about jobs | **new** | yes |
| subetha | `subetha:account:read` — balance, reserved, caps, tier, paused/frozen, usage totals | **new** | yes |

Each audience record also gains `summary_url` (the endpoint below) so DBA and agents do not
hard-code sibling paths. `scripts/verify-production.mjs` checks the new actions and URLs.

### 5.2 One summary shape

Each sibling adds one endpoint answering for the account linked to the caller's `acct`
(403 `account_not_linked` when there is none — DBA reads that as "not joined"):

- hashbin `GET /api/dba/summary` (`balance:read`), cronly `GET /api/dba/summary`
  (`account:read`), subetha `GET /v1/dba/summary` (`account:read`).
- It accepts device credentials, ordinary access tokens and service tokens. For a service token
  (`svc` present) it must: create no device row, charge no device rent, show nothing in the
  user's device list, and log the read in the site's audit as "devicebasedauth.org joined view".

```json
{
  "site": "cronly.org",
  "account": "user_2abc",              // the site's own id; display only
  "handle": null,                      // subetha @handle when set
  "status": "active",                  // active | paused | frozen | closed
  "balance_microdollars": 4425000,
  "held_microdollars": 0,
  "spent_today_microdollars": 1200,
  "spent_month_microdollars": 98000,
  "caps": { "daily_microdollars": null, "monthly_microdollars": 5000000 },
  "refundable": true,                  // the site's Terms allow refunds of unused balance
  "links": { "dashboard": "https://cronly.org/app.html", "deposit": "https://cronly.org/app.html#billing" },
  "as_of": "2026-11-29T18:00:00Z"
}
```

hashbin converts cents to µ$ at this boundary (×10 000) until J9 decides its unit; subetha
rounds nano-dollar rent pending into `held_microdollars`. Every field is µ$, integer.

### 5.3 Cost

A summary read is metered at each site's normal read price and charged to the balance it
describes (so a site never pays for a user's reads; master plan §8.3), except that a sibling
may waive it when the read is a service token, its cost is one DO read, and its own price-floor
test shows the waived reads are covered elsewhere (D20). cronly's summary must not scan jobs
(its `/api/account` does, priced at 21 µ$ + 2 µ$ per job), so it can use the base read price.

### 5.4 Tests (per sibling)

Route-table access tests for the new scope; summary for linked / unlinked / frozen accounts;
service token creates no device row and no rent (subetha); cents→µ$ (hashbin); a device token
with only `<ns>:account:read` cannot reach jobs, uploads or topics.

## 6. Phase J2–J3 — joined view at DBA

### 6.1 Consent (J2)

Dashboard → **Sites** page (new): one row per first-party site showing linked or not (DBA
learns this by asking each summary endpoint; there is no new link-time protocol), with "Link"
buttons that start the sibling's existing link flow. A **"Show these balances here"** switch
issues the service credential (`purpose: "joined-view"`, audiences = the linked sites,
actions = their `service: true` reads). Turning it on is a sensitive change (STATUS S8: recent
sign-in or a re-verified dashboard device, and a security notice); turning it off revokes it.
Linking a new site later asks once more to widen it (a new service credential version).

API: `POST /api/v1/joined` (`SESSION`, recent re-auth) `{ "sites": ["hashbin.org", ...] }`,
`DELETE /api/v1/joined`. Issuance is billable (`issue` price) like any credential; renewal is
automatic and billed at `renew` (the record must not outlive what paid for it, L15; DBA renews it
only while the view was read in the last 30 days, else lets it expire and shows "paused").

### 6.2 Read (J3)

`GET /api/v1/joined` — access `joined:read` (new DBA scope and catalog action `dba:joined:read`;
`account:read` alone is not enough, because it would let a single-site API key learn about other
sites). Billable as `joined_read` (D20), with `?dry_run=1`.

```json
{
  "dba_account": "user_2abc",
  "total_balance_microdollars": 14903000,
  "sites": [
    { "site": "devicebasedauth.org", "joined": true, "balance_microdollars": 1950000, ... },
    { "site": "hashbin.org", "joined": true, ... summary ... },
    { "site": "cronly.org", "joined": true, ... },
    { "site": "subetha.us", "joined": false, "reason": "account_not_linked", "link_url": "https://subetha.us/console/#devices" }
  ],
  "errors": [ { "site": "cronly.org", "code": "upstream_timeout" } ],
  "cached": true, "as_of": "...", "cost_microdollars": 0
}
```

- Fetches in parallel with a 3 s timeout per site; a failing site appears in `errors` with its
  last good summary marked stale, never failing the whole response.
- Caches each site's summary for 60 s in the AccountDO (invalidated by events, §10, later), so a
  dashboard that polls cannot multiply sibling reads. `?fresh=1` skips the cache (full price).
- `GET /api/v1/joined/history?site=&cursor=` proxies the site's history in one normalised shape
  (`{ items: [{ id, at, amount_microdollars, kind, ref }], next_cursor }`), mapping hashbin's
  offset paging and subetha's `after=seq` to an opaque cursor.

### 6.3 Surfaces

- Dashboard **Sites** page: one card per site (balance, month spend, caps, status, deposit link),
  the total, low-balance warnings (threshold per site, set on DBA), and the transfers form (§7).
  Light/dark, 390 px; escape everything (sibling responses are untrusted input).
- CLI `dba balances [--json] [--fresh]`; MCP tool `joined_balances`; SDK `dba.joined()`.
- OpenAPI, llms-full.txt and a docs page with a CI-executed sample (local mode: stub siblings in
  `test-utils/`, see §12).
- Low-balance alerts: the hourly cron checks joined accounts that set a threshold (from the cache
  only, never forcing reads) and sends the existing push/email notices (S8; email at the `notice`
  price).

## 7. Phase J4 — transfers between one's own site balances (needs D19)

### 7.1 Rules (proposed; D19 confirms or changes them)

- **Same person only**: from one site account to another *linked to the same DBA account*. No
  transfers to other people (hashbin's P2P plan, its B5, stays separate and undecided).
- **Refundability travels with the credit.** Credit leaving a no-refund site (hashbin today)
  arrives as non-refundable credit, tracked as a separate sub-balance on the receiving site, so a
  transfer can never turn non-refundable credit into refundable credit. Until a site can hold that
  sub-balance, transfers *out of* hashbin are refused.
- **Settled deposits only**: credit from a deposit younger than the hold window (proposal: 7 days,
  D19) cannot leave its site, which limits stolen-card → transfer → refund schemes. A chargeback on
  the origin site after a transfer leaves that site negative; the user's joined view shows it and
  new spending there is refused until repaid (each site's existing negative-balance handling).
- Limits: minimum $1, at most $500 per day per DBA account (proposal), whole cents while hashbin
  stores cents.
- Fee: none to the user beyond DBA's `transfer` price (D20, price-floor tested), charged to the
  DBA balance.
- Every transfer needs the owner's recent re-auth or gates (it moves money, like raised limits in
  S8) and sends a security notice.
- Terms on all four sites must say this before it ships (L11 and each sibling's Terms).

### 7.2 Protocol

A transfer touches two independent ledgers in two Workers, so it is a two-phase protocol with DBA
as coordinator and every step idempotent on the transfer id:

1. `POST /api/v1/transfers` (`SESSION` + recent re-auth, or a device with new `dba:transfers:write`
   and gates) `{ from: "cronly.org", to: "hashbin.org", amount_microdollars, idempotency_key }`.
   DBA reserves its own `transfer` price and records `trf_…` as `pending`.
2. DBA sends the **source** site a signed instruction `dba-transfer+jwt` (issuer key, `typ`,
   `jti = trf_…`, `acct`, `from`, `to`, `amount`, `phase: "hold"`, `exp` 5 min) to
   `POST <site>/…/dba/transfers`. The source places a **hold** (cronly/subetha already have
   holds; hashbin needs one) and answers with what it held and whether it is refundable.
3. DBA sends the **destination** `phase: "credit"` with the refundability; the destination
   credits (ledger kind `transfer_in`, ref `trf_…`) exactly once per `trf_…`.
4. DBA sends the source `phase: "settle"`; the source turns the hold into a debit
   (`transfer_out`). On any failure before step 3 succeeds, DBA sends `phase: "release"`.
5. A transfer stuck in `pending`/`held` is retried by the AccountDO alarm with the same `trf_…`;
   after 24 h it releases and alerts the operator. Both sites' ledgers and DBA's record cross-
   reference `trf_…`; a reconciliation job (operator page) lists transfers whose three records
   disagree.

The shared Stripe account is not involved: no money moves outside the operator's books, so the
siblings' Stripe webhooks are untouched. Accounting (D19) decides how each site books
`transfer_in`/`transfer_out` (inter-company if the sites ever stop sharing an entity, D8).

### 7.3 Tests

Each phase retried twice gives one ledger effect; credit fails → release; source refuses (frozen,
insufficient, hold window, non-refundable rule); destination down → retried then released;
hashbin cents rounding; price-floor test for `transfer`.

## 8. Phase J5 — one consent per composite app

Today a composite app enrolls once per audience, or asks for one multi-audience credential
through the frame with no shared view of cost. Add an **app manifest**:

```json
{
  "dba_app": 1,
  "name": "Doorbell log",
  "origins": ["https://doorbell.example"],
  "purpose": "Stores each ring in hashbin, posts a nightly summary with cronly, pages you with subetha.",
  "grants": [
    { "aud": "hashbin.org", "actions": ["hashbin:content:write"], "budget_usd_per_month": 1 },
    { "aud": "cronly.org", "actions": ["cronly:run"], "resources": ["job:doorbell--*"], "budget_usd_per_month": 0.5 },
    { "aud": "subetha.us", "actions": ["subetha:publish", "subetha:notify"], "resources": ["@me/doorbell_*"], "budget_usd_per_month": 0.5 }
  ],
  "budget_usd_per_month": 2
}
```

- Passed inline to enrollment (`POST /api/v1/enrollments`, SDK `enroll`, frame `connect`) or
  fetched from `https://<origin>/.well-known/dba-app.json` (origin must match `requested_by`).
- The approval page shows every site on one screen: link status per site with inline "Link"
  (§6.1), the joined balance on each and whether it covers the budget, the per-site budgets the
  user can lower, and one Approve. The result is **one** credential with all audiences.
- **Budget enforcement.** Each grant's `limits.spend_usd_per_month` carries its site's share, which
  each site already enforces offline (hashbin, cronly; subetha after the gap in §3 is fixed). The
  overall `budget_usd_per_month` is enforced softly by DBA from the joined view: when the
  credential's combined spend passes it, DBA un-confirms or revokes it (user's choice at approval).
  Per-credential spend therefore needs a field in each summary (`spent_month_by_credential`).
- Dashboard groups credentials by app (`app` claim = manifest name + origin) and revokes an app
  in one click.
- Fragment Kit's services contract (`docs/contracts.md`) adopts the manifest instead of building
  grants itself; frame protocol v1.1 adds `manifest` to `connect` (spec/frame.md).

## 9. Phase J6 — delegated credentials for jobs

Implementation checkpoint and remaining broker work: [joined_jobs.md](joined_jobs.md).

A cronly job that calls hashbin or subetha today stores an API key in a cronly secret. Replace
that with a DBA credential whose **device is the cronly job**:

1. In cronly, "Give this job access to …" generates a P-256 key inside cronly (encrypted at rest
   like its secrets; never leaves cronly), and starts a DBA enrollment with
   `requested_by: "cronly.org job <name>"`, `device.kind: "server"`, the requested grants and a
   spend limit. The user approves on DBA (one screen, §8 manifest if several sites).
2. cronly renews it at 2/3 of its lifetime (as the CLI does, S7) and answers DPoP nonces.
3. Job templates gain `{{dba.<audience>}}`, which cronly expands at request time into
   `Authorization: DBA …` and a fresh `DPoP` proof for that exact method and URL — never into the
   body, never logged, refused for destinations outside the credential's audiences.
4. Revoking it on DBA (listed as "cronly.org job nightly-backup") stops the job's access; cronly
   receives the revocation webhook and marks the job's action as needing re-approval.

The same pattern serves subetha webhook deliveries that must call a sibling, and any third-party
server: it is the documented "server as a device" flow plus a template. No DBA change beyond
showing `requested_by` for server enrollments (exists, S16) and an `app`/job grouping on the
dashboard.

## 10. Phase J7 — shared event fabric

### 10.1 One envelope

Generalise DBA's `dba-event+jwt` (spec/events.md) into a **site event**: a JWS signed by the
emitting site's own key (each site publishes `/.well-known/jwks.json`), `typ: "site-event+jwt"`,
claims `iss` (site origin), `acct` (DBA account), `jti`, `iat`, `type`, `data`. A small verifier
(`verifySiteEvent`) ships in `@devicebasedauth/verify` with vectors; each site vendors it.

Initial types: `balance.low`, `balance.deposited`, `transfer.completed`, `account.frozen`,
`account.link_removed` (all sites); `credential.revoked` (DBA, existing); `run.finished`,
`run.failed` (cronly); `content.published`, `content.expiring`, `alias.expiring` (hashbin);
`endpoint.failed` (subetha).

### 10.2 Delivery through subetha

- The user picks, on the DBA Sites page, a subetha topic (default `@handle/events`) and which
  event types each site sends. DBA turns this into a service credential `purpose: "events"` for
  subetha with `subetha:publish` on that topic only, handed to each site as **short-lived publish
  tokens** minted by DBA on request (`POST /api/v1/joined/event-token`, called by the site with a
  site-to-DBA credential; sites never hold the user's long-lived credential).
- Publishing is paid from the user's subetha balance like any message; subetha's caps apply.
- From the topic, existing subetha transports deliver anywhere: Web Push to the user's devices,
  webhooks (HMAC-signed) to any HTTPS URL, and **cronly triggers**: cronly's `/hook/*` already
  accepts HTTP; add a subetha transport preset that targets a cronly trigger URL and verifies
  subetha's HMAC signature, so "when hashbin content expires, run job X" is configuration only.
- DBA itself subscribes (webhook) for `balance.*` and `transfer.*` to invalidate the joined-view
  cache (§6.2).

### 10.3 Order

hashbin first needs outbound events at all (its B4). cronly deliberately left completion
notifications out; this reopens that for the fabric only (no per-site webhook UI).

## 11. Phase J8 — uniform conventions and discovery

Agree once (a short `spec/conventions.md` here, linked from every site's AGENTS.md), then each
site converges with aliases so nothing existing breaks:

| Topic | Convention |
|-------|------------|
| Money | Integer µ$ in fields named `*_microdollars`. hashbin adds µ$ fields beside its cents fields (and decides separately whether to migrate storage). |
| Dry run | `?dry_run=1` on every billable route; subetha also keeps `X-Dry-Run: 1`. A dry run returns `{ operation, price_microdollars, balance_microdollars?, sufficient? }`. |
| Cost and balance headers | `X-Cost-Microdollars` and `X-Balance-Microdollars` on every billable response at every site (DBA keeps its `X-DBA-*` names too; subetha keeps `x-cost-micros`), exposed through CORS. |
| Errors | JSON `{ error, code, ... }`; `402` for balance refusals with `required_microdollars` and the site's `deposit` link. |
| Pagination | `?cursor=` → `next_cursor` (opaque); offset/seq kept as aliases. |
| Idempotency | `Idempotency-Key` header on every billable POST. |
| Read-only account scope | `<ns>:account:read` on every site (hashbin aliases `balance:read`). |
| Discovery | `/.well-known/dba-site.json` on each site: name, DBA namespace, OpenAPI URL, llms.txt URL, MCP URL, `summary_url`, link and deposit URLs, events JWKS. DBA serves `/.well-known/dba-sites.json` aggregating the four, and one combined llms.txt section "Building across sites". |
| Agent surfaces | OpenAPI, llms.txt and an MCP server on every site (hashbin has none), each with a `balance` tool. |
| Account lifecycle | Export of the user's own data and a deletion route on every site; `account.link_removed` / DBA account closure events (§10) so the other sites and the joined view learn of it. |

## 12. Local development of composite solutions

Each site has its own local mode. Add a script here (`scripts/dev-joined.mjs`) that starts DBA,
hashbin, cronly and subetha locally on fixed ports with `LocalDev` auth, points their DBA issuer
at the local DBA, links one local user on each, and funds every balance — so composite apps,
the joined view, transfers and events can be tested end to end, and docs samples for them run in
CI. Unit tests here use stub siblings in `test-utils/` (summary, transfer and event endpoints).

## 13. Order of work and IDs

| ID | Phase | Repos | Depends on |
|----|-------|-------|------------|
| J1 | Read-only account scopes and summaries (§5); fix subetha's ignored spend caveat | all four | — |
| J2 | Service credentials and consent (§4.1, §6.1); spec + vectors | DBA, then siblings opt in | J1 |
| J3 | Joined view API, Sites page, CLI/MCP/SDK, low-balance alerts (§6.2–6.3) | DBA | J2, D20 price |
| J4 | Transfers (§7) | all four | J3, **D19** |
| J5 | App manifest and one consent (§8) | DBA, Fragment Kit; per-credential spend in summaries | J3 |
| J6 | Delegated job credentials (§9) | cronly (DBA dashboard grouping) | — |
| J7 | Site events through subetha (§10) | all four | J2; hashbin B4 |
| J8 | Conventions and discovery (§11) | all four | start alongside J1 |
| J9 | Composite local dev stack (§12) | DBA | J1 |

J6 and J8 can run in parallel with J1–J3. Record progress in STATUS B11 here and in each
sibling's own STATUS (hashbin, cronly) or PLAN.md (subetha).

## 14. Open decisions

- **D19 — transfers between one's own site balances.** Legal and accounting: whether moving
  credit between sites of one operator needs anything beyond Terms changes (all four Terms;
  hashbin's currently forbid transfers and refunds), the refundability rule, the deposit hold
  window, limits, chargebacks after a transfer, how each site books it, and what happens if the
  sites ever have different operators (D8). Until decided, J4 is not built.
- **D20 — prices (owner approved 2026-11-29).** Joined reads use the lowest integer µ$ price that passes the cost-floor test; service issuance/renewal reuse existing prices; siblings charge their normal read prices. Transfer pricing remains pending D19. Cost counts must be measured before shipping. Original scope: `joined_read` (DBA's own cost: up to 3 sibling subrequests, token signing,
  cache writes), `transfer` (three signed calls, retries, ledger rows), the service credential's
  issue/renew, and whether siblings waive reads by service tokens. All must pass the price-floor
  test; counts go into `OPERATIONS` and `src/cost-counts.test.js`.
- **History (owner decided 2026-11-29):** link to each site's account/history page. The normalized history proxy is cut from this rollout; account-only consent must not silently gain broader history permissions.
- Whether to allow grouping several DBA accounts later (declined for now, §2).

## 15. Further suggestions (not phased)

- **Combined activity feed**: once events exist, the Sites page can show a merged timeline.
- **Composite quotes**: one `POST /api/v1/joined/quote` that collects the dry runs of a planned
  sequence of calls across sites and returns the total, for agents that plan before acting.
- **Split checkout**: one Stripe payment that tops up several site balances (all four share a
  Stripe account). Transfers cover the need; this saves a step and a card fee per site.
- **Shared status page** for the four services, so a composite app can tell which part is down.
- **GitHub** as a fifth party (App-brokered access, Actions OIDC, GitHub events, provenance,
  org/team requirements) is planned separately in [github_integration.md](github_integration.md)
  (STATUS B12); it reuses J2 service credentials, J6 job credentials and the J7 envelope.
- **Anthropic and Claude** (connectors with DBA as authorization server, agents, a Claude broker
  with Linked billing, Anthropic links by workload identity, artifacts republished on hashbin) are
  planned in [anthropic_integration.md](anthropic_integration.md) (STATUS B13); they reuse J2, J5,
  J6 and J7.
- **OpenAI, ChatGPT and Codex** (a shared ChatGPT/Codex plugin on the gateway, OpenAI links by
  workload identity, the shared broker, MCP Events from the sites, ChatGPT identity links) are
  planned in [openai_integration.md](openai_integration.md) (STATUS B14), reusing B13's pieces.
- **Microsoft 365, Teams, SharePoint, Copilot and Azure** (an operator Entra app and keyless
  tenant links, Graph grants and events, a Teams transport, Copilot and Power Platform connectors,
  Office add-ins, a Foundry broker adapter, Entra identity) are planned in
  [microsoft_integration.md](microsoft_integration.md) (STATUS B15), reusing B12–B14's pieces.
- **Google Workspace, Gemini, Google Cloud, Android and Chrome** (an operator OAuth client
  without restricted scopes and keyless Google links with domain-wide delegation, Workspace grants
  and Pub/Sub events, a Google Chat transport, an Antigravity/Gemini CLI plugin, a Workspace add-on and
  low-code connectors, a Vertex broker adapter, Google identity with a shared SSF receiver, device-
  bound Chrome sessions and digital-ID gates) are planned in
  [google_integration.md](google_integration.md) (STATUS B16), reusing B12–B15's pieces.
- **Teams/shared accounts** remain out of scope on every site (cronly master plan lists them as
  deliberately left out); joined accounts are one person's.

## Implementation progress

- DBA J1 catalog: registry seed v5 adds balance-only scopes, explicit service flags and summary URLs, preserving operator policies. J1 sibling endpoints remain to be implemented.
- J8 DBA: public discovery endpoints and cost/balance aliases; target contract in `spec/conventions.md`. Missing sibling interfaces are explicitly null.
- J2/J3 DBA backend: explicit recent-sign-in consent, status-list revocation, 30-day paid service records, renewal alarms, 5-minute single-audience read tokens, scoped joined API, bounded 60-second cache and stale fallback. Price 14 µ$ (D20), measured across day/month rollover. Sibling opt-in and user-facing surfaces remain.
- J3 surfaces: Sites dashboard, CLI `balances --json --fresh`, MCP `joined_balances`, SDK `joined()`. Sites browser checks pass at 390 px in light/dark. SDK whitespace minification restores room under its bundle limit. Owner chose history links.
- Cronly J1 committed/pushed as `a31c45f`; 1,094 tests, lint and file sizes pass.
- Hashbin J1 pushed as `b28da4f`; owner approved 1¢ per refresh (smallest ledger unit), backed by a bounded cost-floor test. Summaries refuse oversized histories instead of returning partial totals.
- Subetha J1 pushed as `eda5f41`; normal pause/cap controls apply, service reads create no rent/device row, and monthly spend caveats now use atomic credential/month ledger caps. Refundability is conservatively false pending its Terms decision. Held amounts are actual reservations; daily rent is charged in arrears, not accrued in its account ledger.
- J3 low-balance alerts: opt-in hourly cache-only checks, charged at joined_read; notices use existing push/email policy. Insufficient balance stops checks until the owner saves thresholds again.
- J2 service access/evaluation vectors pass JS, Python and Go. J3 docs and CI local sample cover scoped reads, cache, CLI and revocation. Local fixture summaries are explicitly fictional; this does not finish J9's real four-site stack.
- J8: all siblings publish site discovery. Hashbin now has generated OpenAPI/llms.txt and a scoped MCP balance tool; its regex routes are explicitly listed as route patterns. SDK v1.5.0 is released immutably with joined() and the previously unversioned timed-nonce support.

### Checkpoint (2026-11-29; superseded by the next checkpoint)

- DBA: `d130f15` deployed with CI green; J5 cost/readiness and broker safety follow-up in this commit. 857 tests, 48 browser checks and executed local samples.
- Cronly: `340e547`, 1,096 tests, bounded per-credential summaries; scheduled creator attribution remains below.
- Hashbin: `9628604`, 1,125 unit tests, full local shell/integration checks, retained monthly counters and recurring-spender readiness.
- Subetha: `989111b`, attachment budget/expiry migration and bounded per-credential summaries; full workspace tests/type checks pass. Rent attribution remains below.
- **J1 attachment gap resolved:** Subetha `fca8980` persists the approving credential’s monthly cap and expiry on attached keys. Migration 0020 requires legacy attachments to reapprove; no key or data is deleted. Direct DBA and attached-key reads share one atomic credential/month counter (cross-path regression passes). All workspace tests and type checks pass.
- **Still unimplemented:** J4 (explicitly blocked on D19); J6 job credentials; J7 event fabric; remaining J8 convergence and J9 real local stack. J5 core and Fragment Kit integration are built; recurring-charge attribution on Cronly/Subetha still needs hardening before enabling their composite consent. Do not move this plan to done.
- Deployment safety: public sibling discovery must explicitly advertise `service_tokens: ["joined-view"]` before DBA issues consent or sends a bearer token. Cronly production is currently deployment-gated; Subetha main targets staging. Read-only code is pushed, but those production rollouts still need their existing release process.
- Service renewal timing is explicitly shown in Sites: two-thirds of its 30-day lifetime (about every 20 days while recently used), matching the renewal alarm; each renewal charges the existing renew price.

- J5 foundation: `packages/browser-sdk/app-manifest.js` validates exact app origins, explicit sibling permissions and integer micro-dollar budgets; approval may only narrow permissions and budgets. This commit does not yet enable manifest enrollment or claim shared-budget monitoring. See `spec/app-manifest.md`.


### J5 implementation checkpoint (2026-11-29)

- Sibling filtered per-credential UTC-month summaries: Cronly `340e547` (1,096 tests),
  Subetha `989111b` (full workspace tests/type checks), Hashbin `ac10e34` (1,125 unit tests
  plus the complete shell/local integration command). Hashbin current-month counters cannot
  be evicted to reset an allowance (`5c46cbd`). Its deployment and smoke checks are green.
- DBA accepts inline or exact-origin well-known manifests in interactive enrollment; fleet
  redemption/recovery cannot bypass app approval. Owners may only narrow requested grants
  and budgets. One credential carries all audiences and its app name/origin/budget.
- A maximum of 32 monitored credentials per account, one per alarm; setup prepays the first
  check. Further checks charge before signing/fetching. The 30 µ$ check price is the minimum
  cost floor, including setup, rollovers, retained metadata and a later pause. Siblings charge
  normally. Daily default is owner-approved; hourly is optional at approval. Hashbin monitoring
  costs about $0.30/30 days daily or $7.20 hourly, outside the app allowance. UI discloses this.
- A current known total reaching the combined limit revokes or unconfirms (owner choice).
  Confirmation stays blocked for that UTC month; old offline confirmations last to expiry.
  Missing/stale counters are unavailable, never zero. Funds/consent loss pauses checks and
  alerts the owner; explicit owner action resumes. Revocation during a fetch is preserved.
- Dashboard groups exact app name+origin and revokes all matching credential pages. The
  approval page offers per-site budgets/balances/links, combined limit, cadence and stop action.
  SDK v1.6.0 and immutable frame v1.1 support manifests; old releases are unchanged.
- Validation: 857 passing tests, 5 skipped; 48 Chromium browser tests, including phone light/
  dark consent and grouped revocation; executed local composite-app sample; lint/file limits.
  `spec/app-manifest.md` documents monitoring delays, fees, pauses and partial totals.
- Fragment Kit runtime and contract now use manifests with modern frame v1.1; explicit legacy
  v1 URLs retain their behavior. Its unreleased 0.6.0 demo is regenerated, 350 unit tests and
  static/integrity checks pass; 178 browser contracts pass (2 skipped) in Chromium, WebKit,
  Pixel 7 and iPhone 14 on isolated fixture ports. Committed/pushed as `b3d209c`; no release tag was moved.
- Production consent requires every selected sibling’s live discovery to advertise
  `credential_spend_version: 1` plus complete recurring-charge coverage. Cronly’s production flag and Subetha’s production tag process
  still apply; main/staging code pushes do not claim those production rollouts happened.


### Recurring charges and broker safety (2026-11-29)

- A final storage audit measures actual maximal UTF-8 app/monitor metadata, its duplicated
  signed claim, the monitor index and 13-month retention. The bound is 3 KiB; 40 KB-months
  makes the minimum cost-floor check price 30 µ$. Normal issue/renew/read prices are unchanged.
- Composite approval and every filtered monitor fetch require live discovery to advertise
  `credential_spend_covers_recurring: true`, in addition to spend schema v1. Hashbin is ready:
  later alias/offer charges retain and revalidate the stored spender and monthly counter.
- **Remaining J5 accounting gaps discovered during J6:** Cronly jobs created by delegated
  credentials must retain that creator for scheduled/retry budget checks and spend attribution.
  Subetha’s daily device/endpoint rent is currently an account-only charge; DBA-owned recurring
  resources need credential attribution and cap handling. Do not advertise complete coverage or
  enable composite consent on those two sites until this is fixed. Joined balance reads still work.
- J6 foundation: signed interactive requests can pin `requested_account` to the service’s existing
  DBA link (a different owner cannot approve or incur charges), and ask to notify the requesting
  Cronly/Subetha broker on revocation without adding it to `aud` or granting it actions. The
  owner sees both fields. At most eight audiences/observers combined preserves prepaid webhook
  bounds; arbitrary destinations, extra observers and fleet/recovery bypasses are refused.


### Current checkpoint (2026-11-30)

- Cronly `845efc3`: scoped job edits retain their authorizing credential; scheduled/webhook/retry
  holds use that credential's cap and spend counter. Revoked/expired creators stop unattended
  work. Only an account session can explicitly adopt a job. 1,102 tests, lint and size checks
  passed; production keeps its existing deployment gate. Legacy attribution/retry-cost review
  remains before advertising full recurring readiness.
- Subetha `7527c6f`: direct DBA rows retain cap/expiry. Daily device and owned-endpoint rent
  uses the shared credential/month counter and deduplicates attached signing keys. A refused
  grant stops its local devices/streams/endpoints without freezing unrelated owner resources.
  Insufficient account funds retain the existing freeze policy. After integrating concurrent MCP
  changes, all workspace tests and type checks passed (287 API tests); CI/staging deployment
  are green. Recurring readiness remains closed pending retention/lease and pricing audit.
- J9 joined-read stack: `scripts/dev-joined.mjs`, `npm run dev:joined` and `npm run test:joined`
  start the real four Workers on loopback, apply actual D1 migrations, fund disposable accounts,
  and link them through OIDC/PKCE. `docs/samples/joined-stack.mjs` verifies real summaries,
  exactly 1¢ per fresh Hashbin read, cache hits, joined-only key scope, and stopping sharing.
  Fictional summaries are disabled. A pinned-sibling CI job runs the same scenario.
- The real runtime rejected `redirect: 'error'`; all three affected fetch paths (joined
  discovery/summary, remote app manifests, domain verification) now use manual handling and
  reject non-2xx responses. Redirect regressions ensure no token follows a redirected URL.
- The local stack has isolated inspector ports, Wrangler registry and state; explicit empty env
  files prevent loading repo secrets. Port conflicts stop before startup; cleanup targets only
  live process groups created by this launch. See `docs/ops/joined-local.md`.
- Still left: J5 audit/readiness; J7 shared events; remaining J8 convergence
  and gated production rollout. Extend J9 with those scenarios as they land. J4 still needs D19.

J6 is built through Cronly `3a4e7f7`: encrypted per-job keys, private prepaid issuer orchestration,
revocation watches, bounded retention/self-retirement, exact-audience HTTP templates/proofs,
queued two-thirds renewal and deletion/unlink cleanup. Public scoped APIs, dry runs, retained-key
master rotation inventory/script and the quoted job editor are included. Full suite: 1,198 Cronly
tests; editor coverage includes the complete 43-test browser suite and interrupted-setup recovery.
Lint and file-size checks pass. See `joined_jobs.md` for implementation details and ambiguity bounds.

The actual J9 job sample passes against four real Workers: pinned owner approval, paid Hashbin
upload and topic-scoped Subetha publish, Root renewal with nonce handling, signed revocation
stopping access, and queued cleanup after deletion. Both real samples run from dev:joined and
pinned CI. Cronly's one-minute run limit and all production release gates stay in force.
DBA `1e6a9fc` passed main CI, production deployment and public post-deploy checks.

J5 legacy follow-up: Cronly `86f22e4` records explicit account authority on new/adopted jobs.
Unknown legacy jobs cannot spend unattended or renew broker access until an explicit paid
account adoption or fresh scoped save; ordinary owner edits do not silently adopt. The editor
explains the pause. Readonly provenance is ignored by config diffing, preserving free no-op
imports. Full 1,202 tests, 45 browser checks, lint and sizes pass. Retry-cost and Subetha
lease/retention/pricing audits still gate recurring coverage.

J7 foundation: `spec/site-events.md` and the shared `verifySiteEvent` contract bound the envelope,
trusted emitting issuer, recipient DBA account, time window and wire size. JS/Python/Go pass the
same 47 frozen cases. Existing revocation webhooks are unchanged. Site keys/producers, event
consent/tokens, paid bounded delivery, Cronly preset and joined-cache invalidation remain.

Event foundation validation: DBA 1,245 tests, Python 318 tests and full Go tests/vet pass; lint,
generated browser copies and file sizes pass. Producers/delivery are not enabled by this step.

J7 next checkpoint: Hashbin `57bf2ff` adds independent optional signing keys/public JWKS and
passes 1,192 tests, local API checks and production verification. Cronly `2a6e23b` and Subetha
`3bc1ca7` implement the paired HMAC transport preset, preserving the original envelope and
normal prepaid delivery/run controls. Cronly 1,217 tests plus the mobile setup flow and Subetha
workspace tests/typechecks (294 API tests) pass. Details and remaining work:
[joined_events.md](joined_events.md). Production release gates remain in force.

J8 Cronly `0bd8327` adds standard cost/balance headers, safe quote-only GET dry runs, complete
402 price/deposit metadata and a balance-only account:read MCP path (old read keys still work).
Full 1,213 tests and browser checks pass. Root's gateway catalog keeps the older read grant
until this release-gated Cronly change is deployed, so existing production remains compatible.

### J7 checkpoint (2026-11-30)

Site events now flow end to end for Cronly runs. Cronly `d8f8119` and Subetha `a24423b` publish
their own site-event JWKS. DBA `c95c4f4`, `49ea467`, `57f70ed` and `4ad8c30` add the consent API and
Sites form (keyless `purpose: "events"` record, one topic with `@me/` resolved to the Subetha
handle, per-source types, whole-cent monthly budget), signed `events.consent` notices to source
sites, and `POST /api/v1/joined/event-token` (`events:issue`; `event_token` 10 µ$, charged to the
site). Subetha `98965b3` accepts the 5-minute keyless publish tokens with no device row or rent.
Cronly `8a617fa` produces consented `run.finished`/`run.failed` (`site_event` 51 µ$, staged in
the settlement commit, one retry). DBA `353d12a` verifies the whole path on four real Workers
and re-pins CI's joined-stack job, which had failed since `4cd85ec` on outdated sibling pins.
Hashbin `7986867` produces consented `content.published` at 1¢ (owner decision 2026-11-30).
Still left for J7: account-event producers on all sites, Hashbin expiry events, Subetha
`endpoint.failed`, and DBA cache invalidation. See [joined_events.md](joined_events.md).

### J7 producers checkpoint (2026-12-01)

DBA `6f73a1b` verifies account-event receipts (`POST /api/v1/joined/event-receipt`, `event_receipt`
10 µ$) against the source's fixed JWKS, dedupes `(site, jti)` and marks that site's cached summary
stale. Producers: Cronly `60ee2b3`/`38ffb45` (deposit, low, unlink; `account_event` 69 µ$), Hashbin
`17f4056` (deposit, low, unlink, alias/content expiring; 1¢), Subetha `b170ee6` (DBA webhook
receiver, deposit, low, freeze, unlink, `endpoint.failed`; `site_event` 44 µ$). The real J9 events
sample adds a deposit whose receipt refreshes the joined view; CI re-pinned to those commits.
Production needs: each site's `DBA_EVENTS_KEY` and `SITE_EVENT_KEYS` secrets, and the DBA operator
setting the hashbin.org and subetha.us audience webhooks (`revocation_webhook`) so consent reaches
them. Still left: J4 (D19), J5 audit, J8 convergence, more J9 cases (expiry, rotation, outages).


Releases (2026-12-01): Cronly production deployed by the manual workflow at `7be5b46` (`/health`
shows that SHA). Subetha `v0.1.0` was tagged at `13ab822`, but its Deploy job skips both
environments: GitHub environment `production` lacks `CLOUDFLARE_API_TOKEN`/`CLOUDFLARE_ACCOUNT_ID`
and `staging` lacks `CLOUDFLARE_API_TOKEN`. "Green" Subetha staging deploys were these skips; the
live subetha.us and staging.subetha.us predate discovery (`/.well-known/dba-site.json` 404), so DBA
refuses joined/event consent for subetha.us in production until the owner adds those secrets
(infra/secrets.md) and redeploys.

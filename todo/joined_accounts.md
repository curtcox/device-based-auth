# Joined accounts and composite solutions — plan

Status: **in progress** (STATUS B11; decisions D19, D20). J1–J3 and J5–J9 are built; what is
left is J7's production configuration (§16) and J4 transfers, which wait for D19. The plan spans
four repos checked out side by side: this one (devicebasedauth.org, "DBA"), `hashbin.org`,
`cronly` and `subetha`. Each sibling tracks its own part in its STATUS (hashbin, cronly) or
PLAN.md (subetha); this file is the shared design and the order of work.

## 1. Goal

A person who uses several of the four sites can build one solution out of them (a static page
that publishes to hashbin, schedules with cronly and notifies through subetha; an agent that does
the same) without four separate accounts, balances, consents and API dialects:

1. **Joined accounts.** Every site's balance, spend and status on one DBA page and one DBA API
   call (and the CLI, MCP and SDK built on it).
2. **Transfers** between one's own site balances (D19).
3. **One consent per composite app**, with one budget across sites.
4. **Delegated credentials for jobs**: a cronly job calls hashbin or subetha with a narrow,
   revocable DBA credential instead of a pasted API key.
5. **A shared event fabric**: signed events from every site, delivered through subetha topics.
6. **Uniform API conventions** and one discovery document across the four sites.

## 2. Owner decisions (2026-11-29)

| Question | Choice |
|----------|--------|
| What is joined | **The DBA account is the hub**: one DBA account plus the hashbin, cronly and subetha accounts linked to it (each link is 1:1). No grouping of several DBA accounts. |
| How one API returns all balances | **DBA pulls server-side.** After a one-time consent DBA holds a read-only *service credential* and fetches each site's summary with short-lived access tokens. |
| Money | **View and transfers.** Transfers move credit between the *same person's* balances on different sites. Balances stay separate ledgers (D5). Needs D19 before it ships. |
| History | Link to each site's own account/history page; no normalised history proxy. |

## 3. Sites at a glance

| | DBA | hashbin.org | cronly.org | subetha.us |
|-|-----|-------------|------------|------------|
| Link to DBA | (hub) | `DbaLink` DO + `profile.dba_link` | `DbaLinkDO` + AccountDO row | D1 `dba_links`, 60 s KV cache |
| Ledger unit | µ$ | **cents** (µ$ fields beside them in responses) | µ$ | µ$ (rent in nano-dollars, billed weekly in arrears) |
| Summary route | own AccountDO | `GET /api/dba/summary` | `GET /api/dba/summary` | `GET /v1/dba/summary` |
| Holds | reserve-then-charge | none (debit at once) | holds | reserve/settle/release |
| Refunds (Terms) | refundable less card cost | **no refunds, no transfers** | refundable less card cost | reported as not refundable pending its Terms |

Each site publishes `/.well-known/dba-site.json` (summary, link, deposit, OpenAPI, llms.txt, MCP
and events JWKS URLs; `service_tokens`; `credential_spend_version`;
`credential_spend_covers_recurring`). DBA aggregates them at `/.well-known/dba-sites.json`
(`src/services/site-discovery.js`). DBA refuses consent for a site whose live discovery does not
advertise what the consent needs.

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
   GET summary      GET summary     GET summary
```

### 4.1 Service credentials

A service credential has **no device key**: it is a record in the owner's AccountDO with
`kind: "service"`, a `purpose` (`joined-view`, `events`), its audiences and only catalog actions
flagged `service: true`, plus a status-list bit so revoking it stops the siblings honouring its
tokens. DBA alone mints access tokens from it (`typ: dba-access+jwt`, one audience, ≤ 5 minutes,
top-level `svc: "<purpose>"`, `device.kind: "service"`). Siblings opt in through discovery
(`service_tokens`) and must create no device row, rent or device-list entry for a service token.
Spec: `spec/credential.md` §6b; vectors in `spec/vectors/`.

## 5. J1 — read-only account summaries (built)

### 5.1 Catalog

`FIRST_PARTY` (`src/services/first-party.js`, seeded by `src/durable-objects/registry-do.js`) carries `hashbin:balance:read`,
`hashbin:account:read`, `hashbin:transactions:read`, `cronly:account:read` and
`subetha:account:read` with `service: true`, and each audience's `summary_url`.

### 5.2 Summary shape

Each sibling answers for the account linked to the caller's `acct` (403 `account_not_linked`
when there is none, which DBA reads as "not joined"):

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
  "refundable": true,
  "links": { "dashboard": "https://cronly.org/app.html", "deposit": "https://cronly.org/app.html#billing" },
  "as_of": "2026-11-29T18:00:00Z"
}
```

Every money field is integer µ$ (hashbin multiplies cents by 10 000). A summary filtered to one
credential adds `spent_month_by_credential` for J5. Each site charges its normal read price to
the balance described (hashbin 1¢, its smallest unit; D20).

## 6. J2–J3 — joined view at DBA (built)

- **Consent** (`POST/DELETE /api/v1/joined`, `SESSION` with recent sign-in, billed at `issue`):
  issues the `joined-view` service credential for the chosen linked sites; changing sites
  revokes the previous one. It renews at two-thirds of its 30-day life (billed at `renew`) only
  while read in the last 30 days, else it shows as paused.
- **Read** (`GET /api/v1/joined`, scope `joined:read` / grant `dba:joined:read`, `joined_read`
  14 µ$, `?dry_run=1`): parallel fetches with a timeout; a failing site appears in `errors`
  with its last good summary marked stale (`upstream_error`, outages cached 60 s). Summaries are
  cached 60 s in the AccountDO; `?fresh=1` skips the cache.
- **Low-balance alerts** (`PATCH /api/v1/joined` with per-site `thresholds`): hourly checks from
  the cache only, each charged at `joined_read`, sending the existing push/email notices.
  Insufficient balance pauses them until the owner saves thresholds again.
- **Surfaces:** dashboard Sites page, CLI `dba balances [--json] [--fresh]`, MCP
  `joined_balances`, SDK `dba.joined()`, docs page `frontend/docs/joined.html`.
- **Code:** routes in `src/api/joined-routes.js`; `src/api/joined.js`, `src/services/joined.js`,
  `src/durable-objects/account/joined.js`.

## 7. J4 — transfers between one's own site balances (not built; needs D19)

### 7.1 Rules (proposed; D19 confirms or changes them)

- **Same person only**: between site accounts linked to the same DBA account.
- **Refundability travels with the credit.** Credit leaving a no-refund site (hashbin) arrives as
  non-refundable credit in a separate sub-balance, so a transfer never turns non-refundable credit
  refundable. Until a site can hold that sub-balance, transfers *out of* hashbin are refused.
- **Settled deposits only**: credit from a deposit younger than the hold window (proposal 7 days)
  cannot leave its site. A chargeback on the origin site after a transfer leaves that site
  negative; the joined view shows it and that site refuses new spending until repaid.
- Limits: minimum $1, at most $500 per day per DBA account (proposal), whole cents while hashbin
  stores cents.
- Fee: DBA's `transfer` price only (D20, price-floor tested), charged to the DBA balance.
- Every transfer needs recent re-auth or gates and sends a security notice.
- Terms on all four sites must allow it first (hashbin's currently forbid transfers).

### 7.2 Protocol

Two ledgers in two Workers, so a two-phase protocol with DBA as coordinator, every step
idempotent on the transfer id:

1. `POST /api/v1/transfers` (`SESSION` + recent re-auth, or a device with `dba:transfers:write`
   and gates) `{ from, to, amount_microdollars, idempotency_key }`. DBA reserves its `transfer`
   price and records `trf_…` as `pending`.
2. DBA sends the **source** a signed `dba-transfer+jwt` (issuer key, `jti = trf_…`, `acct`,
   `from`, `to`, `amount`, `phase: "hold"`, `exp` 5 min). The source places a hold (hashbin needs
   one) and answers with what it held and whether it is refundable.
3. DBA sends the **destination** `phase: "credit"` with the refundability; it credits
   (`transfer_in`, ref `trf_…`) exactly once.
4. DBA sends the source `phase: "settle"` (hold becomes `transfer_out`), or `phase: "release"`
   on any failure before step 3 succeeds.
5. A stuck transfer is retried by the AccountDO alarm with the same `trf_…`; after 24 h it
   releases and alerts the operator. An operator reconciliation page lists transfers whose three
   records disagree.

No money moves through Stripe. D19 decides how each site books `transfer_in`/`transfer_out`.
When built, `transfer.completed` (reserved in `spec/site-events.md`) gets producers.

### 7.3 Tests

Each phase retried twice gives one ledger effect; credit fails → release; source refuses (frozen,
insufficient, hold window, non-refundable rule); destination down → retried then released;
hashbin cents rounding; price-floor test for `transfer`.

## 8. J5 — one consent per composite app (built)

Contract: `spec/app-manifest.md`. A `dba_app: 1` manifest (name, exact origins, purpose, one
grant and monthly budget per site, combined budget) is passed inline to enrollment or fetched
from the app origin's `/.well-known/dba-app.json`. The approval page shows every site, its
balance and budget; the owner may only narrow. One credential carries all audiences and its
`app` name/origin/budget. Each site enforces its grant's `limits.spend_usd_per_month`; DBA
enforces the combined budget by checking `spent_month_by_credential` daily (or hourly) at
`app_budget_check` 30 µ$ (`GET /api/v1/credentials/:cid/budget`,
`src/durable-objects/account/app-budgets.js`), revoking or unconfirming at the limit (owner's
choice). Composite consent requires each site's discovery to advertise
`credential_spend_covers_recurring: true`; all three do (cronly attributes scheduled/retry runs
to the creating credential, subetha charges device and connection rent per credential). SDK
v1.6.0, frame v1.1+ and Fragment Kit accept manifests; the dashboard groups and revokes by app.

## 9. J6 — delegated credentials for jobs (built, in cronly)

A cronly job is the device: cronly generates a per-job P-256 key (sealed with its keyring,
never leaving cronly), starts a signed DBA enrollment pinned with `requested_account` and naming
cronly as a revocation observer (`spec/credential.md`, "First-party broker revocation
observers"; `src/services/enrollment-observers.js`), and the owner approves on DBA. Job HTTP
templates use `{{dba.<audience>}}` only as a whole `Authorization` header; cronly signs a fresh
DPoP proof per request (nonce retries, same-origin redirects, at most six attempts), refuses
cross-origin redirects and keeps broker material out of customer secret context. Renewal is
prepaid and queued at two-thirds lifetime; deletion or unlink retires the key and self-revokes.

Non-obvious facts for anyone changing it (all in cronly):

- Broker state lives in AccountDO private rows (`dba-job:<job>`, never `def:secrets:`), so
  charging and encrypted key creation share one storage transaction. Billing receipts bind
  operation kind, job and request hash; a duplicate receipt replays only a saved operation.
- Issuer HTTP and verification run in Worker/queue turns, never inside a DO.
- A cancelled enrollment can still be approved concurrently (DBA's approve/deny race), so keys
  are retained until the last possible credential expiry, and ambiguous cases end in
  `needs_attention`, not deletion.
- Unknown legacy jobs cannot spend unattended or renew broker access until an explicit account
  adoption or a fresh scoped save.

## 10. J7 — shared event fabric (built; production configuration left)

Contract: `spec/site-events.md`. A site event is a JWS (`typ: site-event+jwt`) signed by the
emitting site's own key from its `/.well-known/jwks.json`, verified by `verifySiteEvent`
(JS/Python/Go, shared vectors).

- **Consent** (`GET/POST/DELETE /api/v1/joined/events`, `src/api/joined-events.js`,
  `src/durable-objects/account/joined-events.js`): a keyless `purpose: "events"` record naming
  one subetha topic (`@me/` resolves to the subetha handle), per-source types and a whole-cent
  monthly budget. DBA pushes a signed `events.consent` notice to each source site.
- **Publish tokens:** sources call `POST /api/v1/joined/event-token` (scope `events:issue`,
  `event_token` 10 µ$, charged to the site) for a 5-minute single-topic token; subetha accepts it
  as a service principal. Publishing is paid from the user's subetha balance.
- **Cache invalidation:** sources send published account events to
  `POST /api/v1/joined/event-receipt` (`event_receipt` 10 µ$); DBA verifies them against the
  site's JWKS, dedupes `(site, jti)` and marks that site's cached summary stale.
- **Producers** (prepaid outbox, one retry): cronly `run.finished`/`run.failed` (`site_event`
  51 µ$) and account events (`account_event` 69 µ$); hashbin `content.published`,
  `content.expiring`, `alias.expiring` and account events (1¢ each); subetha account events,
  `account.frozen` and `endpoint.failed` (`site_event` 44 µ$). Cronly and hashbin have no freeze,
  so no `account.frozen`. DBA itself produces provider-link events (VX2, `spec/site-events.md`). Cronly sends no `account.link_removed` on account deletion (no balance
  left to pay for it).
- **Cronly triggers:** subetha's `format:cronly` webhook endpoint delivers to a cronly job
  trigger that verifies subetha's HMAC. Transport HMAC is not producer verification: jobs that
  act on embedded events must still verify the site event.

## 11. J8 — uniform conventions and discovery (built)

`spec/conventions.md` is the contract (µ$ fields, `?dry_run=1`, cost/balance headers, 402 with
`required_microdollars` and a deposit link, cursors, `Idempotency-Key`, `<ns>:account:read`,
discovery, agent surfaces, export and deletion). All four sites implement it, keeping their older
names as aliases.

## 12. J9 — local four-site stack (built)

`npm run dev:joined` / `npm run test:joined` (`scripts/dev-joined.mjs`, guide in
`docs/ops/joined-local.md`) start the real four Workers with disposable funded accounts and OIDC
links. Samples `docs/samples/joined-stack.mjs`, `joined-jobs.mjs`, `joined-events.mjs` and
`joined-resilience.mjs` (expiry, issuer key rotation, DBA/sibling/destination outages) run there
and in a CI job pinned to sibling commits; re-pin it when sibling behaviour changes. Not covered:
issuer key withdrawal (verifiers keep a withdrawn key until their JWKS cache expires, up to an
hour). Add J4 cases when transfers are built.

## 13. Phases

| ID | Phase | State |
|----|-------|-------|
| J1 | Read-only account scopes and summaries (§5) | built on all four |
| J2 | Service credentials and consent (§4.1, §6) | built |
| J3 | Joined view, Sites page, CLI/MCP/SDK, alerts (§6) | built |
| J4 | Transfers (§7) | waits for D19 |
| J5 | App manifest and one consent (§8) | built; all three siblings advertise recurring coverage |
| J6 | Delegated job credentials (§9) | built (cronly) |
| J7 | Site events through subetha (§10) | built; production configuration left (§16) |
| J8 | Conventions and discovery (§11) | built on all four |
| J9 | Local four-site stack (§12) | built; extend with J4 |

## 14. Open decisions

- **D19 — transfers.** Legal and accounting: Terms on all four sites (hashbin's forbid transfers
  and refunds), the refundability rule, hold window, limits, chargebacks after a transfer,
  bookkeeping, and what happens if the sites ever have different operators (D8). J4 waits for it.
- **D20 — prices.** Approved: joined reads and checks at the lowest integer µ$ passing the
  floor, existing issue/renew prices, normal sibling reads, hashbin 1¢. Left: the `transfer`
  price (with D19). New counts go into `OPERATIONS` and `src/cost-counts.test.js`.

## 15. Further suggestions (not phased)

- **Combined activity feed** on the Sites page from site events.
- **Composite quotes**: `POST /api/v1/joined/quote` totalling the dry runs of a planned sequence
  of calls across sites, for agents that plan before acting.
- **Split checkout**: one Stripe payment topping up several site balances.
- **Shared status page** for the four services.
- Vendor plans reuse J2, J5, J6 and J7: [GitHub](github_integration.md) (B12),
  [Anthropic](anthropic_integration.md) (B13), [OpenAI](openai_integration.md) (B14),
  [Microsoft](microsoft_integration.md) (B15), [Google](google_integration.md) (B16).
- **Teams/shared accounts** stay out of scope on every site; joined accounts are one person's.

## 16. Where it stands (2026-12-03)

Built and verified on the real four-Worker stack: J1–J3, J5–J9 as described above. Left:

1. **J7 production configuration** (owner/operator; no code). Production JWKS on
   cronly.org, hashbin.org and subetha.us are empty, so no site event is produced there yet:
   - set each sibling's `SITE_EVENT_KEYS` signing keyring and `DBA_EVENTS_KEY` (a DBA API key
     with `events:issue` for that site's audience) as secrets, then redeploy (cronly by its manual
     "Deploy production" workflow, subetha by a `v*` tag). Each sibling's own ops doc covers this
     (cronly `docs/ops/site-events.md`, hashbin.org `docs/site-events.md`, subetha
     `workers/api/docs/site-events.md`; subetha's deploy workflow passes both secrets through);
   - as DBA operator, set the hashbin.org and subetha.us audience `revocation_webhook` so
     `events.consent` notices reach them;
   - then check one consented event end to end in production.
2. **J4 transfers** (§7) after D19, with the `transfer` price (D20), `transfer.completed`
   producers and J9 cases.

Do not move this plan to `done/` until J4 is built or dropped.

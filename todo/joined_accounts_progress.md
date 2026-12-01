# Joined accounts — implementation progress (STATUS B11)

Checkpoint log for [joined_accounts.md](joined_accounts.md), oldest first.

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

### J5 readiness and J8 convergence checkpoint (2026-12-01)

- **J5 recurring readiness closed on all three siblings.** Cronly `31fd801`: DBA fetches time out at
  2 s; a status outage during a retry's pre-check reserves the retry and settles one paid failure
  (no unpaid redelivery; known revocations still refuse first); DBA-attributed scheduled, webhook
  and retry runs add `dbaUnattendedCheck` 11 µ$ (lowest passing the floor). Subetha `412fcbc`:
  hourly connection rent also counts against the opening token/DBA credential (batched per 30 µ$,
  closing its streams when exhausted); `0bf1a45`: rent billed weekly in arrears for exact unit-days
  (owner choice 2026-12-01: a daily ledger charge cost ~14 µ$ against 2 µ$ of device rent;
  `RENT_PERIOD_DAYS`, `rent_billed_through`). Both now advertise
  `credential_spend_covers_recurring: true`, so composite (J5) consent works on all three sites.
- **J8:** Subetha `60f4df5` (`?dry_run=1` alias with `operation`/`price_microdollars`, 402
  `links.deposit` + `required_microdollars`, ledger `cursor`/`next_cursor`); Hashbin `6794cc5`
  (`account:read` alias, DBA catalog `hashbin:account:read` with registry seed v11, history
  cursors). Cronly converged earlier (`0bd8327`). Remaining J8 gaps: Subetha `Idempotency-Key` on
  every billable POST and remaining 402 sites without a known amount; account export/deletion on
  Cronly; standard cost/balance headers on every Hashbin billable route.
- The real J9 stack passes on those sibling commits; CI re-pinned.

### J8 convergence complete (2026-12-01)

- **Subetha `801299f`:** `Idempotency-Key` on the remaining billable POSTs (`POST /v1/endpoints`
  with its charged verification message, `POST /v1/endpoints/:id/test`; per account for a day,
  migration 0024; replay `X-Duplicate: 1`, other request `409`, refusals do not use up the key).
  Publish already had per-topic keys. Topic-owner balance refusals and endpoint-test 402s carry
  `required_microdollars`.
- **Hashbin `977238d`:** routes declared `billable` in `API_ROUTES` (upload, extend, rate-limit
  purchase, alias claim/renew/buy, offers, personal aliases) add `X-Cost-Microdollars` /
  `X-Balance-Microdollars` (CORS-exposed) and µ$ fields beside cents; balance refusals on any route
  are now 402 (was 400) with `required_microdollars` and `links.deposit` (`src/api/conventions.js`).
  Its own clients key on `error`, not the status.
- **Cronly `f3c3fcf`:** `GET /api/account/export` and `DELETE /api/account` (account sessions,
  free; deletion refused to agent browsers, only with a zero balance and no holds per the Terms'
  "refund before closing"; definitions deleted, jobs stopped, keys revoked, DBA link released,
  ledger/audit kept, later sign-ins 403 `account_closed`). Deployed by the manual "Deploy
  production" workflow, not yet run for this commit. No `account.link_removed` event is sent on
  deletion: the account has no balance to pay for it.
- Every J8 row in §11 is now implemented on all four sites. The real J9 stack passes on these
  commits; CI re-pinned. Still left in the plan: J4 (D19), more J9 cases (expiry, rotation, outages).


## J9 expiry, rotation and outages (2026-12-01)

- `docs/samples/joined-resilience.mjs`, run by `npm run test:joined` after the other samples. The
  launcher now generates a disposable issuer key per launch and can stop and restart one Worker
  on its own state.
- Expiry: each sibling accepts a current service token and refuses the same token expired, not
  yet valid, or addressed to another sibling.
- DBA outage and rotation: with DBA stopped the siblings verify from cached JWKS and status
  lists; after a restart with a new key first and the old one retired, every sibling accepts the
  new key (unknown-kid refetch) and the retired one.
- Sibling outage: discovery failures (network, timeout, 5xx) are now `site_unavailable` (503) on
  consent and `upstream_error` in the joined view, instead of `service_not_enabled`. A stopped
  Hashbin shows a stale summary, the outage is cached for 60 s, and it clears on restart.
- Destination outage: a Cronly `run.failed` event sent while Subetha is down arrives on the
  one-minute retry, still verifiable.
- Not covered: key withdrawal (verifiers keep a withdrawn key until their JWKS cache expires,
  up to an hour). Still left in the plan: J4 (D19).

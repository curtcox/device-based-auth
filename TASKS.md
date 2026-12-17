# devicebasedauth.org: work

The work list for this repository, in [Tasklines](https://github.com/curtcox/todo/blob/v0.1.0/docs/formats/tasklines.md):
the only source of truth for what is done, in progress and left. Agents: see "Work tracking" in [AGENTS.md](AGENTS.md).

- **Last audited:** 2026-12-16
- **Production:** live at https://devicebasedauth.org since 2026-11-22; payments open since
  2026-11-25; pushes to `main` deploy ([deployment.md](docs/ops/deployment.md)).
- **Built and tested:** the service, verifiers (JS, Python, Go), browser SDK 1.8.0, embeddable
  frame 1.6, CLI, MCP server, OIDC provider, gates, accounts without Clerk, attestation, joined
  accounts and most of the vendor integrations (behind flags).
- **Left:** mostly owner work — legal review (L11), an independent security review (L12),
  live checks on real devices and vendor accounts ([live-checks.md](docs/ops/live-checks.md)), vendor registrations, and open decisions (D8,
  vendor terms D23–D35). P2PMFA circles (B19) and frame 1.3–1.6 are deployed; Fragment Kit Slice C
  (B20) waits on notjustme.us.

Tasks keep the IDs the status files gave them: `L…` launch blockers, `S…` soon after launch,
`D…` decisions, `B…` backlog. Each plan linked here has its own "where it stands" section with
the detail.

- @curt Owner can:decide,review,release,secrets,ops,legal
- @claude Coding agent can:js,python,go,tests,docs
- @tally The shared prepaid ledger, in ../tally
- @cronly cronly.org, in ../cronly
- @hashbin hashbin.org, in ../hashbin.org
- @subetha subetha.us, in ../subetha

## Launch blockers

- [x] Credential and evaluation spec with conformance vectors ^L1
  [spec/](spec/); every verifier runs the vectors in CI
- [x] Worker scaffold from cronly (routes, local mode, Clerk, Stripe µ$ ledger, API keys, CI) ^L2
- [x] Issuer keys, JWKS, `@devicebasedauth/verify`, inspector, playground, grant builder ^L3
- [x] Enrollment (SDK, CLI, API), credential registry, dashboard ^L4
  CSV/JSON export
- [x] Revocation, status lists on R2, renewal, rotation, delegation ^L5
  Revoking a credential revokes what it delegated
- [x] Online authorize, usage counters, step-up, audience registry ^L6
  Decision log keeps only a coarse country
- [x] Docs with CI-executed samples, OpenAPI, llms.txt, MCP ^L7
  Generated files are drift-tested
- [x] OIDC provider; dashboard signs in with DBA credentials ^L8
- [/] Production: Cloudflare, R2 + `status.` domain, Clerk, tally, secrets, deploys ^L9 needs:ops who:curt #external
  Live and deploying; `scripts/verify-production` passes.
  Money moved to tally on 2026-12-09 (tally Phase 2, T13, T14): DBA's Stripe Checkout and webhook are gone, and tally service registered, `DBA_TALLY_KEY` stored, opening credit and matching allowance restored 2026-12-12.
  Explicit account reads refresh tally outside transactions so the dashboard sees new allocations.
  **Left**: live checks §3–§4
- [/] Cost-safety brake and monitoring ^L10 needs:ops who:curt #external
  Daily cost monitor (rerun hourly while missing or failed); alert at 80% of status-list capacity.
  **Left**: watch the first real reports
  - [x] State a loss budget; document provider-side caps or alerts; remove `COST_SAFETY_FAIL_OPEN` or justify it ^loss-budget needs:decide,ops who:curt,claude done:2026-12-15
    Forced: the owner decided 2026-12-15 (asked in session): loss budget $300 a year, the $25 a month brake unchanged; remove COST_SAFETY_FAIL_OPEN; the work passes to claude
    docs/ops/loss-budget.md ($300 a year, lossBudgetCentsPerYear); COST_SAFETY_FAIL_OPEN removed; deviation §4.3.1/§4.3.2 removed; an AWS Budgets alert is now a step before turning SES on
- [/] Terms, Privacy, acceptable use ^L11 needs:legal who:curt
  Drafts with entity placeholders.
  **Left**: legal review; `support@devicebasedauth.org` has no MX record; the Terms still say reviewed terms come before production payments
  - [ ] Finalize `frontend/privacy.html` and take down its DRAFT notice ^privacy-final needs:legal who:curt
- [/] Security review of issuance, revocation, verification ^L12 needs:review who:curt
  Self-review and fixes in [review-log.md](docs/security/review-log.md).
  **Left**: independent review
  - [x] Online /authorize refuses a proof used before its account object restarted, from the decision log (no price or protocol change) ^authorize-replay who:claude needs:js done:2026-12-16
    Decision rows keep a hash of the proof; recallProofs reads them back for 3 minutes after a restart; no extra row, price or protocol change; src/integration-authorization.test.js; docs/security/review-log.md
  Owner 2026-12-16 (asked in session): outside security reviews are deferred
- [x] Website: dashboard, approvals, consent, developer tools, pricing, docs ^L13
  Playwright in CI; light/dark; phone width
- [x] Publish `@devicebasedauth/verify` and the CLI to npm ^L14 done:2026-12-16
  - [x] Add the LICENSE file both packages name (MIT) who:claude done:2026-12-13
    packages/verify and packages/cli carry the root MIT LICENSE; npm pack --dry-run lists it; scripts/package-licenses.test.js guards drift
  - [x] Publish `@devicebasedauth/verify`, then the CLI, to npm needs:ops,secrets who:curt #external done:2026-12-16
    Published 0.1.0 of both by the owner; installed from npm in an empty folder and run, checksums match. Claude ticks it at the owner's request (told in session it would close once verified)
- [x] Records do not outlive what paid for them ^L15
  `AccountDO.compact()` drops expired records after 13 months; deletes are priced in

## Soon after launch

- [/] cronly accepts DBA devices and DBA sign-in ^S1 needs:ops who:curt
  Deployed with revocation webhooks and shared replay cache.
  **Left**: live link/sign-in/revoke check (deferred by the owner after Clerk refused their sign-in; don't switch accounts without permission).
  [Rollout](integrations/README.md)
- [x] hashbin accepts DBA devices and DBA sign-in ^S2 done:2026-11-27
  Live-checked
- [ ] Recalibrate prices from a month of measured costs ^S3 needs:decide who:curt
- [/] Mobile samples (iOS Secure Enclave, Android Keystore) ^S4 needs:ops who:curt
  Run in CI on a JVM and a macOS simulator build.
  **Left**: run on a real iPhone and Android phone
- [x] Python and Go verifiers ^S5
  **Owner**: publish to PyPI, tag the Go module
- [ ] Publish the Python verifier to PyPI and tag the Go module ^S5-publish needs:ops,secrets who:curt #external
  Split from S5, whose row was ✅ with this owner step left.
- [ ] Issuer signing keys in an external KMS/HSM ^S6 needs:ops who:curt #external
- [x] CLI auto-renewal at 2/3 of lifetime ^S7
- [/] Recent re-authentication for sensitive changes; issuance notices ^S8 needs:ops who:curt #external
  Web Push and SES email built.
  **Left**: SES domain, IAM key and variables (deployment.md §3a); live checks
- [x] Issuer-key compromise recovery ^S9
  [Runbook](docs/ops/issuer-key-compromise.md).
  Status lists re-sign within the hour of a withdrawal (^resign-withdrawn); named address lists within ~20 h
- [x] Re-sign lists signed by a withdrawn issuer key within the hour, not 12 hours ^resign-withdrawn who:claude needs:js done:2026-12-16
  republishStatusLists re-signs a shard whose recorded kid is withdrawn (src/api/status.js); src/issuer-recovery.test.js; runbook step 3. Named address lists keep their 20-hour schedule
- [x] `?dry_run=1` and balance on billable routes ^S10 who:claude done:2026-12-13
  POST/PUT /api/v1/address-lists declared billable; dry run quotes size and prepaid days (address-list-quote); test in src/address-lists.test.js
- [x] CLI `dba list` ^S11
- [/] MCP server protected by OAuth ^S12 needs:ops who:curt
  **Left**: live check with a real MCP client
  2026-12-16: Claude Code calls production /mcp tools (whoami, docs_search, quote) with an API key; the OAuth consent, revoke and step-up steps (live-checks.md §1.1) are still unchecked
- [/] CLI keys in the OS secret store or TPM ^S13 needs:ops who:curt
  macOS, Linux Secret Service, Windows DPAPI, TPM (attested on Linux).
  **Left**: checks on a Windows PC and a physical Linux TPM
- [x] Operation counts checked against the code ^S14
  `src/cost-counts.test.js`
- [x] subetha accepts DBA devices, sign-in and enrollment ^S15 done:2026-11-28
  Live-checked, including a real deposit
- [/] Embeddable frame for static apps ([spec](spec/frame.md)) ^S16 needs:ops who:curt
  Deployed releases: 1.2, 1.3 (B19 circle-policy read), 1.4 (durable gate requests, B20 FK1), 1.5 (both) and 1.6 (asks again after a revocation), each at `/frame/v<release>/`.
  **Left**: live check with a real embedder on cronly or subetha
- [x] Fix the open Dependabot alerts (cross-spawn critical/high, glob moderate in package-lock.json) ^dependabot who:claude done:2026-12-13
  https://github.com/curtcox/device-based-auth/security/dependabot; patched: cross-spawn 7.1.1, glob 14.0.6
  npm overrides: cross-spawn ^7.1.1, rimraf ^6.1.5 (glob 15), ws ^8.23.0; npm audit 0; lint, tests and wrangler dev OK

## Decisions

- [x] Who generates device private keys ^D1 done:2026-11-18
  The device.
  DBA only ever sees public keys.
- [x] Credential format ^D2 needs:decide who:curt done:2026-12-15
  Implemented, awaiting approval
  Compact JWS (ES256) with readable inspect views; X.509 export for mTLS (B3).
  Forced: approved by the owner 2026-12-15 (asked in session)
- [x] Offline and online verification, and who pays ^D3 done:2026-11-18
  Offline free; online decisions metered and billed to the audience.
- [x] Location constraints ^D4 done:2026-11-18
  Network-observed or device-reported, per grant (`where.source`); neither is tamper-proof without attestation (B5).
- [x] Billing across sibling sites ^D5 done:2026-11-18
  Separate balances and Stripe products per site; since superseded by tally's shared balance (2026-12-09), whose allowance moves also replace D19.
- [x] Prices ^D6 done:2026-11-18
  corrected by D15/D18
  Issue/rotate 89, renew 25, online decision 15, metered read 9, token 9, OIDC sign-in 15, audience 100, security email 200; $5 minimum deposit.
  Recalibrate from measured costs (S3).
- [x] Site sign-in alongside Clerk ^D7 done:2026-11-27
  Direct DBA sign-in alongside Clerk: device-bound sessions on cronly and hashbin, DBA OIDC on subetha.
  Custom OIDC inside Clerk is optional.
- [ ] Operating entity and dormant accounts ^D8 needs:legal,decide who:curt
  Same LLC and Cloudflare account as hashbin and cronly; close zero-balance accounts with no live credentials after 12 months idle, after notice.
  Owner 2026-12-16 (asked in session): build the closure now, switched off until legal approves (^dormant-close)
  - [x] Close dormant accounts: zero balance, no live credentials, 12 idle months, after notice; switched off until D8's legal review ^dormant-close who:claude needs:js done:2026-12-16
    src/durable-objects/account/dormancy.js, off unless DORMANT_CLOSURE=on (GitHub variable DBA_DORMANT_CLOSURE, unset); notice 30 days before, closes 12–13 months after the last visit, Clerk accounts only; src/dormant-accounts.test.js; docs/ops/deployment.md §8
  - [x] Let accounts made by paying close when dormant: tally tells DBA whether the account holds any money (yes or no), since their device is the only way to reach it ^dormant-signup-accounts who:curt,claude needs:decide done:2026-12-16
    Owner 2026-12-16 (asked in session): tally may tell DBA whether an account holds any money, yes or no; build it, still switched off until D8's legal review
    Forced: the owner decided 2026-12-16 (asked in session) and the build passed to claude. tally 735f4b7 answers holds_money to DBA only (T29); dormancy.js closes acct_ accounts only on an explicit no, keeps recovery codes and a linked sign-in as ways back, releases a verified email; still off until D8's legal review
  Owner 2026-12-16 (asked in session): form the LLC first, then fill in the legal pages in its name
- [x] Security email provider and payer ^D9 done:2026-11-21
  Amazon SES; 200 µ$ per email, charged to the account (S8).
- [x] Android Play Integrity ^D10 needs:decide who:curt done:2026-12-15
  Recommended: don't offer it (verdicts need each customer app's Play Console keys; Key Attestation already proves key, boot state and app).
  Revisit if customers ask.
  Forced: approved by the owner 2026-12-15 (asked in session): not offered unless customers ask
- [x] Online decision price 12 → 14 µ$ ^D11 done:2026-11-18
  Since raised to 15 by D18.
- [x] Additional gates (master plan §6.4) ^D12 done:2026-11-19
  Sign-in gates and periodic confirmation; gate kinds TOTP, security key/passkey, webhook, Duo, Okta Verify, DBA device, owner; allow-on-timeout passes on silence only (deny, a deleted gate and an audience veto still deny); audiences can require gates.
  [done/additional_gates.md](done/additional_gates.md) §2.
- [x] Gate and confirmation prices ^D13 needs:decide who:curt done:2026-12-15
  Implemented as proposed
  22 per gate contacted, 23 per webhook gate, 30 per Duo/Okta gate, 14 per confirmation, billed to the gates' account; an unpaid request is sent nowhere and times out.
  Forced: approved by the owner 2026-12-15 (asked in session): 25 per gate, 27 webhook, 33 Duo/Okta, 17 per confirmation; unpaid gates keep following their timeout
- [x] Paid accounts without Clerk ^D14 done:2026-11-21
  Pay to create; per-account recovery (codes, passkey, another device, a verified email after 72 h, or none); the owner's gates replace a recent Clerk sign-in.
  Open questions O2–O6 in [done/clerk_free_accounts.md](done/clerk_free_accounts.md) §7.
- [x] DPoP replay after an account object restarts ^D15 done:2026-11-22
  DPoP server nonces (RFC 9449 §8) for an object's first 60 s; SDK v1.4.0+, dashboard, CLI and samples answer them.
  Online `/authorize`'s replay cache stays in memory (review log, Known limits).
- [x] Network constraints (master plan §3.6) ^D16 done:2026-11-19
  Both directions (`net.client`, `net.server`); addresses from CIDRs, named lists, DNS or a webhook (online only); routes only by signed relay hops; latency as a maximum timed round trip.
  [Plan](done/network_constraints.md) §2.
- [x] Network constraint prices ^D17 needs:decide who:curt done:2026-12-15
  Implemented for address lists
  Address list 242 per started 1,000 ranges plus 15 per day of published life; delete and verifier-side checks free; webhook check (`address_check`) 12 at its floor, proposed with N6.
  Forced: approved by the owner 2026-12-15 (asked in session): address list 245 plus 18 a day, address check 12; also the CA (35, 111), link call (17), timed sign-in (20) and export (25) prices
- [x] Month-rollover writes in the cost model ^D18 done:2026-11-27
  Floor correction: reads/tokens 9, decisions/sign-ins 15, issue/rotate 89.
- [-] Transfers between one person's own site balances ^D19 needs:legal,decide who:curt
  Owner wants them
  Same DBA account only; refundability travels with the credit; 7-day hold on new deposits; $1 minimum, $500/day proposed.
  Needs legal/accounting review; not built.
  [Plan](todo/joined_accounts.md) §7.
  Owner 2026-12-16 (asked in session): build now with the proposed rules, switched off; legal and accounting review still decides turning it on (^own-transfers)
  - [-] Build transfers between one person's own site balances (joined_accounts.md §7) in DBA and tally, switched off until D19's legal review ^own-transfers who:claude needs:js
    Not built: tally already moves one person's money between site allowances (POST /v1/allowances/move, hold_move) on one ledger, and tally DECISIONS T13 says it supersedes D19; the question put to the owner on 2026-12-16 left that out
  2026-12-16: tally already does this (allowance moves; tally DECISIONS T13 supersedes D5 and D19), so joined_accounts.md §7 is not needed; proposed: cancel D19, J4 and D20's transfer price
  the owner cancelled transfers 2026-12-16 (asked in session): tally already moves one person's money between site allowances (POST /v1/allowances/move; tally DECISIONS T13)
- [x] Prices for joined accounts ^D20 needs:decide after:D19 who:curt done:2026-12-16
  Approved: `joined_read` 14, `app_budget_check` 30, hashbin 1¢ per refresh.
  the owner cancelled transfers 2026-12-16 (asked in session): tally already moves one person's money between site allowances (POST /v1/allowances/move; tally DECISIONS T13), so no transfer price is needed; the other prices were already approved
- [x] GitHub: who holds access, identity, billing ^D21 done:2026-11-29
  One operator GitHub App run by DBA mints down-scoped tokens or proxies under DBA grants; no sibling holds a GitHub secret; GitHub is a linked identity on DBA.
  [Plan](todo/github_integration.md) §2.
- [-] Per-vendor prices (GitHub) ^D22
  Superseded by D37: one price per operation family instead.
- [-] Per-vendor prices (Anthropic) ^D25
  Superseded by D37: one price per operation family instead.
- [-] Per-vendor prices (OpenAI) ^D28
  Superseded by D37: one price per operation family instead.
- [-] Per-vendor prices (Microsoft) ^D31
  Superseded by D37: one price per operation family instead.
- [-] Per-vendor prices (Google) ^D34
  Superseded by D37: one price per operation family instead.
- [ ] GitHub App registration, partner programme, terms ^D23 needs:ops,legal,decide who:curt #external
  App name, owning org and permissions; free Marketplace listing; secret scanning partner programme; Terms/Privacy for GitHub data on all four sites.
- [x] Anthropic and Claude: who pays, connectors, identity ^D24 done:2026-11-29
  Sites' Claude usage bills to the user's Claude organization through DBA's Claude Platform OAuth app (Linked billing), else operator-paid in µ$ where the grant allows; never claude.ai logins.
  DBA is the one authorization server for every site's MCP server, plus a gateway connector and a plugin; a Claude organization is a linked identity (`require.claude_org`).
  [Plan](todo/anthropic_integration.md) §2.
- [ ] Anthropic registrations and terms ^D26 needs:ops,legal,decide who:curt #external
  Operator Claude organization, the OAuth app and Linked Billing beta terms, directory submissions, Terms/Privacy on all four sites.
- [x] OpenAI, ChatGPT and Codex: who pays, plugin, identity ^D27 done:2026-11-29
  Sites' OpenAI usage bills to the user's organization through workload identity federation to DBA's issuer, else operator-paid where the grant allows; no OpenAI API key stored anywhere.
  One ChatGPT/Codex plugin from the Claude plugin's source; ChatGPT identity linked (`require.openai_org`, `require.chatgpt_workspace`); plan tokens only in local tools.
  [Plan](todo/openai_integration.md) §2.
- [ ] OpenAI registrations and terms ^D29 needs:ops,legal,decide who:curt #external
  Operator organization with a hard spend limit; WIF custom issuer enablement; Plugin Directory submission; Sign in with ChatGPT trial; legal review of the operator-paid broker against the no-reselling clause; Terms/Privacy.
- [x] Microsoft 365, Teams, Copilot and Azure ^D30 done:2026-11-29
  Both Graph routes: an operator multi-tenant Entra app (keyless, federated to DBA's workload issuer) and tenant apps trusting the same issuer; work and personal accounts; Copilot, Teams, Power Platform, Office/SharePoint surfaces; a Foundry broker adapter billed through an Azure link; Microsoft identity linked (`require.entra`, Entra group gates).
  [Plan](todo/microsoft_integration.md) §2.
- [ ] Microsoft registrations and terms ^D32 needs:ops,legal,decide who:curt #external
  Operator tenant and app, publisher verification, Publisher Attestation, store and Marketplace (list-only) submissions, Azure Bot and subscription, certified connector, External MFA provider, Terms/Privacy.
- [x] Google Workspace, Gemini, Cloud, Android and Chrome ^D33 done:2026-11-29
  Both routes: an operator OAuth client run by DBA (no restricted scopes, so no CASA: Drive per file via Picker, Gmail only on a delegated link or via subetha) and Google links by Workload Identity Federation, optionally with domain-wide delegation; Gemini clients, Workspace add-on, Apps Script/AppSheet/Data Studio, Android and Chrome surfaces; a Vertex broker adapter; Google identity linked (`require.google`, group gates, Cross-Account Protection).
  [Plan](todo/google_integration.md) §2.
- [ ] Google registrations and terms ^D35 needs:ops,legal,decide who:curt #external
  Operator Cloud organization and projects, brand and sensitive-scope verification, RISC receiver, Marketplace/Chrome Web Store/Gemini listings, Wallet relying party, Android developer verification, Terms/Privacy under Google's Limited Use rules.
- [x] Vendor integrations as one programme ^D36 done:2026-11-29
  [todo/vendor_integrations.md](todo/vendor_integrations.md) (B17) owns everything two or more vendor plans share (VX1–VX15); one price per operation family (D37); first slice needs no vendor registration.
- [x] Family prices for vendor operations ^D37 done:2026-12-01
  `trust_change` 100, `link_token` 20, `workload_exchange` 100, `identity_exchange` 20, `gateway_call` 20, `broker_fee` 20, `provenance_sign` 10, `provider_event` 17; operator-paid model calls `ceil(1.64 × list cost) + 15` (`operator_tokens`).
  Other families are set by the floor rule as their routes are built.
  Flag `d37_prices` (on) turns the priced routes off when false.
- [x] Interactive documentation ^D38 done:2026-12-02
  Each site keeps its docs, built with one shared kit and searched together; "Run" executes on production with the reader's own capped account (dry-run quote and confirmation before every billable call) from a separate runner domain; JavaScript and HTTP run in the browser; no analytics.
  [Plan](todo/interactive_docs.md) §1, §11.

## Backlog

- [x] Revocation webhooks to audiences ^B1
  signed `dba-event+jwt` events ([spec/events.md](spec/events.md)); `handleEvent` in `@devicebasedauth/verify` applies them before the status-list cache expires
- [x] Fleet enrollment tokens (`dbae_`) ^B2
  pre-approved audience, grants and lifetime, ≤ 10,000 uses, ≤ 90 days; devices redeem with their own key, narrowing only
- [x] X.509 client certificates for mTLS ^B3
  ≤ 24 h over the device's own key, per-issuer-key CA at `/.well-known/dba-ca.pem`; `dba certificate`
- [x] Shared replay cache for offline verifiers ^B4
  `ReplayCacheDO` and `durableReplayCache()` in the verify library (fails closed); the Python and Go ports keep in-process caches
- [/] Device attestation in `device.attestation` ^B5 needs:ops who:curt
  required by grants (`require.attestation`, `verified_boot`, `app_ids`) and checked offline by all three verifiers: Android Key Attestation, Apple App Attest, TPM 2.0 (Microsoft AIK or EK credential activation).
  **Left**: live checks on a real Android phone, iPhone app, Windows PC and physical TPM; Play Integrity waits on D10
- [x] Customer-supplied issuer CAs ^B6 who:claude done:2026-12-13
  Built; notes in [done/tasks_notes.md](done/tasks_notes.md), plan [done/customer_ca_mtls.md](done/customer_ca_mtls.md).
- [/] Pending enrollment and confirmation windows; additional gates ^B7 needs:ops after:D13 who:curt
  Pending enrollment/confirmation windows default to 15 minutes and support user preferences up to 96 hours (agent launch work explicitly requests 96 hours; owner request 2026-12-12), with saved CLI enrollment resumption and long decision receipt retention; browser SDK 1.6.1 forwards its selected timeout to the server for enrollment and confirmation; issued confirmation validity and automatic-allow deadlines retain their policies.
  Additional gates ([done/additional_gates.md](done/additional_gates.md)): `require.gates`; kinds owner, device, TOTP, passkey, webhook, Duo, Okta Verify, `group` (B17) and `digital_credential` (B16, behind `google_digital_credentials`); sign-in gates with recovery codes; periodic confirmation; audience policies.
  **Left**: live checks with a real Duo application, Okta org, phone TOTP app and Wallet mDL
- [x] File size check with a ratchet ^B8
  (`scripts/check-file-sizes.mjs`); the baseline is empty
- [/] Paid accounts without Clerk ^B9 needs:legal,decide who:curt
  ([done/clerk_free_accounts.md](done/clerk_free_accounts.md), [docs](frontend/docs/accounts.html)): pay to create; recover by codes, passkey, another device or a verified email after 72 h; Clerk sign-ins can be linked.
  **Left**: legal review of the wording, open questions O2–O6, live checks
  Owner 2026-12-16 (asked in session): O2 approved (TOTP re-verifies, never recovers) and O5 approved (sign-up costs the issue price only); O4 goes with ^dormant-close; O3 and O6 wait on legal
- [x] Network constraints ^B10 who:claude done:2026-12-13
  Built; notes in [done/tasks_notes.md](done/tasks_notes.md), plan [done/network_constraints.md](done/network_constraints.md).
- [/] Tally launch and joined accounts ^B11
  Joined accounts ([plan](todo/joined_accounts.md) §16); J1–J3, J5, J6, J8, J9 built on all four sites and verified on the real four-Worker stack.
  Full row: [todo/joined_accounts_status.md](todo/joined_accounts_status.md).
  - [ ] J7 production setup: sibling `SITE_EVENT_KEYS`/`DBA_EVENTS_KEY` secrets, hashbin and subetha audience webhooks, one live event needs:secrets,ops who:curt #external
  - [-] J4 transfers between one person's balances after:D19
    the owner cancelled transfers 2026-12-16 (asked in session): tally already moves one person's money between site allowances (POST /v1/allowances/move; tally DECISIONS T13)
- [/] GitHub integration ^B12
  GitHub ([plan](todo/github_integration.md) §3, GH1–GH9).
  **Built** behind `github_app`, `github_directory`, `github_secret_scanning`: App, token and proxy (incl. attestations read); sign-in link; Actions trust and `setup-dba`; event routes; import, provenance, Sigstore build-provenance verification (`/api/v1/github/attestations/verify`) and approval-page GitHub Pages owner display; site actions; org/team rules and reconcile; leaked keys; dev container and docs.
  **Left**: D23 registration and partner enrolment, live checks, GHCR feature
  - [x] `cronly-job`/`subetha-notify` Actions; subetha issue, check-run and `repository_dispatch` deliveries done:2026-12-14
    dba-actions 9135780 (cronly-job, subetha-notify, stub-dba tests in CI); subetha 5ae1c9b (as_me github_issue, github_check_run, github_dispatch)
  - [x] Template repositories wiring Actions, event routes and hashbin publish (plan §13), each exercised by CI ^gh-templates done:2026-12-14
    Done; notes in [done/tasks_notes.md](done/tasks_notes.md).
  - [ ] Publish the dev container feature to GHCR (dba-actions `^ghcr-feature`) needs:ops who:curt #external
  - [ ] D23 registration and partner enrolment, then live checks needs:ops who:curt #external after:D23
- [/] Anthropic and Claude integration ^B13
  Anthropic and Claude ([plan](todo/anthropic_integration.md) §3, AN1–AN12), mostly built as B17 pieces (flags `anthropic_wif`, `anthropic_linked_billing`, `anthropic_signin`, `operator_payers`): connector OAuth and records, site connectors, gateway (with MCP tasks), MCP Apps (`balance-card`, `quote-card`, `approval-status`, `cronly-timeline`, `hashbin-preview`), plugin/skills/desktop extension, agent keys, links, Linked billing, Claude sign-in link, broker (incl.
  Message Batches `/api/v1/claude/batches`, Files API `/api/v1/claude/files*`) and site AI features, Managed Agents sessions and webhooks, `require.claude_org`, provenance.
  **Left**: live checks with Claude, D26 (OAuth app/Linked billing terms, listings)
  - [x] Move cronly prose features off the operator key onto the broker done:2026-12-14
    cronly 1beaac8: prose uses each account's approved dba:models:invoke credential on /api/v1/claude/messages; operator ANTHROPIC_API_KEY removed; flat 500 µ$ fee
  - [ ] Live checks with Claude needs:ops who:curt after:D26
- [/] OpenAI, ChatGPT and Codex integration ^B14
  OpenAI, ChatGPT and Codex ([plan](todo/openai_integration.md) §3, OA1–OA12), mostly built as B17 pieces (flags `openai_wif`, `openai_signin`, `chatgpt_mtls`, `operator_payers`): ChatGPT/Codex clients, `_meta["mcp/www_authenticate"]` and invoking/invoked strings, plugin, gateway MCP Events, links, Sign in with ChatGPT link, Responses/Batches (`/api/v1/openai/batches`)/Audio Transcriptions (`/api/v1/openai/audio/transcriptions`)/Vector Stores (`/api/v1/openai/vector_stores*`)/Realtime/moderation and site features, ingest and API webhook registration (`/api/v1/openai/webhooks`), local `dba openai login\|status\|logout\|draft` in the CLI, `require.openai_org`/`chatgpt_workspace`, agent-traffic rules.
  **Left**: live checks (incl. an Agents API vault and a ChatGPT MCP Events subscription), D29; hashbin's AI host pins OpenAI models that retire **2027-01-14**
  - [x] Agents API; subetha MCP Events done:2026-12-14
    subetha 23a54cf: MCP Events on /mcp (events/subscribe for a topic's messages, Standard Webhooks deliveries); dba openai vault add stores an mcp_oauth credential in an Agents API vault, gateway policy host=agents-api, docs/agents.html#agents-api; live runs stay under Live checks
  - [ ] Live checks needs:ops who:curt after:D29
- [/] Microsoft 365, Teams, Copilot and Azure integration ^B15
  Microsoft 365, Teams, Copilot and Azure ([plan](todo/microsoft_integration.md) §3, MS1–MS14).
  **Built** behind `microsoft_operator_app`, `entra_workloads`, `entra_directory`, `entra_external_mfa`: keyless FIC operator app and proxy (incl.
  `admin_consent_url`, Copilot connector `external/connections/*` + Entra ACL builders), Azure links, daily Entra group sync and operator-app Graph group/user watch offboarding (`entra-watch-roster.js`), `require.entra` and sign-in, Graph routes and Event Grid, cronly/subetha actions, clients and M365 package, Power Platform, Office add-in (`packages/office-addin/`) and SPFx web parts (`packages/spfx/`), workload trust, Entra External MFA (`/entra-mfa`, RS256 + `x5c`), `winget` manifests (`packaging/winget/`) & Windows ODR (`dba mcp --windows-manifest`), Foundry, import.
  **Left**: D32, live checks, Teams app and bot (MS6), listings (MS7)
  - [ ] Teams app and bot (MS6) after:D32
    Bot spike (2026-12-14): a single-tenant bot reaches other tenants only once the app is published in the Teams Store (Microsoft Q&A answers; a sideloaded zip gets no messages from other tenants), so the bot waits on D32. The tabs need the dashboard framed in Teams (a frame-ancestors decision); hashbin living workbooks are done (hashbin 7c8459e, Excel worksheets as CSV for living documents).
    Owner 2026-12-14: build the Teams app and its tabs together with the Store listing (D32); keep pages unframeable until then
  - [ ] Listings (MS7) and live checks needs:ops who:curt #external after:D32
- [/] Google Workspace, Gemini, Cloud, Android and Chrome integration ^B16
  Google Workspace, Gemini, Cloud, Android and Chrome ([plan](todo/google_integration.md) §3, GO1–GO15).
  **Built** behind `google_operator_client`, `google_dpop_refresh`, `google_digital_credentials`, `google_workspace_addon`, `google_pubsub_sources`, `google_directory`, `google_apps_script_workloads`: operator client and proxy (with DPoP-bound refresh tokens), WIF and delegated links (incl.
  `fcm`), sign-in, RISC and Directory sync, routes and watches, site actions, plugin, HTTP-runtime Workspace add-on/link previews/Studio steps and Chat app slash commands (`/workspace-addon/*`), Apps Script, trust policies, import, Vertex, DBSC helpers in `@devicebasedauth/verify`, `digital_credential` gate (ISO 18013-5 mdoc / OpenID4VP), Manifest V3 Chrome extension (`packages/chrome-extension/`).
  **Left**: D35, live checks. Done 2026-12-15: keyless FCM, Chat `app` mode (outbound and the owner's own inbound messages); sibling DBSC dropped by the owner (sibling sign-ins are bearer tokens)
  - [x] subetha Chat `app` mode delivery, subetha keyless FCM consumer, sibling DBSC endpoints who:claude done:2026-12-15
    Done; notes in [done/tasks_notes.md](done/tasks_notes.md).
  - [ ] Live checks needs:ops who:curt after:D35
- [/] Vendor integrations: shared pieces ^B17
  Vendor integrations, shared pieces (D36, D37; [plan](todo/vendor_integrations.md) §9, VX1–VX15); built and proved against fakes and the joined-stack CI.
  Full row: [todo/vendor_integrations_status.md](todo/vendor_integrations_status.md).
  - [x] subetha `app` mode done:2026-12-15
    Google Chat app mode done 2026-12-15: DBA 9ecfb7e (/subetha subscribe binds the space; POST /api/v1/google/chat-app/spaces/:space/messages as the app, keyless, flag google_chat_app), subetha 98052b0 (POST /v1/endpoints/app, mode google_chat_app). Teams bot delivery is part of MS6 (^B15), which waits on D32
  - [ ] Registrations D23/D26/D29/D32/D35 and live checks needs:ops who:curt #external
  - [ ] `DBA_WORKLOAD_KEYS`; `ProviderDO`/`RosterDO` in the cost monitor needs:ops,secrets who:curt #external
    - [x] Cost monitor counts every Durable Object class: the deploy looks the namespace ids up instead of a hand-copied list ^monitor-namespaces who:claude needs:js done:2026-12-16
      0f351b5: scripts/do-namespaces.mjs resolves every class in wrangler.toml after each deploy; the 2026-12-16 deploy log says 7 namespaces (was 5). Left for the owner in the parent: DBA_WORKLOAD_KEYS only
  - [x] Confirm the $50/day agent deposit cap needs:decide who:curt done:2026-12-16
    the owner decided 2026-12-16 (asked in session): keep $50 a day (tally AGENT_TOPUP_DAILY_MICRODOLLARS, live)
- [/] Interactive documentation for the four sites ^B18
  Interactive documentation for the four sites ([plan](todo/interactive_docs.md), DX1–DX11; D38); progress in [todo/interactive_docs_progress.md](todo/interactive_docs_progress.md).
  Full row: [todo/interactive_docs_status.md](todo/interactive_docs_status.md).
  - [x] More DBA wave-1 examples: worker verification, enrollment tokens (address lists done) done:2026-12-13
    Done; notes in [done/tasks_notes.md](done/tasks_notes.md).
  - [x] DX6–DX9 in the sibling repos (vendor kit v1.0.0, publish manifests and indexes), then sync their manifests here done:2026-12-14
    Done; notes in [done/tasks_notes.md](done/tasks_notes.md).
  - [ ] Register `dba-run.dev` and turn the runner on (docs/ops/docs-runner.md) needs:ops who:curt #external
  2026-12-13: certificate-authorities wave-1 example added (list CAs + quotes, dba:certificates:read). Worker verification and enrollment tokens still blocked as the progress notes say (redacted JWTs cannot replay; the runner would need credentials:issue)
  - [x] Sibling docs, second pass: wave-1 examples (release the example harness or port it), cronly to Markdown, route tables linked to the generated reference, cross-site links and docs_search on the siblings ^sibling-docs-second who:claude done:2026-12-15
    Done; notes in [done/tasks_notes.md](done/tasks_notes.md).
  - [x] Move CI's joined-stack sibling pins to current hashbin, cronly and subetha, so the sibling docs examples run in CI: fix the joined checks that drifted (cronly no longer emits balance.deposited since its tally move; re-record joined-balances: refundable and held_microdollars changed) ^joined-pins-current who:claude done:2026-12-15
    Done; notes in [done/tasks_notes.md](done/tasks_notes.md).
- [/] P2PMFA circle gates, minimum waits and delayed weakening ^B19 who:claude
  ([plan](todo/p2pmfa_circle.md), [service circles](spec/service-circles.md)).
  **Built and deployed**: `min_wait_s` with veto until release in the gate engine and JS/Python/Go verifiers (shared vectors); `circle` gate kind with consented roster, paid invitations, distinct-account quorum/veto and disclosure controls; changes strengthen at once and weaken 24 h after consented announcements (bounded retries, cancellation, stale-approval invalidation); dashboard setup/consent/change review; recovery and locked-sign-in exits; capped aggregate policy read `GET /api/v1/circles/:gate/policy` (`dba:circles:read`, frame 1.3); persistent service-circle attachments with exact consent, uncached per-operation decisions and announced release (`hashbin:circle:*`, RegistryDO seed v17).
  **Left**: HashBin production activation (owner: hashbin `DBA_API_KEY`, then `CIRCLE_ACTIVATION`), live vendor checks of the secret links
  - [ ] Deploy, then HashBin account-wide enforcement in production needs:secrets who:curt
    B19 is deployed; hashbin 42d7465 lets production open account circle activation with CIRCLE_ACTIVATION = "on" (off by default; existing bindings always enforced). Left for the owner: the hashbin DBA_API_KEY secret (a funded verifier key of the hashbin.org audience owner), then set CIRCLE_ACTIVATION
  - [x] Joined acceptance and provider links done:2026-12-13
    Done; notes in [done/tasks_notes.md](done/tasks_notes.md).
  2026-12-13: the B19 stack is on main and deployed (production serves frame v1.5); left: HashBin account-wide enforcement (hashbin repo), joined acceptance and provider links
  Owner 2026-12-13 (C5): minimal Twilio (SMS, call with fixed spoken text) and ElevenLabs (text-to-speech) links holding the user's own sealed API secret; DBA's fee per call at its floor, marked proposed
  - [x] Move CI's hashbin pin past circle binding so the joined circle check runs in CI ^joined-hashbin-pin who:claude done:2026-12-13
    Done; notes in [done/tasks_notes.md](done/tasks_notes.md).
  - [ ] Check Twilio and ElevenLabs links against live vendors, then turn on twilio_links and elevenlabs_links ^secret-links-live needs:secrets,ops who:curt
- [/] Fragment Kit Slice C ^B20 needs:ops
  frame 1.4 durable gate requests, B19 and frame 1.3 shipped, `webhook` gates for long waits bound to the request, manifests naming notjustme.us (FK4), the app origin as a credential claim (FK5) ([plan](todo/fragment_kit_slice_c.md)); requested 2026-12-06; FK1, FK2, FK3 and FK5 built and deployed; FK4 is blocked on joined spend reporting for notjustme.us
  Owner 2026-12-13: FK3 webhook gate entries may wait up to 7 days (timeout_s ≤ 604800, webhook entries only); other kinds keep 1 day
  FK3 built 2026-12-13 (local): webhook entries wait up to 7 days (ver 2), authorize request.body_sha256 binds gate requests and reaches webhooks as http
  2026-12-13: FK1, FK2 (B19 + frame 1.5), FK3 and FK5 are on main and deployed (frame v1.4/v1.5 served in production); only FK4 is left, blocked on the owner's manifest decision
  Owner 2026-12-13 (FK4): notjustme.us joins and reports per-credential spend (credential_spend_version 1); then manifests may name it. Work starts on notjustme.us's side
  2026-12-15: FK4 cannot start on notjustme.us yet: its DBA audience (notjustme.us ^F5) and its balance and pricing (^PL1) are owner tasks there, and joined spend reporting needs a site that charges
- [ ] Remove the retired checkout route (src/api/retired-routes.js) once its 410 window ends 2027-12-09 ^checkout-retire start:2027-12-09
- [x] Network constraints follow-ups ^net-followups done:2026-12-13
  All built 2026-12-13; history in [done/network_constraints.md](done/network_constraints.md), "Follow-up history".
  - [x] Dashboard editor for site sign-in network rules (addresses and latency; API only today, done/signin_latency.md §8) ^dashboard-editor-for done:2026-12-13
    Gates page 'Where sign-ins work' (frontend/js/dashboard-signin-net.js): default and per-site rules with ranges, the account's lists and a round-trip limit; Playwright test; host names stay API only
- [x] Update vendored tally client to client-v0.1.1 ^tally-client-0-1-1 needs:js who:claude done:2026-12-13
  Combined with current main; 2083 unit tests (5 optional skips), 83 browser checks, lint, size limits and strict Tasklines pass. All five client-v0.1.1 files remain pinned; deployment tracked by tally.
- [x] Device-signed statements over a caller's digest (G6, for notjustme.us) ([plan](todo/g6_device_statements.md)) ^g6-statements who:claude done:2026-12-15
  GS1+GS2: packages/verify statement.js (createStatement, verifyStatement, createVerifier().verifyStatement), 16 frozen statements vectors in spec/vectors/credentials.json passed by JS, Python and Go, spec/credential.md §10, SDK v1.8.0 signStatement, dba statement; GS3 is ^g6-gs3
- [ ] G6 GS3: a statement bound to a fresh online decision (TOTP, webhook gate) ([plan](todo/g6_device_statements.md) GS3); only once notjustme.us asks ^g6-gs3 needs:decide
- [x] Frame 1.6: ask again when the stored credential was revoked ^frame-revoked-reconnect who:claude done:2026-12-15
  Asked for by P2PMFA (^dba-reconnect). connect reuses a stored credential by expiry and grants only, so after a revocation the app stays stuck until it expires; forget needs a popup opener, which an embedder with COOP same-origin severs.
  Release 1.6 at /frame/v1.6/: connect asks DBA (POST /api/v1/dpop-nonce) before reusing a credential and drops one DBA says is revoked; spec/frame.md §6.2; session.test.js and frame.spec.js
- [x] Unpaid refresh for subetha.us connectors ^unpaid-refresh who:claude done:2026-12-15
  spec/credential.md §6d; subetha ^mcp-refresh.
- [ ] Bring plan and spec status text in line with the code: net on sign-in and confirmations, browser SDK timed nonces, circles ^status-drift-net who:claude needs:docs
  Requested by the CVE portal plan (curtcox/cve, docs/research/dba.md §4). todo/master_plan.md §3.6 says net for sign-in and confirmations is not built and the browser SDK's latency side is in no release, but src/auth/dba-net.js, src/gates-confirmation.test.js, src/sign-in-latency.test.js and spec/credential.md §4 (SDK v1.5.0+) say otherwise; spec/circles.md and spec/service-circles.md say local-only while B19 says deployed
- [ ] Decide whether verifiers may keep serving read-only actions on a stale status list while the issuer is unreachable ^stale-status-reads who:curt needs:decide
  Requested by the CVE portal plan (curtcox/cve, docs/research/dba.md §4). spec/credential.md §5 requires failing closed when the status list cannot be fetched, so a DBA outage longer than the cache locks out every relying party. Options: keep the rule (relying parties bring their own break-glass), or define an opt-in, bounded, audited mode for read-only actions up to the signed list's exp
- [ ] Let an audience outside the first-party list accept DBA connector tokens on its own MCP server ^thirdparty-connectors needs:decide,js
  Requested by the CVE portal plan (curtcox/cve, docs/research/dba.md §4). credential.md §6d connector records cover first-party sites' MCP servers; the portal (audience portal.cve.red) wants agents to reach its MCP endpoint with the same consent, caps and revocation
- [ ] Investigate provider links (or short-lived scoped tokens) for Cloudflare and Stripe ^cloudflare-stripe-links needs:js,decide
  Requested by the CVE portal plan (curtcox/cve, docs/research/dba.md §4). The portal must otherwise store a Cloudflare API token and a Stripe restricted key; find whether either vendor offers federation or short-lived scoped tokens DBA could mint, or record them as unsupported
- [ ] Polygon areas in where.areas ^polygon-areas needs:decide,js
  Requested by the CVE portal plan (curtcox/cve, docs/research/dba.md §4). Zones such as a highway beltway are polygons; areas are circles today (evaluation.md §3.4). A bounded vertex count keeps evaluation cheap and offline
- [ ] Location reliability tool: measure how well each location proxy determines and enforces a device's place ^location-reliability needs:decide,js
  Requested by the CVE portal plan (curtcox/cve, docs/research/dba.md §4). Owner request: per device and over time, compare network geolocation, device-reported location and accuracy, address-list and DNS matches and round-trip latency, including deliberate VPN tests; report per-area pass and false-pass rates so users can choose which evidence each grant should rely on
- [ ] Named area lists and time-window lists, signed and published like address lists ^named-area-lists needs:decide,js
  Requested by the CVE portal plan (curtcox/cve, docs/research/dba.md §4). Lets owners change geofences and hours without reissuing every credential, as address lists already allow (credential.md §7a); widening needs a recent sign-in, narrowing applies at once


## Ecosystem principles

One task per declared deviation's plan (AGENTS.md, "Deviations"). When a task is done, remove
its deviation from AGENTS.md in the same commit. Plans that finish an existing task are its
parts: `^loss-budget` (L10), `^privacy-final` (L11).

- [x] Bring `audience`, `trust_change` and `identity_exchange` under the 50% ceiling, or record why ^sku-ceiling needs:decide who:curt,claude done:2026-12-15
  Done; notes in [done/tasks_notes.md](done/tasks_notes.md).
  - [x] Warn in CI when a price is above 50% of its floor who:claude done:2026-12-13
    scripts/check-price-ceiling.mjs warns (GitHub annotations) for margins above 50%; margin() in pricing.js; CI step after lint
  Forced: the owner decided 2026-12-15 (asked in session): lower to the ceiling (audience 47, trust_change 67, identity_exchange 19); the work passes to claude
  audience 47, trust_change 67, identity_exchange 19; scripts/check-price-ceiling.test.js fails for any price above the ceiling; deviation §4.2.2 removed
- [x] Make Clerk optional at deploy and put it behind a sign-in provider adapter ^clerk-optional who:claude done:2026-12-13
  Done; notes in [done/tasks_notes.md](done/tasks_notes.md).
- [x] Answer the removed checkout route with 410 through a deprecation window, and fix the docs ^checkout-410 who:claude done:2026-12-13
  §8.3.2, §8.3.4. `POST /api/v1/payments/checkout` returns 404 (`src/signup.test.js`); `frontend/docs/index.html` still points to it.
  Plan: a typed code and the `topup_url`.
  POST /api/v1/payments/checkout answers 410 checkout_moved with topup_url until 2027-12-09 (src/api/retired-routes.js); docs fixed; deviation removed
- [x] Account-wide export, `GET /api/v1/export`, with its schema in `spec/` ^account-export who:claude done:2026-12-13
  §3.1.1. Only credentials export today (CSV or JSON).
  GET /api/v1/export (src/api/export.js, account/export.js), dba-account-export/1 in spec/account-export.md; export priced 25 µ$/page at its floor, proposed
- [x] Publish fixed costs and the tally top-up fee that covers them (tally task topup-fee) ^fixed-costs needs:decide who:curt done:2026-12-16
  Done; notes in [done/tasks_notes.md](done/tasks_notes.md).
- [x] Reserve model, monthly invoice reconciliation, a books page and a quarterly review log ^reserves needs:decide who:curt,claude done:2026-12-15
  Done; notes in [done/tasks_notes.md](done/tasks_notes.md).
- [x] Self-hosting guide; first-party sites and origins in configuration ^self-hosting who:claude done:2026-12-13
  Done; notes in [done/tasks_notes.md](done/tasks_notes.md).
- [x] Document each free costly operation with its cost comparison, or price it ^free-operations who:claude done:2026-12-13
  §4.1.2, §4.1.4. Public endpoints (inspection, enrollment start and poll, attestation, DPoP nonces, sign-up, MCP registration); GitHub secret-scanning reports; records kept forever without rent.
  Folding one into a priced operation is the owner's call.
  FREE_PATHS (src/utils/free-paths.js) measured by src/free-paths.test.js; table in pricing.md; records without rent split to ^record-rent
- [x] Generate prices from the cost model and serve a labeled prices endpoint ^generated-prices who:claude done:2026-12-13
  §4.1.6, §4.2.3. Today they are hand-set constants inside `GET /api/public/config`.
  pricing/prices.json generated (scripts/generate-prices.mjs, drift test); GET /api/v1/prices labeled operator/platform; prices stay owner overrides in the band (owner 2026-12-13)
- [x] Correct the status text: README's "payments open", Stripe deposits in `docs/business/pricing.md` ^status-text who:claude done:2026-12-13
  §13.3. Check it against L9 first.
  README and pricing.md describe tally, not Stripe; AGENTS.md: Clerk optional, PRINCIPLES.md wins; deviation removed
- [x] Fold the storage of records kept forever into a price, or charge rent (§4.1.4) ^record-rent needs:decide who:curt,claude done:2026-12-15
  Done; notes in [done/tasks_notes.md](done/tasks_notes.md).
- [x] Move the first-party site list (src/services/first-party.js) into configuration for self-hosted instances ^first-party-config who:claude done:2026-12-13
  Done; notes in [done/tasks_notes.md](done/tasks_notes.md).
- [x] Fix the subetha calls in the Chrome extension, Office add-in and SPFx web parts (wrong paths and topic check) ^subetha-client-paths who:claude done:2026-12-15
  Done; notes in [done/tasks_notes.md](done/tasks_notes.md).
- [ ] Reconcile December 2026 with Cloudflare's invoice, and confirm the reserve held ^invoice-reconcile who:curt needs:ops start:2027-01-05
  Steps: docs/business/reserve.md (Monthly reconciliation, Quarterly review). Give Claude the figures and it can update reviews.md, RESERVE_HELD and any price
- [x] Audit the principles AGENTS.md lists as not yet audited (§3.1.3, §3.3.1, §4.1.3, §8.3.3, §9.3, §9.4, §10.2, §11) ^principles-audit who:claude needs:js done:2026-12-16
  - [x] Optional monthly spending limit per site when an AI client connects; say so when there is none (§9.3) ^connector-budgets who:claude needs:js done:2026-12-16
    Owner 2026-12-16 (asked in session): a limit per site on the consent screen, kept in that site's grant; blank says plainly there is no limit
    budgets in POST /oauth/authorize go into each site's grant as limits.spend_usd_per_month, which all three sites enforce per connection; spec/credential.md §6d; src/connectors.test.js, authorize.spec.js
  - [x] The consent screen's other sites start unticked (§9.3) ^connector-untick who:claude needs:js done:2026-12-16
    Owner 2026-12-16 (asked in session): Allow connects only the site the client asked for unless the person ticks more
    frontend/js/authorize.js; authorize.spec.js
  - [x] Docs send third-party web apps to the frame; the SDK is for a site's own origin (§8.3.3) ^sdk-frame-docs who:claude needs:docs done:2026-12-16
    Owner 2026-12-16 (asked in session): the SDK keeps working everywhere, recorded in AGENTS.md as an approved deviation
    frontend/docs/index.html (#sdk-or-frame), README; deviation §8.3.3 recorded in AGENTS.md
  - [x] The approval page says when a grant has no spending limit (§9.3) ^approve-no-limit who:claude needs:js done:2026-12-16
    frontend/js/approve.js (#no-spending-limit); approve.spec.js
  done/principles_audit.md: §3.1.3, §9.4, §10.2, §11 met; §4.1.3, §9.3 fixed; §8.3.3 an approved deviation; §3.3.1 partly, rest is ^service-conformance
- [ ] Conformance suite another implementation of the service can be run against: REST API, frame, gate requests, service circles, export (§3.3.1) ^service-conformance needs:js,tests
  Found by ^principles-audit: these have written specs but are tested only against this code. Build it, or approve the deviation (AGENTS.md §3.3.1)? Claude can build it once decided
  Owner 2026-12-16 (asked in session): build it in slices: REST API and frame first, then gate requests, service circles and export

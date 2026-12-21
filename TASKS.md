# devicebasedauth.org: work

The work list for this repository, in [Tasklines](https://github.com/curtcox/todo/blob/v0.1.0/docs/formats/tasklines.md):
the only source of truth for what is done, in progress and left. Agents: see "Work tracking" in [AGENTS.md](AGENTS.md).

- **Last audited:** 2026-12-16
- **Production:** live at https://devicebasedauth.org since 2026-11-22; payments open since
  2026-11-25; pushes to `main` deploy ([deployment.md](docs/ops/deployment.md)).
- **Built and tested:** the service, verifiers (JS, Python, Go), browser SDK 1.9.0, embeddable
  frame 1.6, CLI, MCP server, OIDC provider, gates, accounts without Clerk, attestation, joined
  accounts and most of the vendor integrations (behind flags).
- **Left:** mostly owner work — legal review (L11), an independent security review (L12),
  live checks on real devices and vendor accounts ([live-checks.md](docs/ops/live-checks.md)), vendor registrations, and open decisions (D8,
  vendor terms D23–D35). P2PMFA circles (B19) and frame 1.3–1.6 are deployed; Fragment Kit Slice C
  (B20) waits on notjustme.us.

Longer notes of finished tasks are under the same `^id` in [done/tasks_notes.md](done/tasks_notes.md) and
[done/tasks_notes_2.md](done/tasks_notes_2.md), not linked from each task.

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
  2026-12-18: the public books show 2 measured December days totaling 1,548 µ$ of metered cost. A free inspect request reached the handler (invalid_format); alert delivery remains unverified.
  2026-12-18: ALERT_WEBHOOK_URL is absent from the GitHub repository and production environment secrets. The deployed Worker's alert configuration and delivery still need confirmation.
- [/] Terms, Privacy, acceptable use ^L11 needs:legal who:curt
  Drafts with entity placeholders.
  **Left**: legal review; `support@devicebasedauth.org` has no MX record; the Terms still say reviewed terms come before production payments
  - [ ] Finalize `frontend/privacy.html` and take down its DRAFT notice ^privacy-final needs:legal who:curt
- [/] Security review of issuance, revocation, verification ^L12 needs:review who:curt
  Self-review and fixes in [review-log.md](docs/security/review-log.md).
  **Left**: independent review
  - [x] Online /authorize refuses a proof used before its account object restarted, from the decision log (no price or protocol change) ^authorize-replay who:claude needs:js done:2026-12-16
  Owner 2026-12-16 (asked in session): outside security reviews are deferred
- [x] Website: dashboard, approvals, consent, developer tools, pricing, docs ^L13
  Playwright in CI; light/dark; phone width
- [x] Publish `@devicebasedauth/verify` and the CLI to npm ^L14 done:2026-12-16
  - [x] Add the LICENSE file both packages name (MIT) who:claude done:2026-12-13
  - [x] Publish `@devicebasedauth/verify`, then the CLI, to npm needs:ops,secrets who:curt #external done:2026-12-16
- [x] Records do not outlive what paid for them ^L15

## Soon after launch

- [/] cronly accepts DBA devices and DBA sign-in ^S1 needs:ops who:curt
  Deployed with revocation webhooks and shared replay cache.
  **Left**: live link/sign-in/revoke check (deferred by the owner after Clerk refused their sign-in; don't switch accounts without permission).
  [Rollout](integrations/README.md)
- [x] hashbin accepts DBA devices and DBA sign-in ^S2 done:2026-11-27
  Live-checked
- [ ] Recalibrate prices from a month of measured costs ^S3 needs:decide who:curt
  2026-12-18: the public books have 2 measured days in December and no earlier measured month. Wait for a full month of data.
- [/] Mobile samples (iOS Secure Enclave, Android Keystore) ^S4 needs:ops who:curt
  Run in CI on a JVM and a macOS simulator build.
  **Left**: run on a real iPhone and Android phone
- [x] Python and Go verifiers ^S5
  **Owner**: publish to PyPI, tag the Go module
- [x] Publish the Python verifier to PyPI and tag the Go module ^S5-publish needs:ops,secrets who:curt #external done:2026-12-18
- [ ] Issuer signing keys in an external KMS/HSM ^S6 needs:ops who:curt #external
- [x] CLI auto-renewal at 2/3 of lifetime ^S7
- [/] Recent re-authentication for sensitive changes; issuance notices ^S8 needs:ops who:curt #external
  Web Push and SES email built.
  **Left**: SES domain, IAM key and variables (deployment.md §3a); live checks
- [x] Issuer-key compromise recovery ^S9
- [x] Re-sign lists signed by a withdrawn issuer key within the hour, not 12 hours ^resign-withdrawn who:claude needs:js done:2026-12-16
- [x] `?dry_run=1` and balance on billable routes ^S10 who:claude done:2026-12-13
- [x] CLI `dba list` ^S11
- [/] MCP server protected by OAuth ^S12 needs:ops who:curt
  **Left**: live check with a real MCP client
  2026-12-16: Claude Code calls production /mcp tools (whoami, docs_search, quote) with an API key; the OAuth consent, revoke and step-up steps (live-checks.md §1.1) are still unchecked
  2026-12-18: production MCP protected-resource discovery advertises the correct resource and authorization server; consent, revocation and step-up still need the live client.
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
- [ ] Publish @devicebasedauth/verify 0.2.0 to npm ^verify-0-2-0 who:curt needs:ops,secrets #external
  0.1.0 refuses account.changed events and grants that name where.lists or polygon areas; the version in packages/verify is now 0.2.0, with the CLI's pin. Run npm publish -w packages/verify (docs/ops/deployment.md §6). The CLI itself keeps 0.1.0 on npm until its next release.
  npm answers 0.2.0 for @devicebasedauth/verify (checked 2026-12-20); left for the owner to tick.

## Decisions

- [x] Who generates device private keys ^D1 done:2026-11-18
  The device.
  DBA only ever sees public keys.
- [x] Credential format ^D2 needs:decide who:curt done:2026-12-15
- [x] Offline and online verification, and who pays ^D3 done:2026-11-18
  Offline free; online decisions metered and billed to the audience.
- [x] Location constraints ^D4 done:2026-11-18
- [x] Billing across sibling sites ^D5 done:2026-11-18
- [x] Prices ^D6 done:2026-11-18
- [x] Site sign-in alongside Clerk ^D7 done:2026-11-27
- [ ] Operating entity and dormant accounts ^D8 needs:legal,decide who:curt
  Same LLC and Cloudflare account as hashbin and cronly; close zero-balance accounts with no live credentials after 12 months idle, after notice.
  Owner 2026-12-16 (asked in session): build the closure now, switched off until legal approves (^dormant-close)
  - [x] Close dormant accounts: zero balance, no live credentials, 12 idle months, after notice; switched off until D8's legal review ^dormant-close who:claude needs:js done:2026-12-16
  - [x] Let accounts made by paying close when dormant: tally tells DBA whether the account holds any money (yes or no), since their device is the only way to reach it ^dormant-signup-accounts who:curt,claude needs:decide done:2026-12-16
    Owner 2026-12-16 (asked in session): tally may tell DBA whether an account holds any money, yes or no; build it, still switched off until D8's legal review
  Owner 2026-12-16 (asked in session): form the LLC first, then fill in the legal pages in its name
- [x] Security email provider and payer ^D9 done:2026-11-21
  Amazon SES; 200 µ$ per email, charged to the account (S8).
- [x] Android Play Integrity ^D10 needs:decide who:curt done:2026-12-15
- [x] Online decision price 12 → 14 µ$ ^D11 done:2026-11-18
  Since raised to 15 by D18.
- [x] Additional gates (master plan §6.4) ^D12 done:2026-11-19
- [x] Gate and confirmation prices ^D13 needs:decide who:curt done:2026-12-15
- [x] Paid accounts without Clerk ^D14 done:2026-11-21
- [x] DPoP replay after an account object restarts ^D15 done:2026-11-22
- [x] Network constraints (master plan §3.6) ^D16 done:2026-11-19
- [x] Network constraint prices ^D17 needs:decide who:curt done:2026-12-15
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
- [x] GitHub: who holds access, identity, billing ^D21 done:2026-11-29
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
- [ ] Anthropic registrations and terms ^D26 needs:ops,legal,decide who:curt #external
  Operator Claude organization, the OAuth app and Linked Billing beta terms, directory submissions, Terms/Privacy on all four sites.
- [x] OpenAI, ChatGPT and Codex: who pays, plugin, identity ^D27 done:2026-11-29
- [ ] OpenAI registrations and terms ^D29 needs:ops,legal,decide who:curt #external
  Operator organization with a hard spend limit; WIF custom issuer enablement; Plugin Directory submission; Sign in with ChatGPT trial; legal review of the operator-paid broker against the no-reselling clause; Terms/Privacy.
- [x] Microsoft 365, Teams, Copilot and Azure ^D30 done:2026-11-29
  [Plan](todo/microsoft_integration.md) §2.
- [ ] Microsoft registrations and terms ^D32 needs:ops,legal,decide who:curt #external
  Operator tenant and app, publisher verification, Publisher Attestation, store and Marketplace (list-only) submissions, Azure Bot and subscription, certified connector, External MFA provider, Terms/Privacy.
- [x] Google Workspace, Gemini, Cloud, Android and Chrome ^D33 done:2026-11-29
  [Plan](todo/google_integration.md) §2.
- [ ] Google registrations and terms ^D35 needs:ops,legal,decide who:curt #external
  Operator Cloud organization and projects, brand and sensitive-scope verification, RISC receiver, Marketplace/Chrome Web Store/Gemini listings, Wallet relying party, Android developer verification, Terms/Privacy under Google's Limited Use rules.
- [x] Vendor integrations as one programme ^D36 done:2026-11-29
- [x] Family prices for vendor operations ^D37 done:2026-12-01
- [x] Interactive documentation ^D38 done:2026-12-02
  [Plan](todo/interactive_docs.md) §1, §11.

## Backlog

- [x] Revocation webhooks to audiences ^B1
- [x] Fleet enrollment tokens (`dbae_`) ^B2
- [x] X.509 client certificates for mTLS ^B3
- [x] Shared replay cache for offline verifiers ^B4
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
    2026-12-18: public JWKS now serves one ES256 site-event signing key each on HashBin, cronly and subetha. DBA_EVENTS_KEY is still absent from their GitHub production secret locations. Next: create events:issue keys as the DBA audience owner, deploy them, set the HashBin and subetha webhooks, and verify one consented delivery.
  - [-] J4 transfers between one person's balances after:D19
    the owner cancelled transfers 2026-12-16 (asked in session): tally already moves one person's money between site allowances (POST /v1/allowances/move; tally DECISIONS T13)
  2026-12-18: provisioned SITE_EVENT_KEYS in GitHub Actions for HashBin (repository), cronly and subetha (production environments).
- [/] GitHub integration ^B12
  GitHub ([plan](todo/github_integration.md) §3, GH1–GH9).
  **Built** behind `github_app`, `github_directory`, `github_secret_scanning`: App, token and proxy (incl. attestations read); sign-in link; Actions trust and `setup-dba`; event routes; import, provenance, Sigstore build-provenance verification (`/api/v1/github/attestations/verify`) and approval-page GitHub Pages owner display; site actions; org/team rules and reconcile; leaked keys; dev container and docs.
  **Left**: D23 registration and partner enrolment, live checks
  - [x] `cronly-job`/`subetha-notify` Actions; subetha issue, check-run and `repository_dispatch` deliveries done:2026-12-14
  - [x] Template repositories wiring Actions, event routes and hashbin publish (plan §13), each exercised by CI ^gh-templates done:2026-12-14
  - [x] Publish the dev container feature to GHCR (dba-actions `^ghcr-feature`) needs:ops who:curt #external done:2026-12-18
  - [ ] D23 registration and partner enrolment, then live checks needs:ops who:curt #external after:D23
  2026-12-18: dba-actions run 50345212668 published ghcr.io/curtcox/dba-actions/dba:0.1.0 with package-write permission. The public package installed in a fresh dev container without credentials in run 50345447123; dba --help and DBA_KEY_STORE=file passed.
- [/] Anthropic and Claude integration ^B13
  Anthropic and Claude ([plan](todo/anthropic_integration.md) §3, AN1–AN12), mostly built as B17 pieces (flags `anthropic_wif`, `anthropic_linked_billing`, `anthropic_signin`, `operator_payers`): connector OAuth and records, site connectors, gateway (with MCP tasks), MCP Apps (`balance-card`, `quote-card`, `approval-status`, `cronly-timeline`, `hashbin-preview`), plugin/skills/desktop extension, agent keys, links, Linked billing, Claude sign-in link, broker (incl.
  Message Batches `/api/v1/claude/batches`, Files API `/api/v1/claude/files*`) and site AI features, Managed Agents sessions and webhooks, `require.claude_org`, provenance.
  **Left**: live checks with Claude, D26 (OAuth app/Linked billing terms, listings)
  - [x] Move cronly prose features off the operator key onto the broker done:2026-12-14
  - [ ] Live checks with Claude needs:ops who:curt after:D26
- [/] OpenAI, ChatGPT and Codex integration ^B14
  OpenAI, ChatGPT and Codex ([plan](todo/openai_integration.md) §3, OA1–OA12), mostly built as B17 pieces (flags `openai_wif`, `openai_signin`, `chatgpt_mtls`, `operator_payers`): ChatGPT/Codex clients, `_meta["mcp/www_authenticate"]` and invoking/invoked strings, plugin, gateway MCP Events, links, Sign in with ChatGPT link, Responses/Batches (`/api/v1/openai/batches`)/Audio Transcriptions (`/api/v1/openai/audio/transcriptions`)/Vector Stores (`/api/v1/openai/vector_stores*`)/Realtime/moderation and site features, ingest and API webhook registration (`/api/v1/openai/webhooks`), local `dba openai login\|status\|logout\|draft` in the CLI, `require.openai_org`/`chatgpt_workspace`, agent-traffic rules.
  **Left**: live checks (incl. an Agents API vault and a ChatGPT MCP Events subscription), D29; hashbin's AI host pins OpenAI models that retire **2027-01-14**
  - [x] Agents API; subetha MCP Events done:2026-12-14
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
  - [ ] Live checks needs:ops who:curt after:D35
- [/] Vendor integrations: shared pieces ^B17
  Vendor integrations, shared pieces (D36, D37; [plan](todo/vendor_integrations.md) §9, VX1–VX15); built and proved against fakes and the joined-stack CI.
  Full row: [todo/vendor_integrations_status.md](todo/vendor_integrations_status.md).
  - [x] subetha `app` mode done:2026-12-15
  - [ ] Registrations D23/D26/D29/D32/D35 and live checks needs:ops who:curt #external
  - [x] `DBA_WORKLOAD_KEYS`; `ProviderDO`/`RosterDO` in the cost monitor needs:ops,secrets who:curt #external done:2026-12-18
    - [x] Cost monitor counts every Durable Object class: the deploy looks the namespace ids up instead of a hand-copied list ^monitor-namespaces who:claude needs:js done:2026-12-16
  - [x] Confirm the $50/day agent deposit cap needs:decide who:curt done:2026-12-16
- [/] Interactive documentation for the four sites ^B18
  Interactive documentation for the four sites ([plan](todo/interactive_docs.md), DX1–DX11; D38); progress in [todo/interactive_docs_progress.md](todo/interactive_docs_progress.md).
  Full row: [todo/interactive_docs_status.md](todo/interactive_docs_status.md).
  - [x] More DBA wave-1 examples: worker verification, enrollment tokens (address lists done) done:2026-12-13
  - [x] DX6–DX9 in the sibling repos (vendor kit v1.0.0, publish manifests and indexes), then sync their manifests here done:2026-12-14
  - [x] Register `dba-run.dev` and turn the runner on (docs/ops/docs-runner.md) needs:ops who:curt #external done:2026-12-18
  - [x] Sibling docs, second pass: wave-1 examples (release the example harness or port it), cronly to Markdown, route tables linked to the generated reference, cross-site links and docs_search on the siblings ^sibling-docs-second who:claude done:2026-12-15
  - [x] Move CI's joined-stack sibling pins to current hashbin, cronly and subetha, so the sibling docs examples run in CI: fix the joined checks that drifted (cronly no longer emits balance.deposited since its tally move; re-record joined-balances: refundable and held_microdollars changed) ^joined-pins-current who:claude done:2026-12-15
  2026-12-18: dba-run.dev deployed on Cloudflare. Verified both frame policies after the code URL redirect and replayed whoami Preview on production at 0 µ$ before enabling the docs controls. The funded Run and revocation check remains.
  - [x] Run whoami on production from the docs runner with a funded account, then End session and check the revocation (live-checks §4.1) ^docs-runner-live who:curt needs:ops done:2026-12-18
  - [ ] Run the device-gate, totp-gate, webhook-gate and joined-balances examples on production from the docs runner, and read the sent problem report back as the operator (docs/ops/live-checks.md §4.1) ^docs-gate-examples-live who:curt needs:ops
    Needs the passkey added 2026-12-19, which starts 2026-12-22 13:49 UTC. This is all that is left of ^B18.
- [/] P2PMFA circle gates, minimum waits and delayed weakening ^B19 who:claude
  ([plan](todo/p2pmfa_circle.md), [service circles](spec/service-circles.md)).
  **Built and on in production** (2026-12-17; flag `circles` turns it off): `min_wait_s` with veto until release in the gate engine and JS/Python/Go verifiers (shared vectors); `circle` gate kind with consented roster, paid invitations, distinct-account quorum/veto and disclosure controls; changes strengthen at once and weaken 24 h after consented announcements (bounded retries, cancellation, stale-approval invalidation); dashboard setup/consent/change review; recovery and locked-sign-in exits; capped aggregate policy read `GET /api/v1/circles/:gate/policy` (`dba:circles:read`, frame 1.3); persistent service-circle attachments with exact consent, uncached per-operation decisions and announced release (`hashbin:circle:*`, RegistryDO seed v17).
  **Left**: HashBin production activation (owner: hashbin `DBA_API_KEY`, then `CIRCLE_ACTIVATION`), live vendor checks of the secret links
  - [ ] Deploy, then HashBin account-wide enforcement in production needs:secrets who:curt
    hashbin 42d7465: CIRCLE_ACTIVATION gates account circle activation; full note in [done/tasks_notes.md](done/tasks_notes.md)
  - [x] Joined acceptance and provider links done:2026-12-13
  2026-12-13: the B19 stack is on main and deployed (production serves frame v1.5); left: HashBin account-wide enforcement (hashbin repo), joined acceptance and provider links
  Owner 2026-12-13 (C5): minimal Twilio (SMS, call with fixed spoken text) and ElevenLabs (text-to-speech) links holding the user's own sealed API secret; DBA's fee per call at its floor, marked proposed
  - [x] Move CI's hashbin pin past circle binding so the joined circle check runs in CI ^joined-hashbin-pin who:claude done:2026-12-13
  - [ ] Check Twilio and ElevenLabs links against live vendors, then turn on twilio_links and elevenlabs_links ^secret-links-live needs:secrets,ops who:curt
  - [x] Turn on circles in production? (circleGatesAvailable is local-only; HashBin needs it) ^circles-production who:curt needs:decide done:2026-12-17
    Owner 2026-12-17 in session: "Do it." (turn circles on in production)
  - [x] Serve circle gates and service circles in production, replacing the local-only circleGatesAvailable check, so HashBin activation works ^circles-production-fix who:claude needs:js,tests after:circles-production done:2026-12-17
- [/] Fragment Kit Slice C ^B20 needs:ops
  frame 1.4 durable gate requests, B19 and frame 1.3 shipped, `webhook` gates for long waits bound to the request, manifests naming notjustme.us (FK4), the app origin as a credential claim (FK5) ([plan](todo/fragment_kit_slice_c.md)); requested 2026-12-06; FK1, FK2, FK3 and FK5 built and deployed; FK4 is blocked on joined spend reporting for notjustme.us
  Owner 2026-12-13: FK3 webhook gate entries may wait up to 7 days (timeout_s ≤ 604800, webhook entries only); other kinds keep 1 day
  FK3 built 2026-12-13 (local): webhook entries wait up to 7 days (ver 2), authorize request.body_sha256 binds gate requests and reaches webhooks as http
  2026-12-13: FK1, FK2 (B19 + frame 1.5), FK3 and FK5 are on main and deployed (frame v1.4/v1.5 served in production); only FK4 is left, blocked on the owner's manifest decision
  Owner 2026-12-13 (FK4): notjustme.us joins and reports per-credential spend (credential_spend_version 1); then manifests may name it. Work starts on notjustme.us's side
  2026-12-15: FK4 cannot start on notjustme.us yet: its DBA audience (notjustme.us ^F5) and its balance and pricing (^PL1) are owner tasks there, and joined spend reporting needs a site that charges
- [ ] Remove the retired checkout route (src/api/retired-routes.js) once its 410 window ends 2027-12-09 ^checkout-retire start:2027-12-09
- [x] Network constraints follow-ups ^net-followups done:2026-12-13
  - [x] Dashboard editor for site sign-in network rules (addresses and latency; API only today, done/signin_latency.md §8) ^dashboard-editor-for done:2026-12-13
- [x] Update vendored tally client to client-v0.1.1 ^tally-client-0-1-1 needs:js who:claude done:2026-12-13
- [x] Device-signed statements over a caller's digest (G6, for notjustme.us) ([plan](todo/g6_device_statements.md)) ^g6-statements who:claude done:2026-12-15
- [ ] G6 GS3: a statement bound to a fresh online decision (TOTP, webhook gate) ([plan](todo/g6_device_statements.md) GS3); only once notjustme.us asks ^g6-gs3 needs:decide
  Owner 2026-12-18 in session: wait for notjustme.us to ask
- [x] Frame 1.6: ask again when the stored credential was revoked ^frame-revoked-reconnect who:claude done:2026-12-15
- [x] Unpaid refresh for subetha.us connectors ^unpaid-refresh who:claude done:2026-12-15
  spec/credential.md §6d; subetha ^mcp-refresh.
- [ ] Owner requests, December 2026 ^owner-requests
  [todo/owner_requests.md](todo/owner_requests.md)
  Finished parts: [done/tasks_notes_2.md](done/tasks_notes_2.md)
  - [ ] Stripe federation with DBA workload tokens ^stripe-wif-watch needs:ops who:curt #external
    Stripe WIF is private preview for Google Cloud/AWS only (2026-12-18); revisit when it accepts any OIDC issuer: done/cloudflare_stripe_links.md
  - [ ] Live-check OIDC broker links against a real cloudflare-sts, then turn on oidc_broker_links ^oidc-broker-live who:curt needs:ops
    Deploy cloudflare-sts in your Cloudflare account, run docs/ops/live-checks.md 2.3b, then set PROVIDER_FLAGS oidc_broker_links true
  - [ ] Set up the trusted publisher for both packages on npmjs.com ^npm-publisher-setup who:curt needs:ops
    The exact settings and the page for each package are in docs/ops/deployment.md §6; the workflow file is publish-npm.yml, the environment npm
  - [ ] Release the CLI with keys, gates, changes and audience commands; npm still has 0.1.0 without them ^cli-release needs:js,tests after:npm-publisher-setup
  - [x] Turn on linked sites' events by change request, from the CLI and MCP ^site-events-requests needs:js,docs,tests who:claude done:2026-12-21
    todo/owner_requests.md, "Owner steps that still need the dashboard, part 2"
    Change kind joined_events_enable (topic, sources and budget approved together; carried out once); GET/DELETE /api/v1/joined/events with joined:write and no approval; dba site-events show|share|stop; MCP site_events, share_site_events, stop_site_events
  - [x] Make enrollment tokens by change request, from the CLI and MCP ^enrollment-token-requests needs:js,docs,tests who:claude done:2026-12-21
    todo/owner_requests.md, "Owner steps that still need the dashboard, part 2"
    Change kind enrollment_token_create (src/api/token-changes.js), sealed secret collected once; dba enrollment-tokens; MCP list/create/revoke_enrollment_token; src/enrollment-token-changes.test.js, packages/cli/enrollment-tokens.test.js
  - [/] Hand a phone's location samples to the CLI, sealed to its key ^location-sample-handoff needs:js,docs,tests who:claude
    todo/owner_requests.md, "Owner steps that still need the dashboard, part 2"
- [x] Help on every interactive page, kept by a browser test ^page-help who:claude needs:js done:2026-12-19
- [x] Deleting a gate named by sign-in gates locked them ^deleted-gate-lockout who:claude needs:js done:2026-12-19
- [x] Provider links form sent kinds the Anthropic and OpenAI adapters refuse ^link-kinds-mismatch who:claude needs:js done:2026-12-19
- [x] Approval and consent pages let a dashboard device confirm it is you ^approve-reverify needs:js,tests who:claude done:2026-12-18
- [x] Every error a page shows says how to fix it, or links to a docs entry that does ^error-docs needs:js,docs,tests who:claude done:2026-12-18
- [x] Offer hashbin:aliases:share ^hashbin-aliases-share who:claude done:2026-12-19
  Seed v24
- [ ] Devices as principals: devices check each other; sites and owners authorize them ^device-principals
  - [x] Who may grant a site's actions; device key ids; optional owner links ^dp-grantors needs:js,docs,tests who:claude done:2026-12-20
    Done 2026-12-20; notes in [done/tasks_notes.md](done/tasks_notes.md)
  - [x] Device messages: signed requests that travel through relays ^dp-messages needs:js,docs,tests after:dp-grantors who:claude done:2026-12-20
    Done 2026-12-20; notes in [done/tasks_notes.md](done/tasks_notes.md)
  - [x] Peer authentication between two devices, any transport ^dp-peer needs:js,docs,tests after:dp-messages who:claude done:2026-12-20
    Done 2026-12-20; notes in [done/tasks_notes.md](done/tasks_notes.md)
  - [x] Roles: named sets of devices, refused when full ^dp-roles needs:js,docs,tests after:dp-grantors who:claude done:2026-12-20
    Done 2026-12-20; notes in [done/tasks_notes.md](done/tasks_notes.md)
  - [x] Device sign-in: each device its own user ^dp-sign-in needs:js,docs,tests after:dp-grantors who:claude done:2026-12-20
    Done 2026-12-20; notes in [done/tasks_notes.md](done/tasks_notes.md)
  - [x] SubEtha carries and accepts device messages ^dp-subetha needs:js,tests after:dp-messages who:claude done:2026-12-20
    Done 2026-12-20; notes in [done/tasks_notes.md](done/tasks_notes.md)
  - [x] QR code, Bluetooth and local network channels ^dp-local needs:js,docs,tests after:dp-peer who:claude done:2026-12-20
    Done 2026-12-20; notes in [done/tasks_notes.md](done/tasks_notes.md)
  - [x] Portal and menu-display samples, with docs ^dp-example needs:js,docs,tests after:dp-peer,dp-roles,dp-sign-in,dp-subetha done:2026-12-20
    Done 2026-12-20; notes in [done/tasks_notes.md](done/tasks_notes.md)
  [todo/device_principals.md](todo/device_principals.md)
  - [x] link_home in the CLI and browser SDK ^dp-link-clients needs:js,tests who:claude done:2026-12-20
    Done 2026-12-20; notes in [done/tasks_notes.md](done/tasks_notes.md)
  - [x] Approve home_link at 10 µ$, its floor (docs/business/pricing.md) ^dp-home-link-price who:curt done:2026-12-20
    Approved by the owner in session 2026-12-20
  - [x] Joined examples here and in siblings: record dk ^dp-joined-rerecord needs:js who:claude done:2026-12-20
    Done 2026-12-20; notes in [done/tasks_notes.md](done/tasks_notes.md)
  - [ ] Try dba peer --ble between two real computers with Bluetooth (spec/local-channels.md §4) ^dp-ble-radio who:curt
- [ ] Lessons from the 2026-12-20 sibling pushes: fix what went wrong, and add tools that flag it ^push-lessons
  Finished parts' notes: [done/tasks_notes_2.md](done/tasks_notes_2.md); why: [docs/ops/build-guards.md](docs/ops/build-guards.md)
  - [ ] Bring ~/me/hashbin.org, subetha and cronly up to date with GitHub main; push or drop cronly's local unpushed commit 27aafb4 (sdk-versions claim) ^local-siblings-sync who:curt
- [x] Architecture hygiene ([plan](done/architecture_hygiene.md)) ^arch-hygiene needs:js,tests done:2026-12-20
  Finished parts: [done/tasks_notes_2.md](done/tasks_notes_2.md)
- [x] Pay down the lint baseline, largest first (functions over the limits, copied code) ^debt-paydown needs:js,tests who:claude done:2026-12-20
  - [x] Model-broker routes share one paid vendor call, answer and input checks (about 400 copied lines) ^debt-broker needs:js,tests who:claude done:2026-12-20
    src/api/broker-link.js and services/broker-input.js; duplication 1360 to 978 lines
  - [x] RegistryDO operations in a table by area, not one 140-line switch ^debt-registry needs:js,tests who:claude done:2026-12-20
    registry/audiences.js and registry/holders.js
  - [x] AccountDO op_authorize split into its checks (complexity 79) ^debt-authorize needs:js,tests who:claude done:2026-12-20
    Credential, usage, confirmation, gate and sign-in checks are their own functions; behaviour unchanged
  - [x] verify: validateGrant and evaluateGrant split per constraint (complexity 64 and 69) ^debt-grants needs:js,tests who:claude done:2026-12-20
    grant-validation.js and grant-evaluation.js; 1.4M old/new comparisons agreed
  - [x] createVerifier split (270 lines): keys and status cache, proof, grants ^debt-verifier needs:js,tests who:claude done:2026-12-20
    verifier-request.js, verifier-issuer.js, verifier-lookups.js
  - [x] OIDC authorize and token endpoints split (complexity 47 and 40) ^debt-oidc needs:js,tests who:claude done:2026-12-20
    Token grants in a table; consent, latency and token steps are functions
  - [x] Worker fetch, gateway and MCP handlers split (complexity 54, 49, 48) ^debt-handlers needs:js,tests who:claude done:2026-12-20
    Worker fetch in steps; gateway and MCP methods in tables; gateway-rpc.js shares the gateway's replies and refusals
  - [x] Vendor matchRequest methods as route tables: GitHub, Microsoft, Google (complexity 57, 42) ^debt-platform-match needs:js,tests who:claude done:2026-12-20
    Rule tables with one matcher (proxy-path.js matchRule); 600,000 random requests answered as before
  - [x] Attestation and Sigstore verifiers split into steps (complexity 58, 52) ^debt-attestation needs:js,tests who:claude done:2026-12-20
    Sigstore, mdoc, Android, Apple, TPM and EK verifiers in steps; 95,251 valid and corrupted attestations answered as before
  All parts done; the lint baseline holds what is left


## Ecosystem principles

One task per declared deviation's plan (AGENTS.md, "Deviations"). When a task is done, remove
its deviation from AGENTS.md in the same commit. Plans that finish an existing task are its
parts: `^loss-budget` (L10), `^privacy-final` (L11).

- [x] Bring `audience`, `trust_change` and `identity_exchange` under the 50% ceiling, or record why ^sku-ceiling needs:decide who:curt,claude done:2026-12-15
  - [x] Warn in CI when a price is above 50% of its floor who:claude done:2026-12-13
- [x] Make Clerk optional at deploy and put it behind a sign-in provider adapter ^clerk-optional who:claude done:2026-12-13
- [x] Answer the removed checkout route with 410 through a deprecation window, and fix the docs ^checkout-410 who:claude done:2026-12-13
- [x] Account-wide export, `GET /api/v1/export`, with its schema in `spec/` ^account-export who:claude done:2026-12-13
- [x] Publish fixed costs and the tally top-up fee that covers them (tally task topup-fee) ^fixed-costs needs:decide who:curt done:2026-12-16
- [x] Reserve model, monthly invoice reconciliation, a books page and a quarterly review log ^reserves needs:decide who:curt,claude done:2026-12-15
- [x] Self-hosting guide; first-party sites and origins in configuration ^self-hosting who:claude done:2026-12-13
- [x] Document each free costly operation with its cost comparison, or price it ^free-operations who:claude done:2026-12-13
- [x] Generate prices from the cost model and serve a labeled prices endpoint ^generated-prices who:claude done:2026-12-13
- [x] Correct the status text: README's "payments open", Stripe deposits in `docs/business/pricing.md` ^status-text who:claude done:2026-12-13
- [x] Fold the storage of records kept forever into a price, or charge rent (§4.1.4) ^record-rent needs:decide who:curt,claude done:2026-12-15
- [x] Move the first-party site list (src/services/first-party.js) into configuration for self-hosted instances ^first-party-config who:claude done:2026-12-13
- [x] Fix the subetha calls in the Chrome extension, Office add-in and SPFx web parts (wrong paths and topic check) ^subetha-client-paths who:claude done:2026-12-15
- [ ] Reconcile December 2026 with Cloudflare's invoice, and confirm the reserve held ^invoice-reconcile who:curt needs:ops start:2027-01-05
  Steps: docs/business/reserve.md (Monthly reconciliation, Quarterly review). Give Claude the figures and it can update reviews.md, RESERVE_HELD and any price
- [x] Audit the principles AGENTS.md lists as not yet audited (§3.1.3, §3.3.1, §4.1.3, §8.3.3, §9.3, §9.4, §10.2, §11) ^principles-audit who:claude needs:js done:2026-12-16
  - [x] Optional monthly spending limit per site when an AI client connects; say so when there is none (§9.3) ^connector-budgets who:claude needs:js done:2026-12-16
  - [x] The consent screen's other sites start unticked (§9.3) ^connector-untick who:claude needs:js done:2026-12-16
  - [x] Docs send third-party web apps to the frame; the SDK is for a site's own origin (§8.3.3) ^sdk-frame-docs who:claude needs:docs done:2026-12-16
  - [x] The approval page says when a grant has no spending limit (§9.3) ^approve-no-limit who:claude needs:js done:2026-12-16
- [x] Conformance suite another implementation of the service can be run against: REST API, frame, gate requests, service circles, export (§3.3.1) ^service-conformance needs:js,tests who:claude done:2026-12-18
- [x] First passkey after 72 hours when nothing can confirm the owner, and day-long read-only approvals ^first-passkey who:claude needs:js,docs,tests done:2026-12-18
- [x] Browser SDK: requests sent together all answer the same DPoP nonce challenge (only the first retries now) ^browser-sdk-requests who:claude needs:js,tests done:2026-12-20
  Each request compares the challenge with the nonce it sent; SDK 1.9.0 and the CLI; dba.test.js, client.test.js
- [x] Approve the device sign-in price: login_device at 25 µ$, its floor (login's 18 µ$ is below its cost) ^approve-device-sign who:curt needs:decide done:2026-12-20
  Approved by the owner in session 2026-12-20: 25 µ$. Recorded in docs/business/pricing.md; nothing is left but to tick this
  Approved by the owner in session 2026-12-20
- [x] Pay down what is left of the lint baseline: copied code in AccountDO, the CLI and scripts, then the most complex functions ^debt-paydown-2 needs:js,tests who:claude done:2026-12-21
  Baseline since the start: duplicated lines 922 to 326, complexity over the limit now 354 (725 before the last batches). Rewrites compared old against new on random inputs. Left on purpose: frame and docs-kit sources (each needs a release), copies in the chrome extension, office add-in and spfx packages, qrEncode, sample-vendors, frontend authorize/builder pages, op_sign_in, proxyRequest
- [x] Offer cronly:account in the cronly catalog, as cronly.org's setup file has since 2026-12-21 (the deploy check fails without it) ^cronly-account-scope needs:js who:claude done:2026-12-21
  Seed v27
- [x] Third paydown of the lint baseline: the Worker (src/) to zero first, then packages/verify and the CLI ^debt-paydown-3 needs:js,tests who:claude done:2026-12-21
  Baseline: complexity over the limit 353 to 194, statements 195 to 149, lines 170 to 142, duplicated lines 260 to 150; depth 4 to 0, parameters 9 to 2. src/, packages/verify and packages/cli have no function over a limit. Left on purpose: frame and docs-kit (each needs a release), extension/add-in/spfx copies, frontend pages, sample-vendors, and the reliability limits copied in dashboard-net.js
- [x] Pay down the lint baseline in the frontend pages: split the functions over the limits, share copied code ^debt-paydown-4 needs:js,tests who:claude done:2026-12-21
  Frontend pages have no function over a limit and no copied code: builder, inspector, authorize, approve, recover, credential and gate pages split into steps; networkOf shared from packages/verify; mono() in html.js. Baseline: complexity 194 to 152, statements 149 to 126, lines 142 to 65, duplicated lines 150 to 122, parameters 2 to 0
- [x] Fifth paydown of the lint baseline: scripts, the Apps Script client, the Looker Studio connector and the conformance export (none needs a release) ^debt-paydown-5 needs:js,tests who:claude done:2026-12-21
  scripts, Apps Script, Looker Studio and the conformance export have no function over a limit. Old and new deploymentProblems agree on 20,000 random environments; plugin builds are byte-identical; samples 27 passed. Baseline: complexity 152 to 87, statements 126 to 99, lines 65 to 34. Left: frame and docs-kit (each needs a release), the extension/add-in/spfx copies
- [x] Offer subetha:tokens:write (gated, never fail-open) in the subetha catalog, as subetha.us's setup file has since 2026-12-21 (the deploy check fails without it) ^subetha-tokens-scope needs:js done:2026-12-21
  Seed v30. Found uncommitted in the working tree; matches subetha.us's live setup file exactly, gates included
- [x] Sixth paydown of the lint baseline: the embeddable frame and the docs kit, each with a new release ^frame-docs-kit-release needs:js,tests who:claude done:2026-12-21
  Frame 1.8 released (behaves as 1.7); fuzzed old vs new policy on 100,000 inputs with no difference. Docs kit next
  Frame 1.8 (6befb138) and docs kit 1.0.13: complexity, statements, lines, depth and params all at 0 in the lint baseline; fuzzed old vs new (markdown 50k docs, manifest/front matter/transcript 110k cases, 0 differences); generated docs identical apart from the kit version
- [x] Seventh paydown of the lint baseline: one device-key module for the Chrome extension, Office add-in and SPFx web parts, copied into each ^device-key-copies needs:js,tests who:claude done:2026-12-21
  packages/device-key/device-key.js, copied beside the extension, add-in and SPFx cores (scripts/sync-device-key.mjs, drift test); old vs new cores agree on 80,000 random calls against fake servers. Every lint baseline count is now 0
- [ ] Keep the mcp-tools example's transcript under its 64 KiB limit as tools are added ^mcp-tools-transcript-size needs:js,docs
  At 65440 of 65536 bytes after ^enrollment-token-requests: the whole tools/list answer is recorded. Choose between MCP tools/list pagination, a narrower listing in the example, or splitting it; don't raise the limit.

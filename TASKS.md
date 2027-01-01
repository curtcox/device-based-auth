# devicebasedauth.org: work

The work list for this repository, in [Tasklines](https://github.com/curtcox/todo/blob/82743030a7407ae35a89abcde853a261e8251a09134b2a2c74a07f55ff42eede/docs/formats/tasklines.md):
the source of truth for project status, together with the [finished task archive](TASKS-done.md).
Agents: see "Work tracking" in [AGENTS.md](AGENTS.md).

- **Last audited:** 2026-12-16
- **Production:** live at https://devicebasedauth.org since 2026-11-22; payments open since
  2026-11-25; pushes to `main` deploy ([deployment.md](docs/ops/deployment.md)).
- **Built and tested:** the service, verifiers (JS, Python, Go), browser SDK, embeddable
  frame 1.6, CLI, MCP server, OIDC provider, gates, accounts without Clerk, attestation, joined
  accounts and most of the vendor integrations (behind flags).
- **Left:** mostly owner work — legal review (L11), an independent security review (L12),
  live checks on real devices and vendor accounts ([live-checks.md](docs/ops/live-checks.md)), vendor registrations, and open decisions (D8,
  vendor terms D23–D35). P2PMFA circles (B19) and frame 1.3–1.6 are deployed; Fragment Kit Slice C
  (B20) waits on notjustme.us.

Longer notes of finished tasks are under the same `^id` in [done/tasks_notes.md](done/tasks_notes.md),
[done/tasks_notes_2.md](done/tasks_notes_2.md) and [done/tasks_notes_3.md](done/tasks_notes_3.md), not linked from each task.

**Guided session** (owner, 2026-12-31): agents prepare everything and run it with the owner present, in the
owner's Chrome. The owner starts it, signs in, approves, accepts any terms and makes any key personally.
Agents never type passwords or add money, and spend at most $25 in total across the repositories. Where
an agent can't click (Firefox, Safari), it reads the steps out and records the results.

Tasks keep the IDs the status files gave them: `L…` launch blockers, `S…` soon after launch,
`D…` decisions, `B…` backlog. Each plan linked here has its own "where it stands" section with
the detail.

- @curt Owner can:decide,review,release,secrets,ops,legal
- @claude Coding agent can:js,python,go,tests,docs
- @codex Coding agent can:js,tests,docs
- @tally The shared prepaid ledger, in ../tally
- @cronly cronly.org, in ../cronly
- @hashbin hashbin.org, in ../hashbin.org
- @subetha subetha.us, in ../subetha
- @notjustme notjustme.us, in ../not-just-me
- @p2pmfa P2PMFA, in ../P2PMFA

## Launch blockers

- [ ] Production: Cloudflare, R2 + `status.` domain, Clerk, tally, secrets, deploys ^L9 who:claude
  Live and deploying; `scripts/verify-production` passes.
  Money moved to tally on 2026-12-09 (tally Phase 2, T13, T14): DBA's Stripe Checkout and webhook are gone, and tally service registered, `DBA_TALLY_KEY` stored, opening credit and matching allowance restored 2026-12-12.
  Explicit account reads refresh tally outside transactions so the dashboard sees new allocations.
  **Left**: live checks §3–§4
  Owner 2026-12-31 (asked in session): guided session (limits above).
- [/] Cost-safety brake and monitoring ^L10 who:claude
  Daily cost monitor (rerun hourly while missing or failed); alert at 80% of status-list capacity.
  **Left**: watch the first real reports
  - [x] State a loss budget; document provider-side caps or alerts; remove `COST_SAFETY_FAIL_OPEN` or justify it ^loss-budget needs:decide,ops who:curt,claude done:2026-12-15
  2026-12-18: the public books show 2 measured December days totaling 1,548 µ$ of metered cost. A free inspect request reached the handler (invalid_format); alert delivery remains unverified.
  2026-12-18: ALERT_WEBHOOK_URL is absent from the GitHub repository and production environment secrets. The deployed Worker's alert configuration and delivery still need confirmation.
  Owner 2026-12-31 (asked in session): send urgent service alerts to one private SubEtha topic that notifies the owner's phone. Agents may set it up, with the owner approving the topic and token at devicebasedauth.org and confirming one test alert on the owner's phone. Then check the daily cost reports so far.
  2026-12-31: the code to post alerts to @curtcox/alerts is live. It waits for the token: ^alert-token in hashbin.org. Until then nothing is posted.
- [ ] Security review of issuance, revocation, verification ^L12 needs:review who:curt start:2027-03-27
  Self-review and fixes in [review-log.md](docs/security/review-log.md).
  **Left**: independent review
  - [x] Online /authorize refuses a proof used before its account object restarted, from the decision log (no price or protocol change) ^authorize-replay who:claude needs:js done:2026-12-16
  Owner 2026-12-16 (asked in session): outside security reviews are deferred
  Put off by the owner, as noted above. No date was named, so this returns for a look on 2027-03-27
  Owner 2026-12-31 (asked in session): “Plan all three together with a shared reviewer shortlist and separate scopes. Bring me the plan before any outreach or spending.” Planning is tracked in P2PMFA's ^review-planning.

## Soon after launch

- [ ] cronly accepts DBA devices and DBA sign-in ^S1 needs:ops who:curt start:2027-03-27
  Deployed with revocation webhooks and shared replay cache.
  **Left**: live link/sign-in/revoke check (deferred by the owner after Clerk refused their sign-in; don't switch accounts without permission).
  [Rollout](integrations/README.md)
  Put off by the owner, as noted above. No date was named, so this returns for a look on 2027-03-27
- [ ] Recalibrate prices from a month of measured costs ^S3 needs:decide who:curt start:2027-02-01 after:s3-price-review
  2026-12-18: the public books have 2 measured days in December and no earlier measured month. Wait for a full month of data.
  January 2027 is the first month that can be measured in full
  Owner 2026-12-31 (asked in session): “Have the agent log the full price review and bring me only proposed price changes, missing evidence, or reserve questions.”
- [ ] Mobile samples (iOS Secure Enclave, Android Keystore) ^S4 needs:ops who:curt start:2027-07-01
  Run in CI on a JVM and a macOS simulator build.
  **Left**: run on a real iPhone and Android phone
  Owner 2026-12-31 (asked in session): no native store apps in the first half of 2027; put this off until 2027-07-01. Building the ports can go on.
- [ ] Issuer signing keys in an external KMS/HSM ^S6 needs:ops who:curt #external start:2027-07-01
  Owner 2026-12-31 (asked in session): not now; look again 2027-07-01.
- [ ] Recent re-authentication for sensitive changes; issuance notices ^S8 who:claude
  Web Push and SES email built.
  **Left**: SES domain, IAM key and variables (deployment.md §3a); live checks
  Owner 2026-12-31 (asked in session): set up Amazon SES for devicebasedauth.org only for now; the other sites wait until 2027-07-01. Email is how an account is recovered through a verified address, so this one comes first.
  Owner 2026-12-31 (asked in session): guided session (limits above).
- [ ] MCP server protected by OAuth ^S12 who:claude
  **Left**: live check with a real MCP client
  2026-12-16: Claude Code calls production /mcp tools (whoami, docs_search, quote) with an API key; the OAuth consent, revoke and step-up steps (live-checks.md §1.1) are still unchecked
  2026-12-18: production MCP protected-resource discovery advertises the correct resource and authorization server; consent, revocation and step-up still need the live client.
  Owner 2026-12-31 (asked in session): guided session (limits above).
- [ ] Embeddable frame for static apps ([spec](spec/frame.md)) ^S16 who:claude
  Deployed releases: 1.2, 1.3 (B19 circle-policy read), 1.4 (durable gate requests, B20 FK1), 1.5 (both) and 1.6 (asks again after a revocation), each at `/frame/v<release>/`.
  **Left**: live check with a real embedder on cronly or subetha
  Owner 2026-12-31 (asked in session): agents may do this, production steps included. Limits: at most $25 in total across all repositories, from credit already there; never add money; no test that trips the emergency brake; the owner approves sign-ins. Hand back what only the owner can do.
- [ ] Reconcile January costs and log the full price review ^s3-price-review who:claude needs:docs start:2027-02-01
  With January's invoice and usage data, reconcile costs, invoice share and tally revenue (docs/business/reserve.md). Log the full review in docs/business/reviews.md, including the pricing rules and available reserve evidence. Bring Curt only proposed price changes, missing evidence or reserve questions. Record the result if there are no exceptions.

## Decisions

- [-] Transfers between one person's own site balances ^D19 needs:legal,decide who:curt
  - [-] Build transfers between one person's own site balances (joined_accounts.md §7) in DBA and tally, switched off until D19's legal review ^own-transfers who:claude needs:js
  2026-12-16: tally already does this (allowance moves; tally DECISIONS T13 supersedes D5 and D19), so joined_accounts.md §7 is not needed; proposed: cancel D19, J4 and D20's transfer price
  the owner cancelled transfers 2026-12-16 (asked in session): tally already moves one person's money between site allowances (POST /v1/allowances/move; tally DECISIONS T13)
- [ ] GitHub App registration, partner programme, terms ^D23 needs:ops,legal,decide who:curt #external
  App name, owning org and permissions; free Marketplace listing; secret scanning partner programme; Terms/Privacy for GitHub data on all four sites.
  2026-12-30: LLC registration packet ready in docs/ops/vendor-registrations.md (CONCURRENT VIRTUAL ENTERPRISES LLC).
  Owner 2026-12-31 (asked in session): Claude and GitHub now; OpenAI, Microsoft and Google from 2027-07-01, or when a user asks. Listings and partner programmes are optional.
  Owner 2026-12-31 (asked in session): “Start with one test repo for account linking, repository reads, and a check-run write. Add permissions only as needed.”
- [ ] Anthropic registrations and terms ^D26 needs:ops,legal,decide who:curt #external
  Operator Claude organization, the OAuth app and Linked Billing beta terms, directory submissions, Terms/Privacy on all four sites.
  2026-12-30: LLC registration packet ready in docs/ops/vendor-registrations.md (CONCURRENT VIRTUAL ENTERPRISES LLC).
  Owner 2026-12-31 (asked in session): Claude and GitHub now; OpenAI, Microsoft and Google from 2027-07-01, or when a user asks. Listings and partner programmes are optional.
  Owner 2026-12-31 (asked in session): “Start with sign-in using test accounts. Bring Linked Billing back for a separate decision after sign-in works.”
- [ ] OpenAI registrations and terms ^D29 needs:ops,legal,decide who:curt #external start:2027-07-01
  Operator organization with a hard spend limit; WIF custom issuer enablement; Plugin Directory submission; Sign in with ChatGPT trial; legal review of the operator-paid broker against the no-reselling clause; Terms/Privacy.
  2026-12-30: LLC registration packet ready in docs/ops/vendor-registrations.md (CONCURRENT VIRTUAL ENTERPRISES LLC).
  Owner 2026-12-31 (asked in session): Claude and GitHub now; OpenAI, Microsoft and Google from 2027-07-01, or when a user asks.
  Owner 2026-12-31 (asked in session): “Check eligibility for Sign in with ChatGPT first. If approved, test linking and unlinking with test accounts. Keep directory submission and operator-paid usage separate.”
- [ ] Microsoft registrations and terms ^D32 needs:ops,legal,decide who:curt #external start:2027-07-01
  Operator tenant and app, publisher verification, Publisher Attestation, store and Marketplace (list-only) submissions, Azure Bot and subscription, certified connector, External MFA provider, Terms/Privacy.
  2026-12-30: LLC registration packet ready in docs/ops/vendor-registrations.md (CONCURRENT VIRTUAL ENTERPRISES LLC).
  Owner 2026-12-31 (asked in session): Claude and GitHub now; OpenAI, Microsoft and Google from 2027-07-01, or when a user asks.
- [ ] Google registrations and terms ^D35 needs:ops,legal,decide who:curt #external start:2027-07-01
  Operator Cloud organization and projects, brand and sensitive-scope verification, RISC receiver, Marketplace/Chrome Web Store/Gemini listings, Wallet relying party, Android developer verification, Terms/Privacy under Google's Limited Use rules.
  2026-12-30: LLC registration packet ready in docs/ops/vendor-registrations.md (CONCURRENT VIRTUAL ENTERPRISES LLC).
  Owner 2026-12-31 (asked in session): Claude and GitHub now; OpenAI, Microsoft and Google from 2027-07-01, or when a user asks.

## Backlog

- [ ] Offer to report an error like that one through SubEtha, with a number to quote ^error-reports
  Owner request 2026-12-26. Built in ^diagnostics: the pages, consent included, offer a report after an error, show it first and give an R-… number. Production has no topic (problem_reports is null in /api/public/config), so nobody is offered it.
  - [ ] Make the topic and set DBA_PROBLEM_REPORTS ^reports-on who:claude
    Deployment.md §7a; it shows after the next deploy. One topic for all the public apps (subetha ^diag-owner-topics). Then send one from a page and read it by its number.
    Owner 2026-12-31 (asked in session): agents may do this, production secret and deploy included; the owner approves each key or setting. After subetha ^diag-owner-topics makes the shared topic.
  - [x] Make a refused consent easy to report and to trace ^reports-consent who:claude needs:js,tests done:2026-12-26
    History: [task notes](todo/task_notes.md).
- [ ] Add a device by pointing it at one you have ^pair-devices
  Owner request 2026-12-22: "I have two personal devices that are in the same room on the same network. I should be able to use that fact to make this process easier. If nothing else, I should be able to point their screens and cameras at each other." The new device joins the account of the signed-in one. Owner decision: scanning only starts it; the signed-in device names the new one and asks for the passkey, or a plain Approve when the account has none.
  - [x] Design pairing in both directions ^pair-design needs:docs who:claude done:2026-12-22
  - [x] Pair by code: server and SDK ^pair-core needs:js,tests who:claude after:pair-design done:2026-12-22
  - [x] "Add a device" and "I have another device" pages ^pair-pages needs:js,tests who:claude after:pair-core done:2026-12-22
  - [x] Offer the nearby device without scanning ^pair-nearby needs:js,tests who:claude after:pair-pages done:2026-12-25
  - [x] Move a device that is in a stray account ^pair-switch needs:js,tests who:claude after:pair-pages done:2026-12-25
  - [x] Return to the site that asked ^pair-return needs:js,tests who:claude after:pair-pages done:2026-12-22
  - [-] Try it on a real iPhone and Mac ^pair-real needs:ops who:curt after:pair-pages,pair-switch,pair-return #local
    Safari and the Home Screen app, each direction, and with the Mac's camera covered. Steps: [device-checks.md](docs/ops/device-checks.md), checks 1-6.
    Owner 2026-12-31 (asked in session): Checks 1-6 of docs/ops/device-checks.md are now part of ^md-real-devices.
- [ ] One account on every device: DBA alone, Google, GitHub ^multi-device
  Owner request 2026-12-22. A person's phone signed in with Google or GitHub and opened a second account instead of the one their computer uses; site sign-ins from it then went to the wrong account. The pages name the account only in small print.
  - [x] Make it hard to miss which account you approve or sign in with ^md-show-account needs:js,tests who:claude done:2026-12-24
  - [x] Say when a sign-in is about to open a new account ^md-ask-first needs:js,tests who:claude done:2026-12-24
  - [x] Link a sign-in that has already opened an account of its own ^md-link-used-signin needs:js,tests who:claude after:md-several-signins,md-link-decide done:2026-12-25
  - [x] Let one account have both Google and GitHub ^md-several-signins needs:js,tests who:claude done:2026-12-25
  - [x] Test every way to add a device to an existing account ^md-join-tests needs:js,tests who:claude done:2026-12-24
  - [x] Test several devices living side by side ^md-side-by-side needs:js,tests who:claude after:md-join-tests done:2026-12-25
  - [x] Run those tests in WebKit at phone size ^md-webkit needs:js,tests who:claude after:md-join-tests done:2026-12-25
  - [ ] Check on a real iPhone or iPad and a Mac ^md-real-devices needs:ops who:curt after:md-show-account,md-join-tests #local
    Safari and a Home Screen app, which keep separate sign-ins; Chrome, Safari and the command line on the Mac; a passkey made on one and used on the other. Steps: [device-checks.md](docs/ops/device-checks.md), checks 5-9.
    Owner 2026-12-31 (asked in session): This now covers all of docs/ops/device-checks.md, checks 1-10, including ^pair-real and ^ra-real.
    Owner 2026-12-31 (asked in session): shrink the phone checks to three sittings: device-based-auth with SubEtha, P2PMFA offline, P2PMFA online. Do it in one sitting with subetha ^md-real-devices.
  - [x] Decide what an account must keep before its sign-in moves to another ^md-link-decide who:curt needs:decide done:2026-12-24
  - [x] Close a dormant account whose own sign-in was moved to another (checkDormancy skips linked_to) ^md-moved-dormant who:claude needs:js,tests done:2026-12-25
  - [x] Decide if revoking a device stops its security notices (a thief could silence yours) ^md-revoked-notices who:curt needs:decide done:2026-12-28
    Owner 2026-12-28: yes, unless there is a better way. Built as: they stop at once, and every browser, the revoked one included, is told
    Notices belong to the device that turned them on and end when it is revoked, following it to a new key; every browser, the revoked one included, is told. Owner's decision, so --force past who:curt. src/push-notices.test.js, push.spec.js
- [ ] Paid accounts without Clerk ^B9 who:claude
  ([done/clerk_free_accounts.md](done/clerk_free_accounts.md), [docs](frontend/docs/accounts.html)): pay to create; recover by codes, passkey, another device or a verified email after 72 h; Clerk sign-ins can be linked.
  **Left**: legal review of the wording, open questions O2–O6, live checks
  Owner 2026-12-16 (asked in session): O2 approved (TOTP re-verifies, never recovers) and O5 approved (sign-up costs the issue price only); O4 goes with ^dormant-close; O3 and O6 wait on legal
  Owner 2026-12-30: approved O3 (90-day refund to original card by Stripe payment id for unreachable paid-signup balances) and O6 (dated terms version 2026-12-30 recorded as profile.terms_version on paid sign-up). All legal wording and O2-O6 done; only live checks remain.
  Owner 2026-12-31 (asked in session): guided session (limits above). The legal wording and O2 to O6 are settled; only the live checks are left.
- [/] Tally launch and joined accounts ^B11
  Joined accounts ([plan](todo/joined_accounts.md) §16); J1–J3, J5, J6, J8, J9 built on all four sites and verified on the real four-Worker stack.
  Full row: [done/status_history.md](done/status_history.md#b11-tally-launch-and-joined-accounts).
  - [ ] J7 production setup: sibling `SITE_EVENT_KEYS`/`DBA_EVENTS_KEY` secrets, hashbin and subetha audience webhooks, one live event ^site-events-setup who:claude
    2026-12-18: public JWKS now serves one ES256 site-event signing key each on HashBin, cronly and subetha. DBA_EVENTS_KEY is still absent from their GitHub production secret locations. Next: create events:issue keys as the DBA audience owner, deploy them, set the HashBin and subetha webhooks, and verify one consented delivery.
    Owner 2026-12-31 (asked in session): agents may do this, production secret and deploy included; the owner approves each key or setting. The three sites' own tasks set their keys (cronly ^B3-events-live, hashbin ^B22-events-live, subetha ^site-events-live); here, the webhooks and one consented delivery.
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
  - [ ] D23 registration and partner enrolment, then live checks ^github-live-checks who:claude after:D23
    Owner 2026-12-31 (asked in session): guided session (limits above).
  2026-12-18: dba-actions run 50345212668 published ghcr.io/curtcox/dba-actions/dba:0.1.0 with package-write permission. The public package installed in a fresh dev container without credentials in run 50345447123; dba --help and DBA_KEY_STORE=file passed.
- [/] Anthropic and Claude integration ^B13
  Anthropic and Claude ([plan](todo/anthropic_integration.md) §3, AN1–AN12), mostly built as B17 pieces (flags `anthropic_wif`, `anthropic_linked_billing`, `anthropic_signin`, `operator_payers`): connector OAuth and records, site connectors, gateway (with MCP tasks), MCP Apps (`balance-card`, `quote-card`, `approval-status`, `cronly-timeline`, `hashbin-preview`), plugin/skills/desktop extension, agent keys, links, Linked billing, Claude sign-in link, broker (incl.
  Message Batches `/api/v1/claude/batches`, Files API `/api/v1/claude/files*`) and site AI features, Managed Agents sessions and webhooks, `require.claude_org`, provenance.
  **Left**: live checks with Claude, D26 (OAuth app/Linked billing terms, listings)
  - [x] Move cronly prose features off the operator key onto the broker done:2026-12-14
  - [ ] Live checks with Claude ^claude-live-checks who:claude after:D26
    Owner 2026-12-31 (asked in session): guided session (limits above).
- [/] OpenAI, ChatGPT and Codex integration ^B14
  OpenAI, ChatGPT and Codex ([plan](todo/openai_integration.md) §3, OA1–OA12), mostly built as B17 pieces (flags `openai_wif`, `openai_signin`, `chatgpt_mtls`, `operator_payers`): ChatGPT/Codex clients, `_meta["mcp/www_authenticate"]` and invoking/invoked strings, plugin, links, Sign in with ChatGPT link, Responses/Batches (`/api/v1/openai/batches`)/Audio Transcriptions (`/api/v1/openai/audio/transcriptions`)/Vector Stores (`/api/v1/openai/vector_stores*`)/Realtime/moderation and site features, ingest and API webhook registration (`/api/v1/openai/webhooks`), local `dba openai login\|status\|logout\|draft` in the CLI, `require.openai_org`/`chatgpt_workspace`, agent-traffic rules.
  **Left**: live checks (incl. an Agents API vault and a ChatGPT MCP Events subscription to subetha), D29; hashbin's AI host pins OpenAI models that retire **2027-01-14**
  - [x] Agents API; subetha MCP Events done:2026-12-14
  - [ ] Live checks with ChatGPT and Codex ^openai-live-checks needs:ops who:curt after:D29 start:2027-07-01
    Owner 2026-12-31 (asked in session): Claude and GitHub now; OpenAI, Microsoft and Google from 2027-07-01, or when a user asks.
- [/] Microsoft 365, Teams, Copilot and Azure integration ^B15
  Microsoft 365, Teams, Copilot and Azure ([plan](todo/microsoft_integration.md) §3, MS1–MS14).
  **Built** behind `microsoft_operator_app`, `entra_workloads`, `entra_directory`, `entra_external_mfa`: keyless FIC operator app and proxy (incl.
  `admin_consent_url`, Copilot connector `external/connections/*` + Entra ACL builders), Azure links, daily Entra group sync and operator-app Graph group/user watch offboarding (`entra-watch-roster.js`), `require.entra` and sign-in, Graph routes and Event Grid, cronly/subetha actions, clients and M365 package, Power Platform, Office add-in (`packages/office-addin/`) and SPFx web parts (`packages/spfx/`), workload trust, Entra External MFA (`/entra-mfa`, RS256 + `x5c`), `winget` manifests (`packaging/winget/`) & Windows ODR (`dba mcp --windows-manifest`), Foundry, import.
  **Left**: D32, live checks, Teams app and bot (MS6), listings (MS7)
  - [ ] Teams app and bot (MS6) ^teams-app after:D32
    Bot spike (2026-12-14): a single-tenant bot reaches other tenants only once the app is published in the Teams Store (Microsoft Q&A answers; a sideloaded zip gets no messages from other tenants), so the bot waits on D32. The tabs need the dashboard framed in Teams (a frame-ancestors decision); hashbin living workbooks are done (hashbin 7c8459e, Excel worksheets as CSV for living documents).
    Owner 2026-12-14: build the Teams app and its tabs together with the Store listing (D32); keep pages unframeable until then
  - [ ] Microsoft listings (MS7) and live checks ^microsoft-listings needs:ops who:curt #external after:D32 start:2027-07-01
    Owner 2026-12-31 (asked in session): Claude and GitHub now; OpenAI, Microsoft and Google from 2027-07-01, or when a user asks.
- [/] Google Workspace, Gemini, Cloud, Android and Chrome integration ^B16
  Google Workspace, Gemini, Cloud, Android and Chrome ([plan](todo/google_integration.md) §3, GO1–GO15).
  **Built** behind `google_operator_client`, `google_dpop_refresh`, `google_digital_credentials`, `google_workspace_addon`, `google_pubsub_sources`, `google_directory`, `google_apps_script_workloads`: operator client and proxy (with DPoP-bound refresh tokens), WIF and delegated links (incl.
  `fcm`), sign-in, RISC and Directory sync, routes and watches, site actions, plugin, HTTP-runtime Workspace add-on/link previews/Studio steps and Chat app slash commands (`/workspace-addon/*`), Apps Script, trust policies, import, Vertex, DBSC helpers in `@devicebasedauth/verify`, `digital_credential` gate (ISO 18013-5 mdoc / OpenID4VP), Manifest V3 Chrome extension (`packages/chrome-extension/`).
  **Left**: D35, live checks. Done 2026-12-15: keyless FCM, Chat `app` mode (outbound and the owner's own inbound messages); sibling DBSC dropped by the owner (sibling sign-ins are bearer tokens)
  - [x] subetha Chat `app` mode delivery, subetha keyless FCM consumer, sibling DBSC endpoints who:claude done:2026-12-15
  - [ ] Live checks with Google ^google-live-checks needs:ops who:curt after:D35 start:2027-07-01
    Owner 2026-12-31 (asked in session): Claude and GitHub now; OpenAI, Microsoft and Google from 2027-07-01, or when a user asks.
- [/] Vendor integrations: shared pieces ^B17
  Vendor integrations, shared pieces (D36, D37; [plan](todo/vendor_integrations.md) §9, VX1–VX15); built and proved against fakes and the joined-stack CI.
  Full row: [done/status_history.md](done/status_history.md#b17-vendor-integrations-shared-pieces).
  - [x] subetha `app` mode done:2026-12-15
  - [-] Registrations D23/D26/D29/D32/D35 and live checks ^vendor-registrations needs:ops who:curt #external
    Owner 2026-12-31 (asked in session): Claude and GitHub now; OpenAI, Microsoft and Google from 2027-07-01, or when a user asks. Duplicate: ^D23, ^D26, ^D29, ^D32, ^D35 and their live checks track this.
  - [x] `DBA_WORKLOAD_KEYS`; `ProviderDO`/`RosterDO` in the cost monitor needs:ops,secrets who:curt #external done:2026-12-18
    - [x] Cost monitor counts every Durable Object class: the deploy looks the namespace ids up instead of a hand-copied list ^monitor-namespaces who:claude needs:js done:2026-12-16
  - [x] Confirm the $50/day agent deposit cap needs:decide who:curt done:2026-12-16
  - [x] Offer subetha:reports:setup (gated, never fail-open) in the subetha catalog ^subetha-reports-scope needs:js,tests who:claude done:2026-12-23
  - [x] Bring the gateway's copy of subetha's tools up to date ^gateway-subetha-tools needs:js,tests who:claude done:2026-12-24
  - [x] Decide which of hashbin's nine new MCP tools the gateway offers, then sync its copy ^gateway-hashbin-tools who:curt needs:decide done:2026-12-28
    Owner 2026-12-28: all nine. register_app has to wait (^gateway-register-app): hashbin refuses hashbin:apps:register from every DBA credential, by design
    Eight of nine offered; seeded v33 adds hashbin:availability:read and hashbin:apps:read. Used through the gateway on the real Hashbin by docs/samples/joined-vendors.mjs. Owner's decision, so --force past who:curt
  - [x] Register the SubEtha workspace setup scopes and refresh its tool catalog ^subetha-workspace-scopes needs:js,tests who:codex done:2026-12-28
    subetha:workspaces:setup (your approval each time, never fail-open) and subetha:workspaces:channels:write are in the catalog, seeded v35. The gateway offers only chat_workspace_quote; making workspaces, invites and channels stays at SubEtha. Started by Codex 2026-12-27, finished by Claude 2026-12-28; owner asked for it to be finished and shipped
  - [x] Carry output schemas in the copied tool catalogs and the gateway's tools/list ^gateway-output-schemas who:claude needs:js,tests done:2027-01-01
    outputSchema is an optional field of dba-tools/1; the gateway lists SubEtha's for the 31 tools it offers and passes structuredContent on unchanged, as before. Asked for by subetha ^mcp-dba-schemas
- [/] Interactive documentation for the four sites ^B18
  Interactive documentation for the four sites ([plan](todo/interactive_docs.md), DX1–DX11; D38); progress in [todo/interactive_docs_progress.md](todo/interactive_docs_progress.md).
  Full row: [done/status_history.md](done/status_history.md#b18-interactive-documentation-for-the-four-sites).
  - [x] More DBA wave-1 examples: worker verification, enrollment tokens (address lists done) done:2026-12-13
  - [x] DX6–DX9 in the sibling repos (vendor kit v1.0.0, publish manifests and indexes), then sync their manifests here done:2026-12-14
  - [x] Register `dba-run.dev` and turn the runner on (docs/ops/docs-runner.md) needs:ops who:curt #external done:2026-12-18
  - [x] Sibling docs, second pass: wave-1 examples (release the example harness or port it), cronly to Markdown, route tables linked to the generated reference, cross-site links and docs_search on the siblings ^sibling-docs-second who:claude done:2026-12-15
  - [x] Move CI's joined-stack sibling pins to current hashbin, cronly and subetha, so the sibling docs examples run in CI: fix the joined checks that drifted (cronly no longer emits balance.deposited since its tally move; re-record joined-balances: refundable and held_microdollars changed) ^joined-pins-current who:claude done:2026-12-15
  2026-12-18: dba-run.dev deployed on Cloudflare. Verified both frame policies after the code URL redirect and replayed whoami Preview on production at 0 µ$ before enabling the docs controls. The funded Run and revocation check remains.
  - [x] Run whoami on production from the docs runner with a funded account, then End session and check the revocation (live-checks §4.1) ^docs-runner-live who:curt needs:ops done:2026-12-18
  - [ ] Run the device-gate, totp-gate, webhook-gate and joined-balances examples on production from the docs runner, and read the sent problem report back as the operator (docs/ops/live-checks.md §4.1) ^docs-gate-examples-live who:claude
    Needs the passkey added 2026-12-19, which starts 2026-12-22 13:49 UTC. This is all that is left of ^B18.
    Owner 2026-12-31 (asked in session): guided session (limits above).
- [/] P2PMFA circle gates, minimum waits and delayed weakening ^B19 who:claude
  Built and on in production since 2026-12-17; the flag `circles` turns it off ([plan](todo/p2pmfa_circle.md), [service circles](spec/service-circles.md)).
  **Left**: HashBin production activation (owner: hashbin `DBA_API_KEY`, then `CIRCLE_ACTIVATION`), and live vendor checks of the secret links.
  History: [task notes](todo/task_notes.md).
  - [ ] Deploy, then HashBin account-wide enforcement in production ^circle-enforcement-live who:claude
    hashbin 42d7465: CIRCLE_ACTIVATION gates account circle activation; full note in [done/tasks_notes.md](done/tasks_notes.md)
    Owner 2026-12-31 (asked in session): agents may do this, production secret and deploy included; the owner approves each key or setting. Goes with hashbin ^S24.
  - [x] Joined acceptance and provider links done:2026-12-13
  - [x] Move CI's hashbin pin past circle binding so the joined circle check runs in CI ^joined-hashbin-pin who:claude done:2026-12-13
  - [ ] Check Twilio and ElevenLabs links against live vendors, then turn on twilio_links and elevenlabs_links ^secret-links-live needs:secrets,ops who:curt start:2027-07-01
    Owner 2026-12-31 (asked in session): not now; look again 2027-07-01.
  - [x] Turn on circles in production? (circleGatesAvailable is local-only; HashBin needs it) ^circles-production who:curt needs:decide done:2026-12-17
  - [x] Serve circle gates and service circles in production, replacing the local-only circleGatesAvailable check, so HashBin activation works ^circles-production-fix who:claude needs:js,tests after:circles-production done:2026-12-17
- [ ] Fragment Kit Slice C ^B20 needs:ops after:notjustme-spend
  **Left**: FK4, manifests that name notjustme.us ([plan](todo/fragment_kit_slice_c.md)). FK1, FK2, FK3 and FK5 are deployed.
  Owner 2026-12-13 (FK4): notjustme.us joins and reports spend for each credential (credential_spend_version 1) first; then manifests may name it.
  History: [task notes](todo/task_notes.md).
- [ ] Remove the retired checkout route (src/api/retired-routes.js) once its 410 window ends 2027-12-09 ^checkout-retire start:2027-12-09
- [ ] G6 GS3: a statement bound to a fresh online decision (TOTP, webhook gate) ([plan](todo/g6_device_statements.md) GS3); only once notjustme.us asks ^g6-gs3 needs:decide start:2027-03-27
  Owner 2026-12-18 in session: wait for notjustme.us to ask
  Waits until notjustme.us asks. No date was named, so this returns for a look on 2027-03-27
- [ ] Owner requests, December 2026 ^owner-requests
  [todo/owner_requests.md](todo/owner_requests.md)
  - [x] Hand a new key's secret straight to a command ^key-to-command needs:js,tests who:claude done:2026-12-23
  - [x] Limit an API key to one site ^key-one-site needs:js,tests who:claude done:2026-12-23
  - [x] Say which account must approve a command's request ^request-account needs:js,tests who:claude done:2026-12-23
  - [x] Run a site from another of its owner's accounts ^site-delegate needs:docs,js,tests who:claude done:2026-12-24
  Finished parts: [done/tasks_notes_2.md](done/tasks_notes_2.md)
  - [ ] Stripe federation with DBA workload tokens ^stripe-wif-watch needs:ops who:curt #external start:2027-07-01
    Stripe WIF is private preview for Google Cloud/AWS only (2026-12-18); revisit when it accepts any OIDC issuer: done/cloudflare_stripe_links.md
    Owner 2026-12-31 (asked in session): not now; look again 2027-07-01.
  - [ ] Live-check OIDC broker links against a real cloudflare-sts, then turn on oidc_broker_links ^oidc-broker-live who:claude
    Deploy cloudflare-sts in your Cloudflare account, run docs/ops/live-checks.md 2.3b, then set PROVIDER_FLAGS oidc_broker_links true
    Owner 2026-12-31 (asked in session): agents may finish this, with the owner signing in or approving each step and making any new token personally. It shares the $25 total agreed for live checks, from credit already there; never add money. Other deployments wait for it.
  - [x] Set up the trusted publisher for both packages on npmjs.com ^npm-publisher-setup who:curt needs:ops done:2026-12-21
  - [x] Release the CLI with keys, gates, changes and audience commands; npm still has 0.1.0 without them ^cli-release needs:js,tests after:npm-publisher-setup done:2026-12-21
  - [x] Turn on linked sites' events by change request, from the CLI and MCP ^site-events-requests needs:js,docs,tests who:claude done:2026-12-21
  - [x] Make enrollment tokens by change request, from the CLI and MCP ^enrollment-token-requests needs:js,docs,tests who:claude done:2026-12-21
  - [x] Hand a phone's location samples to the CLI, sealed to its key ^location-sample-handoff needs:js,docs,tests who:claude done:2026-12-21
- [ ] Devices as principals: devices check each other; sites and owners authorize them ^device-principals
  - [x] Who may grant a site's actions; device key ids; optional owner links ^dp-grantors needs:js,docs,tests who:claude done:2026-12-20
  - [x] Device messages: signed requests that travel through relays ^dp-messages needs:js,docs,tests after:dp-grantors who:claude done:2026-12-20
  - [x] Peer authentication between two devices, any transport ^dp-peer needs:js,docs,tests after:dp-messages who:claude done:2026-12-20
  - [x] Roles: named sets of devices, refused when full ^dp-roles needs:js,docs,tests after:dp-grantors who:claude done:2026-12-20
  - [x] Device sign-in: each device its own user ^dp-sign-in needs:js,docs,tests after:dp-grantors who:claude done:2026-12-20
  - [x] SubEtha carries and accepts device messages ^dp-subetha needs:js,tests after:dp-messages who:claude done:2026-12-20
  - [x] QR code, Bluetooth and local network channels ^dp-local needs:js,docs,tests after:dp-peer who:claude done:2026-12-20
  - [x] Portal and menu-display samples, with docs ^dp-example needs:js,docs,tests after:dp-peer,dp-roles,dp-sign-in,dp-subetha done:2026-12-20
  [todo/device_principals.md](todo/device_principals.md)
  - [x] link_home in the CLI and browser SDK ^dp-link-clients needs:js,tests who:claude done:2026-12-20
  - [x] Approve home_link at 10 µ$, its floor (docs/business/pricing.md) ^dp-home-link-price who:curt done:2026-12-20
  - [x] Joined examples here and in siblings: record dk ^dp-joined-rerecord needs:js who:claude done:2026-12-20
  - [-] Try dba peer --ble between two real computers with Bluetooth (spec/local-channels.md §4) ^dp-ble-radio who:curt #local
    Owner 2026-12-31 (asked in session): closed; the docs say what was not tried on real hardware. A bug report reopens it.
- [ ] Drop Node 22 support from the published packages, and CI's node-22 job, at its end of life ^node-22-eol needs:js,tests,docs start:2027-04-30
- [ ] Sign in to the account asked for, or to none ^right-account
  Owner request 2026-12-24; plan and order: [todo/right_account.md](todo/right_account.md)
  - [x] Approve a CLI release: npm's lacks --account and --site ^ra-release needs:release who:curt done:2026-12-28
    Now also publishes verify 0.3.1, which cli 0.3.0 pins (one run of publish-npm.yml)
    Also has ^ra-cli: publish after 2026-12-24's commits
    Published 2026-12-24 with the owner's go-ahead (workflow run 51719506348): verify 0.3.1 and cli 0.3.0 install cleanly and their signatures verify. Yours to tick
    Owner said to tick it, 2026-12-28
  - [x] CLI: remember the profile's account; store no other's credential ^ra-cli needs:js,tests who:claude done:2026-12-24
  - [x] Server: refuse another account before opening or storing one ^ra-server needs:js,tests who:claude done:2026-12-24
  - [x] Pages: a wrong sign-in opens nothing ^ra-pages needs:js,tests who:claude after:ra-server done:2026-12-24
  - [x] Let a site name the account (OpenID Connect) ^ra-site needs:js,docs,tests who:claude after:ra-pages done:2026-12-24
  - [x] SDK: enroll() names the account, never drops it ^ra-sdk needs:js,tests who:claude done:2026-12-24
  - [x] Say before Approve that a site refuses this account ^ra-grantors needs:js,tests who:claude done:2026-12-24
  - [x] Remember a browser's accounts and how each signs in ^ra-remember needs:js,tests who:claude after:ra-pages done:2026-12-24
  - [x] Approval links name their account ^ra-links needs:js,tests who:claude after:ra-pages done:2026-12-24
  - [x] Can Clerk hold several sessions here, and at what cost? ^ra-clerk-several needs:ops who:curt done:2026-12-28
    Clerk needs Pro for it ($25/mo, $20 yearly) and production is in single-session mode; devices need nothing from Clerk. Yours to decide: stay free (recommended) or pay. todo/right_account.md has the steps
    Owner 2026-12-28: stay on the free plan. Several accounts in one browser stay a device feature
  - [x] Design several accounts in one browser ^ra-several-design needs:docs who:claude after:ra-clerk-several done:2026-12-25
  - [x] Several accounts in one browser ^ra-several needs:js,tests who:claude after:ra-several-design,ra-remember done:2026-12-25
  - [x] Test every way in with the wrong account ^ra-tests needs:js,tests who:claude after:ra-site,ra-links,ra-several done:2026-12-25
  - [x] Honour prompt=login: make the person confirm it is them, or answer login_required ^ra-prompt-login who:claude needs:js,tests done:2026-12-24
  - [-] Two accounts in one browser on a real Mac and iPhone ^ra-real who:curt after:ra-several #local
    After ^ra-several is deployed. Steps: [device-checks.md](docs/ops/device-checks.md), check 10
    Owner 2026-12-31 (asked in session): Check 10 of docs/ops/device-checks.md is now part of ^md-real-devices.
- [ ] Declared but not wired: remove what nothing uses, and flag the next one ^unwired
  - [x] Withdraw MCP event subscriptions from the gateway: charged for, never delivered ^mcp-events-withdraw who:claude needs:js,tests,docs done:2026-12-25
  - [x] Remove the unused Copilot payload builders and the two flags no code reads ^dead-vendor-code who:claude needs:js,tests,docs done:2026-12-25
  - [x] Fail on src/ code that only tests use, and on a flag nothing reads ^test-only-code who:claude needs:js,tests after:mcp-events-withdraw,dead-vendor-code done:2026-12-25
  - [x] Hold scripts, pages and test helpers to the unused-exports check ^unused-exports-wide who:claude needs:js,tests done:2026-12-25
  - [x] Fix the broken links between Markdown files, and test them ^markdown-links who:claude needs:docs,tests done:2026-12-25
  Found 2026-12-25 by comparing exports, flags, prices and environment variables with what reads them
  - [ ] Stop pruning mcpsub: rows in account-do.js: the last ones ended by 2027-01-02 ^mcpsub-prune who:claude needs:js start:2027-01-04
  - [x] One copy of each small helper in src/ and the pages, and a check that finds the next copy ^copied-helpers who:claude needs:js,tests done:2026-12-25
  - [x] Share the CLI's copied helpers (clean, day, print) with its next release ^cli-copied-helpers who:claude needs:js,tests done:2026-12-25
  - [x] Claude sign-in and Linked billing look for the workload keys under a name the Worker never gets. List every setting the Worker reads, with a test ^worker-settings who:claude needs:js,docs,tests done:2026-12-25
  - [x] Make the checks finish sooner, and run side by side ^fast-checks who:claude needs:js,tests done:2026-12-27
    CLI waits are short in tests; Workers can run side by side; test:e2e:groups takes 5 minutes instead of 10 on four cores (each test keeps a core busy, so more groups do not help); the local request limit no longer makes a run wait
  - [x] One copy of each helper in the tests too, and hold them to the same check ^copied-test-helpers who:claude needs:js,tests done:2026-12-27
    Done in 37fc318: copied-helpers.mjs holds the tests to the same check, and finds none
  - [x] Dashboard pages that are missing ^missing-pages who:claude done:2026-12-27

- [ ] Make the Link buttons on the Account page work ^link-buttons needs:js,tests,docs
  Owner request 2026-12-27, in this order: Google, GitHub, Claude, ChatGPT. The first two are built (^link-by-sign-in).
  - [ ] Try both on production ^link-live who:claude
    Steps: docs/ops/live-checks.md.
    Owner 2026-12-31 (asked in session): guided session (limits above).
  - [ ] Register the Claude app and turn on Link Claude ^link-claude who:claude
    Self-serve now: docs/ops/vendor-settings.md, Turning on Link Claude.
    Owner 2026-12-31 (asked in session): guided session (limits above). Registration terms, if any, are the owner's to accept (^D26).
  - [ ] Ask OpenAI for a website client id ^link-chatgpt who:curt needs:ops start:2027-07-01
    Selected partners only: same page, Link ChatGPT.
    Owner 2026-12-31 (asked in session): Claude and GitHub now; OpenAI, Microsoft and Google from 2027-07-01, or when a user asks.
    First OpenAI pilot (^D29): check Sign in with ChatGPT eligibility; if approved, verify linking and unlinking with test accounts.
- [ ] notjustme.us joins and charges, so it can report spend for each credential (its ^F5 and ^PL1) ^notjustme-spend who:notjustme #external
- [ ] Make every page work well on a phone ([plan](todo/phone_layout.md)) ^phone-layout
  - [x] Shared layout: words, tables as cards, grids, rows, field text ^phone-css needs:js,tests who:claude done:2027-01-01
    Tests: phone.spec.js, html.test.js; details in the plan.
  - [ ] Check every page state at phone width: overflow, broken words, hidden buttons, small targets, zoom ^phone-check needs:js,tests after:phone-css
  - [ ] Dashboard on a phone: a menu button, a one-line account box, and the heading in view after a tap ^phone-nav needs:js,tests after:phone-css
  - [ ] Touch targets of 44 px, and checkbox labels that hold together ^phone-touch needs:js,tests after:phone-css
  - [ ] Approve, consent and gate pages: what is asked and the decision first, technical details after ^phone-decide needs:js,tests after:phone-css
  - [ ] The right keyboard for ids, domains, codes, money and numbers ^phone-keys needs:js,tests
  - [ ] The same in the docs kit, released for the sibling sites ^phone-docs needs:js,docs,tests after:phone-css,phone-touch
  - [ ] Home Screen icon and manifest, and how to get notices on an iPhone ^phone-icon needs:js,docs,tests
  - [ ] Try the phone layout on a real iPhone, with larger text too ^phone-real needs:ops who:curt #local after:phone-nav,phone-touch,phone-decide

## Several approvers and stronger proof of the person

Owner request 2026-12-23. Some actions should need several named approvers, some should need the
person's identity confirmed by someone else, and some should need proof of where the person is.
Circles (B19) are the base. What they could not do on 2026-12-23, beyond what is ticked below: a site's
action policy is met by one gate entry (evaluation.md §3.8), so it cannot ask for two separate proofs.

- [ ] Turn on identity gates in production, when an app makes their receipts ^identity-gates-on who:curt needs:ops after:identity-gates-pilot start:2027-07-01
  Curt chose “Use a verified P2PMFA pilot as the prerequisite.” This task tracks enabling production after the pilot passes.
  Owner 2026-12-31 (asked in session): put off; agents may do the work it waits for before then.
- [ ] P2PMFA ships request-bound receipts and its confirmation flow (its ^identity-receipt and ^identity-screen) ^identity-receipts-p2pmfa who:p2pmfa #external
- [ ] Verify DBA identity gates in a P2PMFA pilot ^identity-gates-pilot who:curt needs:ops after:identity-receipts-p2pmfa start:2027-07-01
  Verify the end-to-end flow accepts a valid receipt and refuses missing, expired, and wrong-request receipts before enabling general production use.
  Owner 2026-12-31 (asked in session): put off; agents may do the work it waits for before then.
- [ ] Ask a confirmer without telling them exactly what the person does ^private-identity-question needs:js,tests,docs
  Today the question (spec/identity-checks.md §1) and its notice give a confirmer the exact action, resource, site and device name, so a controlling relative learns what the person does. Add a private form: the site and one kind from a short fixed list (money, account access, private records, something else), with the rest bound by a salted digest that the confirmer cannot open. A new version string, dba-identity-question/2, and the person who asks sees what the confirmer will see. Why: P2PMFA docs/abuse-analysis-identity.md §3.2. Needed before real use outside one trusting household.

## Ecosystem principles

One task per declared deviation's plan (AGENTS.md, "Deviations"). When a task is done, remove
its deviation from AGENTS.md in the same commit. Plans that finish an existing task are its
parts: `^loss-budget` (L10), `^privacy-final` (L11).

- [ ] Reconcile December 2026 with Cloudflare's invoice, and confirm the reserve held ^invoice-reconcile who:claude start:2027-01-25
  Steps: docs/business/reserve.md (Monthly reconciliation, Quarterly review). Give Claude the figures and it can update reviews.md, RESERVE_HELD and any price
  Owner 2026-12-31 (asked in session): agents do the monthly bookkeeping from one bill the owner downloads (tally ^monthly-bills, from 2027-01-25). Ask the owner before any price changes. Never commit the bill itself.

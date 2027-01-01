# devicebasedauth.org: work: archive

Finished tasks moved from [TASKS.md](TASKS.md) by `tasklines archive`. Their names are not reused there.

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
- [x] Website: dashboard, approvals, consent, developer tools, pricing, docs ^L13
  Playwright in CI; light/dark; phone width
- [x] Publish `@devicebasedauth/verify` and the CLI to npm ^L14 done:2026-12-16
  - [x] Add the LICENSE file both packages name (MIT) who:claude done:2026-12-13
  - [x] Publish `@devicebasedauth/verify`, then the CLI, to npm needs:ops,secrets who:curt #external done:2026-12-16
- [x] Records do not outlive what paid for them ^L15
- [x] Terms, Privacy, acceptable use ^L11 needs:legal who:curt done:2026-12-30
  Drafts with entity placeholders.
  **Left**: legal review; `support@devicebasedauth.org` has no MX record; the Terms still say reviewed terms come before production payments
  - [x] Finalize `frontend/privacy.html` and take down its DRAFT notice ^privacy-final needs:legal who:curt done:2026-12-30
    Owner approved on 2026-12-28 the sentence that people download their data on the Account page and ask us to delete the account; the page stays a draft
    Owner approved 2026-12-30 (hence --force past who:curt): finalized frontend/privacy.html under CONCURRENT VIRTUAL ENTERPRISES LLC with curtcox@gmail.com and effective date 2026-12-30; removed AGENTS.md §10.1/§10.4 deviation.
  Owner approved 2026-12-30 (hence --force past who:curt): finalized frontend/terms.html (version 2026-12-30) and frontend/privacy.html under CONCURRENT VIRTUAL ENTERPRISES LLC with curtcox@gmail.com, removing DRAFT banners and [LEGAL REVIEW] placeholders.

## Soon after launch

- [x] hashbin accepts DBA devices and DBA sign-in ^S2 done:2026-11-27
  Live-checked
- [x] Python and Go verifiers ^S5
  **Owner**: publish to PyPI, tag the Go module
- [x] Publish the Python verifier to PyPI and tag the Go module ^S5-publish needs:ops,secrets who:curt #external done:2026-12-18
- [x] CLI auto-renewal at 2/3 of lifetime ^S7
- [x] Issuer-key compromise recovery ^S9
- [x] Re-sign lists signed by a withdrawn issuer key within the hour, not 12 hours ^resign-withdrawn who:claude needs:js done:2026-12-16
- [x] `?dry_run=1` and balance on billable routes ^S10 who:claude done:2026-12-13
- [x] CLI `dba list` ^S11
- [x] Operation counts checked against the code ^S14
  `src/cost-counts.test.js`
- [x] subetha accepts DBA devices, sign-in and enrollment ^S15 done:2026-11-28
  Live-checked, including a real deposit
- [x] Fix the open Dependabot alerts (cross-spawn critical/high, glob moderate in package-lock.json) ^dependabot who:claude done:2026-12-13
- [x] Publish @devicebasedauth/verify 0.2.0 to npm ^verify-0-2-0 who:curt needs:ops,secrets #external done:2026-12-21
  0.1.0 refuses account.changed events and grants that name where.lists or polygon areas; the version in packages/verify is now 0.2.0, with the CLI's pin. Run npm publish -w packages/verify (docs/ops/deployment.md §6). The CLI itself keeps 0.1.0 on npm until its next release.
  npm answers 0.2.0 for @devicebasedauth/verify (checked 2026-12-20); left for the owner to tick.
  Owner approved in session 2026-12-21; npm serves @devicebasedauth/verify 0.3.0
- [x] CLI keys in the OS secret store or TPM ^S13 needs:ops who:curt done:2026-12-31
  macOS, Linux Secret Service, Windows DPAPI, TPM (attested on Linux).
  **Left**: checks on a Windows PC and a physical Linux TPM
  Owner 2026-12-31 (asked in session): closed; the docs say what was not tried on real hardware. A bug report reopens it. Built; the live hardware checks were not run.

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
- [x] Security email provider and payer ^D9 done:2026-11-21
  Amazon SES; 200 µ$ per email, charged to the account (S8).
- [x] Android Play Integrity ^D10 needs:decide who:curt done:2026-12-15
- [x] Online decision price 12 → 14 µ$ ^D11 done:2026-11-18
  Since raised to 15 by D18.
- [x] Additional gates (master plan §6.4) ^D12 done:2026-11-19
- [x] Paid accounts without Clerk ^D14 done:2026-11-21
- [x] DPoP replay after an account object restarts ^D15 done:2026-11-22
- [x] Network constraints (master plan §3.6) ^D16 done:2026-11-19
- [x] Network constraint prices ^D17 needs:decide who:curt done:2026-12-15
- [x] Month-rollover writes in the cost model ^D18 done:2026-11-27
  Floor correction: reads/tokens 9, decisions/sign-ins 15, issue/rotate 89.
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
- [x] Anthropic and Claude: who pays, connectors, identity ^D24 done:2026-11-29
- [x] OpenAI, ChatGPT and Codex: who pays, plugin, identity ^D27 done:2026-11-29
- [x] Microsoft 365, Teams, Copilot and Azure ^D30 done:2026-11-29
  [Plan](todo/microsoft_integration.md) §2.
- [x] Google Workspace, Gemini, Cloud, Android and Chrome ^D33 done:2026-11-29
  [Plan](todo/google_integration.md) §2.
- [x] Vendor integrations as one programme ^D36 done:2026-11-29
- [x] Family prices for vendor operations ^D37 done:2026-12-01
- [x] Interactive documentation ^D38 done:2026-12-02
  [Plan](todo/interactive_docs.md) §1, §11.
- [x] Operating entity and dormant accounts ^D8 needs:legal,decide who:curt after:llc-formed done:2026-12-30
  Same LLC and Cloudflare account as hashbin and cronly; close zero-balance accounts with no live credentials after 12 months idle, after notice.
  Owner 2026-12-16 (asked in session): build the closure now, switched off until legal approves (^dormant-close)
  - [x] Close dormant accounts: zero balance, no live credentials, 12 idle months, after notice; switched off until D8's legal review ^dormant-close who:claude needs:js done:2026-12-16
  - [x] Let accounts made by paying close when dormant: tally tells DBA whether the account holds any money (yes or no), since their device is the only way to reach it ^dormant-signup-accounts who:curt,claude needs:decide done:2026-12-16
  Owner 2026-12-16 (asked in session): form the LLC first, then fill in the legal pages in its name
  Left: fill in the legal pages in the LLC's name, and have the dormant-account closure reviewed
  Owner approved 2026-12-30 (hence --force past who:curt): legal pages finalized under CONCURRENT VIRTUAL ENTERPRISES LLC with 12-month dormant-account closure wording; enable in production with GitHub var DBA_DORMANT_CLOSURE=on.
- [x] Gate and confirmation prices ^D13 needs:decide who:curt done:2026-12-15
- [x] hashbin.org forms the LLC (its ^L21) ^llc-formed who:hashbin #external done:2026-12-30
  Owner confirmed 2026-12-30 (hence --force past who:hashbin/#external): CONCURRENT VIRTUAL ENTERPRISES LLC exists (same entity as cronly).

## Backlog

- [x] Revocation webhooks to audiences ^B1
- [x] Fleet enrollment tokens (`dbae_`) ^B2
- [x] X.509 client certificates for mTLS ^B3
- [x] Shared replay cache for offline verifiers ^B4
- [x] Customer-supplied issuer CAs ^B6 who:claude done:2026-12-13
  Built; notes in [done/tasks_notes.md](done/tasks_notes.md), plan [done/customer_ca_mtls.md](done/customer_ca_mtls.md).
- [x] File size check with a ratchet ^B8
  (`scripts/check-file-sizes.mjs`); the baseline is empty
- [x] Network constraints ^B10 who:claude done:2026-12-13
  Built; notes in [done/tasks_notes.md](done/tasks_notes.md), plan [done/network_constraints.md](done/network_constraints.md).
- [x] Network constraints follow-ups ^net-followups done:2026-12-13
  - [x] Dashboard editor for site sign-in network rules (addresses and latency; API only today, done/signin_latency.md §8) ^dashboard-editor-for done:2026-12-13
- [x] Update vendored tally client to client-v0.1.1 ^tally-client-0-1-1 needs:js who:claude done:2026-12-13
- [x] Device-signed statements over a caller's digest (G6, for notjustme.us) ([plan](todo/g6_device_statements.md)) ^g6-statements who:claude done:2026-12-15
- [x] Frame 1.6: ask again when the stored credential was revoked ^frame-revoked-reconnect who:claude done:2026-12-15
- [x] Unpaid refresh for subetha.us connectors ^unpaid-refresh who:claude done:2026-12-15
  spec/credential.md §6d; subetha ^mcp-refresh.
- [x] Help on every interactive page, kept by a browser test ^page-help who:claude needs:js done:2026-12-19
- [x] Deleting a gate named by sign-in gates locked them ^deleted-gate-lockout who:claude needs:js done:2026-12-19
- [x] Provider links form sent kinds the Anthropic and OpenAI adapters refuse ^link-kinds-mismatch who:claude needs:js done:2026-12-19
- [x] Approval and consent pages let a dashboard device confirm it is you ^approve-reverify needs:js,tests who:claude done:2026-12-18
- [x] Every error a page shows says how to fix it, or links to a docs entry that does ^error-docs needs:js,docs,tests who:claude done:2026-12-18
- [x] Offer hashbin:aliases:share ^hashbin-aliases-share who:claude done:2026-12-19
  Seed v24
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
- [x] Upgrade development, CI and deploys from Node 22 to Node 26 ^node-26 needs:js,tests due:2027-04-30 who:claude done:2026-12-22
  Node 22 is end of life on 2027-04-30. Change node-version in .github/workflows/, .devcontainer/devcontainer.json and AGENTS.md; decide separately whether the published packages (packages/verify, packages/cli) keep supporting Node 22+. Local unit, lint and browser tests passed on 26.15.1 on 2026-12-22
  Workflows, npm publishing, dev container and engines on 26 (f1f9b0f0); CI run 51063428229 and the production deploy passed on it. Published packages keep Node 22+, tested by the node-22 CI job
- [x] Update wrangler, vitest, vite and Playwright to their current minor versions ^tool-minors needs:js,tests who:claude done:2026-12-22
  Owner chose this in session 2026-12-22
  wrangler 4.176.2, vitest 5.1.2, vite 8.4.5, Playwright 1.66.1; unit, browser, samples, examples and conformance suites passed locally on Node 26
- [x] Update the GitHub Actions the workflows use to current major versions ^actions-majors needs:js,tests who:claude done:2026-12-22
  Owner chose this in session 2026-12-22
  CI, deploy and joined-stack passed on the new majors (runs 51068052547, 51068052553); the npm and PyPI publish workflows run only at a release and are not yet exercised
- [x] Move @clerk/backend from 2 to 3 ^clerk-backend-3 needs:js,tests who:claude done:2026-12-22
  Owner chose this in session 2026-12-22
  3.41.0; tokens without azp or a session category are now refused; src/providers/sign-in/clerk.test.js runs Clerk's real verifier. A live Clerk sign-in was not tried
- [x] "Report a problem": send a diagnostic log through SubEtha ^diagnostics needs:tests who:claude after:diag-ready done:2026-12-23
  Owner decisions 2026-12-22. An app sends a log only when the person agrees: they press "Report a problem", or accept the offer made after an error. They see exactly what will be sent first. Tokens, keys and message contents are always removed. Reports are encrypted on the sender's device; only the topic's owner, and agents the owner gives a read-only key, can read them. Everyone can report, signed in or not. An unpaid user can send 5 reports an hour and 20 a day from one device; a report sent in parts counts once.
  Use SubEtha's diagnostics client, with this app's topic in its configuration (none in a fork until its owner sets one), and record this app's own steps and errors. Cover sign-in, sign-up, approval, consent, recovery and pairing, and the CLI. Never record credentials, enrollment tickets, recovery codes, passkey data or anything in an address's fragment. The page must not load SubEtha code from another origin. Test that reporting works signed out, that planted secrets are removed, and that nothing is sent without agreement. Disclose it where the app says what it sends.
  Claimed with --force: ^diag-ready is another project's to tick, and its client is live at https://subetha.us/sdk/v0.1.0/reports.js.
  "Report a problem" is on the dashboard, sign-up, approval, consent, recovery, pairing, email-link and gate pages (frontend/js/problem-reports.js) and in the CLI (dba report, and an offer after a command breaks at a terminal). SubEtha's client v0.1.0 is vendored and pinned by its hash. Off until PROBLEM_REPORTS holds a topic, public key and days. Tests: frontend/tests/problem-reports.spec.js opens the sealed report signed out and finds none of the planted credential, enrollment ticket, recovery and pairing codes, passkey data or fragments; packages/cli/problem-recorder.test.js checks every route. Disclosed in /docs/problem-reports.html and the draft privacy policy. **Left for the owner**: make the topic with `subetha reports init @you/dba-reports` and set the GitHub variable DBA_PROBLEM_REPORTS (docs/ops/deployment.md §7a); the CLI's part ships with the next npm release (0.3.0).
- [x] Move ESLint from 8 (no longer updated) to 10 and the flat config ^eslint-10 needs:js,tests who:claude done:2026-12-22
  Owner chose this in session 2026-12-22
  eslint.config.js lints the same files as before; complexity over 20 recorded in the ratchet (^complexity-recount); no-useless-assignment off by choice
- [x] Bring the functions ESLint 10 counts over complexity 20 back under it (50 functions, 163 over, in scripts/lint-baseline.json) ^complexity-recount needs:js,tests after:eslint-10 who:claude done:2026-12-24
  ESLint 9+ counts ?. and default values; the code did not change. Largest: links.js op_verify_link, routes.js trimGithubEvent, openai-usage.js fetchOpenaiUsage (30 each)
  2026-12-22: 34 of 50 done. The 16 left are in released code (verify, cli, frame, docs kit), where any edit needs a new release; shrink each with that package's next release
  Waits for the next release of verify, cli, the frame and the docs kit
  2026-12-24: cli 0.3.0 is not on npm yet, so its 8 files can shrink now; verify, the frame and the docs kit still wait
  Owner 2026-12-24: release verify 0.3.1, frame 1.9 and docs kit 1.0.14 for these now
  All 50 functions under the limit; every lint baseline is empty. verify 0.3.1, frame 1.9, docs kit 1.0.14. Old and new code compared on 300,000 random inputs. npm publish of verify 0.3.1 and cli 0.3.0 waits on ^ra-release
- [x] Let an app that adds sign-in scopes connect to a site ^app-sign-in-scopes who:claude needs:js,tests done:2026-12-26
  Owner request 2026-12-26: ChatGPT asked a registered site for openid, email and offline_access beside the site's own actions, and email was refused with invalid_scope on the consent page, where the app never hears of it. ChatGPT asks for the OpenID scopes discovery lists, and /.well-known/openid-configuration lists email. They are now left out (actionScopes). The token answer names what was granted, and a refresh token comes either way. Every site had this, the built-in ones too.
- [x] Link Google and GitHub through the site's own sign-in, and fix what would have broken Claude ^link-by-sign-in who:claude needs:js,tests,docs done:2026-12-27
  src/services/identity-from-sign-in.js, claude-oauth.js; tests beside them and in frontend/js/dashboard-identities.test.js
- [x] Claude's auto-connect setup is refused for every site but DBA itself ^ema-any-site who:claude needs:js,tests done:2026-12-27
  Owner request 2026-12-26: a connection to a registered site failed with invalid_scope. We advertise `ema_issuer:manage`, so Claude shows Connect in its auto-connect setup and asks for that scope alone, with the site's MCP URL as resource (claude.com/docs/connectors/building/enterprise-managed-auth). connectorTarget (src/api/oidc.js) takes it only for our own resource. The ordinary Connect is not affected.
  Take it for any connector resource, from Claude's client and exact redirect only, as a setup consent and not a connector. Return ema_setup_endpoint in the token response, without a refresh token: today it is only in the metadata. exchangeIdJag must find registered audiences too, not only built-in sites. Until then, stop advertising the scope. Refuse a bad scope back to the app (RFC 6749 §4.1.2.1), not with a list of every action. Test a built-in and a registered site; src/ema-setup.test.js expects the refusal.
  Any connector's MCP URL, the scope alone; five-minute token, no refresh, ema_setup_endpoint; bad scopes go back to the app. ema-setup.test.js, authorize.test.js. Live check: live-checks.md 2.5
- [x] Finish the rest of Anthropic's auto-connect checklist ^ema-checklist who:claude needs:js,tests done:2026-12-27
  Setup replaces the trusted issuers (audited, claims released), issuer_in_use and access_denied with error_description, resource lists and spelling, jti kept through the clock skew, one-element aud. src/ema-setup.test.js, src/assertion-exchange.test.js, src/cost-counts-issuers.test.js
- [x] Show trusted sign-in issuers on the dashboard, with a way to stop trusting one ^issuers-page who:claude needs:js,tests done:2026-12-27
  Account page, #issuers: lists trusted issuers, stops trusting one, adds one by hand; the notice opens it. frontend/js/dashboard-issuers.test.js; seen at desktop and phone width
- [x] Shown on the pages but not working, or missing: found by reading every page against the server ^ui-gaps needs:js,tests,docs done:2026-12-27
  Owner request 2026-12-27: build what the pages show and the service does not do yet, before new features. Production's flags and settings were compared with each page that day
  - [x] Offer email recovery and a security address only where the server sends email ^ui-email who:claude needs:js,tests done:2026-12-27
    Production sends none, yet Recover, sign-up, the Account page and a site's consent page offer it, and Recover then says a link is on its way
    Recover, sign-up, Account, consent page and docs follow security_email; POST /recover via email answers 503 email_unavailable. deployment.md §3a step 6 says what to take out of the docs once SES is on
  - [x] Show and stop site events when balance sharing is off ^ui-events-stop who:claude needs:js,tests done:2026-12-27
    They keep running and costing; dashboard-sites.js shows them only while sharing is active
    frontend/js/dashboard-sites.test.js
  - [x] Rename a role and change how many devices may hold it ^ui-role-edit who:claude needs:js,tests done:2026-12-27
    PUT /api/v1/roles/:id takes both; the page speaks of renaming and has no form
    Name and size form; it sends the members as they are when saved. dashboard-roles.test.js
  - [x] Name every price on the pricing page ^ui-price-names who:claude needs:js,tests done:2026-12-27
    37 of 48 rows show an internal name; say which belong to features that are off, and fail a test for a price without a name
    All 48 named, the landing page keeps to the everyday ones, and those behind flags that are off say Not offered yet. prices.test.js
  - [x] My circle no longer says Development preview ^ui-circle-text who:claude needs:js,tests done:2026-12-27
    On in production since 2026-12-17
    Removed
  - [x] Download my data on the Account page ^ui-export who:claude needs:js,tests done:2026-12-27
    GET /api/v1/export works for the dashboard; the privacy page says to ask us
    Reads every page, joins them (spec/account-export.md, As one file) and goes on from a failed page without paying twice. dashboard-export.test.js
  - [x] Offer every scope an API key may have ^ui-key-scopes who:claude needs:js,tests done:2026-12-27
    dashboard-api-access.js has a hand-written list of 11; the server decides (KEY_SCOPES)
    From the service's public catalog; the common 11 first, the rest under More scopes. dashboard-api-access.test.js holds it to KEY_SCOPES
  - [x] Offer no choice that this server refuses ^ui-off-choices who:claude needs:js,tests done:2026-12-27
    GitHub, Microsoft and Google site events, gate kinds in a site's policy, the Gmail topic of a Google link, Require ZDR/HIPAA and the grant builder's linked payer
    publicConfig says model_payers, gmail_routes and gate_kinds; events come from availableEvents. Gate kinds in a site's policy follow with ui-multi-approval
  - [x] Edit a registered site on the dashboard ^ui-site-edit who:claude needs:js,tests done:2026-12-27
    PATCH /api/v1/audiences/:name takes the description, catalog and redirect addresses; the page only shows them
    dashboard-site-record.js: sends only what differs, keeps each action's gates, charges nothing when nothing changed. dashboard-audiences.test.js, dashboard.spec.js
  - [x] Ask for several approvals in a site's policy from the dashboard ^ui-multi-approval who:claude needs:js,tests done:2026-12-27
    gates.all, up to three; the page sends owners to the command line
    dashboard-site-policies.js: up to three separate approvals per action, naming only the gate kinds this server has
  Every page was read against the server's flags; the GitHub guide and two concept pages now also say what is not on yet (data-until, not-yet.js)
- [x] SubEtha releases its diagnostics client (its ^diag-client) ^diag-ready who:subetha #external done:2026-12-27
  SubEtha's client is on its main and live, 2026-12-23.
  Finished in subetha as ^diag-client on 2026-12-23 (tasklines audit --fix)
- [x] Work on these tasks from Claude Code cloud sessions ^cloud-sessions done:2026-12-28
  Owner request 2026-12-25. What cloud machines have, checked that day: https://code.claude.com/docs/en/cloud-environments.md (Ubuntu 24.04, 4 CPUs, 16 GB)
  - [x] Cloud setup script: Node 26, npm ci, test browsers, Python packages ^cloud-setup who:claude needs:js,tests done:2026-12-25
  - [x] Create the cloud environment and connect GitHub to it ^cloud-env who:curt needs:ops after:cloud-setup done:2026-12-28
    At claude.ai/code: use the script of ^cloud-setup, and add Playwright's download host (cdn.playwright.dev) to the allowed domains, which the default list lacks. No production secrets: the tests need none
    Steps, ready to paste: [cloud-sessions.md](docs/ops/cloud-sessions.md). Push ^cloud-setup's commit first
    Owner said to tick it, 2026-12-28: a cloud session runs in it with GitHub connected
  - [x] Decide: may a cloud session push to main, which deploys, or only open pull requests? ^cloud-push who:curt needs:decide done:2026-12-27
    AGENTS.md says push to main; main has no protection and the cloud does not limit branches. Recommended: a branch and a pull request, except changes to TASKS.md alone, which do not deploy. A GitHub ruleset would enforce it, but for local pushes too
    Owner, 2026-12-27: "keep pushing to main"
  - [x] Run every check in one cloud session, and fix what fails there ^cloud-try who:claude needs:js,tests after:cloud-env done:2026-12-27
    lint, file sizes, npm test, test:conformance, test:e2e (Chromium and WebKit), test:samples, Python and Go. Record times and what cannot run. Watch: package-lock.json resolves todo over git+ssh; commands stop after 10 minutes in the foreground
    Started before ^cloud-env was ticked (hence --force): the owner opened a session on an existing environment, allowed cdn.playwright.dev and approved the setup script on 2026-12-26
    All pass in a cloud session: times, and what cannot run (iOS sample, OS keychain, joined stack), are in docs/ops/cloud-sessions.md
  - [x] Joined stack and sibling changes from a cloud session ^cloud-joined who:claude needs:js,tests,docs after:cloud-try done:2026-12-27
    Changed responses need the joined examples recorded, and that needs hashbin, cronly and subetha. All are public, so cloning should work; test whether scripts/sibling.mjs push can write to them. With several repositories in a session its SessionStart hooks do not run
    test:joined --strict passes here in 7 minutes with clones made by sibling.mjs, once the port check stopped calling a missing ::1 occupied (scripts/unused-port.mjs); pushing works after add_repo with push access (dry run on cronly). docs/ops/cloud-sessions.md
  - [x] AGENTS.md: how to work from the cloud, and which tasks cannot be done there ^cloud-guide who:claude needs:docs after:cloud-try,cloud-push done:2026-12-27
    Push the claim at once, so that two sessions do not take one task. gh pr and gh issue fail there (no GraphQL); gh api works. Push before stopping: an idle machine can be reclaimed. Mark tasks needing a Mac, a phone, Bluetooth or secrets
    AGENTS.md "Working from a Claude Code cloud session"; tasks that need hardware or the owner's checkouts carry #local
  All six parts are finished
- [x] Choose how the browser SDK may grow: its bundle has 130 bytes left of 64 KiB ^sdk-room who:curt needs:decide done:2026-12-28
  It is minified already. Either raise the limit in scripts/check-file-sizes.mjs, or serve device-to-device (peer.js, message.js, server-net.js; about 8 KB) as a second file, which changes how sites load it
  Owner 2026-12-28: raise it. 80 KiB, still one file under one SRI hash
- [x] Let the gateway offer hashbin's register_app ^gateway-register-app who:curt,claude needs:decide done:2026-12-28
  hashbin takes it only from a grant whose owner named the app's origins (its app_origins caveat), which a DBA grant cannot carry yet. Proposal: the grant's resources name the origins; hashbin then reads them there and lifts its refusal (EXPLICIT_GRANT_SCOPES). Needs a change in hashbin.org too
  Owner 2026-12-28: make it work
  Owner asked for it 2026-12-28 (hence --force). A grant of hashbin:apps:register names its websites as resources (src/services/app-websites.js; hashbin e888893 src/auth/dba-app-origins.js); asked for on the consent page, the agent key form and by dba agent-key --website; the joined vendors check registers an app, retries it, and is refused elsewhere
- [x] Name the session in sign-in tokens, and send an event when a sign-in is revoked ^session-events needs:js,docs,tests who:claude done:2026-12-30
  Asked for by subetha (its ^md-dba-session): it cannot end a console session when the device behind it is revoked, because the token names only the account. Done when a site can match a revoked sign-in to its own session.
  Device-backed OIDC sign-ins (dba:session and device-sign-in) emit a site-scoped sid (id_token, access_token, /oauth/userinfo, discovery); revoking the credential sends signed sessions.revoked ({ sid, sub, revoked_at }) to up to 32 recent sites on their revocation_webhook. @devicebasedauth/verify (0.3.2), spec/events.md §5b, spec/vectors/events.json, and login_timed floor (22 µ$, owner decision 2026-12-30) updated. Tests: session-events.test.js, events.test.js, cost-counts-sign-in.test.js.
- [x] Device attestation in `device.attestation` ^B5 needs:ops who:curt done:2026-12-31
  required by grants (`require.attestation`, `verified_boot`, `app_ids`) and checked offline by all three verifiers: Android Key Attestation, Apple App Attest, TPM 2.0 (Microsoft AIK or EK credential activation).
  **Left**: live checks on a real Android phone, iPhone app, Windows PC and physical TPM; Play Integrity waits on D10
  Owner 2026-12-31 (asked in session): closed; the docs say what was not tried on real hardware. A bug report reopens it. Built; the live hardware checks were not run.
- [x] Pending enrollment and confirmation windows; additional gates ^B7 needs:ops after:D13 who:curt done:2026-12-31
  Pending enrollment/confirmation windows default to 15 minutes and support user preferences up to 96 hours (agent launch work explicitly requests 96 hours; owner request 2026-12-12), with saved CLI enrollment resumption and long decision receipt retention; browser SDK 1.6.1 forwards its selected timeout to the server for enrollment and confirmation; issued confirmation validity and automatic-allow deadlines retain their policies.
  Additional gates ([done/additional_gates.md](done/additional_gates.md)): `require.gates`; kinds owner, device, TOTP, passkey, webhook, Duo, Okta Verify, `group` (B17) and `digital_credential` (B16, behind `google_digital_credentials`); sign-in gates with recovery codes; periodic confirmation; audience policies.
  **Left**: live checks with a real Duo application, Okta org, phone TOTP app and Wallet mDL
  Owner 2026-12-31 (asked in session): closed; the docs say what was not tried on real hardware. A bug report reopens it. Built; the live hardware checks were not run.
- [x] Compare two signed-in devices by scanning, and end up in one account ^unify-devices needs:js,tests who:claude done:2026-12-31
  Owner request 2026-12-31: with two devices in hand, both signed in, and one camera, a person can quickly get them into one account or learn why they cannot. Today the camera view refuses the other code, and the link joins whichever account showed it.
  Built: /pair.html on both, read one with the other; compare and invite routes, pair-compare.js, pair-neither.js, spec/pairing.md 4.1-4.2, docs accounts.html#two-accounts. A real camera is check 2 step 4 of docs/ops/device-checks.md (^md-real-devices). openapi.json was at its size limit: routes for anyone signed in now inherit the default security.
  Evidence: src/pairing.test.js, pair-compare.test.js, compare-accounts.spec.js in Chromium and WebKit at phone size.
- [x] Approve with a passkey that is on another device, instead of a dead end ^passkey-elsewhere who:claude needs:js,tests done:2027-01-01
  Owner report 2027-01-01: "Approve with your passkey" on the phone leads to the system sheet with only Scan QR Code and Use Security Key, because the passkey is not on that phone: "it is just a dead end".
  Built: the pairing page asks where the passkey is; POST /pairings/ask lets the new device answer with its own; dashboard, recovery and approval pages show a QR code and link for the device that has it. spec/pairing.md 2.1, docs accounts.html#passkey-elsewhere. Evidence: src/pairing.test.js, pair.test.js, passkey-elsewhere.spec.js in Chromium and WebKit. Real iPhone: check 2 step 5 of device-checks.md (^md-real-devices).
- [x] Lessons from the 2026-12-20 sibling pushes: fix what went wrong, and add tools that flag it ^push-lessons done:2026-12-30
  Finished parts' notes: [done/tasks_notes_2.md](done/tasks_notes_2.md); why: [docs/ops/build-guards.md](docs/ops/build-guards.md)
  - [x] Bring ~/me/hashbin.org, subetha and cronly up to date with GitHub main; push or drop cronly's local unpushed commit 27aafb4 (sdk-versions claim) ^local-siblings-sync who:curt #local done:2026-12-30
    2026-12-30: checked ~/me/hashbin.org (ca3c221), ~/me/subetha (f3ce05c), and ~/me/cronly (5691aff) — all three are clean and match origin/main with no unpushed local commits; ready for Curt to tick.
    Owner approved ticking 2026-12-30 (hence --force past who:curt).
  All parts finished; archived.

## Ecosystem principles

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
- [x] Offer cronly:account in the cronly catalog, as cronly.org's setup file has since 2026-12-21 (the deploy check fails without it) ^cronly-account-scope needs:js who:claude done:2026-12-21
  Seed v27
- [x] Third paydown of the lint baseline: the Worker (src/) to zero first, then packages/verify and the CLI ^debt-paydown-3 needs:js,tests who:claude done:2026-12-21
- [x] Pay down the lint baseline in the frontend pages: split the functions over the limits, share copied code ^debt-paydown-4 needs:js,tests who:claude done:2026-12-21
- [x] Fifth paydown of the lint baseline: scripts, the Apps Script client, the Looker Studio connector and the conformance export (none needs a release) ^debt-paydown-5 needs:js,tests who:claude done:2026-12-21
- [x] Offer subetha:tokens:write (gated, never fail-open) in the subetha catalog, as subetha.us's setup file has since 2026-12-21 (the deploy check fails without it) ^subetha-tokens-scope needs:js done:2026-12-21
  Seed v30. Found uncommitted in the working tree; matches subetha.us's live setup file exactly, gates included
- [x] Sixth paydown of the lint baseline: the embeddable frame and the docs kit, each with a new release ^frame-docs-kit-release needs:js,tests who:claude done:2026-12-21
- [x] Seventh paydown of the lint baseline: one device-key module for the Chrome extension, Office add-in and SPFx web parts, copied into each ^device-key-copies needs:js,tests who:claude done:2026-12-21
  packages/device-key/device-key.js, copied beside the extension, add-in and SPFx cores (scripts/sync-device-key.mjs, drift test); old vs new cores agree on 80,000 random calls against fake servers. Every lint baseline count is now 0
- [x] Keep the mcp-tools example's transcript under its 64 KiB limit as tools are added ^mcp-tools-transcript-size needs:js,docs who:claude done:2026-12-21
  At 65440 of 65536 bytes after ^enrollment-token-requests: the whole tools/list answer is recorded. Choose between MCP tools/list pagination, a narrower listing in the example, or splitting it; don't raise the limit.
  example.json omits (inputSchema, description, _meta) leaves them out of the recording like varies; transcript 65440 → 30480 bytes, about 300 B per added tool
- [x] Keep auth, durable-objects and providers from importing src/api, with a lint rule ^no-api-reverse-imports needs:js,tests who:claude done:2026-12-21
  Moved emailHash, PROVENANCE_SITE, cleanRedirectUri and MCP token auth out of src/api/; ESLint forbids src/api imports from lower layers
- [x] Break the 7 import cycles in src/ and frontend/js/, and guard against new cycles ^no-import-cycles needs:js,tests after:no-api-reverse-imports who:claude done:2026-12-21
  Extracted x509-verify.js, identity-key.js, provider-ids.js, google-call.js; moved shared AccountDO helpers and dashboard takeoverWarning; scripts/import-cycles.test.js keeps cycles at 0
- [x] Provider links: build what the page offers but cannot do ^provider-links-real who:claude needs:js,tests,docs done:2026-12-27
  The form offers only vendors the server can link; Anthropic, OpenAI, Twilio and ElevenLabs links fixed against their docs and SDKs (Anthropic takes its rule id at the first Verify); GitHub and group sync hidden while off. Not yet tried live: docs/ops/live-checks.md 2.3
- [x] Say in the docs what has not been tried on real hardware: CLI keys on a Windows PC and a physical Linux TPM; attestation on Android, iPhone, Windows and TPM; Duo, Okta, phone TOTP and Wallet gates; dba peer --ble ^untested-hardware who:claude needs:docs done:2026-12-31
  Owner 2026-12-31 (asked in session): closed; the docs say what was not tried on real hardware. A bug report reopens it.
  Done 2026-12-31: README.md, "Not tried on real hardware".

## Several approvers and stronger proof of the person

- [x] Several named approvers, and identity confirmed by more than one party ^multi-party done:2026-12-27
  - [x] Write the plan: rules, formats, prices and failure cases, in todo/multi_party.md ^mp-plan needs:docs who:claude done:2026-12-25
  - [x] More than one circle per account ^mp-circles needs:js,tests,docs after:mp-plan who:claude done:2026-12-27
    Up to 8 per account; src/circle-several.test.js, frontend/js/dashboard-circle.test.js, docs/gates.html#circles; e2e 255 passed
  - [x] Let a circle count votes instead of giving each member a veto ^mp-votes needs:js,tests,docs after:mp-plan who:claude done:2026-12-27
    on_deny vote: src/circle-votes.test.js (15 tests), spec/circles.md Refusals; unit, samples, conformance and e2e pass
  - [x] Let the owner be one of the counted approvers ^mp-owner-vote needs:js,tests,docs after:mp-plan who:claude done:2026-12-27
    owner_votes on a circle; Approvals page vote with a passkey; spec/circles.md 'The owner's vote'; src/circle-owner-vote.test.js
  - [x] Members that are software agents, shown as agents ^mp-agent-members needs:js,tests,docs after:mp-plan who:claude done:2026-12-27
    as person/agent stated by both sides, min_people; spec/circles.md 'People and agents'; src/circle-people.test.js
  - [x] Let a site's action policy require several separate entries ^mp-policy-all needs:js,python,tests,docs after:mp-plan who:claude done:2026-12-27
    gates.all in a site's catalog; spec/evaluation.md §3.8 with vectors in JS, Python and Go; src/gate-policy.test.js; frontend/docs/gates.html#site-policy
  - [x] Say in each decision which gate passed, by whom and by what rule ^mp-decision-evidence needs:js,tests,docs after:mp-plan who:claude done:2026-12-27
    gates[] of an allowed decision: gate, rule, as, against, times, requirement; spec/credential.md §8; src/decision-evidence.test.js; two conformance cases
  - [x] A gate that another person answers with "I checked, it is them" ^mp-identity-gate needs:js,tests,docs after:mp-plan,mp-circles who:claude done:2026-12-27
    Confirming who someone is differs from approving what they do, so it is its own gate and its own question. The answer says how it was checked (in person, a call back with word codes) and when, covers one exact request, and expires in minutes. "Not them" and "something is wrong" both refuse. Someone who only approves cannot be counted as having checked.
    The signed receipt comes from P2PMFA (`^identity-receipt` there); its spec says today's signed yes is not a gate answer, so this needs the new format.
    Owner, 2026-12-27: "Write the receipt format here"; P2PMFA adopts it
    Engine, receipt, page, CLI, MCP, three verifiers; off in production (flag identity_gates). src/identity-gates.test.js, frontend/js/dashboard-identity.test.js, packages/cli/invites.test.js, e2e 255 of 256, the pairing one passed 5 of 5 alone
  - [x] Signed evidence in a webhook gate's answer, for proof of place ^mp-gate-evidence needs:js,tests,docs after:mp-plan who:claude done:2026-12-27
    evidence in a webhook answer, dba-gate-evidence+jwt; spec/events.md §6; verifyGateEvidence; src/gate-evidence.test.js; gates.webhook.evidence
  - [x] Let a site ask for more proof on one request ^mp-extra-gates needs:js,tests,docs after:mp-plan,mp-policy-all who:claude done:2026-12-27
    POST /api/v1/authorize takes extra_gates, which only add; each is a request of its own, paid by the site that asks; the three verifiers refuse an allow that does not echo them. src/extra-gates.test.js and conformance case gates.extra; unit, stack, 255 browser, Go and Python tests pass
  - [x] Tests of the ways round it ^mp-abuse-tests needs:js,tests after:mp-votes,mp-owner-vote,mp-agent-members,mp-policy-all,mp-identity-gate,mp-extra-gates who:claude done:2026-12-27
    Two accounts under one owner; one approver answering twice; replaying an answer on a changed request; a taken-over owner account rewriting a circle; the approvers out of reach; an agent talked into approving by text in the request.
    src/multi-party-abuse.test.js, a test for each row of done/multi_party.md §10; docs/samples/joined-circle.mjs on the real Hashbin
  - [x] Answer the six questions of the multi-party plan (todo/multi_party.md §11), or let its assumed answers stand ^mp-answers who:curt needs:decide done:2026-12-25
    Owner, 2026-12-25: "The assumed answers stand"
  All 12 parts; plan in done/multi_party.md, rules in spec/circles.md and spec/identity-checks.md
- [x] Tell the owner of every confirmed identity check, as well as of a refusal ^identity-yes-notice needs:js,tests,docs who:claude done:2027-01-01
  group-invites.js alerts the owner when a confirmer refuses, and says nothing on a yes. Someone who lives with the owner can use their unlocked phone and confirm it from their own, unnoticed. Same push and email as a refusal, naming who confirmed, how and for what. Why: P2PMFA docs/abuse-analysis-identity.md §3.5.
  confirmedNotice in identity-checks.js: push and email to the owner for each yes, naming the member as the owner calls them, the method, the action, the site and the device. Spec, gates page and a test.

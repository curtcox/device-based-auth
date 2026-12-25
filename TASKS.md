# devicebasedauth.org: work

The work list for this repository, in [Tasklines](https://github.com/curtcox/todo/blob/155fd140095286e1449c6c540c756ec7cb3953a2c71e76383761b6376a044c03/docs/formats/tasklines.md):
the source of truth for project status, together with the [finished task archive](TASKS-done.md).
Agents: see "Work tracking" in [AGENTS.md](AGENTS.md).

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

## Soon after launch

- [/] cronly accepts DBA devices and DBA sign-in ^S1 needs:ops who:curt
  Deployed with revocation webhooks and shared replay cache.
  **Left**: live link/sign-in/revoke check (deferred by the owner after Clerk refused their sign-in; don't switch accounts without permission).
  [Rollout](integrations/README.md)
- [ ] Recalibrate prices from a month of measured costs ^S3 needs:decide who:curt
  2026-12-18: the public books have 2 measured days in December and no earlier measured month. Wait for a full month of data.
- [/] Mobile samples (iOS Secure Enclave, Android Keystore) ^S4 needs:ops who:curt
  Run in CI on a JVM and a macOS simulator build.
  **Left**: run on a real iPhone and Android phone
- [ ] Issuer signing keys in an external KMS/HSM ^S6 needs:ops who:curt #external
- [/] Recent re-authentication for sensitive changes; issuance notices ^S8 needs:ops who:curt #external
  Web Push and SES email built.
  **Left**: SES domain, IAM key and variables (deployment.md §3a); live checks
- [/] MCP server protected by OAuth ^S12 needs:ops who:curt
  **Left**: live check with a real MCP client
  2026-12-16: Claude Code calls production /mcp tools (whoami, docs_search, quote) with an API key; the OAuth consent, revoke and step-up steps (live-checks.md §1.1) are still unchecked
  2026-12-18: production MCP protected-resource discovery advertises the correct resource and authorization server; consent, revocation and step-up still need the live client.
- [/] CLI keys in the OS secret store or TPM ^S13 needs:ops who:curt
  macOS, Linux Secret Service, Windows DPAPI, TPM (attested on Linux).
  **Left**: checks on a Windows PC and a physical Linux TPM
- [/] Embeddable frame for static apps ([spec](spec/frame.md)) ^S16 needs:ops who:curt
  Deployed releases: 1.2, 1.3 (B19 circle-policy read), 1.4 (durable gate requests, B20 FK1), 1.5 (both) and 1.6 (asks again after a revocation), each at `/frame/v<release>/`.
  **Left**: live check with a real embedder on cronly or subetha

## Decisions

- [ ] Operating entity and dormant accounts ^D8 needs:legal,decide who:curt
  Same LLC and Cloudflare account as hashbin and cronly; close zero-balance accounts with no live credentials after 12 months idle, after notice.
  Owner 2026-12-16 (asked in session): build the closure now, switched off until legal approves (^dormant-close)
  - [x] Close dormant accounts: zero balance, no live credentials, 12 idle months, after notice; switched off until D8's legal review ^dormant-close who:claude needs:js done:2026-12-16
  - [x] Let accounts made by paying close when dormant: tally tells DBA whether the account holds any money (yes or no), since their device is the only way to reach it ^dormant-signup-accounts who:curt,claude needs:decide done:2026-12-16
    Owner 2026-12-16 (asked in session): tally may tell DBA whether an account holds any money, yes or no; build it, still switched off until D8's legal review
  Owner 2026-12-16 (asked in session): form the LLC first, then fill in the legal pages in its name
- [x] Gate and confirmation prices ^D13 needs:decide who:curt done:2026-12-15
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
- [ ] GitHub App registration, partner programme, terms ^D23 needs:ops,legal,decide who:curt #external
  App name, owning org and permissions; free Marketplace listing; secret scanning partner programme; Terms/Privacy for GitHub data on all four sites.
- [ ] Anthropic registrations and terms ^D26 needs:ops,legal,decide who:curt #external
  Operator Claude organization, the OAuth app and Linked Billing beta terms, directory submissions, Terms/Privacy on all four sites.
- [ ] OpenAI registrations and terms ^D29 needs:ops,legal,decide who:curt #external
  Operator organization with a hard spend limit; WIF custom issuer enablement; Plugin Directory submission; Sign in with ChatGPT trial; legal review of the operator-paid broker against the no-reselling clause; Terms/Privacy.
- [ ] Microsoft registrations and terms ^D32 needs:ops,legal,decide who:curt #external
  Operator tenant and app, publisher verification, Publisher Attestation, store and Marketplace (list-only) submissions, Azure Bot and subscription, certified connector, External MFA provider, Terms/Privacy.
- [ ] Google registrations and terms ^D35 needs:ops,legal,decide who:curt #external
  Operator Cloud organization and projects, brand and sensitive-scope verification, RISC receiver, Marketplace/Chrome Web Store/Gemini listings, Wallet relying party, Android developer verification, Terms/Privacy under Google's Limited Use rules.

## Backlog

- [/] Device attestation in `device.attestation` ^B5 needs:ops who:curt
  required by grants (`require.attestation`, `verified_boot`, `app_ids`) and checked offline by all three verifiers: Android Key Attestation, Apple App Attest, TPM 2.0 (Microsoft AIK or EK credential activation).
  **Left**: live checks on a real Android phone, iPhone app, Windows PC and physical TPM; Play Integrity waits on D10
- [/] Pending enrollment and confirmation windows; additional gates ^B7 needs:ops after:D13 who:curt
  Pending enrollment/confirmation windows default to 15 minutes and support user preferences up to 96 hours (agent launch work explicitly requests 96 hours; owner request 2026-12-12), with saved CLI enrollment resumption and long decision receipt retention; browser SDK 1.6.1 forwards its selected timeout to the server for enrollment and confirmation; issued confirmation validity and automatic-allow deadlines retain their policies.
  Additional gates ([done/additional_gates.md](done/additional_gates.md)): `require.gates`; kinds owner, device, TOTP, passkey, webhook, Duo, Okta Verify, `group` (B17) and `digital_credential` (B16, behind `google_digital_credentials`); sign-in gates with recovery codes; periodic confirmation; audience policies.
  **Left**: live checks with a real Duo application, Okta org, phone TOTP app and Wallet mDL
- [ ] SubEtha releases its diagnostics client (its ^diag-client) ^diag-ready who:subetha #external
  SubEtha's client is on its main and live, 2026-12-23.
- [ ] Add a device by pointing it at one you have ^pair-devices
  Owner request 2026-12-22: "I have two personal devices that are in the same room on the same network. I should be able to use that fact to make this process easier. If nothing else, I should be able to point their screens and cameras at each other." The new device joins the account of the signed-in one. Owner decision: scanning only starts it; the signed-in device names the new one and asks for the passkey, or a plain Approve when the account has none.
  - [x] Design pairing in both directions ^pair-design needs:docs who:claude done:2026-12-22
    Either screen can show the code and either camera can read it, since a computer may have no camera. It must work inside an app opened from the Home Screen on iPhone: that keeps its own sign-in, and the phone's Camera app opens Safari instead, so scan from within the page or show the code there. A short typed code for when no camera works. Codes are single use and last about two minutes. Cover a photographed code, a code sent by a stranger to be approved (the approver sees who is asking, and what it will be able to do), and a device already in another account. Reuse the enrollment and approval that exist, and spec/local-channels.md where it fits. Update the threat model.
    spec/pairing.md: both directions, the Home Screen app, typed codes, who may approve and the threats. (2026-12-22)
  - [x] Pair by code: server and SDK ^pair-core needs:js,tests who:claude after:pair-design done:2026-12-22
    Tests: used twice, expired, approved by the wrong account, refused, approved while the new device is offline, and rate limits on guessing the typed code.
    src/api/pairing.js, one object per code; src/pairing.test.js. The SDK needed no change: the pages are on this origin and use its keys and signed request. (2026-12-22)
  - [x] "Add a device" and "I have another device" pages ^pair-pages needs:js,tests who:claude after:pair-core done:2026-12-22
    On the sign-in, sign-up and recovery pages, and on the dashboard. First choice on each, before Google, GitHub or recovery. Tests in two browser contexts, with a fake camera, in each direction.
    Devices page, /pair.html and first on every sign-in panel; frontend/tests/pairing.spec.js, each direction by camera and by typing, read by the QR reader Safari gets. Signing up and recovering reach it through the dashboard's sign-in panel. (2026-12-22)
  - [ ] Offer the nearby device without scanning ^pair-nearby needs:js,tests who:claude after:pair-pages
    When both are on the same network, the signed-in device can list the new one's request, so there is nothing to scan: the person checks that both show the same number, then approves. Being on the same network only says whom to ask and never lets anyone in. The new device must learn nothing about who else is on the network (a cafe or office shares one address). Falls back to the code when the addresses differ.
  - [ ] Move a device that is in a stray account ^pair-switch needs:js,tests who:claude after:pair-pages
    Pairing signs the device out of the other account and says so. If the Google or GitHub sign-in used there can be linked to this account, offer that in the same step.
  - [x] Return to the site that asked ^pair-return needs:js,tests who:claude after:pair-pages done:2026-12-22
    Pairing begun from a site's sign-in ends signed in at that site, with nothing to retype.
    Pairing on /authorize.html goes on to the site that asked; prompt=select_account opens the choice at once. (2026-12-22)
  - [ ] Try it on a real iPhone and Mac ^pair-real needs:ops who:curt after:pair-pages,pair-switch,pair-return
    Safari and the Home Screen app, each direction, and with the Mac's camera covered.
- [ ] One account on every device: DBA alone, Google, GitHub ^multi-device
  Owner request 2026-12-22. A person's phone signed in with Google or GitHub and opened a second account instead of the one their computer uses; site sign-ins from it then went to the wrong account. The pages name the account only in small print.
  - [ ] Make it hard to miss which account you approve or sign in with ^md-show-account needs:js,tests who:claude
    approve.html and authorize.html say "Signed in as …" and the account id in small print, and offer no way to change it there. Show it prominently, with how it is signed in, say when the account is new or empty, and add "Use another account". Tests: both pages, each kind of sign-in, and that switching keeps the request.
  - [ ] Say when a sign-in is about to open a new account ^md-ask-first needs:js,tests who:claude
    A first Google or GitHub sign-in creates an account at once. Offer "I already have an account" (link this sign-in from a device that is in it, or recover onto this one) before anything is stored.
  - [ ] Link a sign-in that has already opened an account of its own ^md-link-used-signin needs:js,tests who:claude
    Refused with clerk_user_has_account when that account has a balance, credentials or keys (clerk-link.js), which is the common case for someone with two accounts. Design first: what may be left behind, moved or closed, and proof of control of both accounts. Never loosens the recent sign-in either side needs.
  - [ ] Let one account have both Google and GitHub ^md-several-signins needs:js,tests who:claude
    One linked sign-in per account today; Google and GitHub with different email addresses open different accounts. Tests: add, list and remove each; the last way in cannot be removed.
  - [ ] Test every way to add a device to an existing account ^md-join-tests needs:js,tests who:claude
    From a clean second browser, each ending in the same account id: Google, GitHub, a passkey, approval by another device, a recovery code, and a verified email address after its wait. Then the command line, and an app through the SDK. signup.spec.js covers only the recovery code in a second browser.
  - [ ] Test several devices living side by side ^md-side-by-side needs:js,tests who:claude after:md-join-tests
    Each listed with a name that tells it apart; signing out, revoking or losing one leaves the others; a revoked device's site sign-ins and approvals stop; a replacement can be added; a device in another account sees and can approve nothing of this one.
  - [ ] Run those tests in WebKit at phone size ^md-webkit needs:js,tests who:claude after:md-join-tests
  - [ ] Check on a real iPhone or iPad and a Mac ^md-real-devices needs:ops who:curt after:md-show-account,md-join-tests
    Safari and a Home Screen app, which keep separate sign-ins; Chrome, Safari and the command line on the Mac; a passkey made on one and used on the other. Add the steps to docs/ops/live-checks.md first (claude).
- [/] Paid accounts without Clerk ^B9 needs:legal,decide who:curt
  ([done/clerk_free_accounts.md](done/clerk_free_accounts.md), [docs](frontend/docs/accounts.html)): pay to create; recover by codes, passkey, another device or a verified email after 72 h; Clerk sign-ins can be linked.
  **Left**: legal review of the wording, open questions O2–O6, live checks
  Owner 2026-12-16 (asked in session): O2 approved (TOTP re-verifies, never recovers) and O5 approved (sign-up costs the issue price only); O4 goes with ^dormant-close; O3 and O6 wait on legal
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
  - [x] Offer subetha:reports:setup (gated, never fail-open) in the subetha catalog ^subetha-reports-scope needs:js,tests who:claude done:2026-12-23
    Seeded v32: lets a device or connected client turn a topic's problem reports on, with the owner approving each change. Before subetha.us offers it, so no client asks for a scope unknown here.
  - [ ] Bring the gateway's copy of subetha's tools up to date ^gateway-subetha-tools needs:js,tests who:claude
    spec/tools/subetha.us.json lacks subetha's alert setup and report settings tools and its topic tools' new scope. sync-tool-catalogs.mjs brings them into /mcp/all, where clients could then manage topics, endpoints and tokens: decide which belong in the gateway first. gateway.test.js expects subetha's topic tools to be unreachable. The file is 62 KiB of 64.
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
- [ ] G6 GS3: a statement bound to a fresh online decision (TOTP, webhook gate) ([plan](todo/g6_device_statements.md) GS3); only once notjustme.us asks ^g6-gs3 needs:decide
  Owner 2026-12-18 in session: wait for notjustme.us to ask
- [ ] Owner requests, December 2026 ^owner-requests
  [todo/owner_requests.md](todo/owner_requests.md)
  - [x] Hand a new key's secret straight to a command ^key-to-command needs:js,tests who:claude done:2026-12-23
  - [x] Limit an API key to one site ^key-one-site needs:js,tests who:claude done:2026-12-23
  - [x] Say which account must approve a command's request ^request-account needs:js,tests who:claude done:2026-12-23
  - [ ] Run a site from another of its owner's accounts ^site-delegate needs:docs,js,tests who:claude
    Design only: [todo/site_delegate.md](todo/site_delegate.md). Awaits the owner: takeover does not cover built-in sites; naming a second account is recommended
  Finished parts: [done/tasks_notes_2.md](done/tasks_notes_2.md)
  - [ ] Stripe federation with DBA workload tokens ^stripe-wif-watch needs:ops who:curt #external
    Stripe WIF is private preview for Google Cloud/AWS only (2026-12-18); revisit when it accepts any OIDC issuer: done/cloudflare_stripe_links.md
  - [ ] Live-check OIDC broker links against a real cloudflare-sts, then turn on oidc_broker_links ^oidc-broker-live who:curt needs:ops
    Deploy cloudflare-sts in your Cloudflare account, run docs/ops/live-checks.md 2.3b, then set PROVIDER_FLAGS oidc_broker_links true
  - [x] Set up the trusted publisher for both packages on npmjs.com ^npm-publisher-setup who:curt needs:ops done:2026-12-21
    The exact settings and the page for each package are in docs/ops/deployment.md §6; the workflow file is publish-npm.yml, the environment npm
    Owner approved in session 2026-12-21; verify 0.3.0 and CLI 0.2.0 are on npm
  - [x] Release the CLI with keys, gates, changes and audience commands; npm still has 0.1.0 without them ^cli-release needs:js,tests after:npm-publisher-setup done:2026-12-21
    Verified npm currently serves CLI 0.1.0 and verifier 0.2.0. npm-release check --strict passed and pack built and tested verifier 0.3.0 plus CLI 0.2.0 in an empty install. Waiting on both npm trusted publishers and owner approval to dispatch publish-npm.yml.
    Owner approved in session 2026-12-21; npm serves @devicebasedauth/verify 0.3.0 and @devicebasedauth/cli 0.2.0
  - [x] Turn on linked sites' events by change request, from the CLI and MCP ^site-events-requests needs:js,docs,tests who:claude done:2026-12-21
    todo/owner_requests.md, "Owner steps that still need the dashboard, part 2"
    Change kind joined_events_enable (topic, sources and budget approved together; carried out once); GET/DELETE /api/v1/joined/events with joined:write and no approval; dba site-events show|share|stop; MCP site_events, share_site_events, stop_site_events
  - [x] Make enrollment tokens by change request, from the CLI and MCP ^enrollment-token-requests needs:js,docs,tests who:claude done:2026-12-21
    todo/owner_requests.md, "Owner steps that still need the dashboard, part 2"
    Change kind enrollment_token_create (src/api/token-changes.js), sealed secret collected once; dba enrollment-tokens; MCP list/create/revoke_enrollment_token; src/enrollment-token-changes.test.js, packages/cli/enrollment-tokens.test.js
  - [x] Hand a phone's location samples to the CLI, sealed to its key ^location-sample-handoff needs:js,docs,tests who:claude done:2026-12-21
    todo/owner_requests.md, "Owner steps that still need the dashboard, part 2"
    dba location receive + POST/GET /api/v1/location-handoffs (location_handoff, 49 µ$) + public upload; phone page Send to the CLI; sealing moved to packages/verify/src/sealed.js; src/location-handoffs.test.js, src/cost-counts-handoffs.test.js, packages/cli/location-receive.test.js, tools.spec.js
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
- [ ] Drop Node 22 support from the published packages, and CI's node-22 job, at its end of life ^node-22-eol needs:js,tests,docs start:2027-04-30
- [x] Move ESLint from 8 (no longer updated) to 10 and the flat config ^eslint-10 needs:js,tests who:claude done:2026-12-22
  Owner chose this in session 2026-12-22
  eslint.config.js lints the same files as before; complexity over 20 recorded in the ratchet (^complexity-recount); no-useless-assignment off by choice
- [/] Bring the functions ESLint 10 counts over complexity 20 back under it (50 functions, 163 over, in scripts/lint-baseline.json) ^complexity-recount needs:js,tests after:eslint-10 who:claude
  ESLint 9+ counts ?. and default values; the code did not change. Largest: links.js op_verify_link, routes.js trimGithubEvent, openai-usage.js fetchOpenaiUsage (30 each)
  2026-12-22: 34 of 50 done. The 16 left are in released code (verify, cli, frame, docs kit), where any edit needs a new release; shrink each with that package's next release
  Waits for the next release of verify, cli, the frame and the docs kit
  2026-12-24: cli 0.3.0 is not on npm yet, so its 8 files can shrink now; verify, the frame and the docs kit still wait
- [ ] Sign in to the account asked for, or to none ^right-account
  Owner request 2026-12-24; plan and order: [todo/right_account.md](todo/right_account.md)
  - [ ] Approve a CLI release: npm's lacks --account and --site ^ra-release needs:release who:curt
  - [ ] CLI: remember the profile's account; store no other's credential ^ra-cli needs:js,tests who:claude
  - [ ] Server: refuse another account before opening or storing one ^ra-server needs:js,tests who:claude
  - [ ] Pages: a wrong sign-in opens nothing ^ra-pages needs:js,tests who:claude after:ra-server
  - [ ] Let a site name the account (OpenID Connect) ^ra-site needs:js,docs,tests who:claude after:ra-pages
  - [ ] SDK: enroll() names the account, never drops it ^ra-sdk needs:js,tests who:claude
  - [ ] Say before Approve that a site refuses this account ^ra-grantors needs:js,tests who:claude
  - [ ] Remember a browser's accounts and how each signs in ^ra-remember needs:js,tests who:claude after:ra-pages
  - [ ] Approval links name their account ^ra-links needs:js,tests who:claude after:ra-pages
  - [ ] Can Clerk hold several sessions here, and at what cost? ^ra-clerk-several needs:ops who:curt
  - [ ] Design several accounts in one browser ^ra-several-design needs:docs who:claude after:ra-clerk-several
  - [ ] Several accounts in one browser ^ra-several needs:js,tests who:claude after:ra-several-design,ra-remember
  - [ ] Test every way in with the wrong account ^ra-tests needs:js,tests who:claude after:ra-site,ra-links,ra-several


## Several approvers and stronger proof of the person

Owner request 2026-12-23. Some actions should need several named approvers, some should need the
person's identity confirmed by someone else, and some should need proof of where the person is.
Circles (B19) are the base. What they cannot do today, from the code on 2026-12-23: an account has
one circle (`circle_exists`), any one denial refuses, the owner never counts, and a site's action
policy is met by one gate entry (evaluation.md §3.8), so a site cannot ask for two separate proofs.

- [ ] Several named approvers, and identity confirmed by more than one party ^multi-party
  - [ ] Write the plan: rules, formats, prices and failure cases, in todo/multi_party.md ^mp-plan needs:docs who:claude
    The owner wants all three rules as options: k of n others AND the owner; the same with a veto; and k of n where the owner is one of the n. Example: 3 of 4 named approvers plus the owner's passkey for `example:records:delete`.
    Settle how old verifiers refuse what they do not know (a vocabulary version), and what happens when an approver is unreachable. Everything denies on timeout. Nothing here may let a requester approve itself.
  - [ ] More than one circle per account ^mp-circles needs:js,tests,docs after:mp-plan
    createGate refuses a second circle. The people who approve an action and the people who confirm an identity are different lists with different thresholds. Keep the announced 24-hour weakening per circle, and make sure a new, weaker circle cannot stand in for the one a grant or a site names.
  - [ ] Let a circle count votes instead of giving each member a veto ^mp-votes needs:js,tests,docs after:mp-plan
    `on_deny`: `veto` (today, the default) or `vote`: a denial is a vote against, and the request is refused once n approvals can no longer be reached. Going from veto to vote is a weakening, so it takes the announced 24 hours.
  - [ ] Let the owner be one of the counted approvers ^mp-owner-vote needs:js,tests,docs after:mp-plan
    Opt-in per circle, for "any 3 of these 5, me included". The owner's vote needs a passkey, never only a signed-in browser, and never comes from the requesting device. Turning it on is a weakening. The docs say plainly that the others can then approve without the owner.
  - [ ] Members that are software agents, shown as agents ^mp-agent-members needs:js,tests,docs after:mp-plan
    An agent with its own account can already answer through a device holding dba:approvals:answer, but src/api/group-invites.js calls every approver a person. Record each member as `person` or `agent` with both sides' consent, show it to the owner, and let a circle or site require a number of people. Say in the docs that agents which share a model, a host or an owner are not independent votes.
  - [ ] Let a site's action policy require several separate entries ^mp-policy-all needs:js,python,tests,docs after:mp-plan
    Today one entry whose kinds are all listed meets the policy. Add a form that needs each of several, such as a passkey AND a circle of at least 3, with a minimum of people. Same answer in the JS, Python and Go verifiers, with vectors; an older verifier must refuse, not ignore it. Account owners can add but never remove, as now.
  - [ ] Say in each decision which gate passed, by whom and by what rule ^mp-decision-evidence needs:js,tests,docs after:mp-plan
    `gates` in an answer has kind, by and the approvers' ids, but not the gate id, the threshold, the rule or whether a member is an agent. A site that needs four named approvers cannot check it. Add them for the site that asked, without labels or private roster data.
  - [ ] A gate that another person answers with "I checked, it is them" ^mp-identity-gate needs:js,tests,docs after:mp-plan,mp-circles
    Confirming who someone is differs from approving what they do, so it is its own gate and its own question. The answer says how it was checked (in person, a call back with word codes) and when, covers one exact request, and expires in minutes. "Not them" and "something is wrong" both refuse. Someone who only approves cannot be counted as having checked.
    The signed receipt comes from P2PMFA (`^identity-receipt` there); its spec says today's signed yes is not a gate answer, so this needs the new format.
  - [ ] Signed evidence in a webhook gate's answer, for proof of place ^mp-gate-evidence needs:js,tests,docs after:mp-plan
    A webhook gate answers only allow or deny. Let it attach a small signed statement (kind, subject, method, time, strength) that reaches the site in the decision. First user: a witness device at a known place (notjustme.us `^place-proof`). No raw audio, pictures or coordinates.
  - [ ] Let a site ask for more proof on one request ^mp-extra-gates needs:js,tests,docs after:mp-plan,mp-policy-all
    A site that finds a request unusual should be able to name extra entries for that one decision at `POST /api/v1/authorize`. It can only add to the credential's and the policy's gates, never replace them; a wait or approval already under way is not reset or shortened. A gate the account lacks refuses with a code that says which.
  - [ ] Tests of the ways round it ^mp-abuse-tests needs:js,tests after:mp-votes,mp-owner-vote,mp-agent-members,mp-policy-all,mp-identity-gate,mp-extra-gates
    Two accounts under one owner; one approver answering twice; replaying an answer on a changed request; a taken-over owner account rewriting a circle; the approvers out of reach; an agent talked into approving by text in the request.

## Ecosystem principles

One task per declared deviation's plan (AGENTS.md, "Deviations"). When a task is done, remove
its deviation from AGENTS.md in the same commit. Plans that finish an existing task are its
parts: `^loss-budget` (L10), `^privacy-final` (L11).

- [ ] Reconcile December 2026 with Cloudflare's invoice, and confirm the reserve held ^invoice-reconcile who:curt needs:ops start:2027-01-05
  Steps: docs/business/reserve.md (Monthly reconciliation, Quarterly review). Give Claude the figures and it can update reviews.md, RESERVE_HELD and any price

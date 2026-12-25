# Notes of finished tasks

The full notes of finished tasks whose entries in [TASKS.md](../TASKS.md) were shortened to fit its size
limit. Moved 2026-12-15; TASKS.md stays the only record of status.

## Customer-supplied issuer CAs ^B6 who:claude done:2026-12-13

- Owner 2026-12-13: an account's own CA (or intermediate) uploaded, and POST /api/v1/certificate issues device client certs chained to it (mTLS for IoT, API Shield).
- [Plan](customer_ca_mtls.md) CA1–CA4: DBA makes the CA key and a CSR, the owner signs it in their PKI. Owner 2026-12-13: CSR only (no key uploads); a year of storage folded into ca_create/ca_upload
- CA1 done 2026-12-13: src/services/customer-ca.js (key, CSR, chain checks), fixtures from scripts/generate-ca-fixtures.mjs; next CA2 (routes, storage, prices)
- CA2 next: pattern is address lists (src/api/address-lists.js, account/address-lists.js); new scopes certificates:read/write in first-party.js need a registry SEED_VERSION bump + digest; prices in pricing.js + cost-policy.js + cost-counts.test.js + node scripts/generate-prices.mjs
- CA2 done 2026-12-13: /api/v1/cas routes, sealed keys, certificates:read/write (seeded:v22), ca_create 35/ca_upload 111 µ$ proposed; next CA3 (POST /api/v1/certificate { ca }: unseal key, issuer_name from the record, cap at not_after, audiences)
- CA3 done 2026-12-13: POST /api/v1/certificate { ca } signs under the customer CA (fits token counts); next CA4 (dashboard page, dba ca CLI, docs page + spec §6a, Python sample)
- CA1–CA4 done 2026-12-13: /api/v1/cas, POST /api/v1/certificate { ca }, dashboard #cas, dba ca, docs/certificates.html, spec §6a, CI sample customer-ca.mjs (openssl verify + mTLS server trusting only the owner's root); prices ca_create/ca_upload proposed

## subetha Chat `app` mode delivery, subetha keyless FCM consumer, sibling DBSC endpoints who:claude done:2026-12-15

- subetha `google` ingest done 2026-12-14 (subetha 7ff1dc1: Pub/Sub push to /v1/ingest/google/<id>, Google OIDC token for the source's service account).
- Keyless FCM done 2026-12-15: DBA 4933ed9 (link-scoped dba:links:token grants with a monthly cap), subetha 6d0514d (fcm push credential with dba_link). Left: Chat app mode delivery, sibling DBSC endpoints; live FCM check stays with D35
- Chat app mode outbound done 2026-12-15 (DBA 9ecfb7e, subetha 98052b0; live check in docs/ops/live-checks.md §3). Left: sibling DBSC endpoints; Chat inbound messages → topic
- DBSC premise check 2026-12-15: hashbin (hbs_ bearer), subetha (API token) and cronly sign-ins hand back bearer tokens, not cookies, so DBSC has nothing to bind until a sibling moves its sign-in session to cookies; asked the owner
- Keyless FCM (DBA 4933ed9, subetha 6d0514d); Chat app mode outbound (DBA 9ecfb7e, subetha 98052b0) and the binding account's own inbound messages as google.event chat.message site events (this commit); sibling DBSC dropped by the owner 2026-12-15 (bearer-token sign-ins). Live checks stay with D35 (docs/ops/live-checks.md §3)

## Network constraints ^B10 who:claude done:2026-12-13

- ([plan](network_constraints.md) §13a, N1–N9).
- **Built**: N1 `net` rule in the spec and three verifiers; N2 timed round trips; N3 named address lists; N4 DNS addresses in the verify library; N5 relays and signed hops (`dba relay`); N6 webhook address check online; online DNS; N7 server rules in the CLI and SDK; N8 net on dba:* grants, confirm.net and sign-in CIDRs; N9 `dba address-lists`, `dba net test`, SDK v1.7.0, the dashboard's Address lists page, builder `net`, playground inputs, the verify-net, rtt-echo, relay and Python address-webhook samples, playground routes and net vectors.
- What is left is ^net-followups.
- Verifier IP source safe off Workers (trustProxyHeaders) and N6 done 2026-12-13; address_check price proposed (D17)
- N1–N9 built and tested (vitest, Playwright, CI samples, net vectors); follow-ups in ^net-followups

## More DBA wave-1 examples: worker verification, enrollment tokens (address lists done) done:2026-12-13

- address-lists example done (read + priced from public quotes; ?dry_run=1 steps would trip the runner's quote confirmation). Left: worker verification, enrollment tokens
- address-lists done. Enrollment tokens: reading them back needs dba:credentials:issue, too much for the runner; owner call: let GET /api/v1/enrollment-tokens accept credentials:read? Worker verification cannot replay in Preview (redacted JWTs)
- Owner 2026-12-13: keep enrollment-token reads behind credentials:issue; no enrollment-token example
- Address lists done; enrollment-token example dropped (owner 2026-12-13); worker verification cannot replay in Preview (redacted JWTs) and runs in CI as docs/samples/worker-middleware.mjs; closed by owner 2026-12-13

## Fix the subetha calls in the Chrome extension, Office add-in and SPFx web parts (wrong paths and topic check) ^subetha-client-paths who:claude done:2026-12-15

- They read and publish at /v1/topics/{topic}/messages, which subetha.us does not serve (reads are GET /{topic}/json, publishes POST /{topic}); the extension's topic check refuses names like @alice/news; check how subetha accepts their DBA credentials. Unreleased packages (Web Store, AppSource listings wait on D32/D35)
- Extension polls GET /{topic}/json?poll=1 (NDJSON), Office publishes POST / with a JSON envelope, SPFx polls the same; topic check is subetha's grammar (@handle/name, t_…); Office/SPFx send Authorization: DBA (they sent DPoP <cred>, refused by every site); grants and Studio steps use real actions (subetha:subscribe/publish, cronly:change)

## Template repositories wiring Actions, event routes and hashbin publish (plan §13), each exercised by CI ^gh-templates done:2026-12-14

- curtcox/dba-template-static-composite and curtcox/dba-template-release-pipeline (owner approved creating them 2026-12-14): setup.sh trust policy + GitHub route (bodies checked against DBA's validators), publish/release workflows with setup-dba, hashbin-publish (provenance), cronly-job, subetha-notify; CI green on GitHub (check + wiring against a stub dba)

## Sibling docs, second pass: wave-1 examples (release the example harness or port it), cronly to Markdown, route tables linked to the generated reference, cross-site links and docs_search on the siblings ^sibling-docs-second who:claude done:2026-12-15

- Kit v1.0.8–v1.0.11 (node/ modules, docs-mcp.js, runnerLive); hashbin 7b5997b..35a7c65, cronly 0804ca3..262da70, subetha 420c0b3..6d6ba7a: docs_search, llms-docs, reference links, cross-site links, cronly Markdown, hashbin regex routes, subetha Pages search, one example each (recorded on the joined stack); all deployed. Left: ^joined-pins-current, subetha ^publish-quote-charge

## Move CI's joined-stack sibling pins to current hashbin, cronly and subetha, so the sibling docs examples run in CI: fix the joined checks that drifted (cronly no longer emits balance.deposited since its tally move; re-record joined-balances: refundable and held_microdollars changed) ^joined-pins-current who:claude done:2026-12-15

- CI joined-stack pins hashbin f89aa4a, cronly d6c0dc8, subetha 6d6ba7a; joined-events uses cronly's balance.low receipt (balance.deposited is gone since tally), checks clean up their cronly jobs, run-dependent example fields marked varies; full joined check exit 0 locally

## Move CI's hashbin pin past circle binding so the joined circle check runs in CI ^joined-hashbin-pin who:claude done:2026-12-13

- At hashbin f28c602 the joined summary needs the hashbin tally allowance (dev-joined now funds it) and joined-events then fails with source_not_linked; fix that, then bump .github/workflows/ci.yml
- Pin f28c602; full test:joined passes with CI's cronly/subetha pins, circle check included. The earlier source_not_linked came from editing this checkout mid-run (local DBA reloads)

## Bring `audience`, `trust_change` and `identity_exchange` under the 50% ceiling, or record why ^sku-ceiling needs:decide who:curt,claude done:2026-12-15

- §4.2.2. `audience` is 100 µ$ against 22 (about 76%), `trust_change` 100 against 31 (about 66%), `identity_exchange` 20 against 9 (about 51%); CI warns for each (`npm run check:price-ceiling`).

## Reserve model, monthly invoice reconciliation, a books page and a quarterly review log ^reserves needs:decide who:curt,claude done:2026-12-15

- §4.1.7, §4.3.3, §4.3.4, §4.3.5. The reserve model excludes user balances.
- Forced: the owner decided 2026-12-15 (asked in session): reserve model with a $300 incident buffer, review log, reconciliation checklist, and a public books endpoint and page; the work passes to claude
- GET /api/v1/books (dba-books/1) and /books.html; reserve target in docs/business/reserve.md; first review in docs/business/reviews.md; deviations §4.3.3–§4.3.5 removed

## Self-hosting guide; first-party sites and origins in configuration ^self-hosting who:claude done:2026-12-13

- §3.3.3, §3.2.3, §3.3.4. Sites are hard-coded in `src/services/first-party.js`, the OpenAPI server URL in `src/services/openapi.js`.
- docs/ops/self-hosting.md; SIBLING_ORIGINS (any environment, exact https); relative OpenAPI server; first-party list split to ^first-party-config

## Move the first-party site list (src/services/first-party.js) into configuration for self-hosted instances ^first-party-config who:claude done:2026-12-13

- Owner 2026-12-13: an env var FIRST_PARTY_SITES picks which built-in sites are first-party (default all); catalogs stay in code
- FIRST_PARTY_SITES picks the built-in siblings (unset all, none/empty none): registry seed (re-seeds when the list grows), dba-sites.json, joined sites, connectors, gateway, agent keys, OAuth client resources, frame fallback; src/first-party-config.test.js; docs/ops/self-hosting.md; AGENTS.md deviation §3.2.3/§3.3.4 removed

## DX6–DX9 in the sibling repos (vendor kit v1.0.0, publish manifests and indexes), then sync their manifests here done:2026-12-14

- Siblings publish dba-docs/1 manifests and search indexes from docs kit v1.0.7 (publish.js): hashbin 41b7dc7/32e9f34 (174 entries, live at hashbin.org/docs/manifest.json with CORS), cronly ef8724f/3fc44b4 (313), subetha 9db2efd (403; deploys with its next v* tag); copies in docs/sibling-manifests/. Left (todo/interactive_docs_progress.md DX6): cronly Markdown move, route tables, sibling examples need the harness, DX10 on siblings

## Joined acceptance and provider links done:2026-12-13

- Joined circle check (docs/samples/joined-circle.mjs) and C5 secret links (Twilio sms/call, ElevenLabs tts; POST /api/v1/links/:id/call, link_call 17 µ$ proposed; flags twilio_links/elevenlabs_links off outside local)

## Make Clerk optional at deploy and put it behind a sign-in provider adapter ^clerk-optional who:claude done:2026-12-13

- §9.2, §3.3.2. `scripts/check-deployment-secrets.mjs` fails without the Clerk keys, and `OPERATOR_ACCOUNT` must be a Clerk user id.
- Plan: make Clerk optional at deploy, allow a DBA operator account, and move Clerk code into `src/providers/`.
- Deploy check: Clerk all-or-none, OPERATOR_ACCOUNT acct_ or user_ (tested); Clerk session/webhook/API in src/providers/sign-in/ behind sessionProvider(); runbook and guide updated

## Publish fixed costs and the tally top-up fee that covers them (tally task topup-fee) ^fixed-costs needs:decide who:curt done:2026-12-16

- §4.2.2a. The domain, plus Clerk above its free tier, are meant to come from per-operation margin (`docs/business/pricing.md`).
- Owner 2026-12-15: wait for tally's top-up fee (tally ^topup-fee, ^recurring-bills-research)
- DBA's own fixed cost (domain, $0.92 a month estimated) is published in GET /api/v1/books since 2026-12-15; only the top-up fee is left
- Owner approved 2026-12-16 (asked in session): no price change. tally's top-up fee (5%, at most $5) recovers the domain and is live; no DBA price included a share. docs/business/pricing.md; deviation removed.

## Fold the storage of records kept forever into a price, or charge rent (§4.1.4) ^record-rent needs:decide who:curt,claude done:2026-12-15

- Comparison and sizes: docs/business/pricing.md "Records kept without rent"; open question 4
- Forced: the owner decided 2026-12-15 (asked in session): issue prepays ten years of a revoked device (93 to 111 µ$); daily totals and monthly summaries stay a documented exception; the work passes to claude
- issue 111 µ$ prepays ten years of a revoked device (src/utils/cost-policy-issue.js); daily totals, summaries and revoked workload devices are the approved exception (AGENTS.md §4.1.4, pricing.md)

## subetha `app` mode done:2026-12-15

- Google Chat app mode done 2026-12-15: DBA 9ecfb7e (/subetha subscribe binds the space; POST /api/v1/google/chat-app/spaces/:space/messages as the app, keyless, flag google_chat_app), subetha 98052b0 (POST /v1/endpoints/app, mode google_chat_app). Teams bot delivery is part of MS6 (^B15), which waits on D32

## B19: Deploy, then HashBin account-wide enforcement in production (open)

- hashbin 42d7465 lets production open account circle activation with CIRCLE_ACTIVATION = "on" (off by default; existing bindings always enforced). Left for the owner: the hashbin DBA_API_KEY secret (a funded verifier key of the hashbin.org audience owner), then set CIRCLE_ACTIVATION
- 2026-12-17 (^status-drift-net): DBA's own circle gates and service circles are still local-only in production (`circleGatesAvailable` in src/durable-objects/circle-gates.js); see ^circles-production.

## Let accounts made by paying close when dormant: tally tells DBA whether the account holds any money (yes or no), since their device is the only way to reach it ^dormant-signup-accounts who:curt,claude needs:decide done:2026-12-16

- Forced: the owner decided 2026-12-16 (asked in session) and the build passed to claude. tally 735f4b7 answers holds_money to DBA only (T29); dormancy.js closes acct_ accounts only on an explicit no, keeps recovery codes and a linked sign-in as ways back, releases a verified email; still off until D8's legal review

## Microsoft 365, Teams, Copilot and Azure ^D30 done:2026-11-29

- Both Graph routes: an operator multi-tenant Entra app (keyless, federated to DBA's workload issuer) and tenant apps trusting the same issuer; work and personal accounts; Copilot, Teams, Power Platform, Office/SharePoint surfaces; a Foundry broker adapter billed through an Azure link; Microsoft identity linked (`require.entra`, Entra group gates).

## Google Workspace, Gemini, Cloud, Android and Chrome ^D33 done:2026-11-29

- Both routes: an operator OAuth client run by DBA (no restricted scopes, so no CASA: Drive per file via Picker, Gmail only on a delegated link or via subetha) and Google links by Workload Identity Federation, optionally with domain-wide delegation; Gemini clients, Workspace add-on, Apps Script/AppSheet/Data Studio, Android and Chrome surfaces; a Vertex broker adapter; Google identity linked (`require.google`, group gates, Cross-Account Protection).

## Interactive documentation ^D38 done:2026-12-02

- Each site keeps its docs, built with one shared kit and searched together; "Run" executes on production with the reader's own capped account (dry-run quote and confirmation before every billable call) from a separate runner domain; JavaScript and HTTP run in the browser; no analytics.

## Agents API; subetha MCP Events done:2026-12-14

- subetha 23a54cf: MCP Events on /mcp (events/subscribe for a topic's messages, Standard Webhooks deliveries); dba openai vault add stores an mcp_oauth credential in an Agents API vault, gateway policy host=agents-api, docs/agents.html#agents-api; live runs stay under Live checks

## Device-signed statements over a caller's digest (G6, for notjustme.us) ([plan](../todo/g6_device_statements.md)) ^g6-statements who:claude done:2026-12-15

- GS1+GS2: packages/verify statement.js (createStatement, verifyStatement, createVerifier().verifyStatement), 16 frozen statements vectors in spec/vectors/credentials.json passed by JS, Python and Go, spec/credential.md §10, SDK v1.8.0 signStatement, dba statement; GS3 is ^g6-gs3

## State a loss budget; document provider-side caps or alerts; remove `COST_SAFETY_FAIL_OPEN` or justify it ^loss-budget needs:decide,ops who:curt,claude done:2026-12-15

- Forced: the owner decided 2026-12-15 (asked in session): loss budget $300 a year, the $25 a month brake unchanged; remove COST_SAFETY_FAIL_OPEN; the work passes to claude
- docs/ops/loss-budget.md ($300 a year, lossBudgetCentsPerYear); COST_SAFETY_FAIL_OPEN removed; deviation §4.3.1/§4.3.2 removed; an AWS Budgets alert is now a step before turning SES on

## Close dormant accounts: zero balance, no live credentials, 12 idle months, after notice; switched off until D8's legal review ^dormant-close who:claude needs:js done:2026-12-16

- src/durable-objects/account/dormancy.js, off unless DORMANT_CLOSURE=on (GitHub variable DBA_DORMANT_CLOSURE, unset); notice 30 days before, closes 12–13 months after the last visit, Clerk accounts only; src/dormant-accounts.test.js; docs/ops/deployment.md §8

## Android Play Integrity ^D10 needs:decide who:curt done:2026-12-15

- Recommended: don't offer it (verdicts need each customer app's Play Console keys; Key Attestation already proves key, boot state and app).
- Revisit if customers ask.
- Forced: approved by the owner 2026-12-15 (asked in session): not offered unless customers ask

## Additional gates (master plan §6.4) ^D12 done:2026-11-19

- Sign-in gates and periodic confirmation; gate kinds TOTP, security key/passkey, webhook, Duo, Okta Verify, DBA device, owner; allow-on-timeout passes on silence only (deny, a deleted gate and an audience veto still deny); audiences can require gates.
- [done/additional_gates.md](additional_gates.md) §2.

## Gate and confirmation prices ^D13 needs:decide who:curt done:2026-12-15

- Implemented as proposed
- 22 per gate contacted, 23 per webhook gate, 30 per Duo/Okta gate, 14 per confirmation, billed to the gates' account; an unpaid request is sent nowhere and times out.
- Forced: approved by the owner 2026-12-15 (asked in session): 25 per gate, 27 webhook, 33 Duo/Okta, 17 per confirmation; unpaid gates keep following their timeout

## Network constraint prices ^D17 needs:decide who:curt done:2026-12-15

- Implemented for address lists
- Address list 242 per started 1,000 ranges plus 15 per day of published life; delete and verifier-side checks free; webhook check (`address_check`) 12 at its floor, proposed with N6.
- Forced: approved by the owner 2026-12-15 (asked in session): address list 245 plus 18 a day, address check 12; also the CA (35, 111), link call (17), timed sign-in (20) and export (25) prices

## Prices for joined accounts ^D20 needs:decide after:D19 who:curt done:2026-12-16

- Approved: `joined_read` 14, `app_budget_check` 30, hashbin 1¢ per refresh.
- the owner cancelled transfers 2026-12-16 (asked in session): tally already moves one person's money between site allowances (POST /v1/allowances/move; tally DECISIONS T13), so no transfer price is needed; the other prices were already approved

## Anthropic and Claude: who pays, connectors, identity ^D24 done:2026-11-29

- Sites' Claude usage bills to the user's Claude organization through DBA's Claude Platform OAuth app (Linked billing), else operator-paid in µ$ where the grant allows; never claude.ai logins.
- DBA is the one authorization server for every site's MCP server, plus a gateway connector and a plugin; a Claude organization is a linked identity (`require.claude_org`).
- [Plan](../todo/anthropic_integration.md) §2.

## OpenAI, ChatGPT and Codex: who pays, plugin, identity ^D27 done:2026-11-29

- Sites' OpenAI usage bills to the user's organization through workload identity federation to DBA's issuer, else operator-paid where the grant allows; no OpenAI API key stored anywhere.
- One ChatGPT/Codex plugin from the Claude plugin's source; ChatGPT identity linked (`require.openai_org`, `require.chatgpt_workspace`); plan tokens only in local tools.
- [Plan](../todo/openai_integration.md) §2.

## Family prices for vendor operations ^D37 done:2026-12-01

- `trust_change` 100, `link_token` 20, `workload_exchange` 100, `identity_exchange` 20, `gateway_call` 20, `broker_fee` 20, `provenance_sign` 10, `provider_event` 17; operator-paid model calls `ceil(1.64 × list cost) + 15` (`operator_tokens`).
- Other families are set by the floor rule as their routes are built.
- Flag `d37_prices` (on) turns the priced routes off when false.

## Frame 1.6: ask again when the stored credential was revoked ^frame-revoked-reconnect who:claude done:2026-12-15

- Asked for by P2PMFA (^dba-reconnect). connect reuses a stored credential by expiry and grants only, so after a revocation the app stays stuck until it expires; forget needs a popup opener, which an embedder with COOP same-origin severs.
- Release 1.6 at /frame/v1.6/: connect asks DBA (POST /api/v1/dpop-nonce) before reusing a credential and drops one DBA says is revoked; spec/frame.md §6.2; session.test.js and frame.spec.js

## Answer the removed checkout route with 410 through a deprecation window, and fix the docs ^checkout-410 who:claude done:2026-12-13

- §8.3.2, §8.3.4. `POST /api/v1/payments/checkout` returns 404 (`src/signup.test.js`); `frontend/docs/index.html` still points to it.
- Plan: a typed code and the `topup_url`.
- POST /api/v1/payments/checkout answers 410 checkout_moved with topup_url until 2027-12-09 (src/api/retired-routes.js); docs fixed; deviation removed

## Document each free costly operation with its cost comparison, or price it ^free-operations who:claude done:2026-12-13

- §4.1.2, §4.1.4. Public endpoints (inspection, enrollment start and poll, attestation, DPoP nonces, sign-up, MCP registration); GitHub secret-scanning reports; records kept forever without rent.
- Folding one into a priced operation is the owner's call.
- FREE_PATHS (src/utils/free-paths.js) measured by src/free-paths.test.js; table in pricing.md; records without rent split to ^record-rent

## Generate prices from the cost model and serve a labeled prices endpoint ^generated-prices who:claude done:2026-12-13

- §4.1.6, §4.2.3. Today they are hand-set constants inside `GET /api/public/config`.
- pricing/prices.json generated (scripts/generate-prices.mjs, drift test); GET /api/v1/prices labeled operator/platform; prices stay owner overrides in the band (owner 2026-12-13)

## Optional monthly spending limit per site when an AI client connects; say so when there is none (§9.3) ^connector-budgets who:claude needs:js done:2026-12-16

- Owner 2026-12-16 (asked in session): a limit per site on the consent screen, kept in that site's grant; blank says plainly there is no limit
- budgets in POST /oauth/authorize go into each site's grant as limits.spend_usd_per_month, which all three sites enforce per connection; spec/credential.md §6d; src/connectors.test.js, authorize.spec.js

## Conformance suite another implementation of the service can be run against: REST API, frame, gate requests, service circles, export (§3.3.1) ^service-conformance needs:js,tests who:claude done:2026-12-18

- Found by ^principles-audit: these have written specs but are tested only against this code. Build it, or approve the deviation (AGENTS.md §3.3.1)? Claude can build it once decided
- Owner 2026-12-16 (asked in session): build it in slices: REST API and frame first, then gate requests, service circles and export
- Slice 1 (REST API, frame headers and the protocol cases needing no approval) is in spec/service-conformance.md; next: frame approval flows with an adapter hook that approves, then gate requests, service circles, export (§5 there)
- Frame flows (connect, signed requests, stream/abort, decline, forget) added as frame.flow.*; left: frame gates and limits needing many requests, then gate requests, service circles, export
- Gate requests to webhook gates added as gates.webhook.*; left: service circles, then the account export
- Service circles added as circles.service.*; left: the account export
- spec/service-conformance.md and packages/service-conformance: 43 cases over REST, frame, webhook gates, service circles and the account export; in npm test and npm run test:conformance (CI); §3.3.1 deviation removed

## Connector tokens for other audiences ^thirdparty-connectors needs:js done:2026-12-18

- Owner 2026-12-18 in session: build it now
- Audiences declare connector { mcp_url, default_actions }; consent, refresh and Revoke as for first-party sites; registry index mcp:<url>; issue/token prices; tests src/thirdparty-connectors.test.js and authorize.spec.js

## Cloudflare and Stripe links ^cloudflare-stripe-links needs:js done:2026-12-18

- Owner 2026-12-18 in session: build it now
- Findings in done/cloudflare_stripe_links.md: Cloudflare has no inbound federation but child tokens can be minted (recommend a user-run broker trusting DBA's workload issuer, ^oidc-broker-links); Stripe unsupported for now (WIF preview: GCP/AWS only; Stripe App OAuth tokens are 1 h app-wide)

## Location reliability tool ^location-reliability needs:js done:2026-12-18

- Owner 2026-12-18 in session: build it now
- dba location sample|report; reliabilityReport in @devicebasedauth/verify; net-test answers network place; docs networks.html#reliability; tests reliability.test.js, location.test.js

## Named area and time-window lists ^named-area-lists needs:js who:claude done:2026-12-18

- Owner 2026-12-18 in session: build it now
- Plan: done/named_area_lists.md; NL1 (format, evaluator, vectors in JS/Python/Go) done
- Area and hours lists: format and evaluator in JS/Python/Go with vectors, verifier resolvers, /api/v1/area-lists and /api/v1/hours-lists (narrowing needs no recent sign-in), dba area-lists/hours-lists, docs/named-lists.html; tests in src/named-lists.test.js

## Investigate staged audience provisioning ^stage-provisioning needs:js done:2026-12-18

- Owner 2026-12-18 in session: build it now
- Investigation and plan in done/staged_provisioning.md: staging device credential limited by resources, dba audiences plan|apply|status, slices SP1-SP4; build is ^audience-resources

## Verify audience domain ownership through REST and MCP ^dba-domain-proof needs:js,docs,tests who:claude done:2026-12-18

- Define an account- and hostname-bound proof contract that works before audience registration. Provide a scoped REST proof-instructions and verification flow with machine-readable status and retryable errors, plus MCP tools backed by the same code. Reuse the verification rules on audience registration and document compatibility with the existing /.well-known/devicebasedauth.json account proof.
- Coordinate the exact hostname, proof contents, expiry and replay behavior with HashBin, cronly and SubEtha (^dba-domain-proof in each). Integrate with ^audience-resources without granting wider audience access. Update the audience spec, generated OpenAPI and MCP catalog, developer and operator guides, and CI-executed REST and MCP examples. Test account and hostname mismatch, failed verification and staging/production isolation.
- REST + MCP proof routes, spec/domain-proof.md; npm test, test:examples and DBA_JOINED_ONLY=domain-proof test:joined pass across all three siblings

## Help on every interactive page ^page-help who:claude done:2026-12-19

- Every interactive page opens with a .page-intro; every field and button has a hint tied with aria-describedby; risky actions state their consequence (frontend/js/help.js, AGENTS.md "Help on pages").
- frontend/tests/help-*.spec.js fail for a visible field or button without help; 118 e2e pass. Follow-ups found: ^deleted-gate-lockout, ^link-kinds-mismatch.

## Deleting a gate named by sign-in gates locked them ^deleted-gate-lockout who:claude done:2026-12-19

- Before: later sign-in gate and network-rule changes failed with unknown_gate, and an entry whose only gate was deleted could never be removed (gate_denied).
- DELETE /api/v1/gates/{id} answers 409 gate_in_sign_in_gates while sign-in gates name the gate. Changes no longer fail for a gate the settings already named, and an entry none of whose gates can answer no longer holds a change up. Circles unchanged (removal is their designed exit). src/deleted-gate-lockout.test.js.

## Provider links form sent kinds the Anthropic and OpenAI adapters refuse ^link-kinds-mismatch who:claude done:2026-12-19

- The form sent messages/responses; the adapters declare only api, so the API refused every such link. LINK_FORMS moved to frontend/js/link-forms.js; src/link-forms.test.js checks providers, kinds and secrets against every adapter.

## ^audience-setup

- Owner 2026-12-18 in session: the site's file names the owner account; the owner updates by a click
  after seeing what differs, others get a link to connect their account; never applied automatically.
- A site publishes `/.well-known/dba-audience.json` (spec/audience-setup.md). `POST
  /api/v1/audiences/:name/setup` registers it or answers the differences and their digest. The
  dashboard, `dba audiences setup` and the MCP tool `setup_audience` use it. /docs/site-setup.html;
  src/audience-setup.test.js, frontend/tests/audience-setup.spec.js, the joined `audience-setup` check.
- hashbin.org, cronly.org and subetha.us publish the file (their ^audience-setup);
  scripts/verify-production.mjs compares it with src/services/first-party.js.
- A catalog `PATCH` used to drop the `service` flag of first-party actions; it keeps them now.

## MCP tools for staging an audience ^staging-mcp-tools

- Optional slice of done/staged_provisioning.md; OAuth grants carry no resources yet
- Owner 2026-12-18: work on it. Default taken from the plan: apply_audience refused to OAuth sessions (no resource limits); devices, API keys, sessions may
- get_audience, plan_audience, apply_audience share packages/cli/audiences-run.js with dba audiences; apply refuses OAuth; src/audience-mcp.test.js

## Publish the Python verifier to PyPI and tag the Go module ^S5-publish

- Split from S5, whose row was ✅ with this owner step left.
- 2026-12-18: Go tag packages/verify-go/v0.1.0 published from 1b1294a and fetched through proxy.golang.org.
- 2026-12-18: the owner registered the PyPI Trusted Publisher. Actions run 50340386416 attempt 2 published the devicebasedauth-verify 0.1.0 wheel and sdist. A fresh Python 3.14 environment installed the PyPI release, created a verifier and passed all 458 Python tests against the installed package.

## Generic OIDC broker links (Cloudflare first) ^oidc-broker-links

- Plan: done/cloudflare_stripe_links.md option 2: DBA workload tokens for a user-run broker (cloudflare-sts); DBA holds no Cloudflare secret
- Owner 2026-12-18 in session: build it now (option 2)
- Provider oidc_broker (RS256, as cloudflare-sts requires): tests, dashboard form, workload.mjs sample; flag off in prod until ^oidc-broker-live

## Resource-scoped audience routes and dba audiences plan/apply ^audience-resources

- Plan: done/staged_provisioning.md slices SP1 and SP3 (SP2, SP4 optional); owner questions at its end
- Owner 2026-12-18: separate staging account; SP1+SP3, no SP2; apply pays within spend limit
- SP1+SP3: scoped audience routes, spend cap, dba audiences plan|apply|status; /docs/staging.html; sample staging-audience.sh

## Approval and consent pages let a dashboard device confirm it is you ^approve-reverify

- Found by ^docs-runner-live: /approve.html and /authorize.html printed the API message; now Confirm it is you, then Try again; reverify.spec.js

## Every error a page shows says how to fix it, or links to a docs entry that does ^error-docs

- Owner 2026-12-18 in session: asked for after the no-eligible-gate message made no sense
- frontend/js/errors.js: every page shows the API message with a link to its docs entry; codes that need steps link to a guide section (GUIDES).
- scripts/error-hints.mjs and error-hints-account.mjs hold a fix for every code; a new code without one fails scripts/error-hints.test.js. Many invalid_*, vendor and limit codes share a fix by kind.
- frontend/js/docs.js finds an entry on whichever part of a split reference page has it.
- The no-gate panel lists only the ways in the account has; /docs/accounts.html#no-gate. Tests: reverify.spec.js, errors.spec.js.
- Not covered: the embeddable frame and the docs runner (dba-run.dev) show messages without links; provider link notices keep the vendor code.

## Browser page for location reliability samples (phones) ^location-reliability-web

- /tools/location.html: phone reading + net test, samples kept locally as jsonl; tools.spec.js

## Push account changes to the owner's own audiences ^account-change-events

- Owner 2026-12-19: `account_event` at its floor (27 µ$ per change and audience); security changes only.
- spec/events.md §5a; src/durable-objects/account/account-events.js; src/account-events.test.js; browser test help-dashboard-c.spec.js.
- Receivers need a copy of packages/verify that knows `account.changed`; older ones answer invalid_claims.
- Not checked against a live endpoint on production.

## Investigate safe first-gate setup ^first-gate-setup

- Done in 8aac70b; signup e2e and session-reverify.test.js cover it.

## Online /authorize refuses a proof used before its account object restarted, from the decision log (no price or protocol change) ^authorize-replay who:claude needs:js done:2026-12-16

- Decision rows keep a hash of the proof; recallProofs reads them back for 3 minutes after a restart; no extra row, price or protocol change; src/integration-authorization.test.js; docs/security/review-log.md

## Fix the open Dependabot alerts (cross-spawn critical/high, glob moderate in package-lock.json) ^dependabot who:claude done:2026-12-13

- https://github.com/curtcox/device-based-auth/security/dependabot; patched: cross-spawn 7.1.1, glob 14.0.6
- npm overrides: cross-spawn ^7.1.1, rimraf ^6.1.5 (glob 15), ws ^8.23.0; npm audit 0; lint, tests and wrangler dev OK

## Paid accounts without Clerk ^D14 done:2026-11-21

- Pay to create; per-account recovery (codes, passkey, another device, a verified email after 72 h, or none); the owner's gates replace a recent Clerk sign-in.
- Open questions O2–O6 in [done/clerk_free_accounts.md](clerk_free_accounts.md) §7.

## Network constraints (master plan §3.6) ^D16 done:2026-11-19

- Both directions (`net.client`, `net.server`); addresses from CIDRs, named lists, DNS or a webhook (online only); routes only by signed relay hops; latency as a maximum timed round trip.
- [Plan](network_constraints.md) §2.

## Vendor integrations as one programme ^D36 done:2026-11-29

- [todo/vendor_integrations.md](../todo/vendor_integrations.md) (B17) owns everything two or more vendor plans share (VX1–VX15); one price per operation family (D37); first slice needs no vendor registration.

## Cost monitor counts every Durable Object class: the deploy looks the namespace ids up instead of a hand-copied list ^monitor-namespaces who:claude needs:js done:2026-12-16

- 0f351b5: scripts/do-namespaces.mjs resolves every class in wrangler.toml after each deploy; the 2026-12-16 deploy log says 7 namespaces (was 5). Left for the owner in the parent: DBA_WORKLOAD_KEYS only

## Account-wide export, `GET /api/v1/export`, with its schema in `spec/` ^account-export who:claude done:2026-12-13

- §3.1.1. Only credentials export today (CSV or JSON).
- GET /api/v1/export (src/api/export.js, account/export.js), dba-account-export/1 in spec/account-export.md; export priced 25 µ$/page at its floor, proposed

## Docs send third-party web apps to the frame; the SDK is for a site's own origin (§8.3.3) ^sdk-frame-docs who:claude needs:docs done:2026-12-16

- Owner 2026-12-16 (asked in session): the SDK keeps working everywhere, recorded in AGENTS.md as an approved deviation
- frontend/docs/index.html (#sdk-or-frame), README; deviation §8.3.3 recorded in AGENTS.md

## Warn in CI when a price is above 50% of its floor who:claude done:2026-12-13

- scripts/check-price-ceiling.mjs warns (GitHub annotations) for margins above 50%; margin() in pricing.js; CI step after lint
- Forced: the owner decided 2026-12-15 (asked in session): lower to the ceiling (audience 47, trust_change 67, identity_exchange 19); the work passes to claude
- audience 47, trust_change 67, identity_exchange 19; scripts/check-price-ceiling.test.js fails for any price above the ceiling; deviation §4.2.2 removed

## Run whoami on production from the docs runner with a funded account, then End session and check the revocation (live-checks §4.1) ^docs-runner-live who:curt needs:ops done:2026-12-18

- Steps: docs/ops/docs-runner.md step 6.
- Ran 2026-12-18 with the owner: 200, 12 µ$, credential revoked; see todo/interactive_docs_progress.md. Curt ticks it
- Ticked on the owner's word, 2026-12-18
- Left of live-checks §4.1: 4 examples that need a passkey, reading one report as operator (progress notes)

## Confirm the $50/day agent deposit cap needs:decide who:curt done:2026-12-16

- the owner decided 2026-12-16 (asked in session): keep $50 a day (tally AGENT_TOPUP_DAILY_MICRODOLLARS, live)
- 2026-12-18: the owner authorized initial workload key setup. DBA_WORKLOAD_KEYS was stored in GitHub Actions and deployed; the production workload JWKS serves public ES256 and RS256 keys.

## The approval page says when a grant has no spending limit (§9.3) ^approve-no-limit who:claude needs:js done:2026-12-16

- frontend/js/approve.js (#no-spending-limit); approve.spec.js
- done/principles_audit.md: §3.1.3, §9.4, §10.2, §11 met; §4.1.3, §9.3 fixed; §8.3.3 an approved deviation; §3.3.1 partly, rest is ^service-conformance

## Register `dba-run.dev` and turn the runner on (docs/ops/docs-runner.md) needs:ops who:curt #external done:2026-12-18

- 2026-12-13: certificate-authorities wave-1 example added (list CAs + quotes, dba:certificates:read). Worker verification and enrollment tokens still blocked as the progress notes say (redacted JWTs cannot replay; the runner would need credentials:issue)

## Dashboard editor for site sign-in network rules (addresses and latency; API only today, done/signin_latency.md §8) ^dashboard-editor-for done:2026-12-13

- Gates page 'Where sign-ins work' (frontend/js/dashboard-signin-net.js): default and per-site rules with ranges, the account's lists and a round-trip limit; Playwright test; host names stay API only

## Update vendored tally client to client-v0.1.1 ^tally-client-0-1-1 needs:js who:claude done:2026-12-13

- Combined with current main; 2083 unit tests (5 optional skips), 83 browser checks, lint, size limits and strict Tasklines pass. All five client-v0.1.1 files remain pinned; deployment tracked by tally.

## Add the LICENSE file both packages name (MIT) who:claude done:2026-12-13

- packages/verify and packages/cli carry the root MIT LICENSE; npm pack --dry-run lists it; scripts/package-licenses.test.js guards drift

## Publish `@devicebasedauth/verify`, then the CLI, to npm needs:ops,secrets who:curt #external done:2026-12-16

- Published 0.1.0 of both by the owner; installed from npm in an empty folder and run, checksums match. Claude ticks it at the owner's request (told in session it would close once verified)

## Issuer-key compromise recovery ^S9

- [Runbook](../docs/ops/issuer-key-compromise.md).
- Status lists re-sign within the hour of a withdrawal (^resign-withdrawn); named address lists within ~20 h

## Re-sign lists signed by a withdrawn issuer key within the hour, not 12 hours ^resign-withdrawn who:claude needs:js done:2026-12-16

- republishStatusLists re-signs a shard whose recorded kid is withdrawn (src/api/status.js); src/issuer-recovery.test.js; runbook step 3. Named address lists keep their 20-hour schedule

## `?dry_run=1` and balance on billable routes ^S10 who:claude done:2026-12-13

- POST/PUT /api/v1/address-lists declared billable; dry run quotes size and prepaid days (address-list-quote); test in src/address-lists.test.js

## Revocation webhooks to audiences ^B1

- signed `dba-event+jwt` events ([spec/events.md](../spec/events.md)); `handleEvent` in `@devicebasedauth/verify` applies them before the status-list cache expires

## Fleet enrollment tokens (`dbae_`) ^B2

- pre-approved audience, grants and lifetime, ≤ 10,000 uses, ≤ 90 days; devices redeem with their own key, narrowing only

## X.509 client certificates for mTLS ^B3

- ≤ 24 h over the device's own key, per-issuer-key CA at `/.well-known/dba-ca.pem`; `dba certificate`

## Shared replay cache for offline verifiers ^B4

- `ReplayCacheDO` and `durableReplayCache()` in the verify library (fails closed); the Python and Go ports keep in-process caches

## `cronly-job`/`subetha-notify` Actions; subetha issue, check-run and `repository_dispatch` deliveries done:2026-12-14

- dba-actions 9135780 (cronly-job, subetha-notify, stub-dba tests in CI); subetha 5ae1c9b (as_me github_issue, github_check_run, github_dispatch)

## Move cronly prose features off the operator key onto the broker done:2026-12-14

- cronly 1beaac8: prose uses each account's approved dba:models:invoke credential on /api/v1/claude/messages; operator ANTHROPIC_API_KEY removed; flat 500 µ$ fee

## Serve circle gates and service circles in production, replacing the local-only circleGatesAvailable check, so HashBin activation works ^circles-production-fix who:claude needs:js,tests after:circles-production done:2026-12-17

- circles flag (default on); config.circles drives the dashboard; tests in circle-gates and service-circles

## Network constraints follow-ups ^net-followups done:2026-12-13

- All built 2026-12-13; history in [done/network_constraints.md](../done/network_constraints.md), "Follow-up history".

## Polygon areas ^polygon-areas needs:js who:claude done:2026-12-18

- Owner 2026-12-18 in session: build it now
- spec/evaluation.md §3.4; JS/Python/Go verifiers, 28 vectors, 22 cross-checks; src/polygon-areas.test.js

## Show whether a browser can confirm it is you, before anything needs it ^confirm-status needs:js,docs,tests who:claude done:2026-12-19

- GET /api/v1/session/confirmation and the Account page section; src/readiness.test.js, frontend/tests/readiness.spec.js

## Approval and consent pages check everything first, and lead through any missing setup ^approve-readiness needs:js,tests after:confirm-status who:claude done:2026-12-19

- POST /api/v1/enrollments/readiness shares approval's rule; approve and authorize pages list what is missing first; readiness.spec.js covers both kinds of account

## A browser made a device can confirm it is you by signing in with Google or GitHub, in place ^confirm-by-sign-in needs:js,tests who:claude done:2026-12-19

- POST /api/v1/session/reverify { session_token }, refused for another account, an old sign-in or a gated dashboard; clerk-link.test.js, readiness.spec.js. Not tried against live Google or GitHub

## Correct the status text: README's "payments open", Stripe deposits in `docs/business/pricing.md` ^status-text who:claude done:2026-12-13

- §13.3. Check it against L9 first.
- README and pricing.md describe tally, not Stripe; AGENTS.md: Clerk optional, PRINCIPLES.md wins; deviation removed

## The consent screen's other sites start unticked (§9.3) ^connector-untick who:claude needs:js done:2026-12-16

- Owner 2026-12-16 (asked in session): Allow connects only the site the client asked for unless the person ticks more
- frontend/js/authorize.js; authorize.spec.js

## First passkey after 72 hours when nothing can confirm the owner, and day-long read-only approvals ^first-passkey who:claude needs:js,docs,tests done:2026-12-18

- Owner 2026-12-18 (in session). account/first-passkey.js, readsOnlyForADay; src/first-passkey.test.js

## Who may grant a site's actions; device key ids; optional owner links ^dp-grantors who:claude done:2026-12-20

- Part 1 of 3 done 2026-12-20: grantable_by (spec/grantors.md). Next: device key ids (dk), then optional owner links (home)
- Part 2 of 3 done 2026-12-20: device key ids (spec/device-key-ids.md). docs/examples/joined-balances/transcript.json got its dk line by hand: re-record with npm run test:joined -- --write-examples. Next: optional owner links (home)
- Part 3 of 3 done 2026-12-20: optional home links (link_home, home claim, GET/DELETE /api/v1/held), home rules (/api/v1/home-rules, enforced at issue and renewal, tightening revokes), invitations (POST /api/v1/invitations, dba enroll --invitation), Linked devices dashboard page; home_link priced at its floor, proposed (spec/home-links.md, src/home-links.test.js)

## Device messages: signed requests that travel through relays ^dp-messages needs:js,docs,tests after:dp-grantors who:claude done:2026-12-20

- spec/messages.md, 37 vectors passed by JS, Python and Go; authorize takes message; dba message, SDK 1.10.0 signMessage; docs/samples/device-messages.mjs

## Peer authentication between two devices, any transport ^dp-peer needs:js,docs,tests after:dp-messages who:claude done:2026-12-20

- spec/peers.md, 37 vectors passed by JS, Python and Go; createPeer, createServerProof; dba peer listen|connect; SDK 1.11.0 dba.peer; docs/samples/device-peers.mjs in CI

## Roles: named sets of devices, refused when full ^dp-roles needs:js,docs,tests after:dp-grantors who:claude done:2026-12-20

- spec/roles.md, 17 vectors passed by JS, Python and Go; /api/v1/roles and /authorizations; dba roles, dba who-can; MCP who_can, add/remove_role_member; Roles page; docs/samples/device-roles.mjs

## Device sign-in: each device its own user ^dp-sign-in needs:js,docs,tests after:dp-grantors who:claude done:2026-12-20

- spec/device-sign-in.md; src/device-sign-in.test.js, authorize-device.spec.js and the device-sign-in.mjs sample; full check passed (2709 unit, 148 browser tests); login_device 25 µ$ awaits the owner's approval

## SubEtha carries and accepts device messages ^dp-subetha needs:js,tests after:dp-messages who:claude done:2026-12-20

- Built: this repo's side is live (the via claim, SDK 1.12.0). SubEtha's side (spec §8.3) is rebased on its main at ded575f and its whole suite passes; 3 commits ending 109cdc9 wait to be pushed from /private/tmp/claude-501/s/695797066548/scratchpad/siblings/subetha-new. Pushing deploys subetha.us
- subetha 109cdc9 on main (device messages spec §8.3); CI run 50681025774 joined-stack: a message signed by one account's phone opened another's portal through SubEtha

## QR code, Bluetooth and local network channels ^dp-local needs:js,docs,tests after:dp-peer who:claude done:2026-12-20

- spec/local-channels.md, 11 vectors passed by JS, Java and Swift; dba peer --lan|--qr|--ble, dba message send; 2728 unit and 148 browser tests passed. Bluetooth only against a simulated radio

## Portal and menu-display samples, with docs ^dp-example needs:js,docs,tests after:dp-peer,dp-roles,dp-sign-in,dp-subetha done:2026-12-20

- Built and landed 2026-12-20; passed through the real SubEtha locally. Tick once ^dp-subetha is published
- portal and menu examples pass in CI samples and through real SubEtha in joined-stack (run 50681025774)

## link_home in the CLI and browser SDK ^dp-link-clients needs:js,tests who:claude done:2026-12-20

- SDK enroll({ link_home: slot }), dba enroll --link-home PROFILE; link-home.test.js, dba.test.js

## Joined examples here and in siblings: record dk ^dp-joined-rerecord needs:js who:claude done:2026-12-20

- One commit each for hashbin.org and cronly waits to be pushed from /private/tmp/claude-501/s/695797066548/scratchpad/siblings/. Then bump the three pins in .github/workflows/ci.yml; joined-stack stays red until then
- hashbin.org d297767, cronly ff78ac1, subetha a20dea9 re-recorded with dk; pinned in ci.yml c6d49bba; joined-stack green in run 50681025774

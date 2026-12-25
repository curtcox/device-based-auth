# Notes of finished tasks, continued

Moved from TASKS.md to keep it under its size limit; earlier ones are in [tasks_notes.md](tasks_notes.md).

## Records do not outlive what paid for them ^L15

- `AccountDO.compact()` drops expired records after 13 months; deletes are priced in

## Credential format ^D2 needs:decide who:curt done:2026-12-15

- Implemented, awaiting approval
- Compact JWS (ES256) with readable inspect views; X.509 export for mTLS (B3).
- Forced: approved by the owner 2026-12-15 (asked in session)

## Location constraints ^D4 done:2026-11-18

- Network-observed or device-reported, per grant (`where.source`); neither is tamper-proof without attestation (B5).

## Billing across sibling sites ^D5 done:2026-11-18

- Separate balances and Stripe products per site; since superseded by tally's shared balance (2026-12-09), whose allowance moves also replace D19.

## Prices ^D6 done:2026-11-18

- corrected by D15/D18
- Issue/rotate 89, renew 25, online decision 15, metered read 9, token 9, OIDC sign-in 15, audience 100, security email 200; $5 minimum deposit.
- Recalibrate from measured costs (S3).

## Site sign-in alongside Clerk ^D7 done:2026-11-27

- Direct DBA sign-in alongside Clerk: device-bound sessions on cronly and hashbin, DBA OIDC on subetha.
- Custom OIDC inside Clerk is optional.

## DPoP replay after an account object restarts ^D15 done:2026-11-22

- DPoP server nonces (RFC 9449 §8) for an object's first 60 s; SDK v1.4.0+, dashboard, CLI and samples answer them.
- Online `/authorize`'s replay cache stays in memory (review log, Known limits).

## GitHub: who holds access, identity, billing ^D21 done:2026-11-29

- One operator GitHub App run by DBA mints down-scoped tokens or proxies under DBA grants; no sibling holds a GitHub secret; GitHub is a linked identity on DBA.
- [Plan](../todo/github_integration.md) §2.

## Status text drift: net rules, SDK timed nonces, circles ^status-drift-net who:claude needs:docs done:2026-12-17

- master_plan net/SDK text fixed; B19 corrected: circles are local-only in production

## Guide gate changes through reverification ^gate-reverify-ui who:claude needs:js,tests done:2026-12-17

- Gate forms offer Confirm it is you, then Try again; reverify.spec.js covers both cases

## Let a caller ask the owner to approve one exact account change, over REST and MCP ^owner-approved-changes needs:js,docs,tests who:claude done:2026-12-20

- POST /api/v1/change-requests, MCP request_change, dba changes; change-requests.test.js, changes.test.js, changes.spec.js

## API keys over REST, MCP and the CLI, with the secret sealed to the requester ^api-keys-api needs:js,docs,tests after:owner-approved-changes who:claude done:2026-12-20

- keys:read/keys:write; change kind key_create with a JWE-sealed secret collected once; dba keys; MCP list/create/revoke_api_key; api-keys-api.test.js, packages/cli/keys.test.js

## Add, remove and test gates from MCP and the CLI ^gates-mcp needs:js,docs,tests after:owner-approved-changes who:claude done:2026-12-20

- MCP get_gate, add_gate, remove_gate, test_gate; dba gates show|add|remove; GET /api/v1/gates/{id}; change-requests.test.js, changes.spec.js

## Accept account_events in the audience file and its MCP tools ^account-events-apply needs:js,docs,tests after:owner-approved-changes who:claude done:2026-12-20

- dba audiences plan|apply and plan_audience|apply_audience; audiences.test.js covers the key, device, denied and resumed paths

## One guide to registering a site, linked from everywhere people look ^audience-setup-docs needs:docs,tests who:claude done:2026-12-20

- Guide /docs/site-setup.html linked from every place listed; docs-links.test.js keeps it so

## Sibling changes start from a clean clone of GitHub main, not a local checkout: a script that clones each sibling, checks it is not behind, and pushes only the commits it made (local checkouts carried an unpushed commit into the clone, and pushing to them was refused) ^sibling-clean-clone who:claude needs:js,docs done:2026-12-20

- scripts/sibling.mjs clone/push; sibling.test.js

## Order cross-repo changes so CI never waits red: push the siblings, then bump the pins in ci.yml in one step; document it in docs/ops/joined-local.md (joined-stack was red from 10ea512e until c6d49bba) ^pin-ordering who:claude needs:docs done:2026-12-20

- docs/ops/joined-local.md#changing-a-sibling; sibling.mjs pin refuses commits not on main

## dev-joined fails, not skips, the device-to-device check in CI when a pinned sibling lacks the feature (--strict, as DBA_SAMPLES_STRICT does for samples) ^joined-strict who:claude needs:js done:2026-12-20

- Strict mode (DBA_JOINED_STRICT=1), set in CI; joined-strict.test.js; local strict run passed

## Sample runner kills each sample's whole process tree and times it out (an orphaned dba peer listen hung a run) ^samples-reap who:claude needs:js,tests done:2026-12-20

- scripts/samples-command.mjs: own process group, leftovers stopped and fail the sample; 27 samples passed

## Long local checks (full check, e2e, samples) keep the Mac awake and report a suspend instead of timing out (sleep caused 5 false e2e failures) ^checks-awake who:claude needs:js done:2026-12-20

- scripts/awake.mjs wraps test:e2e/samples/examples/conformance/joined; reports sleep

## Identify tools that would have flagged these problems in the build and release process; record the candidates and choices in docs/ops (pre-push, CI, scheduled jobs, lint) ^push-lessons-tools who:claude needs:docs done:2026-12-20

- docs/ops/build-guards.md: seven problems, candidates and choices (sibling.mjs, nightly joined run, --strict, lint rule, process groups, leftover check, awake.mjs)

## Push guard: before pushing to a sibling, list the commits that are not on GitHub main and refuse any not made by this change (would have caught 27aafb4) ^push-guard who:claude needs:js,tests after:push-lessons-tools done:2026-12-20

- sibling.mjs push --expect N refuses foreign origins, moved main and other commit counts

## Scheduled joined-stack run against each sibling's current main, warning when the pins lag or sibling main breaks the joined checks and examples ^pins-nightly who:claude needs:js after:push-lessons-tools done:2026-12-20

- joined-nightly.yml: joined-stack.yml at sibling main, pins report; CI checks pins are on main

## Lint rule refusing async reads of fd 0 (readFile(0)), with a real-process stdin test for every CLI option that takes - (the shipped dba message --body - bug) ^stdin-lint who:claude needs:js,tests after:push-lessons-tools done:2026-12-20

- no-restricted-syntax for readFile(0) (eslint-rules.test.js); packages/cli/stdin.test.js covers 7 options

## Test runners report child processes left running after a test or sample, and fail in CI ^leftover-procs who:claude needs:js,tests after:push-lessons-tools done:2026-12-20

- test-utils/leftover-processes.js fails a test file leaving children (caught esbuild in build-sdk.test.js)

## Architecture hygiene ^arch-hygiene done:2026-12-20

[Plan](architecture_hygiene.md). Its parts, moved from TASKS.md:

- [x] A1 Routes carry their handler ^route-handlers needs:js,tests who:claude done:2026-12-20
- [x] A2 Route attributes, not name checks ^route-attributes needs:js,tests after:route-handlers who:claude done:2026-12-20
- [x] A3 OpenAPI from route metadata ^openapi-from-routes needs:js,docs after:route-attributes who:claude done:2026-12-20
- [x] A4 Time units and limits in one place ^policy-constants needs:js,tests who:claude done:2026-12-20
- [x] A5 Declared AccountDO operations ^account-ops needs:js,tests who:claude done:2026-12-20
- [x] A6 Rules in AGENTS.md ^arch-rules needs:docs done:2026-12-20
- [x] B1 Survey checking tools ^arch-tools-survey needs:js who:claude done:2026-12-20
- [x] B2 Lint name branching ^lint-name-branching needs:js,tests who:claude done:2026-12-20
- [x] B3 Magic numbers, duplication ^lint-constants needs:js,tests done:2026-12-20
- [x] B4 Module boundaries ^module-boundaries needs:js,tests who:claude done:2026-12-20
- [x] B5 Complexity ratchet ^complexity-ratchet needs:js,tests who:claude done:2026-12-20
- [x] B6 Checks in the release gate ^arch-release-gate needs:js,ops after:arch-tools-survey who:claude done:2026-12-20
- [x] Remove exports nothing imports (knip: 218 in src/) ^unused-exports needs:js,tests after:arch-tools-survey who:claude done:2026-12-20

## Owner requests, December 2026: finished parts ^owner-requests

Moved from TASKS.md.

- [x] Status text drift: net rules, SDK timed nonces, circles ^status-drift-net who:claude needs:docs done:2026-12-17
- [x] Reads on a stale status list? ^stale-status-reads who:curt needs:decide done:2026-12-18
  Owner 2026-12-17: not needed (answer in the plan)
- [x] Connector tokens for other audiences ^thirdparty-connectors needs:js done:2026-12-18
- [x] Cloudflare and Stripe links ^cloudflare-stripe-links needs:js done:2026-12-18
- [x] Polygon areas ^polygon-areas needs:js who:claude done:2026-12-18
- [x] Location reliability tool ^location-reliability needs:js done:2026-12-18
- [x] Named area and time-window lists ^named-area-lists needs:js who:claude done:2026-12-18
- [x] Guide gate changes through reverification ^gate-reverify-ui who:claude needs:js,tests done:2026-12-17
- [x] Investigate safe first-gate setup ^first-gate-setup who:claude needs:js,tests done:2026-12-17
- [x] Investigate staged audience provisioning ^stage-provisioning needs:js done:2026-12-18
- [x] Generic OIDC broker links (Cloudflare first) ^oidc-broker-links needs:js who:claude done:2026-12-18
- [x] Resource-scoped audience routes and dba audiences plan/apply ^audience-resources needs:js who:claude done:2026-12-18
- [x] Browser page for location reliability samples (phones) ^location-reliability-web needs:js who:claude done:2026-12-18
- [x] Verify audience domain ownership through REST and MCP ^dba-domain-proof needs:js,docs,tests who:claude done:2026-12-18
- [x] MCP tools for staging an audience (SP4: get_audience, plan_audience, apply_audience) ^staging-mcp-tools needs:js who:claude done:2026-12-18
- [x] One-click audience registration from a site's own setup file ^audience-setup needs:js,docs,tests who:claude done:2026-12-18
- [x] Push account changes to the owner's own audiences ^account-change-events needs:js who:claude done:2026-12-19
- [x] Let a caller ask the owner to approve one exact account change, over REST and MCP ^owner-approved-changes needs:js,docs,tests who:claude done:2026-12-20
- [x] API keys over REST, MCP and the CLI, with the secret sealed to the requester ^api-keys-api needs:js,docs,tests after:owner-approved-changes who:claude done:2026-12-20
- [x] Add, remove and test gates from MCP and the CLI ^gates-mcp needs:js,docs,tests after:owner-approved-changes who:claude done:2026-12-20
- [x] Accept account_events in the audience file and its MCP tools ^account-events-apply needs:js,docs,tests after:owner-approved-changes who:claude done:2026-12-20
- [x] Should an OAuth grant be able to name the audiences it may change? ^oauth-audience-resources needs:decide who:curt done:2026-12-20
  Owner 2026-12-20: yes, add it; built in ^oauth-audience-grants
- [x] One guide to registering a site, linked from everywhere people look ^audience-setup-docs needs:docs,tests who:claude done:2026-12-20
- [x] Say when a device credential does the job and no API key is needed ^key-or-device-docs needs:docs who:claude done:2026-12-20
  Table in the docs and on the API keys page, before the form
- [x] Make a refused API key's 401 and its docs say what to fix ^invalid-auth-help needs:js,docs,tests who:claude done:2026-12-20
  401 carries reason wrong_scheme, malformed, altered or not_accepted; api-key-errors.test.js
- [x] Show whether a browser can confirm it is you, before anything needs it ^confirm-status needs:js,docs,tests who:claude done:2026-12-19
- [x] Approval and consent pages check everything first, and lead through any missing setup ^approve-readiness needs:js,tests after:confirm-status who:claude done:2026-12-19
- [x] Explain the 72-hour wait and the waiting-passkey warning in the accounts guide, linked from both ^first-passkey-docs who:claude needs:docs done:2026-12-19
- [x] Show the 72-hour wait's reasons and end where it is offered ^first-passkey-wait-help needs:js,tests who:claude done:2026-12-20
  The offer lists the reasons and gives the exact start date; signup.spec.js
- [x] Make the waiting-passkey warning say which browser added it, calmly when it is this one ^first-passkey-warning-help needs:js,tests who:claude done:2026-12-20
  added_by names the browser; calm in that browser, an alarm elsewhere; first-passkey.test.js, signup.spec.js
- [x] Document Google or GitHub sign-in and DBA alone as equals ^both-sign-ins-docs who:claude needs:docs done:2026-12-19
- [x] A browser made a device can confirm it is you by signing in with Google or GitHub, in place ^confirm-by-sign-in needs:js,tests who:claude done:2026-12-19
- [x] Browser tests of every sign-in page for both kinds of account ^both-sign-ins-tests needs:js,tests who:claude done:2026-12-20
  both-sign-ins.spec.js: sign-in, approval, linking, recovery and wording; a stand-in for Clerk in tests/google.js
- [x] Should a site be able to ask for the person's name, email or GitHub login? ^sign-in-claims needs:decide who:curt done:2026-12-20
  Owner 2026-12-20: yes, with consent; built in ^sign-in-claims-build
- [x] Approve the price of a change request, 72 µ$ ^change-request-price needs:decide who:curt done:2026-12-20
  At its floor (worst-case cost 43 µ$); docs/business/pricing.md, src/utils/pricing.js
  Approved by the owner in session 2026-12-20
- [x] OAuth grants name the audiences they may change; the consent page picks the sites ^oauth-audience-grants needs:js,docs,tests who:claude done:2026-12-20
  Consent page names the sites and a monthly limit; src/oauth-audience-grants.test.js
- [x] OIDC scopes for name, email and GitHub login: the consent page lists each and the person may decline any ^sign-in-claims-build needs:js,docs,tests who:claude done:2026-12-20
  Consent page sends only what is ticked or typed; src/sign-in-claims.test.js
- [x] Change named area, hours and address lists by change request, with MCP tools for the lists ^list-change-requests needs:js,docs,tests who:claude done:2026-12-21
  todo/owner_requests.md, "Owner steps that still need the dashboard"
  Kinds list_replace and list_delete, five MCP tools, --wait on set and delete, the whole new list on the Approvals page; src/list-changes.test.js, packages/cli/list-changes.test.js, frontend/tests/changes.spec.js. A request holds up to 10 KiB of a list, which the 72 µ$ price covers
- [x] Add and remove workload trust policies by change request, from the CLI and MCP ^trust-policy-requests needs:js,docs,tests who:claude done:2026-12-21
  todo/owner_requests.md, "Owner steps that still need the dashboard"
  Kinds trust_policy_add and trust_policy_remove, dba workload policies list|show|add|remove, three MCP tools; src/trust-changes.test.js and packages/cli/trust-policies.test.js. gates, roles, lists and policies now share one changeOrAsk in the CLI
- [x] Share linked sites' balances by change request; thresholds and turning it off by scope ^joined-share-requests needs:js,docs,tests who:claude done:2026-12-21
  todo/owner_requests.md, "Owner steps that still need the dashboard"
  Change kind joined_enable, scope joined:write, dba balances share|alert|stop and three MCP tools; src/joined-changes.test.js, packages/cli/balances.test.js
- [x] An enrollment request may propose periodic confirmation, filled in on the approval page ^enroll-confirm-proposal needs:js,docs,tests who:claude done:2026-12-21
  todo/owner_requests.md, "Owner steps that still need the dashboard"
  confirm in dba-enroll+jwt; approval page fills it in; SDK 1.13.0, frame 1.7, dba enroll --confirm-every; src/confirm-proposal.test.js and approve.spec.js
- [x] Take over a site from another account by domain proof, a waiting period and notices ^audience-reclaim needs:js,docs,tests who:claude done:2026-12-21
  todo/owner_requests.md, "Owner steps that still need the dashboard"
  src/api/audience-takeover.js, spec/domain-proof.md; REST, dba audiences takeover, MCP and dashboard; 7-day wait, old credentials revoked. Unit, cost and browser tests
- [x] Publish the npm packages from GitHub Actions with trusted publishing ^npm-trusted-publishing needs:js,tests who:claude done:2026-12-21
  todo/owner_requests.md, "Owner steps that still need the dashboard"
  publish-npm.yml and scripts/npm-release.mjs (check in CI, pack with an install test); versions are now verify 0.3.0 and CLI 0.2.0, tried against npm with a dry pack, not published
- [x] Document the steps only a person can do, why, and the exact page for each ^owner-only-steps needs:docs who:claude done:2026-12-21
  todo/owner_requests.md, "Owner steps that still need the dashboard"
  frontend/docs/owner-steps.html, linked from the docs home, site setup, the site map and llms.txt; each page and command checked against the dashboard and the CLI

## Lessons from the 2026-12-20 sibling pushes: finished parts ^push-lessons

Moved from TASKS.md.

- [x] Sibling changes start from a clean clone of GitHub main ^sibling-clean-clone who:claude needs:js,docs done:2026-12-20
- [x] Cross-repo changes ordered so CI never waits red ^pin-ordering who:claude needs:docs done:2026-12-20
- [x] dev-joined --strict fails, not skips, on a missing sibling feature ^joined-strict who:claude needs:js done:2026-12-20
- [x] Sample runner kills each sample's process tree and times it out ^samples-reap who:claude needs:js,tests done:2026-12-20
- [x] Long local checks keep the Mac awake and report a suspend ^checks-awake who:claude needs:js done:2026-12-20
- [x] Tools that would have flagged these problems, recorded in docs/ops ^push-lessons-tools who:claude needs:docs done:2026-12-20
- [x] Push guard: refuse sibling commits this change didn't make ^push-guard who:claude needs:js,tests after:push-lessons-tools done:2026-12-20
- [x] Scheduled joined-stack run against each sibling's current main ^pins-nightly who:claude needs:js after:push-lessons-tools done:2026-12-20
- [x] Lint rule refusing async reads of fd 0 ^stdin-lint who:claude needs:js,tests after:push-lessons-tools done:2026-12-20
- [x] Test runners report child processes left running ^leftover-procs who:claude needs:js,tests after:push-lessons-tools done:2026-12-20

## Pay down what is left of the lint baseline: copied code in AccountDO, the CLI and scripts, then the most complex functions ^debt-paydown-2 needs:js,tests who:claude done:2026-12-21

- Baseline since the start: duplicated lines 922 to 326, complexity over the limit now 354 (725 before the last batches). Rewrites compared old against new on random inputs. Left on purpose: frame and docs-kit sources (each needs a release), copies in the chrome extension, office add-in and spfx packages, qrEncode, sample-vendors, frontend authorize/builder pages, op_sign_in, proxyRequest

## Third paydown of the lint baseline: the Worker (src/) to zero first, then packages/verify and the CLI ^debt-paydown-3 needs:js,tests who:claude done:2026-12-21

- Baseline: complexity over the limit 353 to 194, statements 195 to 149, lines 170 to 142, duplicated lines 260 to 150; depth 4 to 0, parameters 9 to 2. src/, packages/verify and packages/cli have no function over a limit. Left on purpose: frame and docs-kit (each needs a release), extension/add-in/spfx copies, frontend pages, sample-vendors, and the reliability limits copied in dashboard-net.js

## Pay down the lint baseline in the frontend pages: split the functions over the limits, share copied code ^debt-paydown-4 needs:js,tests who:claude done:2026-12-21

- Frontend pages have no function over a limit and no copied code: builder, inspector, authorize, approve, recover, credential and gate pages split into steps; networkOf shared from packages/verify; mono() in html.js. Baseline: complexity 194 to 152, statements 149 to 126, lines 142 to 65, duplicated lines 150 to 122, parameters 2 to 0

## Fifth paydown of the lint baseline: scripts, the Apps Script client, the Looker Studio connector and the conformance export (none needs a release) ^debt-paydown-5 needs:js,tests who:claude done:2026-12-21

- scripts, Apps Script, Looker Studio and the conformance export have no function over a limit. Old and new deploymentProblems agree on 20,000 random environments; plugin builds are byte-identical; samples 27 passed. Baseline: complexity 152 to 87, statements 126 to 99, lines 65 to 34. Left: frame and docs-kit (each needs a release), the extension/add-in/spfx copies

## Sixth paydown of the lint baseline: the embeddable frame and the docs kit, each with a new release ^frame-docs-kit-release needs:js,tests who:claude done:2026-12-21

- Frame 1.8 released (behaves as 1.7); fuzzed old vs new policy on 100,000 inputs with no difference. Docs kit next
- Frame 1.8 (6befb138) and docs kit 1.0.13: complexity, statements, lines, depth and params all at 0 in the lint baseline; fuzzed old vs new (markdown 50k docs, manifest/front matter/transcript 110k cases, 0 differences); generated docs identical apart from the kit version

## Hand a new key's secret straight to a command ^key-to-command needs:js,tests who:claude done:2026-12-23

- dba keys create|collect … -- COMMAND and the same for enrollment-tokens, dba keys forget; a failed command revokes the key; packages/cli/secret-command.test.js with real processes; CLI 0.3.0, not published

## Limit an API key to one site ^key-one-site needs:js,tests who:claude done:2026-12-23

- audiences on POST /api/v1/keys and key_create, dba keys create --aud, dashboard field; held on /authorize, service circles and both event routes, refused elsewhere but whoami; device grants naming a site held the same; src/site-keys.test.js

## Say which account must approve a command's request ^request-account needs:js,tests who:claude done:2026-12-23

- dba enroll --account and --site put requested_account in the request; the approval page names the account, offers to switch and keeps the request and edits, and never revokes a device browser; packages/cli/enroll-account.test.js, frontend/tests/readiness.spec.js

## Design pairing in both directions ^pair-design needs:docs who:claude done:2026-12-22

- Either screen can show the code and either camera can read it, since a computer may have no camera. It must work inside an app opened from the Home Screen on iPhone: that keeps its own sign-in, and the phone's Camera app opens Safari instead, so scan from within the page or show the code there. A short typed code for when no camera works. Codes are single use and last about two minutes. Cover a photographed code, a code sent by a stranger to be approved (the approver sees who is asking, and what it will be able to do), and a device already in another account. Reuse the enrollment and approval that exist, and spec/local-channels.md where it fits. Update the threat model.
- spec/pairing.md: both directions, the Home Screen app, typed codes, who may approve and the threats. (2026-12-22)

## Pair by code: server and SDK ^pair-core needs:js,tests who:claude after:pair-design done:2026-12-22

- Tests: used twice, expired, approved by the wrong account, refused, approved while the new device is offline, and rate limits on guessing the typed code.
- src/api/pairing.js, one object per code; src/pairing.test.js. The SDK needed no change: the pages are on this origin and use its keys and signed request. (2026-12-22)

## "Add a device" and "I have another device" pages ^pair-pages needs:js,tests who:claude after:pair-core done:2026-12-22

- On the sign-in, sign-up and recovery pages, and on the dashboard. First choice on each, before Google, GitHub or recovery. Tests in two browser contexts, with a fake camera, in each direction.
- Devices page, /pair.html and first on every sign-in panel; frontend/tests/pairing.spec.js, each direction by camera and by typing, read by the QR reader Safari gets. Signing up and recovering reach it through the dashboard's sign-in panel. (2026-12-22)

## Return to the site that asked ^pair-return needs:js,tests who:claude after:pair-pages done:2026-12-22

- Pairing begun from a site's sign-in ends signed in at that site, with nothing to retype.
- Pairing on /authorize.html goes on to the site that asked; prompt=select_account opens the choice at once. (2026-12-22)

## Set up the trusted publisher for both packages on npmjs.com ^npm-publisher-setup who:curt needs:ops done:2026-12-21

- The exact settings and the page for each package are in docs/ops/deployment.md §6; the workflow file is publish-npm.yml, the environment npm
- Owner approved in session 2026-12-21; verify 0.3.0 and CLI 0.2.0 are on npm

## Release the CLI with keys, gates, changes and audience commands; npm still has 0.1.0 without them ^cli-release needs:js,tests after:npm-publisher-setup done:2026-12-21

- Verified npm currently serves CLI 0.1.0 and verifier 0.2.0. npm-release check --strict passed and pack built and tested verifier 0.3.0 plus CLI 0.2.0 in an empty install. Waiting on both npm trusted publishers and owner approval to dispatch publish-npm.yml.
- Owner approved in session 2026-12-21; npm serves @devicebasedauth/verify 0.3.0 and @devicebasedauth/cli 0.2.0

## Turn on linked sites' events by change request, from the CLI and MCP ^site-events-requests needs:js,docs,tests who:claude done:2026-12-21

- todo/owner_requests.md, "Owner steps that still need the dashboard, part 2"
- Change kind joined_events_enable (topic, sources and budget approved together; carried out once); GET/DELETE /api/v1/joined/events with joined:write and no approval; dba site-events show|share|stop; MCP site_events, share_site_events, stop_site_events

## Make enrollment tokens by change request, from the CLI and MCP ^enrollment-token-requests needs:js,docs,tests who:claude done:2026-12-21

- todo/owner_requests.md, "Owner steps that still need the dashboard, part 2"
- Change kind enrollment_token_create (src/api/token-changes.js), sealed secret collected once; dba enrollment-tokens; MCP list/create/revoke_enrollment_token; src/enrollment-token-changes.test.js, packages/cli/enrollment-tokens.test.js

## Hand a phone's location samples to the CLI, sealed to its key ^location-sample-handoff needs:js,docs,tests who:claude done:2026-12-21

- todo/owner_requests.md, "Owner steps that still need the dashboard, part 2"
- dba location receive + POST/GET /api/v1/location-handoffs (location_handoff, 49 µ$) + public upload; phone page Send to the CLI; sealing moved to packages/verify/src/sealed.js; src/location-handoffs.test.js, src/cost-counts-handoffs.test.js, packages/cli/location-receive.test.js, tools.spec.js

## Make it hard to miss which account you approve or sign in with ^md-show-account needs:js,tests who:claude done:2026-12-24

- approve.html and authorize.html say "Signed in as …" and the account id in small print, and offer no way to change it there. Show it prominently, with how it is signed in, say when the account is new or empty, and add "Use another account". Tests: both pages, each kind of sign-in, and that switching keeps the request.
- Both pages show the account id, how it is signed in, a warning when it was opened today or has no balance, and Use another account; frontend/tests/account-card.spec.js covers each kind of sign-in and that switching keeps the request

## Say when a sign-in is about to open a new account ^md-ask-first needs:js,tests who:claude done:2026-12-24

- A first Google or GitHub sign-in creates an account at once. Offer "I already have an account" (link this sign-in from a device that is in it, or recover onto this one) before anything is stored.
- A Google or GitHub sign-in without an account answers 409 account_not_opened and stores nothing; only POST /api/v1/account opens one, after the sign-in panel has asked (frontend/js/first-sign-in.js). Tests: src/named-account.test.js, frontend/tests/first-sign-in.spec.js

## Test every way to add a device to an existing account ^md-join-tests needs:js,tests who:claude done:2026-12-24

- From a clean second browser, each ending in the same account id: Google, GitHub, a passkey, approval by another device, a recovery code, and a verified email address after its wait. Then the command line, and an app through the SDK. signup.spec.js covers only the recovery code in a second browser.
- frontend/tests/join-account.spec.js: Google, GitHub, a synced passkey, a recovery code and an emailed link (its 72 hours simulated; the real wait is in src/email-recovery.test.js), each from a clean second browser. By a signed-in device: pairing.spec.js. Command line: packages/cli/account.test.js and enroll-account.test.js. SDK: enrollment.spec.js and packages/browser-sdk/account.test.js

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
- [Plan](todo/github_integration.md) §2.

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

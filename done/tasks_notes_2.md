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

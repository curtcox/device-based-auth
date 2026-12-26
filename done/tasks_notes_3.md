# Notes of finished tasks, third part

Moved from TASKS.md to keep it under its size limit; earlier ones are in [tasks_notes.md](tasks_notes.md)
and [tasks_notes_2.md](tasks_notes_2.md).

## Let accounts made by paying close when dormant: tally tells DBA whether the account holds any money (yes or no), since their device is the only way to reach it ^dormant-signup-accounts

- Owner 2026-12-16 (asked in session): tally may tell DBA whether an account holds any money, yes or no; build it, still switched off until D8's legal review

## Offer the nearby device without scanning ^pair-nearby

- When both are on the same network, the signed-in device can list the new one's request, so there is nothing to scan: the person checks that both show the same number, then approves. Being on the same network only says whom to ask and never lets anyone in. The new device must learn nothing about who else is on the network (a cafe or office shares one address). Falls back to the code when the addresses differ.
- Add a device lists new devices waiting on the same network; the owner types the 4 digits one shows, then approves as before. Being listed lets nobody take it, and the new device learns nothing (spec/pairing.md 1.1). src/pairing.test.js, pair-nearby.spec.js in Chromium and WebKit

## Move a device that is in a stray account ^pair-switch

- Pairing signs the device out of the other account and says so. If the Google or GitHub sign-in used there can be linked to this account, offer that in the same step.
- /pair.html#move and the Devices page move a signed-in browser. It first says what it leaves (other_ways_in), refuses when it is the account's only way in, ends the Google or GitHub sign-in left underneath and offers it to the new account. move-account.spec.js in Chromium and WebKit, src/recovery.test.js. Not tried with real Google or GitHub sign-ins: ^pair-real

## Link a sign-in that has already opened an account of its own ^md-link-used-signin

- Refused with clerk_user_has_account when that account has a balance, credentials or keys (clerk-link.js), which is the common case for someone with two accounts. Design: [done/link_used_signin.md](../done/link_used_signin.md). Never loosens the recent sign-in either side needs.
- The page shows what the other account keeps and moves only the sign-in once agreed; that account must keep another way in, its dashboard gate and network rule hold, both are told, unlinking gives it back. src/moved-sign-in.test.js, both-sign-ins.spec.js.

## Let one account have both Google and GitHub ^md-several-signins

- One linked sign-in per account today; Google and GitHub with different email addresses open different accounts. Tests: add, list and remove each; the last way in cannot be removed.
- Account page lists each Google/GitHub sign-in by name, adds up to five and unlinks any one (GET/POST /account/clerk-link, DELETE …/{id}); src/clerk-link.test.js and both-sign-ins.spec.js. CLI 0.3.1 (problem reports drop the sign-in's id) waits for the next release.

## Test several devices living side by side ^md-side-by-side

- Each listed with a name that tells it apart; signing out, revoking or losing one leaves the others; a revoked device's site sign-ins and approvals stop; a replacement can be added; a device in another account sees and can approve nothing of this one.
- side-by-side.spec.js and src/revoked-mid-sign-in.test.js. Fixed on the way: a revoked device's unredeemed sign-in code is refused; devices get distinct names (frontend/js/device-name.js); every page offers Sign in again when its device was revoked

## Run those tests in WebKit at phone size ^md-webkit

- Playwright project iphone (iPhone 15, WebKit): join-account and side-by-side, also in CI

## Decide what an account must keep before its sign-in moves to another ^md-link-decide

- Owner 2026-12-24: it keeps another way in; its money and devices stay there

## Close a dormant account whose own sign-in was moved to another (checkDormancy skips linked_to) ^md-moved-dormant

- An account whose own sign-in was moved or deleted closes like one made by paying: only when tally says it holds no money, keeping unused recovery codes and where the sign-in went. Its notice says how to get in. Still off (DORMANT_CLOSURE). src/dormant-accounts.test.js

## Offer subetha:reports:setup (gated, never fail-open) in the subetha catalog ^subetha-reports-scope

- Seeded v32: lets a device or connected client turn a topic's problem reports on, with the owner approving each change. Before subetha.us offers it, so no client asks for a scope unknown here.

## Bring the gateway's copy of subetha's tools up to date ^gateway-subetha-tools

- spec/tools/subetha.us.json lacks subetha's alert setup and report settings tools and its topic tools' new scope. sync-tool-catalogs.mjs brings them into /mcp/all, where clients could then manage topics, endpoints and tokens: decide which belong in the gateway first. gateway.test.js expects subetha's topic tools to be unreachable. The file is 62 KiB of 64.
- Owner 2026-12-24: offer only the read-only new tools a DBA scope covers; the rest stay out
- The gateway offers subetha's five new read-only tools and list_topics; create_topic and every other tool that changes settings is left out by name in scripts/gateway-tools.mjs, which stops at an undecided one. Hashbin's copy is ^gateway-hashbin-tools

## Turn on circles in production? (circleGatesAvailable is local-only; HashBin needs it) ^circles-production

- Owner 2026-12-17 in session: "Do it." (turn circles on in production)

## Run a site from another of its owner's accounts ^site-delegate

- Owner 2026-12-24: build option 2 as proposed: no settings changes, 7-day wait, one delegate per site
- Built as proposed (done/site_delegate.md): mayActFor in the five checks, a 7-day wait, notices to both, dba audiences delegate, MCP list/end tools and the Audiences page; src/audience-delegate.test.js covers the plan's cases

## Approve home_link at 10 µ$, its floor (docs/business/pricing.md) ^dp-home-link-price

- Approved by the owner in session 2026-12-20

## CLI: remember the profile's account; store no other's credential ^ra-cli

- A profile keeps its account per server, also after revoke; the next enroll names it, --any-account lets another, and a credential of any other account is refused unsaved; packages/cli/enroll-account.test.js

## Server: refuse another account before opening or storing one ^ra-server

- DBA-Account header, checked for every kind of sign-in before the account's object is called (409 account_mismatch); Clerk's webhook opens no account, the first accepted request does and reads the address from Clerk. src/named-account.test.js

## Pages: a wrong sign-in opens nothing ^ra-pages

- holdTo(account) in frontend/js/sign-in.js: a sign-in to another account is ended, one from before is left alone, pairing names the account; used by approve.html. frontend/tests/right-account.spec.js

## Let a site name the account (OpenID Connect) ^ra-site

- claims/id_token_hint name the account (src/api/oidc-request.js), checked at the page and again before a code; createOidcClient begin({ account }); prompt=none answers interaction_required; docs index #oidc-account

## SDK: enroll() names the account, never drops it ^ra-sdk

- SDK v1.14.0: enroll({ account | owner_of }); another account's credential is refused and not kept; unknown options are refused. Pairing honours requested_account before the code is spent

## Say before Approve that a site refuses this account ^ra-grantors

- describe answers accepted_accounts, readiness the need grantor; approve.html shows it in place of Approve, and a single accepted account counts as named. src/services/grantors.js

## Remember a browser's accounts and how each signs in ^ra-remember

- frontend/js/accounts-here.js (local storage only), expected by renderSignIn when nothing is named; Use another account / forget / turn off; docs accounts.html#remembered

## Approval links name their account ^ra-links

- dashboardLink (src/utils/dashboard-link.js) names the account in approve_url, push notices and security emails; the dashboard holds to it (frontend/js/link-account.js, app.js). A circle's join_url is unchanged: programs read its token

## Honour prompt=login: make the person confirm it is them, or answer login_required ^ra-prompt-login

- prompt=login needs a confirmation from the last 10 minutes; the ID token says when in dba_confirmed_at, and createOidcClient checks it; login_required when the person goes back unconfirmed

## Transfers between one person's own site balances ^D19

- Owner wants them
- Same DBA account only; refundability travels with the credit; 7-day hold on new deposits; $1 minimum, $500/day proposed.
- Needs legal/accounting review; not built.
- [Plan](../todo/joined_accounts.md) §7.
- Owner 2026-12-16 (asked in session): build now with the proposed rules, switched off; legal and accounting review still decides turning it on (^own-transfers)

## Build transfers between one person's own site balances (joined_accounts.md §7) in DBA and tally, switched off until D19's legal review ^own-transfers

- Not built: tally already moves one person's money between site allowances (POST /v1/allowances/move, hold_move) on one ledger, and tally DECISIONS T13 says it supersedes D19; the question put to the owner on 2026-12-16 left that out

## Design several accounts in one browser ^ra-several-design

- Drafted 2026-12-25 in the plan; waits for the owner's two answers at the end of its section, then settle and start ^ra-several
- Settled 2026-12-25: owner chose Clerk's free plan, and the second account stays signed in; design in todo/right_account.md

## Several accounts in one browser ^ra-several

- Built 2026-12-25: a device of A approves as B and stays A's device (frontend/tests/right-account.spec.js). SDK 1.15.0 adds DBA.slots(). npm test 3291, Chromium 233 and iPhone 21 passed. Not pushed or deployed

## Test every way in with the wrong account ^ra-tests

- frontend/js/right-account.test.js: 7 ways in x 5 starts against the real Worker, stores compared; breaking either check on purpose fails all 35. named-account.test.js read a field that does not exist, so its store checks were empty: fixed, and they hold. Real devices: ^ra-real

## Withdraw MCP event subscriptions from the gateway: charged for, never delivered ^mcp-events-withdraw

- Owner 2026-12-25 in session: withdraw rather than build the delivery; git keeps the code
- events/* and server/discover answer method not found and cost nothing; plan OA4 corrected

## Remove the unused Copilot payload builders and the two flags no code reads ^dead-vendor-code

- Owner 2026-12-25 in session: remove all three (copilot-connector.js, entra_flexible_fic, google_workspace_scaled_tier)
- vendor catalog and docs example re-recorded; plans say what is not built

## Fail on src/ code that only tests use, and on a flag nothing reads ^test-only-code

- in scripts/unused-exports.mjs; it would have flagged deliverMcpEvent

## Hold scripts, pages and test helpers to the unused-exports check ^unused-exports-wide

- 50 exports lost their export; escapeHtml was dead

## Fix the broken links between Markdown files, and test them ^markdown-links

- scripts/markdown-links.test.js checks files and headings; the three old status rows are one file in done/

## One copy of each small helper in src/ and the pages, and a check that finds the next copy ^copied-helpers

- 33 helpers shared; scripts/copied-helpers.mjs and its test find the next copy

## Share the CLI's copied helpers (clean, day, print) with its next release ^cli-copied-helpers

- packages/cli/text.js, printResult, one base64; the check covers the CLI, and a test that npm packs every module. Goes out with cli 0.3.1

## Claude sign-in and Linked billing look for the workload keys under a name the Worker never gets. List every setting the Worker reads, with a test ^worker-settings

- Read as WORKLOAD_KEYS now; docs/ops/vendor-settings.md; scripts/worker-settings.test.js holds code, deploy and docs together

## Cloud setup script: Node 26, npm ci, test browsers, Python packages ^cloud-setup

- Cloud has Node 22 and 24; package.json wants 26. Node 26 must also be first on PATH for later commands and hooks. Install what ci.yml does, within about 5 minutes so that it is cached; run the script in a CI job on ubuntu-24.04 so it cannot rot
- scripts/cloud-setup.sh, cloud-session.sh, check-cloud-setup.mjs; how to: docs/ops/cloud-sessions.md. Tried in a bare Ubuntu 24.04 behind a proxy with the cloud's documented limits: 77 s, all six checks pass. Not yet tried in a real cloud session (^cloud-try)

## Write the plan: rules, formats, prices and failure cases, in todo/multi_party.md ^mp-plan

- The owner wants all three rules as options: k of n others AND the owner; the same with a veto; and k of n where the owner is one of the n. Example: 3 of 4 named approvers plus the owner's passkey for `example:records:delete`.
- Settle how old verifiers refuse what they do not know (a vocabulary version), and what happens when an approver is unreachable. Everything denies on timeout. Nothing here may let a requester approve itself.
- todo/multi_party.md; §11 has six questions, each with the answer it assumes

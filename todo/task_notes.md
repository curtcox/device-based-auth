# Notes on finished work

Notes moved out of [TASKS.md](../TASKS.md) on 2026-12-28, as they were, so that the list says only what is left.

## ^B19

- ([plan](../todo/p2pmfa_circle.md), [service circles](../spec/service-circles.md)).
- **Built and on in production** (2026-12-17; flag `circles` turns it off): `min_wait_s` with veto until release in the gate engine and JS/Python/Go verifiers (shared vectors); `circle` gate kind with consented roster, paid invitations, distinct-account quorum/veto and disclosure controls; changes strengthen at once and weaken 24 h after consented announcements (bounded retries, cancellation, stale-approval invalidation); dashboard setup/consent/change review; recovery and locked-sign-in exits; capped aggregate policy read `GET /api/v1/circles/:gate/policy` (`dba:circles:read`, frame 1.3); persistent service-circle attachments with exact consent, uncached per-operation decisions and announced release (`hashbin:circle:*`, RegistryDO seed v17).
- **Left**: HashBin production activation (owner: hashbin `DBA_API_KEY`, then `CIRCLE_ACTIVATION`), live vendor checks of the secret links
- 2026-12-13: the B19 stack is on main and deployed (production serves frame v1.5); left: HashBin account-wide enforcement (hashbin repo), joined acceptance and provider links
- Owner 2026-12-13 (C5): minimal Twilio (SMS, call with fixed spoken text) and ElevenLabs (text-to-speech) links holding the user's own sealed API secret; DBA's fee per call at its floor, marked proposed

## ^B20

- frame 1.4 durable gate requests, B19 and frame 1.3 shipped, `webhook` gates for long waits bound to the request, manifests naming notjustme.us (FK4), the app origin as a credential claim (FK5) ([plan](../todo/fragment_kit_slice_c.md)); requested 2026-12-06; FK1, FK2, FK3 and FK5 built and deployed; FK4 is blocked on joined spend reporting for notjustme.us
- Owner 2026-12-13: FK3 webhook gate entries may wait up to 7 days (timeout_s ≤ 604800, webhook entries only); other kinds keep 1 day
- FK3 built 2026-12-13 (local): webhook entries wait up to 7 days (ver 2), authorize request.body_sha256 binds gate requests and reaches webhooks as http
- 2026-12-13: FK1, FK2 (B19 + frame 1.5), FK3 and FK5 are on main and deployed (frame v1.4/v1.5 served in production); only FK4 is left, blocked on the owner's manifest decision
- Owner 2026-12-13 (FK4): notjustme.us joins and reports per-credential spend (credential_spend_version 1); then manifests may name it. Work starts on notjustme.us's side
- 2026-12-15: FK4 cannot start on notjustme.us yet: its DBA audience (notjustme.us ^F5) and its balance and pricing (^PL1) are owner tasks there, and joined spend reporting needs a site that charges
- Left: FK4, manifests that name notjustme.us

## ^reports-consent

- Put the offer beside the error. Add which known client asked, whether for DBA, a built-in or a registered site, and the scopes DBA itself defines; only count the others. Never codes, state, PKCE values, tokens, account ids, site names or addresses: plant each in a test. If SubEtha cannot be reached, say it was not sent and offer Copy and Save; the number in the saved file still finds it if it is sent later.
- Inside the error's notice, one at a time; the number stays there. Tests: authorize-report.test.js, problem-reports.spec.js. Shown once ^reports-on is done.

## ^ra-release

- Now also publishes verify 0.3.1, which cli 0.3.0 pins (one run of publish-npm.yml)
- Also has ^ra-cli: publish after 2026-12-24's commits
- Published 2026-12-24 with the owner's go-ahead (workflow run 51719506348): verify 0.3.1 and cli 0.3.0 install cleanly and their signatures verify. Yours to tick
- Owner said to tick it, 2026-12-28

## ^ra-clerk-several

- Clerk needs Pro for it ($25/mo, $20 yearly) and production is in single-session mode; devices need nothing from Clerk. Yours to decide: stay free (recommended) or pay. todo/right_account.md has the steps
- Owner 2026-12-28: stay on the free plan. Several accounts in one browser stay a device feature

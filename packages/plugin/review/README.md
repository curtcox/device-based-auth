# Plugin directory review handoff

This checklist travels with `npm run package:plugins` (STATUS B17 VX8). `review.json` names the
version, gateway, legal/support URLs and five positive and three negative cases. `results.json`
starts with every live outcome **not_run**. Record the host version, date, result and evidence
for each case; a unit or fake-stack pass is not a live host result.

1. Choose one CI run whose verify, plugin-hosts and joined-stack jobs all passed. Download its
   `plugin-review-<commit>` artifact, or run `npm run package:plugins` on that same clean commit
   after its required checks. Keep `manifest.json` beside the archives. Check the selected ZIP's
   SHA-256 against the inventory; after extracting it, check the listed member hashes too.
   The review metadata's hashes are in `manifest.json` as well. Any source/configuration change
   needs a new bundle and matching validation evidence.
2. Complete the relevant vendor registration and install the host's build using the plugin
   README. For Microsoft, replace the OAuth reference placeholder in the source and rebuild;
   run authenticated package rules and test cases as described in the live-check runbook.
   Format checks alone do not establish a working OAuth registration.
3. Prepare a **dedicated reviewer account**, linked to dedicated accounts on all three sibling
   sites. It must sign in without MFA or magic links (the plan's review requirement) and have no
   gates, existing customer content or customer endpoints. Fund each required prepaid balance;
   these balances stay separate. Record the amounts and the maximum total review spend in the
   private handoff. Account creation, deposits and removing any gates are owner actions.
4. On Cronly, create a disposable job named `plugin-review` using only a test endpoint you own.
   On Subetha, create a private test topic and subscribe only an endpoint the reviewer controls.
   Use those values in the cases. Grant only the listed actions. P5 may spend at most $0.01 on
   delivery per run after approval, plus the separately billed gateway and read fees. If the
   estimate exceeds the cap, adjust the test endpoint before sending.
5. Run P1–P5, then N1–N3 in **each submitted host**, on its real OAuth connection. Cases that
   require a fresh narrow connection say so. Record actual tool responses and balance changes,
   with secrets removed. Keep the account id, host version and connection ids in the private
   handoff. A host hiding a forbidden tool is useful evidence but does not replace the server
   refusal check: use an authenticated diagnostic client without sharing its tokens.
6. Record a video on the same build showing installation, consent, the positive workflows,
   approval before P5, a refusal and revocation. Capture the normal UI and tool outcomes; omit
   sign-in secrets, tokens, client secrets and payment information. Record the video URL in
   `results.json`; store actual reviewer login credentials only through the directory's private
   review mechanism, never in this public repository or the CI artifact.
7. Send the selected host package, legal/support URLs, test cases, video and private account
   instructions through that vendor's submission process after the relevant live checks pass.
   Revoke the reviewer connections and keys, remove test subscriptions/endpoints and jobs, and
   disable the reviewer account when the review finishes. Record who owns this cleanup and its
   completion in the private handoff.

`results.json` is an editable evidence template, kept separate from the immutable snapshot hashes.
Use `pass`, `fail`, `blocked` or `not_run` for each outcome and explain every blocked case.
`review.json` and the original checklist are checksummed; retain them unchanged with the source
inventory. The template contains no reviewer credentials and the packaging command neither
creates accounts nor makes deposits or submissions.

The source runbook is `docs/ops/live-checks.md` (§1.1, §1.4, §2.5 and Plugin validation before
listing). Microsoft's authenticated validation and all hosts' live OAuth checks remain separate
from the local native-host checks. For automated evidence, record the exact CI run's unit suite,
`test:plugin-hosts` and `test:joined` jobs alongside the live results.

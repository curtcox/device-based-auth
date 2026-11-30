# Joined accounts J6: job broker implementation notes

Part of [joined_accounts.md](joined_accounts.md) §9. This is an implementation checkpoint,
not a substitute for finishing J6. Work on main, keep production gates and commit tested steps.

## Built

- DBA: interactive signed enrollments can pin `requested_account` and name Cronly as a
  revocation observer without granting a Cronly audience/action. See enrollment-observers.js.
- Cronly `06c63fb`: executor/job-identity.js generates P-256 keys, seals them with the existing
  versioned AES-GCM/HKDF keyring and account/job-specific AAD, and imports non-extractable
  signing keys on use. Its public enrollment is signed, account-pinned, names a server device,
  requests explicit bounded sibling grants and finite monthly caps, and has no return_origin.
  Master rotation preserves the device identity. Five tests cover encryption, isolation,
  signed enrollment, rotation and policy bounds. Full suite: 1,116 passed.
- Cronly `4d4ba47`: executor/job-issuer.js: bounded, manual-redirect issuer enrollment and
  one-shot polling; real signature/status verification followed by exact key/account checks,
  narrowed audiences/actions/resources/budgets and stable renewal identity. Four tests plus
  the identity tests pass. Full Cronly suite: 1,127 passed; lint/size checks pass. Not publicly exposed.
- Cronly `4d4ba47`: durable-objects/job-credentials.js: private AccountDO state and key
  creation share a transaction with prepayment. Poll tokens/credentials are encrypted; retries
  are bounded; quotes are immutable; sealing failures roll back money. Job/key caps apply to
  setup/completion/rotation. Verified approvals wait
  for revocation-watch registration before activation. Tests include the existing ledger guard
  against unreserved run work and immutable previews. Complete suite: 1,127 passed. No public routes.
  Internal `dba_job` fixed-price operations reuse change's 100 µ$ plus normal incoming DBA
  verification fees. The 61 µ$ cost bound includes bounded cleanup; enforce the 20 KiB record
  limit and <=30-day key retention/retirement before exposing setup.
- J9 four-Worker local stack is built (`4b8dcd0`); its CI, main CI and production deployment
  are green, as are public production checks. Extend the real scenario to cover job access.

## State and billing

Use **AccountDO private rows** (`dba-job:<job>`, never `def:secrets:`) for broker identity/state.
This keeps charging and encrypted key creation atomic in the same storage transaction. It also
keeps customer JavaScript, config import/export and ordinary secret enumeration away from keys.
JobDO remains the run scheduler and can stop/retire the account's corresponding broker row.

Reuse a normal Cronly change price for explicit broker setup/completion/rotation and automatic
renewal. Audit the operation counts and floor before exposing routes. Reserve/charge before key
generation or issuer work. Billing receipts must bind operation kind, job and request hash.
Only a matching saved private operation may replay work after a duplicate receipt; if the
private operation has aged out, refuse the old id rather than generating unpaid work. Persist
the encrypted identity and its paid operation in the same AccountDO transaction.

All **external HTTP and verification fetches run in Worker/API/queue turns**, outside DOs.
Holding a DO open during network waits incurs wall-clock charges. AccountDO RPCs should perform
only short local crypto/storage work and return a public signed enrollment, metadata, or a
fresh DPoP proof. Never return the private JWK/CryptoKey. Encrypted poll tokens and credentials
stay in private broker rows. Public APIs return metadata/approval URLs only.

Suggested flow: begin setup atomically -> Worker POST enrollment -> store validated ticket URLs
encrypted -> owner approves -> explicit paid finish polls once -> Worker verifies credential ->
store it encrypted. Bound lost-reply retries (e.g. three attempts); no free indefinite polling.
Renew at two-thirds lifetime using a prepaid maintenance message on RUN_QUEUE. Disabled jobs
stop renewal; deleted/unlinked jobs retire their keys and revoke the upstream credential.
Budget/balance/creator refusals pause maintenance without issuing network requests.

## Execution and revocation

Add `{{dba.hashbin.org}}` / `{{dba.subetha.us}}` only as a whole Authorization header. Keep
Cronly's existing prohibition on HTTP calls to itself. Reject DBA templates in URLs/bodies,
partial headers and customer-supplied DPoP headers. The executor must request a fresh proof for
each actual method/URL, including redirects and bounded DPoP nonce retries (six total HTTP
attempts). Refuse cross-origin redirects before forwarding a credential. Add the appropriate
maximum signing surcharge to run/hook holds and quotes, with a cost-floor test.

AccountDO signing must check a live claimed run hold for this job, its frozen action/template,
the current enabled job, credential expiry, current DBA link and revocation state. Issuer renew
and self-revoke proofs require their matching paid maintenance/retirement operation instead.
Worker coordinator confirms the global DBA link as well. Verify and bound every issuer URL;
use the configured issuer, not a URL returned unchecked by an upstream.

Keep credential/proof redactions in a separate object, never in context.secret (JavaScript
receives it). Redact upstream echoes, headers and excerpts. Register cid -> job watches with
DbaRevocationsDO; watch registration must report an already-recorded revocation to close the
poll/webhook race. A webhook callback must not synchronously call a JobDO currently waiting on
that same watch. Durable callback failure should return 503 for issuer retry.

Do not discard a key merely because a pending enrollment was cancelled: its owner could approve
concurrently. The current DBA approve/deny flow checks pending, issues in AccountDO, then puts
the outcome in EnrollmentDO, so a concurrent denial can win after issuance. Avoid relying on a
blind deny as proof that no credential exists. Prepare safe cancellation/retirement recovery,
including a final poll after ticket expiry and bounded cleanup/owner-attention behavior, or fix
the upstream decision race while preserving issue's approved 89 µ$ price and cost floor.

## Left

Wire the paid private state machine, Worker coordinator, routes/access/dry-run/OpenAPI, queue
renewal, template/proof execution, revocation watches, safe retirement and master-key rotation.
Then add UI and actual four-site enrollment/run/renew/revoke checks. Keep J5 recurring coverage
gated until Cronly legacy attribution and Subetha lease/retention/pricing audits are complete.
J4 remains blocked solely on the owner's D19 legal/accounting decision.

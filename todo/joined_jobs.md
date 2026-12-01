# Joined accounts J6: job broker implementation notes

Part of [joined_accounts.md](joined_accounts.md) §9. This is an implementation checkpoint,
not a substitute for finishing J6. Work on main, keep production gates and commit tested steps.

## Built

- DBA interactive signed enrollments pin `requested_account` and name Cronly as a revocation
  observer without granting a Cronly audience/action. See enrollment-observers.js.
- Cronly `06c63fb`: executor/job-identity.js creates per-job P-256 keys, sealed using the
  versioned AES-GCM/HKDF keyring and account/job AAD. Signing keys import non-extractably;
  public signed enrollment requests carry the account pin, bounded grants/budgets and a
  server device name. Rotation preserves the identity.
- Cronly `4d4ba47`: executor/job-issuer.js bounds issuer HTTP, rejects redirects, validates
  URLs, verifies real signatures/status and checks account/key, narrowed approval and stable
  renewal identity. durable-objects/job-credentials.js shares prepayment/key creation in one
  AccountDO transaction. Private encrypted state and matching billing receipts bound retries.
- Cronly `7b28fd6`: global cid-to-job revocation watches install before activation, report
  preexisting revocations, retain sticky revocation across renewals and return 503 on failed
  account notification. Duplicate callbacks avoid rewrites; expiry pruning is transactional.
- Cronly `f17112c`: executor/job-coordinator.js starts/completes/rotates using issuer I/O
  outside AccountDO transactions, confirms both account link halves and the configured issuer,
  refuses Cronly self-call grants and selects public response fields. Completion verifies the
  credential and watches before activation. Retry after watch failure reuses the saved approval.
- Cronly `d8c5936`: job-retention.js indexes encrypted keys until the last possible credential
  expiry (requested lifetime plus bounded issuer ticket/start window and clock skew). Alarms
  prune at most 25 rows per turn, preserve run holds/receipts, and do not postpone earlier work.
  Unknown/expired/denied enrollment results retain their key; new setup cannot discard it.
- Cronly `3a733f1`: job-retirement.js stops locally first, then makes at most five prepaid
  cleanup attempts. Self-revoke proofs bind the issuer URL and answer nonce challenges. A
  pending approval may be collected solely for revocation; it is never activated. Cleanup
  works after job deletion/unlink. Signed revocation confirms cleanup. Ambiguous ticket expiry
  and exhausted attempts retain keys with needs_attention until safe expiry; a confirmed
  single-ticket retirement releases its key. Full suite: 1,151 tests; lint and sizes pass.
- Cronly `12786f9`: HTTP templates are confined to whole Authorization headers. A claimed
  prepaid run signs at most six exact-audience requests with fresh proofs, including nonce
  retries and same-origin redirects. Cross-origin redirects are refused. Account/global links,
  signed watches, enabled job and authorizing key are checked; the key is bound to the hold.
  Broker material never enters customer secret context; echoed tokens/proofs are scrubbed.
  The measured six writes/18 private calls fit the minimum 20 µ$ signing surcharge, reserved
  before work. Full suite: 1,162 tests; lint and size checks pass. Actual loopback transport
  mapping for these HTTP jobs was added in the J9 acceptance step below.
- J9: four real Workers, actual OIDC linking and paid joined reads (`4b8dcd0`, `c8759ec`).
  Pinned CI, production deployment and public checks pass. Local navigation stays on loopback.

- Cronly `9afae98`: prepaid bounded renewals extend key retention before issuer I/O and retain
  cleanup authority after an ambiguous result. A refused/superseded reply requires reapproval;
  watch retries reuse the saved renewal without another issuer call or charge.
- Cronly `cfbf19c`: Account alarms prepay renewal at two-thirds lifetime and stage secret-free
  queue messages. Deletion/unlink stop locally and schedule prepaid bounded retirement.
  Duplicate delivery and interrupted outbox claims have watchdogs and cannot create new fees
  or exceed attempt limits. Month-rollover/queue/storage counts still fit the minimum 100 µ$
  broker price. Full suite: 1,181 tests; lint and sizes pass.
- Cronly `0ae7557`: public scoped job-access routes, mutation dry runs and metadata-only
  responses. Public JSON cannot supply trusted approvals or billing authority; paid failures
  report their broker receipt. A paginated secrets:write inventory and the rotation API/script
  include retained keys for deleted/unlinked jobs. Rewrap preserves identity and skips keys
  already on the active master. Full suite: 1,195 tests; lint and sizes pass.

- Cronly `6deee15`: job editor controls choose sites, actions/resources, monthly budgets and
  lifetime; each approval check is quoted and explicit. Interrupted setup reuses its paid id.
  Cleanup shows retained-key/needs-attention states, approval links are issuer-bound and all
  metadata is escaped. Run maxima include proof/creator-verification fees. Full 1,195 tests,
  43 browser tests plus targeted interrupted-setup recovery, lint and sizes pass.
- Cronly `3a4e7f7`: explicit local transport mapping signs the actual loopback URL while keeping
  canonical audience checks. Nonces and same-site redirects get fresh proofs; production ignores
  the map and ordinary/internal HTTP restrictions remain. Full 1,198 tests/lint/sizes pass.
- J9 `docs/samples/joined-jobs.mjs` passes against all four real Workers: actual signed enrollment
  and account pin, paid Hashbin upload, topic-restricted Subetha publish, Root renewal/nonces,
  signed revocation callback and queued self-revocation after deletion. The scenario respects
  the one-minute job run limit. The launcher and pinned CI run it after the joined-read sample.

Private operations are called only by the trusted Worker coordinator. Never forward public
JSON into their RPC arguments. Cronly production deployment remains gated.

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

## Remaining integration work

J6 and its real local J9 scenario are built. Keep the existing Cronly/Subetha production release
gates. Automatic two-thirds scheduling and bounded duplicate/outage behavior have unit coverage;
the real local scenario verifies explicit renewal against Root rather than waiting 40 minutes.

Paid renewals extend the retention deadline/index atomically before issuer work. Unknown starts
retain their keys through the requested lifetime plus 71 minutes. Ambiguous lost renewal replies
can require reapproval (Root returns superseded); this never creates an automatic new fee or
silently discards cleanup authority. needs_attention/retained_until remain visible.

Keep J5 recurring coverage gated until Cronly legacy attribution/retry costs and Subetha
lease/retention/pricing audits finish. Extend J9 for the J7 event fabric and remaining J8
conventions when those land. J4 still needs owner D19. Do not move the shared plan to done.

Retry-cost audit finding: the existing pre-retry `checkDbaCredential` must remain, but its
provider status lookup currently runs inside JobDO before the retry reservation. Provider
fetches have no explicit timeout there, and infrastructure-outage redelivery can repeat that
lookup without a bounded persisted probe allowance. Bound/prepay that work and its DO wait
cost before advertising complete recurring readiness; do not solve it by removing revocation
re-verification. The successful post-hold creator check must also remain within the audited
worst-case price/count allowance.

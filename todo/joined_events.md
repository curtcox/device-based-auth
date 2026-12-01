# Joined event fabric checkpoint (B11 J7)

Status: verifier, keys/JWKS on all three siblings, paired Subetha/Cronly transport preset, and
DBA's consent API and publish-token exchange built. No automatic site producer is enabled yet.
Keep the shared plan in todo.

## Built and verified

- DBA `5bd1491`: `spec/site-events.md`, bounded ES256 envelope, signing helper and matching
  JS/Python/Go verifiers. All 47 frozen cases pass; DBA 1,245 tests, Python 318, Go tests/vet.
- Hashbin `57bf2ff`: independent optional SITE_EVENT_KEYS keyring, public JWKS, fixed-issuer
  signer, retired/withdrawn keys, current unchanged verifier sources and all shared vectors.
  Missing configuration publishes no keys and creates none. Its 1,192 tests, legacy local API
  checks, lint and sizes pass; main CI/deployment and strict three-origin production checks
  pass. Producers, consent and delivery fees remain disabled. Operations: its docs/site-events.md.
- Cronly `2a6e23b`: `verify:{subetha:true}` job trigger, domain-separated per-trigger secret,
  exact-body HMAC with five-minute timestamp tolerance and stable signed-message-id deduplication.
  Trigger revocation, creator permissions and ordinary prepaid hook/run caps remain enforced.
  The editor quotes creation and reveals the setup after apply. Full envelope input keeps the
  existing aggregate storage bound. 1,217 tests, mobile browser flow, lint and sizes pass.
- Subetha `3bc1ca7`: `format:cronly` webhook endpoint accepts that trigger secret, restricts
  destination to the fixed HTTPS Cronly hook origin, preserves JSON/signature and masks URL
  and secret in listings. Existing endpoint rent and prepaid webhook delivery prices apply.
  Full workspace tests/typechecks pass, including 294 API tests. Local-only explicit loopback
  mapping supports the real four-Worker scenario; staging/production ignore it.

Transport HMAC is not producer verification. Jobs using embedded site-event claims must still
verify trusted issuer/JWKS, recipient account, event age/type and replay id. Ordinary Subetha
messages can use the transport preset independently of the planned site producers.
Cronly production is gated; Subetha main is staging and production requires a tag.

- Cronly `d8f8119` and Subetha `a24423b`: independent optional `SITE_EVENT_KEYS` keyrings, public
  `/.well-known/jwks.json` advertised as `events_jwks_url`, fixed-issuer signers for each site's own
  types, vendored verifier refreshed to DBA `4cd85ec`. Cronly 1,269 tests; Subetha 345 API tests
  and workspace typecheck.
- DBA: `POST/GET/DELETE /api/v1/joined/events` (keyless `purpose: "events"` service record, one
  exact topic, per-source types, whole-cent monthly budget; needs the joined view with each source
  and subetha linked and shown; issue/renew prices; renewal only while used within 30 days) and
  `POST /api/v1/joined/event-token` (scope `events:issue` on the source audience owner's key;
  `event_token` 10 µ$, the cost floor, charged to the caller; 5-minute single-topic token with
  `svc: "events"`). Consent requires subetha discovery to list `events` in `service_tokens`.
  Registry seed v10. spec/site-events.md documents both.

## Remaining implementation

1. (done) Subetha `98965b3` accepts `svc: "events"` tokens as a service principal (no device row,
   list entry or rent; one exact topic; POST/PUT; credential/month budget) and lists `events` in
   discovery. DBA Sites page has the consent form (source types limited to linked sites) and the
   credential page names the events record; Playwright covers it at 390 px.
2. (done for Cronly runs) DBA pushes signed `events.consent` (DBA `57f70ed`, latest wins, alarm
   with webhook backoff); `@me/` resolves to the subetha handle (`4ad8c30`). Cronly `8a617fa`,
   `eaf783c`: `site_event` 51 µ$ charged and staged in the run settlement (≤ 50 pending, replay
   stages nothing), queued delivery with a DBA token, signing at delivery, one retry, refusal
   withdraws consent. Real J9 sample `docs/samples/joined-events.mjs` passes on four Workers.
   Hashbin `7986867`: consented `content.published` at 1¢ (owner-approved 2026-11-30, its smallest
   ledger unit), staged when the upload is recorded, delivered from the profile alarm.
3. Remaining producers: account events (`balance.low`, `balance.deposited`, `account.frozen`,
   `account.link_removed`) on all three sites, Hashbin `content.expiring`/`alias.expiring`, Subetha
   `endpoint.failed`; same pattern (consent notice, prepaid outbox, token, one retry). Subetha needs the
   vendored `events.consent` type. Transfers stay reserved pending D19.
4. (DBA built) Verified, replay-safe cache invalidation: sources send published account events to
   `POST /api/v1/joined/event-receipt` (`event_receipt` 10 µ$, charged to the site); DBA verifies
   them with the site's fixed JWKS, checks owner/consent, dedupes `(site, jti)` and marks that
   site's cached summary stale. Producers must call it after each account event. More J9 cases (expiry,
   rotation, revoked links, duplicates, bounded outages).

Do not advertise event service readiness or add background fees based only on a public JWKS.
Use the user's approved pricing rules: smallest integer µ$ passing the repo's floor, existing
issue/renew prices and normal sibling reads. Hashbin joined refresh remains 1¢.

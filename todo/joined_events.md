# Joined event fabric checkpoint (B11 J7)

Status: verifier, Hashbin key foundation and paired Subetha/Cronly transport preset built.
No automatic site producer or event consent is enabled yet. Keep the shared plan in todo.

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

## Remaining implementation

1. Independent site-event key/JWKS configuration and signing helpers for Cronly and Subetha;
   DBA uses its own existing issuer. Copy evaluator files unchanged, retain shared vectors.
2. Explicit Sites consent: source site/type selection, exact Subetha topic and monthly budget;
   a revocable service record with purpose events and only subetha:publish on that topic.
   Keyless service tokens must not cause synthetic device enrollment or rent at Subetha.
3. A site-to-DBA authenticated, account-bound `POST /api/v1/joined/event-token` exchange.
   Short-lived single-topic publish tokens only; verify live consent, source identity and link
   before issuance. Prepay signing and all durable/network work with audited operation counts.
4. Bounded prepaid event outboxes and producer hooks on committed facts. Define retry horizon,
   attempt count, per-user caps, stable event id and refreshed signing time on a delayed retry.
   Reserve costs before work; rollbacks emit nothing. Never log event credentials or content.
5. Actual producers for the spec's initial types; transfers stay reserved pending D19. Use
   DBA account id from the current link and integer *_microdollars fields in data.
6. Verified, replay-safe DBA cache invalidation subscription, and real J9 cases for consent,
   wrong topic/type/account, expiry, rotation, revoked links, duplicates and bounded outages.

Do not advertise event service readiness or add background fees based only on a public JWKS.
Use the user's approved pricing rules: smallest integer µ$ passing the repo's floor, existing
issue/renew prices and normal sibling reads. Hashbin joined refresh remains 1¢.

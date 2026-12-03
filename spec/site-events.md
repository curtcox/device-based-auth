# Shared site events, version 1 (B11 J7)

Status: envelope, signing helper and JS/Python/Go verification are built. Producers, site JWKS,
paid publish-token consent and delivery are separate J7 steps. The existing revocation protocol
in [events.md](events.md) remains in force.

## Envelope

A site emits a compact ES256 JWS with `typ: "site-event+jwt"` and its active signing `kid`.
The entire compact JWS MUST fit in 4096 ASCII bytes, including header and signature. It is a
message payload, so event data contains bounded identifiers/status rather than content or job
output. The emitting site publishes only public signing keys at `/.well-known/jwks.json`.
Issuer keys MUST be independently generated for that site; sites do not share private keys.

| Claim | Meaning |
|-------|---------|
| `iss` | Emitting site's HTTPS origin, with no credentials, path, query or fragment. Compared exactly to receiver configuration. HTTP loopback origins are supported for local development. |
| `acct` | Recipient's DBA account id, from the emitting site's current account link. It is never the site's own local account id. |
| `jti` | Stable event id, 1–128 ASCII letters, numbers, `_`, `.`, `:`, or `-`. |
| `iat` | Integer seconds since the Unix epoch, no negative or unsafe integer values. |
| `type` | One of the event types below. |
| `data` | A JSON object. Its application-specific contents remain untrusted input. |

`acct` uses the same identifier bounds as `jti`. An HTTPS origin uses lowercase ASCII hostname
syntax (international names use their ASCII form) and an optional port from 1 to 65535. Local
HTTP hosts are exactly `localhost`, `127.0.0.1`, or `[::1]`. Whitespace is refused. Unknown payload
members are reserved for compatible extensions; they do not change receiver authorization.
Unknown JWS critical extensions and `b64` are refused. A header's `jwk`, `jku` or `x5u` never
supplies the verification key.

## Event types

| Types | Producer |
|-------|----------|
| `balance.low`, `balance.deposited`, `account.frozen`, `account.link_removed` | Each site |
| `transfer.completed` | Reserved until D19 and the transfer phase are implemented |
| `credential.revoked` | DBA; the existing `credentials.revoked` webhook keeps its original name/protocol |
| `run.finished`, `run.failed` | Cronly |
| `content.published`, `content.expiring`, `alias.expiring` | Hashbin |
| `endpoint.failed` | Subetha |
| `anthropic.link_failed`, `anthropic.link_limited`, `openai.link_failed`, `openai.link_limited`, `microsoft.link_failed`, `microsoft.link_limited`, `google.link_failed`, `google.link_limited` | DBA, for the account's provider links (VX2) |

Provider lifecycle names use the provider registry id (`anthropic`, `openai`, `microsoft`,
`google`); their issuer is DBA's site origin, never the vendor. Data names `link`, `provider`,
`status` and a bounded `reason`; DBA cap events also name `month`, `cap_microdollars` and
`spent_microdollars`. Vendor limit events instead name `vendor_status` and `retry_after_s`.
No vendor token, workload assertion, target identifiers, link name, prompt,
output or raw vendor error belongs in these messages. These events report a change; they confer
no right to change or use a link.

Hashbin's `content.published` names `cid` and `size_bytes`, and `alias` when the upload was
published for a personal alias (an import sync or a living document).

This vocabulary does not enable a producer. Money in event data uses integer `*_microdollars`
fields, including Hashbin's conversion from cents. Events report facts; they do not authorize
ledger transfers or replace a site's normal authorization checks.

## Verification and application

`verifySiteEvent(jws, { jwks, issuer, account, now })` in the JavaScript verifier performs no
network requests. Python exports `verify_site_event`; Go exports `VerifySiteEvent` with
`SiteEventOptions`. `issuer` and `account` are required trusted receiver context. Go follows the
other Go verifier APIs: `Now: 0` means current time. Python's omitted/None `now` and JavaScript's
omitted `now` mean current time.

A receiver MUST:

1. Select a configured, allowed emitting site and its trusted JWKS. An unverified `iss` may
   select from a fixed allowlist, never an arbitrary URL to fetch. Keys are scoped to that
   issuer even when different sites use the same `kid`. Refetching an allowed site's JWKS once
   on an unknown key is the caller's responsibility; this helper never follows header URLs.
2. Verify ES256, the exact `typ`, one unambiguous matching `kid`, signature, issuer, account and
   payload shape. Duplicate matching keys fail closed, as do malformed trusted keys.
3. Refuse `iat` older than 600 seconds or more than 60 seconds in the future, including events
   with invalid clock/claim values. The boundary values are accepted.
4. Check that this account still consents to this site/event/topic, then apply the event and
   record `(iss, acct, jti)` atomically. A duplicate delivery must not repeat an action.
   Envelope verification alone does not claim a replay key or apply effects.
5. Treat `data` as untrusted text/JSON when rendering or using it. A valid signature does not
   grant permission to follow URLs, execute code or bypass topic/action scopes.

A retry keeps the stable event id. A delayed retry outside the age window needs a fresh signed
`iat` from the producer; receivers still deduplicate by the same id. Retain deduplication state
through the producer's maximum retry horizon. Delivery attempts and that horizon must be bounded
and prepaid by the producing operation before any publisher is enabled.

The verifier reports `invalid_format`, `wrong_type`, `unknown_kid`, `invalid_signature`,
`wrong_issuer`, `invalid_claims`, `wrong_account`, `invalid_options` and `stale_event`.
`signSiteEvent(payload, signer)` validates shape and the final wire bound before returning a
signed envelope. The shared frozen vectors are [vectors/site-events.json](vectors/site-events.json),
regenerated only explicitly with `node scripts/generate-site-event-vectors.mjs --resign` using the
published TEST-ONLY conformance key. No operational key is stored in the vectors.

## Consent and publish tokens (built at DBA)

The account owner turns events on at `POST /api/v1/joined/events` (recent dashboard sign-in, the
`issue` price): one exact subetha topic, the source sites and the types each may send (the table
above, never `transfer.completed` or `credential.revoked`), and a whole-cent monthly budget from
$0.01 to $100. Sibling sources and subetha.us must already be linked and shown in the joined view.
`devicebasedauth.org` is also a source, for provider-link lifecycle types; it needs no self-link.
Only selected types may be sent. DBA reads its own consent directly rather than posting a
consent webhook to itself; the public publish-token endpoint remains reserved for sibling sites.
A topic `@me/<name>` is resolved to the linked subetha handle from the joined view (publishers post
to a literal topic; `handle_required` without one). DBA stores a keyless service record (`purpose: "events"`, audience `subetha.us`, one grant
`subetha:publish` on that topic with `limits.spend_usd_per_month`), revocable at once through the
status list (`DELETE`, or revoking it on the credentials page). It renews at the `renew` price
only while a source asked for a token in the last 30 days.

A source site authenticates with an API key of its first-party audience's owner holding scope
`events:issue` and calls `POST /api/v1/joined/event-token` `{ account, source }`. DBA charges the
caller `event_token` (refusals included), checks the live consent and that the source is listed,
and returns `{ token, topic, types, expires_at }`: a 5-minute `dba-access+jwt` with
`svc: "events"`, `device: { name: "<source> events", kind: "service" }` and the record's grant.
When consent is enabled, changed or stopped, DBA sends each affected source an `events.consent`
webhook ([events.md](events.md)) from the account's alarm, with the revocation webhooks' backoff;
a site asks for tokens only for accounts whose latest notice allows the type, and treats a token
refusal as consent withdrawn. The site publishes only the returned types, as the compact site-event
JWS, to that topic. Subetha
must accept such tokens without creating a device row or rent, and DBA issues consent only after
subetha's discovery lists `events` in `service_tokens`.

## Account-event receipts and cache invalidation (built at DBA)

After publishing a consented `balance.low`, `balance.deposited`, `account.frozen` or
`account.link_removed`, the source site sends the same compact JWS to
`POST /api/v1/joined/event-receipt` `{ event }`, with the same `events:issue` key it uses for
tokens. DBA charges the caller `event_receipt` (refusals included), selects the emitting site only
from the fixed first-party list by `iss` (`https://<site>`, or its loopback origin in local mode),
verifies the event against that site's fixed `/.well-known/jwks.json` (cached five minutes; refetched
at most once a minute on an unknown `kid`), checks that the caller owns that site's audience and that
the account's live consent allows that source and type, then marks the site's cached joined summary
stale so the next joined read fetches it. Each `(site, jti)` applies once while the event can still
verify (eleven minutes), at most 32 per account in that window (`429 too_many_receipts`). The answer
is `{ invalidated, duplicate }`. Receipts never change balances, alerts or anything else.

## Provider-link lifecycle production (VX2)

DBA emits the selected `<provider>.link_failed` type when a verification or token exchange
fails, or a negative probe accepts an unrelated subject. A propagation delay during initial Azure
setup is not a failure event. Repeated checks of one failure episode do not emit again; successful
verification re-arms it. An unsafe trust rule is a distinct failure even after an exchange failed.

`<provider>.link_limited` with `reason: "dba_fee_cap"` reports entry into the monthly DBA fee
cap: a successful token or broker call consumes the remaining allowance, a cap edit lowers it below
the next call's fee, or verification first makes a capped link live. Repeated cap refusals are
free and never enqueue or charge another event. Raising the cap or a UTC month rollover re-arms
the next limit transition. Vendor-side usage budgets are separate signals, not inferred from the
DBA cap.

The broker also observes upstream HTTP 401/403 as `link_failed` with reason
`authorization_refused`, marks the link `needs_attention` and stops using its cached tokens.
HTTP 429 emits `link_limited` with reason `vendor_429`: a vendor rate/quota refusal, which does
not establish a spend amount or prove that a billing cap was reached. Repeat 429 notices coalesce
for `Retry-After` (seconds or an HTTP date, clamped to 1–3600 seconds for the notification window;
60 seconds by default). The original Retry-After header reaches the caller. A later successful
model call or verification re-arms notification. A healthy link's view shows `at_limit` with
`limit_reason: "vendor_429"` during this window; this does not prohibit token handouts for other
operations. The broker never retries the vendor automatically. Ordinary request errors, a
missing response and transient server/network failures do not invalidate a workload trust link.
Delayed responses from a deleted or newly verified link cannot change its new state: token
caches and broker results are bound to the verification generation, including across restarts.

Only an active consent selecting that type permits staging. Each event prepays `provider_event`
from the account's DBA balance, in the same transaction as the state change; missing funds or a
full queue skip the event without blocking the original operation. This fee is separate from
the link's token/broker cap. When a request stages an event its `cost_microdollars` includes
the event fee and `event_cost_microdollars` identifies that part; the broker exposes the same
split as `DBA-Cost-Microdollars` and `DBA-Event-Cost-Microdollars`. An opted-in verification or
failed exchange can therefore charge an event fee even though verification/exchange failure
itself is free. No event fee is charged without staging.

The durable outbox holds at most 50 events, ten handled per alarm, for at most ten minutes. It
publishes a signed envelope with a fresh `iat`, the original `data.observed_at` in milliseconds,
and a stable `jti` and `Idempotency-Key`. Only two delivery attempts are prepaid, a minute apart;
429, 5xx and network failures can retry, while other 4xx stop. Replacing, stopping, expiring or
revoking the consent drops queued work; an event never moves to a replacement topic. Delivery
uses a fresh short-lived single-topic token from that exact consent. Staging fees are not refunded
for a withdrawn or undelivered event. Turning `d37_prices` off also stops staging and delivery.
Subetha publishing uses its normal prices and enforces the consent's monthly budget.

## Delivery work still to implement

Producer outboxes for the remaining types, and the producers themselves, remain J7 steps.

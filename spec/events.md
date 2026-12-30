# Webhook events, version 1

Status: in production. Revocation events (§2–5) are sent by `src/services/webhooks.js` and
verified by `verifyEvent` and `createVerifier().handleEvent` in `packages/verify` (the Python and
Go ports have no event support yet); gate requests (§6) are sent by `src/durable-objects/gates.js`.

The key words MUST, MUST NOT, SHOULD and MAY are used as in RFC 2119.

## 1. Purpose

An audience may register a **revocation webhook**. devicebasedauth.org then POSTs a signed event to
it whenever a credential naming that audience in `aud` is revoked, so an offline verifier can stop
accepting the credential at once instead of when its cached status list expires, and whenever a
device that signed in to the site through OpenID Connect is revoked (§5b), so the site can end that
device's own session.

Webhooks are an acceleration, not a replacement. Delivery is best effort (§5); the status lists
remain authoritative and verifiers MUST keep checking them.

## 2. Registering

`PATCH /api/v1/audiences/{name}` with `{"revocation_webhook": "https://…"}` (or `null` to remove it),
by the audience's owner. The URL MUST use `https`, MUST be on the audience's own domain or one of its
subdomains, and MUST use the default port: the domain was already proven when the audience was
registered, so the service never sends requests to hosts the owner does not control. Changing an
audience costs the audience price. The URL is shown only to the owner.

`POST /api/v1/audiences/{name}/webhook-test` sends a `webhook.test` event at once and reports the
endpoint's HTTP status (metered at the read price).

## 3. Request

```
POST <revocation_webhook>
Content-Type: application/jwt
User-Agent: devicebasedauth.org-webhooks/1

<compact JWS>
```

The body is a compact JWS signed with the issuer key, exactly like a credential:

| Header member | Value |
|---------------|-------|
| `typ` | `dba-event+jwt` |
| `alg` | `ES256` |
| `kid` | Issuer key id, in `https://devicebasedauth.org/.well-known/jwks.json` |

| Payload member | Meaning |
|----------------|---------|
| `iss` | `https://devicebasedauth.org` |
| `aud` | The one audience this event is for (a string, not a list) |
| `iat` | When the event was signed (seconds) |
| `jti` | Event id. A retried delivery of the same batch has a new `jti`. |
| `type` | `credentials.revoked`, `sessions.revoked`, `events.consent`, `account.changed` or `webhook.test` |
| `credentials` | `credentials.revoked` only: 1–100 entries `{ cid, jti, exp, revoked_at, status: { idx, uri } }` |
| `sessions` | `sessions.revoked` only (§5b): 1–100 entries `{ sid, sub, revoked_at }`, naming the `sid` and `sub` from the sign-in's ID token |
| `account`, `types`, `version` | `events.consent` only (task B11 J7, [site-events.md](site-events.md)): the DBA account, the site-event types this audience may now publish for it (at most 12; empty means none), and a positive integer version (ms). Keep the highest version per account; an older one arriving late changes nothing. A later publish-token refusal (`events_paused`, `source_not_allowed`) also means none. |
| `account`, `entries` | `account.changed` only (§5a): the DBA account, and 1–100 changes `{ id, type, at }` |

`status` is the credential's `status.status_list` claim; `jti` and `exp` are those of the version
current when it was revoked. Every version of a credential shares its status entry (until key
rotation, which moves it), so a verifier SHOULD treat `status` as the revoked thing.

Example payload:

```json
{
  "iss": "https://devicebasedauth.org", "aud": "hashbin.org", "iat": 1795000000,
  "jti": "evt_8Q2M9X4K1BZ0R3P5T7V9", "type": "credentials.revoked",
  "credentials": [{ "cid": "crd_7Q2M9X4K1BZ0R3P5", "jti": "crd_7Q2M9X4K1BZ0R3P5.3", "exp": 1795600000,
    "revoked_at": 1794999990, "status": { "idx": 4211, "uri": "https://status.devicebasedauth.org/v1/lists/0" } }]
}
```

## 4. Receiving

A receiver MUST:

1. Verify the signature against the issuer JWKS (refetching it once on an unknown `kid`), `typ`,
   `alg`, `iss`, and that `aud` is its own audience name.
2. Refuse events whose `iat` is more than 600 s old or more than 60 s in the future.
3. Answer `2xx` once the event is applied. Any other answer, a redirect, or no answer within 5 s
   counts as a failure.

Conformance vectors for all five event types: [`vectors/events.json`](vectors/events.json), regenerated
only explicitly with `node scripts/generate-message-vectors.mjs --resign`.

`verifyEvent` reports failures as `invalid_format`, `wrong_type`, `unknown_kid`,
`invalid_signature`, `wrong_issuer`, `invalid_claims`, `wrong_audience` and `stale_event`.

It SHOULD keep each revoked `status` entry until that credential's `exp`, and deny credentials whose
`status.status_list` matches. Applying the same revocation twice is harmless; receivers MAY skip
event ids they have seen.

With `@devicebasedauth/verify`:

```js
const dba = createVerifier({ audience: 'hashbin.org' });
// in the webhook route:
const result = await dba.handleEvent(await request.text());
return new Response(null, { status: result.ok ? 204 : result.status });
// later requests through the same verifier see the revocation at once
```

## 5. Delivery

- One event per audience per batch of up to 100 revoked credentials; a bulk revocation produces
  several events.
- The revocation itself never waits on an endpoint: status bits are published first, and events are
  sent by the account's next alarm, normally within a second.
- A failed delivery is retried after 1 minute, 10 minutes and 1 hour. After the fourth failure the
  event is dropped; the credential stays revoked in the status list.
- Delivery is paid for in advance by the issue price (docs/business/pricing.md); audiences pay
  nothing to receive events.
- Key rotation (`renew` with `new_key_proof`) retires the old status entry without an event; the
  credential itself stays valid under its new key.

## 5a. Account changes

The owner of an audience can also have takeover-sensitive changes to their **own** account sent to
its webhook: `PATCH /api/v1/audiences/{name}` with `{"account_events": true}`. The audience must have
a `revocation_webhook`, and turning this on needs a recent sign-in, or the owner's
approval of a change request (`account_events_on`), which `dba audiences apply` makes for a file with
`"account_events": true`. The setting is shown only to the
owner. An audience never receives changes to an account that does not own it.

```json
{
  "iss": "https://devicebasedauth.org", "aud": "example.com", "iat": 1795000001,
  "jti": "evt_5T7V98Q2M9X4K1BZ0R3P", "type": "account.changed", "account": "acct_7Q2M9X4K1BZ0R3P5",
  "entries": [{ "id": "evt_K1BZ0R3P5T", "type": "gate.deleted", "at": 1795000000 }]
}
```

Each entry names one entry of the account's audit trail (`GET /api/v1/audit`): its id, its type and
when it happened (seconds). There are no labels, names, addresses or key ids; the owner reads those
from the audit trail. DBA sends one entry per event today; receivers MUST accept up to 100.

| Types | When |
|-------|------|
| `gate.created`, `gate.activated`, `gate.waiting`, `gate.deleted` | A gate can now approve, will after its wait, or no longer does |
| `sign_in_gates.changed` | Sign-in gates or their network rules changed |
| `recovery_codes.created`, `recovery_code.used`, `recovery.approved`, `recovery.email_confirmed`, `recovery.email_completed` | New or used recovery codes, and recoveries |
| `key.created`, `key.leaked`, `app.connected`, `connector.created`, `connector.extended`, `agent_key.created`, `enrollment_token.created` | An API key, app, AI client, agent key or enrollment token |
| `credential.issued`, `credential.rotated`, `device.reinstated` | A credential with `dba:*` actions issued or moved to a new key; a revoked device brought back |
| `account.clerk_linked`, `account.clerk_unlinked`, `account.sign_in_moved`, `account.sign_in_returned`, `account.email_changed`, `identity.linked`, `identity.unlinked` | Sign-ins (also the account's own one moved to another account, or back), the security email address and vendor identities |
| `trust_policy.created`, `assertion_issuer.added` | A workload trust policy or sign-in issuer |
| `settings.changed` | A limit was raised, or security emails were turned down |
| `audience.takeover_requested`, `audience.takeover_allowed`, `audience.taken_over` | Another account asked for one of the account's sites, was let have it, or has it now |
| `audience.delegate_asked`, `audience.delegate_accepted`, `audience.delegate_started`, `audience.delegate_ended` | Another account was asked to act for one of the account's sites, accepted, may now, or may not any more. The last three also reach the account named |
| `account_events.enabled`, `account_events.disabled`, `account_events.webhook_changed` | These events themselves (below) |

More types may be added: a receiver SHOULD treat one it does not know as a change worth looking at.

- **It cannot be silenced quietly.** Turning the events off, or replacing or removing the webhook,
  sends one last event to the old address.
- **Delivery** is as in §5 (sent by the account's next alarm, retried after 1 minute, 10 minutes and
  1 hour), always to the address the webhook had at the first attempt. Use the entry's `id` to
  recognize a repeat. Giving up adds `account_events.failed` to the audit trail.
- **Price:** `account_event` per change and audience, retries included, charged to the account
  before the first attempt. The change itself never waits for this or fails because of it: an
  account that cannot pay gets no event, and `account_events.unpaid` in its audit trail.
- `verifyEvent` accepts this type from the version of `@devicebasedauth/verify` that has it; an
  older copy answers `invalid_claims`, so update the receiver before turning the events on.

## 5b. Revoked sign-in sessions

When a person or device signs in to a registered audience through OpenID Connect with a DBA
credential (a browser or CLI holding `dba:session`, or a device signing in as itself at
`POST /api/v1/device-sign-in`), the ID token, access token and `/oauth/userinfo` carry a `sid` claim
(`sid_…`). `sid` identifies that device credential's session at that audience alone: another site
sees a different `sid`, another device of the same account sees a different `sid`, and signing in to
the same site again from the same device returns the same `sid`. Sign-ins backed only by a sign-in
provider session (no DBA device credential) do not carry `sid`.

When that device credential is revoked (by credential, by device, or by `revoke-all`),
devicebasedauth.org posts a `sessions.revoked` event to the `revocation_webhook` of each audience
that device signed in to (up to the 32 most recent sites per credential):

```json
{
  "iss": "https://devicebasedauth.org", "aud": "subetha.us", "iat": 1795000001,
  "jti": "evt_9R3P5T7V98Q2M9X4K1BZ", "type": "sessions.revoked",
  "sessions": [{ "sid": "sid_7Q2M9X4K1BZ0R3P5", "sub": "acct_4K1BZ0R3P5T7V98Q", "revoked_at": 1795000000 }]
}
```

Each entry names the `sid` and `sub` from the sign-in's ID token (`sub` is the account id for
account sign-ins, or the site-specific `pds_…` id for device sign-ins) and `revoked_at` (seconds).
A site keeps `sid` beside its own session record and ends every session matching `sid` (and `sub`)
when the event arrives.

- **Delivery** shares the credential's revocation outbox (§5): batched up to 100 entries per audience
  on bulk revocation, sent by the account's next alarm, retried after 1 minute, 10 minutes and
  1 hour, and then dropped.
- **Key rotation** (`renew` with `new_key_proof`) keeps the credential's `sid`s and sends no
  `sessions.revoked` event.
- **Price:** included in the sign-in price (`login`, `login_timed`, `login_device`) and the
  credential's `issue` price; audiences pay nothing to receive events.
- `verifyEvent` and `handleEvent` accept `sessions.revoked` from `@devicebasedauth/verify` 0.3.2
  onwards; older copies answer `invalid_claims` for it without affecting `credentials.revoked`.

## 6. Gate requests (webhook gates)

A **webhook gate** (task B7, `POST /api/v1/gates { kind: "webhook", label, url, public_jwk }`)
is the account owner's own approval service. When a grant that names it is used, devicebasedauth.org
opens a gate request and POSTs the service a compact JWS:

- Header: `typ: dba-gate+jwt`, `alg: ES256`, `kid` of an issuer key in the JWKS (the same keys
  that sign credentials).
- Body, `Content-Type: application/jwt`, `User-Agent: devicebasedauth.org-gates/1`; redirects are
  not followed; DBA waits at most 10 seconds.

| Claim | Meaning |
|-------|---------|
| `iss` | The issuer. |
| `aud` | The gate's URL, exactly as registered: a service checks it is its own. |
| `iat`, `exp` | When it was sent, and the entry's deadline: an answer after `exp` is refused. |
| `jti` | Unique id of this message. |
| `type` | `gate.request` (or `gate.test`, below) |
| `account`, `gate` | The account and the gate (`gate_…`) being asked. |
| `request`, `entry` | The gate request (`gtr_…`) and which of its entries this gate answers (0–2). |
| `number` | The request's two-digit number, shown wherever it is approved. |
| `device` | `{ id, name }` of the device that asks (the name is the owner's label; treat it as text). |
| `action`, `resource`, `audience` | What it asks to do, on what, at which site. |
| `on_timeout` | `deny` or `allow`: what happens if no answer arrives by `exp`. |
| `callback` | Where to send a late answer. |
| `http` | Present when the site bound its decision to the protected request (`request.body_sha256` at `POST /api/v1/authorize`): `{ method, url, body_sha256 }`, the body's SHA-256 as base64url. A service can tie its own procedure to exactly that request. A request with another body is another gate request. |

The service answers in one of two ways:

1. **At once**: status `200` with JSON `{ "decision": "allow" }` or `{ "decision": "deny" }`.
2. **Later**: any other `2xx` (`202`), then a POST to `callback` of a compact JWS signed by the key
   registered as `public_jwk` (ES256), `typ: dba-gate-answer+jwt`, over
   `{ "gate", "request", "entry", "decision": "allow" | "deny", "iat" }` (`iat` within 5 minutes of
   DBA's clock). The response says the request's `status`.

**Evidence.** Either answer may also have `evidence`: a list of one or two compact JWS, each at most
4096 characters, that say what the service saw. They reach the site unchanged, as `evidence` of that
entry in the decision ([credential.md §8](credential.md#8-online-authorization)). Each is signed by
the key registered as `public_jwk` (ES256), `typ: dba-gate-evidence+jwt`, with exactly these claims:

| Claim | Meaning |
|-------|---------|
| `kind` | What it is evidence of, such as `place`: up to 64 lowercase letters, digits, `_`, `.` and `-`, starting with a letter. |
| `sub` | The device or other subject it is about: up to 128 printable ASCII characters without spaces. |
| `method` | How the service knows, such as `sound`; written like `kind`. |
| `iat`, `exp` | When it was stated and until when it holds. `exp` is after `iat` and not past. |
| `strength` | `low`, `medium` or `high`, as the service judges it. |
| `req` | The gate request's id (`request` above). |

DBA checks the form, the signature, `req` and the times, and refuses the whole answer otherwise
(400 `invalid_evidence`; an answer given at once then counts as none, and the entry waits). It does
not judge what is stated. A site that relies on it checks it again (`verifyGateEvidence`) with a key
it already trusts, obtained from the service itself: devicebasedauth.org only carries it, and the
owner chose the gate. No other claims are allowed, so recordings, pictures and coordinates stay with
the service. Evidence is deleted with the gate request; the account's audit log keeps only its
SHA-256 (`evidence_sha256`). An answer, evidence included, is at most 12 KiB.

A non-2xx status, a timeout or a connection failure marks the gate `failed` for that request; the
entry then waits for its deadline like an unanswered one (decision D12: an unreachable gate is
silence). The first answer to an entry settles it; later answers are refused (409), and answers
after the deadline 410. Webhook gates are charged at their own price per request
(docs/business/pricing.md). `POST /api/v1/gates/{id}/test` sends the same signed message with `type: "gate.test"`, `exp` a
minute after `iat`, and no `request`, `entry`, `callback` or request details; whatever the
service answers is reported back to the caller and decides nothing. To try evidence, put the test's `jti`
in `req`: `evidence_error` in the result says why a real answer would be refused.

Runnable services are in
[`docs/samples/gate-webhook.mjs`](../docs/samples/gate-webhook.mjs) (Node) and
[`docs/samples/gate_webhook.py`](../docs/samples/gate_webhook.py) (Python).

## 6a. Address checks (address webhooks)

A webhook gate registered with `purpose: "address"` (`POST /api/v1/gates { kind: "webhook",
purpose: "address", label, url, public_jwk }`) answers address checks instead of gate requests (task
B10 N6, done/network_constraints.md §5). A grant names it in `net.client.addresses.webhook`
(spec/evaluation.md §3.10). Only online decisions (`POST /api/v1/authorize`) ask it, and only
when the grant covers the action and fails on the address alone (its `cidrs`, `lists` and `dns`
do not allow the address the relying party passed as `context.network.ip`). At most two address
webhooks are asked per decision.

DBA POSTs the service a compact JWS, `typ: dba-addrcheck+jwt`, signed like a gate request (§6;
`User-Agent: devicebasedauth.org-address-check/1`, no redirects), and waits at most **3 seconds**:

| Claim | Meaning |
|-------|---------|
| `iss`, `aud`, `iat`, `exp`, `jti` | The issuer, the service's registered URL, issue time, expiry (60 s), the check's id. |
| `type` | `address.check`. |
| `gate` | The address webhook's gate id. |
| `addr`, `of` | The address to check, and where it came from (`peer`: what the relying party saw). |
| `account`, `cid`, `sub` | The credential's account, credential id and device. |
| `audience`, `action` | The site asking and the action. |

The service answers **200** with a compact JWS (body only, `Content-Type: application/jwt`, at
most 4 KB), `typ: dba-addrcheck-answer+jwt`, `alg: ES256`, signed by the key the gate registered:
`{ "jti": <the check's jti>, "allow": true | false, "cache_s": 0–300 }`. DBA reuses the answer for
that address for `cache_s` seconds (at most 300).

**Fail closed.** No answer within 3 seconds, any other status, a body that is not such a JWS, a
signature by another key, another `jti`, or an `allow` that is not a boolean allows nothing; so
does an account that cannot pay for the check. Another source in the grant may still allow. Each
question actually sent costs the account that owns the webhook `address_check` (cached answers
are free). Offline verifiers cannot ask: a grant whose only way to pass is the webhook answers
`online_required` there.

A runnable service is in [`docs/samples/address-webhook.mjs`](../docs/samples/address-webhook.mjs) (Node).

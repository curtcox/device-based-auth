# @devicebasedauth/verify

Read and verify [devicebasedauth.org](https://devicebasedauth.org) device credentials, DPoP proofs,
status lists and confirmations, and evaluate their grants. Zero dependencies; ES modules on
WebCrypto, so it runs in Cloudflare Workers, Node 22+, Deno, Bun and browsers. It is the reference
implementation of the [credential format](https://github.com/curtcox/device-based-auth/blob/main/spec/credential.md)
and the [evaluation rules](https://github.com/curtcox/device-based-auth/blob/main/spec/evaluation.md),
and passes every conformance vector in `spec/vectors/`.

```sh
npm install @devicebasedauth/verify
```

## Verify a request

```js
import { createVerifier } from '@devicebasedauth/verify';

// One verifier per process or isolate: it caches the issuer's keys and status lists and keeps
// the DPoP replay cache.
const dba = createVerifier({ audience: 'hashbin.org' });

const result = await dba.verifyRequest(request, { action: 'hashbin:content:write', resource: '/api/content' });
if (!result.allow) return Response.json({ code: result.code, reasons: result.reasons }, { status: result.status });
// result.account is the devicebasedauth.org account; result.caveats holds limits you enforce
// yourself, such as spend_usd_per_month.
```

`verifyRequest` checks the credential (`Authorization: DBA …` with a `DPoP` proof, or a
`Bearer` access token), revocation, any `DBA-Confirmation`, and then the grants for the action.
It fails closed: `401` for a missing or invalid credential or proof, `403` (`forbidden`, or
`online_required` for grants only devicebasedauth.org can decide), `503` when the issuer cannot
be reached. With the `rtt` option, a grant that needs a round-trip measurement first gets `401`
`use_dpop_nonce` with the headers to send in `result.headers`. Runnable versions: [`docs/samples/verify-request.mjs`](https://github.com/curtcox/device-based-auth/blob/main/docs/samples/verify-request.mjs)
(Node) and [`docs/samples/worker-middleware.mjs`](https://github.com/curtcox/device-based-auth/blob/main/docs/samples/worker-middleware.mjs)
(a Worker that also receives revocation webhooks).

`createVerifier` options include `issuer`, `fetch`, `now`, `jwksTtl` and `statusTtl` (cache
lifetimes, default 3600 s and 300 s), `replay` (a shared cache such as
`durableReplayCache` over the exported `ReplayCacheDO`), `acceptAccessTokens`,
`online: { apiKey }` (enables `verifyOnline`, metered), `catalog` (your audience's gate policies),
and for `net` grants `rtt: { secret }` (round-trip timing), `dns` and `addressLists`. The JSDoc
on `createVerifier` in `src/verifier.js` describes each.

Where a request came from (for `where` and `net` grants) is read on Cloudflare Workers from
`request.cf` and the `CF-Connecting-IP` header. Elsewhere a client could send that header itself,
so it is ignored: pass `{ location: { network: { ip } } }` with the socket's peer address in the
check given to `verifyRequest`, or `createVerifier({ trustProxyHeaders: true })` when every request
reaches you through Cloudflare (or a proxy that sets the header and strips a client's own).

## Other exports

- `authenticateRequest(request)` (credential, proof and confirmation, no action yet),
  `allowedActions(payload, actions)`, `decide(payload, check)` and `verifyOnline(request, check)`
  on a verifier.
- `handleEvent(body)` on a verifier, and `verifyEvent`: signed revocation webhooks
  ([spec/events.md](https://github.com/curtcox/device-based-auth/blob/main/spec/events.md)).
- `createSiteAuth` (credentials as API keys beside a site's own auth, mapped to local users) and
  `createOidcClient` ("Sign in with devicebasedauth.org" and account linking;
  `begin({ account })` signs in that account or none, and `begin({ prompt: 'login' })` has the person
  confirm it is them).
- `qrFrames`, `createQrReader`, `bleChunks`, `createBleReader`: carry a handshake or message to a nearby
  device as QR codes or over Bluetooth LE. See
  [spec/local-channels.md](https://github.com/curtcox/device-based-auth/blob/main/spec/local-channels.md).
- `createDeviceSessions`: sessions for a site whose users are devices, over when the credential is
  revoked. See [spec/device-sign-in.md](https://github.com/curtcox/device-based-auth/blob/main/spec/device-sign-in.md).
- `evaluateGrants`, `validateGrants`, `describeGrant`, `grantsNarrow`: grants on their own.
- `createAddressListResolver` and `verifyAddressList`, `createDohResolver`, `createRttChallenger`:
  the resolvers `createVerifier` uses for `net` grants, for use on their own.
- `verifyStatement(statement, credential)` on a verifier, and `createStatement` / `verifyStatement`:
  device statements, a relying party's payload signed by a credential's device key and checked
  offline ([spec/credential.md §10](https://github.com/curtcox/device-based-auth/blob/main/spec/credential.md#10-device-statements)).
- `verifyGateEvidence(jws, { publicJwk, request })`: what an approval service stated about a request it
  approved (`gates[].evidence` of a decision), checked with the service's key
  ([spec/events.md §6](https://github.com/curtcox/device-based-auth/blob/main/spec/events.md#6-gate-requests-webhook-gates)).
- `verifyMessage(message, credential)` and `verifyMessageOnline` on a verifier, and `createMessage`:
  device messages, an authorization request that may travel through relays and queues
  ([spec/messages.md](https://github.com/curtcox/device-based-auth/blob/main/spec/messages.md)).
  Set `createVerifier({ names })` to the `device:…` and `role:…` names you answer to (your audience alone, unless set).
- `readRole(id, payload)` on a verifier reads a role, a named set of devices; grants name one in `resources`
  as `role:role_…`. See [spec/roles.md](https://github.com/curtcox/device-based-auth/blob/main/spec/roles.md).
- `createPeer`: two devices prove to each other which device they are and what they may do; `createServerProof` and `verifyServerProof`
  are the server's half over HTTP. See [spec/peers.md](https://github.com/curtcox/device-based-auth/blob/main/spec/peers.md).
- `inspectCredential` (decode without verifying), `verifyCredential`, `verifyProof`,
  `verifyConfirmation`, `createProof`, `decodeStatusList`,
  `getBit`, JOSE helpers, and issuer helpers (`signCredential`, `signStatusList`) for tests.

Ports with the same decisions and reason codes: Python (`packages/verify-python`) and Go
(`packages/verify-go`) in the [repository](https://github.com/curtcox/device-based-auth).

`verifySiteEvent` verifies the bounded shared `site-event+jwt` envelope against caller-supplied
trusted JWKS, emitting issuer and recipient DBA account. `signSiteEvent` signs with the emitting
site's key. Verification performs no HTTP or replay-store writes. See
[spec/site-events.md](https://github.com/curtcox/device-based-auth/blob/main/spec/site-events.md)
for age, size, account binding and application/deduplication rules.

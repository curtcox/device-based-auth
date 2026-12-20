# dbaverify — devicebasedauth.org credentials in Go

Verify [devicebasedauth.org](https://devicebasedauth.org) device credentials, DPoP proofs and
revocation, and evaluate their grants, with **only the Go standard library** (Go 1.24+).

This is a port of the JavaScript reference library
[`@devicebasedauth/verify`](../verify/src) and follows [`spec/credential.md`](../../spec/credential.md)
and [`spec/evaluation.md`](../../spec/evaluation.md). Its tests run every conformance vector in
[`spec/vectors`](../../spec/vectors), plus extra edge cases recorded from the JavaScript
implementation (`testdata/crosscheck.json`), so both libraries make the same decisions with the
same reason codes.

```sh
go get github.com/curtcox/device-based-auth/packages/verify-go
```

## Protect an HTTP handler

`Verifier` fetches and caches the issuer's JWKS (1 hour) and status lists (at most their `ttl`,
5 minutes by default), verifies the credential, its DPoP proof (with a replay cache) and
revocation, and then evaluates the grants for the action the route performs. If the issuer cannot
be reached it fails closed with `503`.

```go
verifier, err := dbaverify.NewVerifier(dbaverify.Options{
	Audience:     "hashbin.org",         // your audience name
	PublicOrigin: "https://hashbin.org", // the URL clients sign DPoP proofs for
})
if err != nil {
	log.Fatal(err)
}
// Each route names the action it performs; the credential's grants decide.
requireWrite := verifier.Middleware(func(r *http.Request) dbaverify.Check {
	return dbaverify.Check{Action: "hashbin:content:write", Resource: r.PathValue("id")}
})
mux := http.NewServeMux()
mux.Handle("PUT /api/content/{id}", requireWrite(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
	decision := dbaverify.DecisionFromContext(r.Context())
	fmt.Fprintf(w, "saved by device %s of account %s\n", decision.Device, decision.Account)
})))

// A request without a credential never reaches the handler (and costs no fetch).
w := httptest.NewRecorder()
mux.ServeHTTP(w, httptest.NewRequest("PUT", "/api/content/doc-1", nil))
fmt.Println(w.Code, strings.TrimSpace(w.Body.String()))
```

The JSON error has the shape `{"error", "code", "reasons"}` with the HTTP status of the
decision: `401` (no or invalid credential or proof, revoked), `403` (`forbidden`, or
`online_required` for grants with usage limits, step-up, gates or `require.online`, which only
`VerifyOnline` can allow) and `503` (issuer unreachable).

Without middleware, `verifier.VerifyRequest(r, check)` returns the same `*Decision`.
Sites that accept credentials as API keys alongside their own auth can use `NewSiteAuth`
(the counterpart of `createSiteAuth`): it lets requests without a DBA credential through, maps
the DBA account to a local user, and reports the scopes the credential allows right now.

Options worth knowing:

- `PublicOrigin` / `RequestURL`: DPoP proofs sign the absolute URL the client used. Behind a
  TLS-terminating proxy, tell the verifier what that URL is.
- `NetworkLocation`: where a request came from, for grants with `where` or `net` client
  addresses. The default is *unknown*, so network-restricted grants deny. Use `dbaverify.CloudflareLocation` only behind
  Cloudflare and `dbaverify.RemoteAddrLocation` only without a proxy; otherwise clients could
  choose their own location.
- `HTTPClient`: any `Do(*http.Request)`; tests inject a fake.
- `Replay`: share a replay cache between instances if a proof must never be accepted twice
  across your fleet.
- `Catalog`: your action catalog's gate policies by action (spec/evaluation.md §3.8), applied
  offline; without it an audience's policy is enforced only online.
- `AcceptConnectorTokens`: take connector tokens (spec/credential.md §6d), the bearer tokens DBA
  gives an MCP client (Claude, ChatGPT, …) its owner connected to your site; `Kind` is
  `"connector"` and `Claims.ClientID` names the client. Refused (`connector_tokens_not_accepted`)
  by default.
- `OnlineAPIKey`: enables `VerifyOnline` (`POST /api/v1/authorize`, metered, billed to your
  audience's account).

A `DBA-Confirmation` header (spec/credential.md §9) is verified with the credential and its claims
passed to the grants; one that does not verify is refused (`confirmation_<code>`). Revocation
webhooks (`handleEvent` in the JavaScript library) are not in this port.

## Evaluate grants directly

```go
grants, err := dbaverify.ParseJSON([]byte(`[{
	"actions": ["hashbin:content:write"],
	"when": { "tz": "America/Chicago", "windows": [{ "days": ["mon","tue","wed","thu","fri"], "from": "08:00", "to": "18:00" }] }
}]`))
if err != nil {
	log.Fatal(err)
}
// Wednesday 2026-11-18 at 10:00 and at 19:00 in Chicago.
wednesday10am := int64(1795017600)
for _, now := range []int64{wednesday10am, wednesday10am + 9*3600} {
	result := dbaverify.EvaluateGrants(grants, dbaverify.Context{Now: now, Action: "hashbin:content:write"})
	fmt.Println(result.Allow, result.Reasons)
}
```

Grants with `net` (vocabulary 2, spec/evaluation.md §3.10) are evaluated from what you resolved
first: `NetworkLocation.RttMs` for `latency`, and `Context.Route`, `RouteError`, `AddressLists`,
`DNS` and `AddressWebhook` (parsed JSON, shaped as in spec/vectors/evaluation.json). Anything not
resolved denies with its reason (`route_required`, `rtt_required`, `address_list_unavailable:<id>`,
`dns_unresolved:<name>` …). `Verifier` fetches the signed address lists grants name (cached 60 s,
served 10 minutes stale while the issuer is unreachable; `DisableAddressLists` turns it off),
resolves DNS names over DNS-over-HTTPS with `ResolveDNS` (or your own `DNS` resolver), and times
devices for `latency` with `RttSecret` (32+ bytes, the same on every server that may see the
retry): a request that needs a round trip gets status 401, code `use_dpop_nonce` and a
`DPoPNonce`, which `Middleware` sends as the `DPoP-Nonce` header. Nonces match the JavaScript
library's byte for byte (spec/vectors/net.json). It does not check relay routes: pass one you
verified in `Check.Net.Route`. `net.server` is validated but never evaluated by verifiers.

Lower-level functions mirror the JavaScript exports: `VerifyCredential`, `VerifyProof`,
`VerifyConfirmation`, `DecodeStatusList`, `GetBit`, `EvaluateGrants`, `JWKThumbprint`, `VerifyJWS`, and, for tests and
Go clients, `CreateProof`, `SignCredential` and `SignStatusList`. Failures are
`*dbaverify.VerificationError` values with the same `Code` strings as the JavaScript library.

## Why it parses JSON its own way

Grants are untrusted JSON. A grant with an unknown member must deny with
`unknown_constraint:<path>`, `when: null` is invalid while a missing `when` is not, and reasons are
reported in JavaScript object-key order. `ParseJSON` therefore returns `*dbaverify.Object` values
that keep member order and tell absent from null, and numbers are `float64` as in JavaScript.

## Tests

```sh
cd packages/verify-go
go test ./...   # vectors, JavaScript crosscheck, verifier, README examples
go vet ./...
node testdata/crosscheck.mjs > testdata/crosscheck.json   # from packages/verify-go, after changing the JS evaluator
```

`VerifySiteEvent` with `SiteEventOptions` verifies shared site-event envelopes with explicit trusted keys, emitting issuer
and recipient DBA account. It performs no HTTP or replay-store writes and passes the same
`spec/vectors/site-events.json` cases as the JavaScript reference. See
[spec/site-events.md](https://github.com/curtcox/device-based-auth/blob/main/spec/site-events.md)
for the format and the receiver's application/deduplication responsibilities.

`Verifier.VerifyMessage` checks a device message: an authorization request that may travel through relays
and queues. `Options.Names` lists the `device:…` and `role:…` names you answer to (your audience alone, unless set), and `CreateMessage`
signs one. See [spec/messages.md](https://github.com/curtcox/device-based-auth/blob/main/spec/messages.md).

`Verifier.ReadRole` reads a role, a named set of devices; grants name one in `resources`
as `role:role_…`. See [spec/roles.md](https://github.com/curtcox/device-based-auth/blob/main/spec/roles.md).

`NewPeer` is one side of a handshake in which two devices prove to each other which device they are and
what they may do; a server proves itself over HTTP with two headers. See [spec/peers.md](https://github.com/curtcox/device-based-auth/blob/main/spec/peers.md).

`Verifier.VerifyStatement` (and `CreateStatement` / `VerifyStatement` on their own) checks a device
statement: a relying party's payload signed by the credential's device key, checked offline,
passing the `statements` vectors in `spec/vectors/credentials.json`. See
[spec/credential.md §10](https://github.com/curtcox/device-based-auth/blob/main/spec/credential.md#10-device-statements).

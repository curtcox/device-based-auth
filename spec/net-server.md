# The server direction of `net`

Status: built (task B10 N7, 2026-12-13; routes 2026-12-13, `^net-followups`). Design: todo/network_constraints.md §3.1, §7.3.
The grant shape is in spec/evaluation.md §3.10.
Conformance vectors: [`vectors/net.json`](vectors/net.json) (`echoes`), regenerated only explicitly with
`node scripts/generate-net-vectors.mjs --resign`.

`net.server` binds the **device**: before it sends its credential to a site, its SDK or the CLI
checks the site against the rule. It protects the device (a phished page, a hijacked name), never
the relying party: verifiers ignore `net.server`, and a modified device can skip it.

## 1. Which rules apply

For a request to a site, the device takes the grants whose actions are in that site's namespace
(the credential's audience matching the URL's host, and its public record's `namespace`). If any
of them has no `net.server`, nothing is checked; otherwise at least one grant's `net.server` must
pass, each of its present members (`addresses`, `latency`, `route`) passing.

## 2. Server keys and the timed echo

An audience registers **`server_keys`**: 1–4 public P-256 JWKs, each with a `kid`
(`POST /api/v1/audiences` or `PATCH /api/v1/audiences/{name}` `{ server_keys }`, `null` removes
them). They are public, in the audience's record (`GET /api/v1/audiences/{name}`).

The device sends a request with `DBA-RTT-Challenge: <32 random bytes, base64url>` (the CLI and
SDK use `HEAD` on the URL), and times it until the response headers arrive. The site answers any
such request with `DBA-RTT`, a compact JWS, `typ: dba-rtt+jwt`, `alg: ES256`, `kid` of one of
its server keys, over `{ chal, htm, htu, iat }` (the challenge, the request's method, its URL
without query or fragment, and the time). `rttEcho(request, { privateKey, kid })` in
@devicebasedauth/verify returns the header. The device counts the round trip only if the echo
verifies with a server key, names its challenge, method and URL, and `iat` is within 60 s; that
is `rtt_ms` for `latency.max_rtt_ms`. No valid echo: `rtt_required`.

## 3. Where each rule can be enforced

| Rule | `dba curl` | `dba headers`, `dba sign` | Browser SDK |
|------|-----------|---------------------------|-------------|
| `addresses` | the host's resolved addresses; curl is pinned (`--resolve`) to one that passes | refused (cannot pin the program that sends) | refused, at enrollment too (`server_rules_unenforceable`) |
| `latency` | timed echo | timed echo | timed echo (`server_rules_not_met` when it fails) |
| `route` | `--dba-relay=URL`: response hops checked on a `HEAD` through that inline relay, then the request goes through it (without the option: `server_route_unsupported`) | refused (`server_route_unsupported`) | refused, at enrollment too |

With a `route`, the rule's `addresses` are the address the last relay connected to, and a
`latency` rule is timed on the same `HEAD` through the relay (the echo still names the site's
URL). Response hops: spec/relays.md §2a; design: done/server_routes.md.

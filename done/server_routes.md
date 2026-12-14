# Server routes: response hops for `net.server.route`

Status: **built 2026-12-13** (task `^net-followups` item 2; owner chose both §6 recommendations). Builds on relays
(spec/relays.md, N5) and the server direction (spec/net-server.md, N7). Picked up cold: read
those two specs first; this file says what to add and why.

## 1. What the rule should mean

`net.client.route` lets a **relying party** require that a request reached it through the
owner's relays. `net.server.route` is the other direction and binds the **device**, like the
rest of `net.server`: "use this credential only for exchanges that go through my relays, and
only when those relays say they reached the site". It protects the device on a network it does
not trust (hotel Wi-Fi, a hijacked resolver, a captive portal): the owner's relay, not the local
network, resolves the site, connects to it, checks its TLS certificate, and signs what it did.
Verifiers keep ignoring `net.server` (spec/evaluation.md §3.10): nothing here changes a relying
party's decision.

The grant shape exists and does not change:

```json
"server": { "route": { "relays": ["dev_RELAYHQ001"], "min_hops": 1, "max_hops": 1, "require_attested": true },
            "addresses": { "cidrs": ["198.51.100.0/24"] } }
```

When a server rule has a `route`, its `addresses` are checked against the address the **last**
relay connected to (`upstream`, below), because the device cannot see the server itself. Without
a `route`, `addresses` keep their N7 meaning (the host's resolved addresses, pinned by `dba curl`).

## 2. Response hops

Each inline relay (one that sees the HTTP exchange: `dba relay --upstream`, an HTTP gateway)
adds, to the **response** of a request carrying `DBA-Route-Challenge: <32 random bytes,
base64url>`, one compact JWS:

- Header: `typ: dba-rhop+jwt`, `alg: ES256`, `jwk` (the relay's public key; its thumbprint is the
  relay credential's `cnf.jkt`), as request hops.
- Payload:
  - `relay`, `rcid`: the relay's device id and credential `jti`, as request hops.
  - `n`: position, 0 next to the device.
  - `chal`: the device's challenge, copied unchanged by every relay.
  - `htm`, `htu`: the request's method and its URL as the relay forwarded it, without query or
    fragment (the site's URL, not the relay's own).
  - `prev`: the address the relay received the request from (the device for hop 0).
  - `upstream`: the address the relay connected to. For the last relay, the site's address, after
    its TLS check of the site's certificate for `htu`'s host passed.
  - `status`: the response status the relay passed back.
  - `iat`, `jti`.

Relays add them nearest-the-server first, so the device reads them in order:
`DBA-Route-Response: <hop 0>, <hop 1>, …` and `DBA-Route-Response-Credentials: <relay 0
credential>, …`. At most 4. A relay that cannot reach the site answers 502 with no hop, as today.

Why not hash the response body: relays stream, and the device checks the route before it trusts
or sends anything (§4), so the challenge binds the hops to this exchange and `htu` to this site.
The body's integrity is TLS's job between the last relay and the site, and between the device
and its first relay.

**Tunnel relays** (CONNECT, VPN egress) cannot see the exchange or its challenge, so they sign no
response hop in this design (`attested: false` is reserved for them). A later step may let
`GET /.well-known/dba-hop` answer for the tunnel's last CONNECT; until then a `server.route`
through a tunnel fails closed (`route_tunnel_unsupported`).

## 3. How the device checks them

`verifyResponseRoute({ hops, credentials, chal, htm, htu, account, audience, rule, issuer, keys,
status, now })` in packages/verify (beside `verifyRoute`), the same steps as spec/relays.md §3
with the response's fields:

1. 1–4 hops, one credential each; count within `min_hops`–`max_hops`.
2. Per hop: the relay credential verifies (signature, expiry, status list; audience
   `devicebasedauth.org`) and belongs to the device's own account (`relay_other_account`); the
   hop's key is the credential's; the hop signature; `relay`/`rcid` name that credential; `n` is
   its position; `iat` within 60 s; `chal`, `htm` and `htu` match what the device sent
   (`hop_not_for_request`); the relay's grants allow `dba:relay:forward` on this audience.
3. The chain: hop *i+1*'s `prev` is inside relay *i*'s `egress` (relay *i* sent to relay *i+1*
   from its egress), exactly as for request routes; each hop's relay is in the rule's `relays`
   (`relay_not_listed`); the first hop's `prev` is not checked (the device knows its own address
   only as the relay saw it).
4. With `addresses` in the same server rule: the last hop's `upstream` is inside them
   (`upstream_not_allowed`), using the same sources as N7 (cidrs, lists, dns).
5. `require_attested`: every hop is an inline response hop (always true in this design).

Errors reuse the request route's names where they mean the same, plus `server_route_missing`,
`relay_not_listed`, `upstream_not_allowed` and `route_tunnel_unsupported`; a failing grant
answers `server_rules_not_met` with the reason, as N7's latency does.

## 4. Who enforces it

| Client | What it does |
|--------|--------------|
| `dba curl` | Needs `--relay URL` (an inline relay whose upstream is the site). Before sending the credential it makes a `HEAD` of the URL through the relay with a challenge (combined with N7's RTT challenge when the rule also has `latency`), checks the response hops, then sends the real request through the same relay. Without `--relay`: `server_route_unsupported`, as today. |
| `dba headers`, `dba sign` | Refused (`server_route_unsupported`): they cannot make the program that sends use the relay. |
| Browser SDK | Refused, at enrollment too (a page cannot choose its proxy). |
| `dba relay` | Signs a response hop whenever the request carries `DBA-Route-Challenge`, appending to any hops already on the response. Free: the relay is the owner's own device. |

The check is at preflight, like N7's latency: it proves the path for the exchange that carried
the challenge, and the real request reuses the same relay a moment later. The real request may
carry its own challenge too; `dba curl --relay` checks that one as well before printing the body
when it can buffer the response (`--max-filesize` bound), and otherwise relies on the preflight.

## 5. Build steps

- **SR1** packages/verify: `signResponseHop`, `verifyResponseRoute`, vectors in
  `spec/vectors/net.json` (`response_routes`: chain breaks, wrong challenge, wrong `htu`,
  unlisted relay, upstream outside the addresses, other account, stale, too many hops) and the
  generator. Like request routes, response routes stay JS-only (no Python or Go port: they run
  on devices, which use the JS CLI and SDK); the vectors say so.
- **SR2** `dba relay`: response hops on challenged requests (packages/cli/relay.js), tests.
- **SR3** `dba curl --relay`: preflight and real-request checks (packages/cli/server-check.js),
  `docs/samples/server-route.mjs` run in CI (a local site, a local relay, a credential whose
  grant needs the route; passes through the relay, refuses direct and through an unlisted relay).
- **SR4** Specs (spec/relays.md §2a, spec/net-server.md §3 table), the networks guide, error
  hints; update done/network_constraints.md §13a item 2.

No prices: nothing here runs on devicebasedauth.org's servers.

## 6. Decisions for the owner

1. Inline relays only at first, tunnels failing closed (recommended), or design the tunnel
   endpoint's response hop now.
2. Preflight check (recommended, as N7 latency) versus requiring a verified hop on every real
   response, which would make `dba curl` buffer whole responses.

## 7. As built (where it differs from the design above)

- **Position.** A route check carries no credential or DPoP proof, so relays add no request hops;
  each passes `DBA-Route-Depth` on plus one instead, and signs its response hop with the depth it
  received (0 next to the device).
- **`htu`.** In a chain of reverse-proxy relays each forwards to the next relay's URL, so only
  the **last** hop's `htu` must be the site's URL; every hop's `chal` and `htm` must match.
- **`require_attested`** keeps its client-route meaning: every relay's key is in attested
  hardware (`device.attestation` on its credential), not "inline versus tunnel".
- **Forwarding.** `dba relay` forwards with node:http/https (not fetch), so it knows the address
  it connected to (`upstream`); an `https` upstream's certificate is checked for its host name.
- **CLI.** `dba curl --dba-relay=URL` (the option is taken out of curl's arguments, like
  `--dba-wait`); a `latency` rule is timed on the same `HEAD` through the relay. Code:
  packages/verify/src/response-route.js, packages/cli/relay.js, packages/cli/server-check.js.
- **Vectors.** `response_routes` in spec/vectors/net.json, written by
  scripts/generate-response-route-vectors.mjs with the relay keys already frozen there.
- **Sample.** docs/samples/server-route.mjs (run by scripts/run-samples.mjs).

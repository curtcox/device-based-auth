# Relays and signed hops

Status: built (task B10 N5, 2026-12-13). Design and reasons: todo/network_constraints.md §6.
The grant side (`net.client.route`, `addresses.of: "origin"`) is in spec/evaluation.md §3.10.
Conformance vectors: [`vectors/net.json`](vectors/net.json) (`routes`), regenerated only explicitly with
`node scripts/generate-net-vectors.mjs --resign`. Sample, run in CI: `docs/samples/relay.mjs`.

A **relay** is a device of the same account that carries other devices' requests (an office
gateway, a VPN egress, a CI proxy) and signs a **hop** for each one. A grant with
`net.client.route` then allows a request only when it arrived through listed relays, and the
verifier can check addresses at the route's origin (`of: "origin"`) instead of the last relay.

## 1. The relay credential

An ordinary DBA credential, issued by the account owner (`POST /api/v1/credentials` or approving
an enrollment) with:

- `aud` containing `devicebasedauth.org` and a grant for **`dba:relay:forward`**, whose
  `resources` name the audiences the relay may carry requests to (none: any). The grant's other
  constraints (time, networks of the device it hears from) apply to each hop.
- `relay: { egress: [CIDR, …] }` in the request (1–16 ranges, host bits clear), which becomes
  **`device.relay.egress`** in the credential: the addresses the relay's forwarded requests leave
  from. Only the owner sets it; a delegating device, a workload, or the device's own enrollment
  request cannot. Without the `dba:relay:forward` grant it is refused (`invalid_relay`).
- `dba:relay:forward` is also an API key scope (`relay:forward`).

Relays belong to the same account as the devices whose requests they carry; a hop by another
account's relay is refused (`relay_other_account`).

## 2. Hops

Each relay adds one compact JWS, signed with its own device key:

- Header: `typ: dba-hop+jwt`, `alg: ES256`, `jwk`: the relay's public key (its thumbprint must be
  the relay credential's `cnf.jkt`).
- Payload: `relay` (the relay's device id, its credential's `sub`), `rcid` (its credential's
  `jti`), `prev` (the address the relay received the request from: the device for hop 0, the
  previous relay after that), `ath` (SHA-256, base64url, of the device's DPoP proof for this
  request), `n` (position, 0 next to the device), `iat`, `jti`.

The request carries them in order, comma-separated: `DBA-Route: <hop 0>, <hop 1>, …` and
`DBA-Route-Credentials: <relay 0 credential>, …`. At most 4 hops.

**Inline relays** (HTTP proxies, gateways, `dba relay --upstream ORIGIN`) append their hop and
credential as they forward. **Tunnel relays** (CONNECT proxies, VPN egress) that cannot see the
request answer `GET /.well-known/dba-hop?ath=<hash of the proof>&n=<position>`, reachable through
the tunnel, with `{ hop, credential }`; the device attaches them itself. `prev` is always the
address the relay saw, never anything the device says.

## 3. Checking a route

A verifier (`verifyRoute` in @devicebasedauth/verify; `createVerifier` does this for grants that
need a route; `POST /api/v1/authorize` takes `route: { hops, credentials }`) checks, in order:

1. 1–4 hops, one credential each, a DPoP proof, and the peer address the verifier saw.
2. Per hop: the relay credential verifies (signature, expiry, status list; audience
   `devicebasedauth.org`) and belongs to the device's account; the hop's key is the credential's;
   the hop signature; `relay`/`rcid` name that credential; `n` is its position; `iat` within 60 s;
   `ath` is the hash of this request's proof; the relay's grants allow `dba:relay:forward` on
   this audience; it has egress ranges.
3. The address chain: hop *i*'s relay sent to hop *i+1*'s `prev`, and the last relay to the peer
   address, each inside that relay's `egress`. Hops copied from a relay and sent from anywhere
   else fail here.

The result goes to the evaluator as `context.route = { relays, origin: hop 0's prev, attested:
[one boolean per hop] }`, or `context.route_error`, one of: `route_missing`, `hop_count`,
`relay_credential_missing`, `proof_required`, `peer_unknown`, `hop_malformed`,
`relay_credential_invalid`, `relay_other_account`, `hop_key_mismatch`, `hop_signature`,
`hop_relay_mismatch`, `hop_order`, `hop_stale`, `hop_not_for_request`, `relay_not_allowed`,
`relay_no_egress`, `egress_mismatch`, online also `route_malformed` and `relay_revoked`. A grant
then answers `route_invalid:<route_error>` (spec/evaluation.md §3.10).

Not built yet: the server direction (`net.server.route`, N7) and a CONNECT proxy of our own; any
CONNECT or VPN carrier can run `dba relay` (without `--upstream`) for the hop endpoint.

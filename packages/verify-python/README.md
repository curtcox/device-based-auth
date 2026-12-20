# devicebasedauth-verify (Python)

Verify [devicebasedauth.org](https://devicebasedauth.org) device credentials, DPoP proofs and
status lists, and evaluate their grants, in Python ≥ 3.10. A port of the JavaScript reference
library (`packages/verify`); it passes every conformance vector in `spec/vectors/`. Its only
dependency is `cryptography`.

```sh
pip install "devicebasedauth-verify @ git+https://github.com/curtcox/device-based-auth#subdirectory=packages/verify-python"
```

## Verify a request

`verify_request` checks the credential's signature and claims, the DPoP proof (method, URL,
freshness, replay), revocation, and then the grants for one action. The issuer's JWKS and status
lists are fetched and cached; if they cannot be fetched, the request is refused with 503
(fail closed).

```python
from devicebasedauth_verify import Request, create_verifier

verifier = create_verifier("hashbin.org")  # your audience name; create once, reuse (it caches)


def handle(method, url, headers):
    """Authorize one request; returns (HTTP status, JSON body)."""
    result = verifier.verify_request(Request(method, url, headers),
                                     action="hashbin:content:write", resource="doc-1")
    if not result["allow"]:
        return result["status"], {"error": result["code"], "reasons": result["reasons"]}
    return 200, {"account": result["account"], "device": result["device"], "caveats": result["caveats"]}
```

`url` must be the full URL the client called (`https://host/path?query`); behind a proxy, rebuild
it from the forwarded host and scheme. `result["caveats"]` carries limits you enforce yourself,
such as `spend_usd_per_month`. Grants with usage limits, step-up, gates or `require.online` come back as
`code: "online_required"`; send those to `verifier.verify_online(...)` (needs `online_api_key`).

Fetching is injectable — `create_verifier(audience, fetch=my_fetch, now=my_clock)` — where
`my_fetch(url, method="GET", headers=None, body=None)` returns a `FetchResponse(status, body)`.

Other things to know:

- **MCP clients.** `create_verifier(audience, accept_connector_tokens=True)` takes connector tokens
  (spec/credential.md §6d), the bearer tokens DBA gives an MCP client (Claude, ChatGPT, …) its owner
  connected to your site; `authenticate_request` reports `kind: "connector"` and the payload's
  `client_id` names the client. Refused (`connector_tokens_not_accepted`) by default.
- **Where a request came from.** The network location (for `where` and `net` grants) is read
  from Cloudflare's `request.cf` and the `CF-Connecting-IP` header only when the request carries
  `cf` (Python Workers): elsewhere a client could send the header itself. Pass
  `location={"network": {"ip": <the socket's peer address>}}` to `verify_request`, or
  `create_verifier(audience, trust_proxy_headers=True)` when every request reaches you through
  Cloudflare; without either, network-restricted grants deny.
- **Confirmations.** A `DBA-Confirmation` header (spec/credential.md §9) is verified with the
  credential and its claims passed to the grants; one that does not verify is refused
  (`confirmation_<code>`).
- **Audience policy.** `catalog=[{"action": …, "gates": {"require": True, …}}]` applies your
  action catalog's gate policy offline (spec/evaluation.md §3.8); without it the policy is
  enforced only online.
- **Network constraints.** `verify_request` fetches the address lists a grant names (signed
  `dba-addresses+jwt` documents, cached 60 s and served 10 minutes stale while the issuer is
  unreachable; `address_lists=False` turns this off). DNS names in grants are resolved over
  DNS-over-HTTPS only with `dns=True` (Cloudflare's resolver), `dns={"endpoint": …}`, or your own
  object with `resolve_all(names)`. `rtt={"secret": <32+ bytes>}` times devices for `latency`
  grants: a request that needs a round trip gets status 401, code `use_dpop_nonce`, a
  `dpop_nonce` and the `headers` to send (`DPoP-Nonce`); the device retries at once with it. Use
  the same secret on every server that may see the retry. Nonces match the JavaScript library's
  byte for byte (spec/vectors/net.json).
- **Not in this port:** revocation webhooks (`handleEvent`) and relay routes (`verifyRoute`).

## Evaluate grants

```python
>>> from devicebasedauth_verify import evaluate_grants
>>> grants = [{"actions": ["hashbin:content:write"],
...            "when": {"tz": "America/Chicago",
...                     "windows": [{"days": ["mon", "tue", "wed", "thu", "fri"], "from": "08:00", "to": "18:00"}]}}]
>>> result = evaluate_grants(grants, {"now": 1795014000, "action": "hashbin:content:write"})
>>> result["allow"], result["grant_index"], result["reasons"]
(True, 0, [[]])
>>> evaluate_grants(grants, {"now": 1795014000, "action": "hashbin:content:delete"})["reasons"]
[['action_not_granted']]
```

Grants that use the `net` constraint (vocabulary 2: such credentials carry `ver: 2`) are judged
on facts you resolve first and pass in the context: `location.network.ip` and `rtt_ms`, `route`
(`{relays, attested, origin}`) or `route_error`, `address_lists` (`{id: {cidrs}}`) and `dns`
(`{name: {addrs, dnssec}}`). Anything not resolved denies with its reason (`rtt_required`,
`address_list_unavailable:<id>`, `dns_unresolved:<name>` …). `Verifier` resolves lists, DNS names
and round trips itself (above); a route you verify yourself goes to `decide(…, resolved={"route":
…})`. A grant whose address may only be allowed by
a webhook is online-only. `validate_net` and `describe_net` explain a `net` member;
spec/evaluation.md §3.10 has the rules.

## Fidelity to the JavaScript reference

Decisions must not depend on which language verifies a credential, so JSON values are judged with
JavaScript semantics (`true` is not `1`, a present `null` is not an absent member, `[]` is truthy,
regexes are ASCII-only), IP addresses use the reference parser rather than `ipaddress`, `htu`
reproduces WHATWG URL serialization, and status-list indexes above 2³¹−1 make a credential
invalid in every implementation. Time zone names come from the system tz database (or the `tzdata` package):
install `tzdata` where the system has none, e.g. on Windows.

## Tests

From the repository root (no install needed):

```sh
python3 -m unittest discover -s packages/verify-python/tests -t packages/verify-python
```

`verify_site_event` verifies shared site-event envelopes with explicit trusted keys, emitting issuer
and recipient DBA account. It performs no HTTP or replay-store writes and passes the same
`spec/vectors/site-events.json` cases as the JavaScript reference. See
[spec/site-events.md](https://github.com/curtcox/device-based-auth/blob/main/spec/site-events.md)
for the format and the receiver's application/deduplication responsibilities.

`verifier.verify_message(message, credential)` checks a device message: an authorization request that
may travel through relays and queues. `create_verifier(names=[...])` lists the `device:…` and `role:…`
names you answer to (your audience alone, unless set), and `create_message` signs one. See
[spec/messages.md](https://github.com/curtcox/device-based-auth/blob/main/spec/messages.md).

`verifier.read_role(id, payload)` reads a role, a named set of devices; grants name one in `resources`
as `role:role_…`. See [spec/roles.md](https://github.com/curtcox/device-based-auth/blob/main/spec/roles.md).

`Peer` is one side of a handshake in which two devices prove to each other which device they are and
what they may do; a server proves itself over HTTP with two headers. See [spec/peers.md](https://github.com/curtcox/device-based-auth/blob/main/spec/peers.md).

`verifier.verify_statement(statement, credential)` (and `create_statement` / `verify_statement` on
their own) checks a device statement: a relying party's payload signed by the credential's device
key, checked offline, passing the `statements` vectors in `spec/vectors/credentials.json`. See
[spec/credential.md §10](https://github.com/curtcox/device-based-auth/blob/main/spec/credential.md#10-device-statements).

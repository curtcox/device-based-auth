# Peer authentication

Status: in production once deployed. Part of [todo/device_principals.md](../todo/device_principals.md)
DP2. Implemented by `packages/verify/src/peer.js` and the Python and Go verifiers; vectors in
[`vectors/peers.json`](vectors/peers.json).

A DPoP proof tells a server which device is calling. Peer authentication tells **both sides**, over any
channel: a laptop learns it reached the real portal, and the portal learns which laptop it is and what
it may do. The two devices need no owner in common, and nothing between them is trusted.

## 1. The proof

A compact JWS signed ES256 by a device's key, at most 4096 characters, sent with that device's
credential. Header: `{ "alg": "ES256", "typ": "dba-peer+jwt", "cid": "<its credential>", "jwk": <its
public key> }`.

| Claim | Meaning |
|-------|---------|
| `use` | `answer`, `finish` (§2) or `server` (§4). A proof made for one is refused as another. |
| `to` | The device it is for: `device:` + its [key id](device-key-ids.md). |
| `peer_chal` | The challenge that device sent; for `server`, the `jti` of its DPoP proof. 8–128 characters. |
| `chal` | In an `answer` only: the signer's own challenge, 22–128 base64url characters. |
| `htu` | In a `server` proof only: the URL asked, normalized as DPoP's `htu`. |
| `cb` | Optional: the channel binding (§3), 1–128 characters. |
| `iat` | When it was signed. Integer. |

## 2. The handshake

Each side makes a fresh random challenge of at least 128 bits for each handshake.

1. **A → B, hello:** `{ "from": "device:<A>", "chal": "<A's>" }`. It is not signed and proves nothing.
2. **B → A, answer:** `{ "credential", "proof" }` with `use: "answer"`, `to` A, `peer_chal` A's challenge
   and `chal` B's own.
3. **A → B, finish:** `{ "credential", "proof" }` with `use: "finish"`, `to` B and `peer_chal` B's
   challenge. A sends it only when it accepts B, so a device that is not the one A wants never learns
   who A is. B identifies itself to anyone who asks.

Each side checks what it receives in this order, and refuses with the first code that applies:

| Code | When |
|------|------|
| as in [credential.md](credential.md) §5 | The credential does not verify for the expected site, or is revoked. |
| `own_device` | The other device is this one. (Without this, a device could be answered with its own words.) |
| `wrong_peer` | The finish comes from another device than the hello named. |
| `invalid_format`, `wrong_type` | Not a compact JWS of this type, or too long. |
| `key_mismatch`, `invalid_signature`, `wrong_credential` | Not signed by the credential's key, or it names another credential. |
| `invalid_peer_proof` | A claim is missing or malformed, or the proof is for another `use`. |
| `wrong_addressee` | `to` is another device: this proof was meant for somebody else. |
| `wrong_challenge` | `peer_chal` is not the challenge this side sent: the proof is from another conversation. |
| `wrong_channel` | `cb` or `htu` is not exactly what this side expects, including present on one side only. |
| `stale_proof` | `iat` is more than 120 seconds old or 60 in the future. |

Then each side decides whether this is the peer it wants. It must say at least one of:

- **who** the peer may be: devices, or [roles](roles.md) whose published members include it
  (`wrong_peer`; `role_unavailable` when a role that might include it cannot be read);
- **what** the peer's own grants must allow: an action and resource, evaluated offline
  ([evaluation.md](evaluation.md)). Grants that need a network place, a usage count or a gate are not
  allowed this way.

A handshake is used once. After step 3, A knows B, and B knows A; A learns that B accepted only from what
B says next.

## 3. What it does not cover

The handshake says who took part, not who sends the next byte. Unless the channel itself is protected,
whoever carries it can pass the handshake along faithfully and then speak in its place. So either:

- give both sides the same **binding** for the channel, a value only its two ends share: a TLS exporter,
  or the hash of an ECDH exchange made on the channel (`cb`, equal on both sides or `wrong_channel`); or
- sign what follows: a DPoP proof for each request, or a [device message](messages.md) for each action.

## 4. A server over HTTP

A client that signs its requests with DPoP already proves itself. A server that holds a credential proves
itself in the answer, with two headers:

- `DBA-Server-Credential`: its credential.
- `DBA-Server-Proof`: a proof with `use: "server"`, `to` the client's device, `peer_chal` the `jti` of the
  client's DPoP proof and `htu` the URL asked.

Existing requests do not change, and clients that do not know the headers ignore them. The proof says
which device took part, not that the body is unchanged: TLS protects the body.

## 5. Over HTTP between two devices

`dba peer listen` and `dba peer connect` carry the handshake as JSON in `POST` bodies to one URL:
`{ hello }` answers `{ id, answer }`, and `{ id, finish }` answers `{ allow, code }`. An `id` is good for
two minutes and one finish.

The same steps over the local network, QR codes and Bluetooth: [local-channels.md](local-channels.md).

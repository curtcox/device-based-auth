# Device messages

Status: in production once deployed. Part of [todo/device_principals.md](../todo/device_principals.md)
DP3. Implemented by `packages/verify/src/message.js` and the Python and Go verifiers; vectors in
[`vectors/messages.json`](vectors/messages.json).

A DPoP proof authorizes one HTTP request to the server that receives it. A **device message**
authorizes one action for whoever it names, however it gets there: through a relay, a queue, a chat
channel or a QR code. Nothing that carries it needs to be trusted, and no device needs an owner in
common with the receiver. A [statement](credential.md#10-device-statements) is different: its meaning
is the relying party's own, and its grants are not checked.

## Format

A compact JWS signed ES256 by the sending device's key, at most 16384 characters.

Header: `{ "alg": "ES256", "typ": "dba-message+jwt", "cid": "<the sender's credential>", "jwk": <its
public key> }`.

| Claim | Meaning |
|-------|---------|
| `act` | The one action asked for, 1–300 characters, with no `*`. |
| `res` | Optional. The resource it is for, at most 1024 characters. |
| `to` | Who it is for: an audience (`portal.example`), a device (`device:` + its [key id](device-key-ids.md)) or a [role](roles.md) (`role:role_…`). One string. |
| `iat`, `exp` | When it was signed and when it ends, 1 to 600 seconds later. Integers. |
| `jti` | A random id, 8 to 128 characters. |
| `body` | Optional. Any JSON value. |
| `body_sha256` | Instead of `body`: the base64url SHA-256 of bytes sent beside the message. |

Receivers ignore claims they do not know. The message travels with the credential that signed it.
Where one value must carry both, use `{ "message": "<JWS>", "credential": "<JWS>" }`, which is what the
CLI and browser SDK make. Neither is secret, but a message says what the device is doing: encrypt it if
the relay should not know.

## Checking one

A receiver knows its **audience** (the site whose actions it carries out) and its **names**: its own
device and the roles it holds, and the audience only if it is that site. A display that carries out
`restaurant.example`'s actions is not `restaurant.example`. It checks, in this order:

1. The credential, for its audience: signature, time, revocation and accepted accounts
   ([credential.md](credential.md) §5).
2. The message, with these codes in this order:

| Code | When |
|------|------|
| `invalid_format` | Not a compact JWS, or longer than 16384 characters. |
| `wrong_type` | `typ` is not `dba-message+jwt`, or `alg` is not `ES256`. |
| `invalid_message` | The header `jwk` is not a P-256 public key. |
| `key_mismatch` | Its thumbprint is not the credential's `cnf.jkt`. |
| `invalid_signature` | The signature does not verify with that key. |
| `wrong_credential` | The header `cid` is not the credential's. |
| `invalid_message` | A claim breaks the table above. |
| `wrong_addressee` | `to` is not one of the receiver's names. |
| `stale_message` | `iat` is more than 60 s in the future, or `exp` more than 60 s ago. |

3. The sender's grants, for `act` and `res`, as for a request. Rules about the sender's network or place
   never pass: the message says nothing the receiver can trust about where it came from.
4. That it was not used before (`replayed_message`): the key's thumbprint and `jti` are remembered for
   725 seconds, longer than a DPoP proof. Only an allowed message is remembered.

**The sender chooses `act`.** "Allowed" means the sender may do that, not that the receiver meant to:
compare the action with the ones you carry out before acting. Holding a name is the receiver's own
claim here; what a role means, and who is in it, is the role's definition.

## Online

A grant that needs devicebasedauth.org (usage limits, gates, `require.online`) answers
`online_required`. Send `POST /api/v1/authorize` the message in place of `proof` and `request`:
`{ credential, message, audience, action, resource }`, with `action` and `resource` equal to `act` and
`res` (`message_mismatch`). It charges the decision price, refuses `to` naming another audience, and
allows a message once. It cannot know which device or role names the caller answers to, so the caller
checks `to` first. While a gate waits, ask again with the same message for as long as it lives.

## Verifiers

| | JavaScript | Python | Go |
|---|---|---|---|
| Names | `createVerifier({ names })` | `names=` | `Options.Names` |
| Offline | `verifyMessage(message, credential)` | `verify_message` | `VerifyMessage` |
| Online | `verifyMessageOnline(message, credential)` | `verify_message_online` | `VerifyMessageOnline` |
| Signing | `createMessage` | `create_message` | `CreateMessage` |

Names not given mean the audience alone. Used messages are remembered in memory unless you share a cache: JavaScript takes it from
`durableReplayCache`, or `messageReplay`; Python `message_replay=`; Go `Options.MessageReplay`.

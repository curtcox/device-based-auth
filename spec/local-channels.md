# Local channels

Status: in production once deployed. Part of [todo/device_principals.md](../todo/device_principals.md)
DP7. Code: `packages/verify/src/local.js` (framing), `packages/cli/commands/` (`dba peer`,
`dba message send`). Vectors: [`vectors/local-channels.json`](vectors/local-channels.json).

Two devices near each other can do the [peer handshake](peers.md) and hand over
[device messages](messages.md) with no server between them. A channel only moves JSON values. It adds
no trust: a QR code can be photographed, Bluetooth can be relayed and anyone can join a network. Each
value is checked exactly as if a stranger had carried it.

Checking needs devicebasedauth.org's keys and the credential's status list. A device that has both
cached needs no internet until the status list expires (at most 15 minutes for the verifiers here);
then it refuses with `status_unavailable` rather than guess.

## 1. Values

One JSON object at a time, at most 40000 characters. Every character outside ASCII is written
as `\uXXXX`.

| Value | From | Meaning |
|-------|------|---------|
| `{ "hello" }` | the one that connects | peers.md §2 step 1 |
| `{ "answer" }` | the listener | step 2 |
| `{ "finish" }` | the one that connects | step 3 |
| `{ "message": { "message", "credential" } }` | the one that connects | A device message, instead of a handshake |
| `{ "allow", "code" }` | the listener | What it decided. Not signed: a courtesy, not a proof. Not sent over QR codes. |

A listener takes a message only if `to` is its own device or a role it answers to, and only for the
action it carries out. A channel that stays open after a handshake is covered by
[peers.md](peers.md) §3: sign what follows.

## 2. QR codes

The JSON is cut into parts of equal length (the last may be shorter), at most 99, each shown as one
QR code in byte mode:

`dba1:<id>:<n>/<of>:<part>`

`id` is the first 8 characters of the base64url SHA-256 of the whole JSON text; `n` counts from 1. Codes may
be read in any order and more than once. A code with another `id` or `of` starts a new set. When every
part is there the reader checks `id`, which catches mixed-up scans, not tampering. Spaces at either end of a part
belong to it.

600 characters a code suits a phone and a screen; the CLI uses 300, to fit 80 columns. A handshake takes three
showings, alternating: hello, answer, finish.

## 3. The local network

The listener serves the HTTP of [peers.md](peers.md) §5, where `POST { "message": { … } }` answers
`{ allow, code }` too, and announces itself with DNS service discovery (RFC 6763) over multicast DNS
(RFC 6762):

- Service type `_dba-peer._tcp.local`, instance `dba-` and the first 8 characters of the key id after `dk_`.
- `TXT`: `v=1` and `device=dk_…`, the listener's [key id](device-key-ids.md).

The announcement is not signed, so it only says whom to try: the handshake decides. It shows the
listener's key id to everyone on the network, so announce only when asked to. The HTTP is not encrypted:
send nothing secret in a message's body. This is IPv4 only.

## 4. Bluetooth LE

The listener is the peripheral and offers one service. The central writes to `inbox` and subscribes to
`outbox`.

| | UUID | Properties |
|---|---|---|
| service | `64626131-7065-4572-8000-6c6f63616c00` | |
| inbox | `64626131-7065-4572-8000-6c6f63616c01` | write, write without response |
| outbox | `64626131-7065-4572-8000-6c6f63616c02` | notify |

Each value is its JSON followed by its CRC-16/CCITT-FALSE (big-endian), cut into pieces of at most
`ATT_MTU − 9` bytes, each prefixed with `u16 seq · u16 index · u16 count`, big-endian. `seq` numbers the values one
side sends on a connection. Chunks may arrive out of order or twice; one with another `seq` starts a new value. This is the
chunk format of SubEtha's spec §11.3.

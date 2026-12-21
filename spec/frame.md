# Embeddable frame, protocol version 1

Status: **implemented**: immutable release 1.0 at `/frame/v1/`; release 1.1 adds composite manifests at `/frame/v1.1/` (task S16/B11). See STATUS for deployment. Source:
`packages/browser-sdk/frame/`; release with `node scripts/build-frame.mjs --release`. The first consumer is Fragment Kit's `src/connect/`
(its `docs/contracts.md`, "Services"), which uses the frame to reach cronly.org and subetha.us.

The key words MUST, MUST NOT, SHOULD and MAY are used as in RFC 2119.

## 1. Purpose

The browser SDK keeps its device key and credential on the origin that runs it. A static web app
that ran the SDK itself would hold a credential on its own origin, where every script on that
origin, and on a shared origin every other app, could use it.

The frame moves all of that onto devicebasedauth.org. A web page on any origin (the **embedder**)
loads `https://devicebasedauth.org/frame/v1/` in an iframe and asks it, over a `MessagePort`, to
make HTTP requests to registered audiences. The frame enrolls a device for that embedder, holds
the key and credential, signs each request, and returns only the response. The embedder never
receives a credential, a DPoP proof or a key.

## 2. Serving

- `/frame/v1/` (`index.html` and the scripts it loads) is immutable once released, like
  `/sdk/vX.Y.Z/`. Fixes ship as `/frame/v1.N/`; `/frame/v1/` stays byte-identical. The SHA-384 of
  each release's files is published in `frontend/frame/integrity.json`.
- The frame document (`/frame/vN/` and `/frame/vN/index.html`) MUST send
  `Content-Security-Policy` with `frame-ancestors *` and no `X-Frame-Options`. Its policy is the
  site's narrowed to what the frame needs: `default-src 'none'; script-src 'self'; style-src
  'self'; img-src 'self' data:; connect-src 'self' <origins>; frame-ancestors *; base-uri 'none';
  form-action 'none'; object-src 'none'`, where `<origins>` are the registered origins (§5.1) of
  every registered audience except devicebasedauth.org. The Worker computes the list from the
  registry (`/frame/*` runs the Worker first) and caches it for five minutes, so a newly
  registered audience becomes reachable within that time. Above 300 audiences it lists `https:`
  and the loopback hosts instead; the destination lock (§5.1) remains the control.
- Every other path keeps `frame-ancestors 'none'` and `X-Frame-Options: DENY`, including the
  top-level forget confirmation `/frame/vN/forget.html` (§8); a test MUST check both.
- The frame uses no cookies and sends `Referrer-Policy: no-referrer`.
- Any origin MAY embed the frame (decision recorded in Fragment Kit's services plan, D1).
  Per-origin keys (§7) and per-origin consent (§8) are the controls, not an embedder allowlist.

## 3. Starting a session

1. The embedder creates `<iframe src="https://devicebasedauth.org/frame/v1/">`, waits for `load`,
   creates a `MessageChannel`, and posts `{ "dba": "frame", "v": 1 }` to the iframe's window with
   target origin `https://devicebasedauth.org`, transferring `port2`.
2. The frame accepts the **first** such message only, and only when `event.source ===
   window.parent`. It records `event.origin` as the **embedder origin**. It MUST refuse an
   opaque origin (`"null"`) and any scheme other than `https`, except `http://localhost`,
   `http://127.0.0.1` and `http://[::1]` with any port, which it marks as development. It
   refuses by closing the transferred port without a reply; a refused handshake still uses up
   the first message, so the frame stays inert.
3. Where `location.ancestorOrigins` exists, its first entry MUST equal the embedder origin.
4. All further messages travel on the port. The frame ignores `window` messages from the
   embedder after the first. The only other `window` messages it acts on come from its own
   top-level popups on devicebasedauth.org: the approval page's result (as the SDK's `enroll`
   hears it, checked by origin and enrollment id) and the forget confirmation (§8, checked by
   origin, popup window and a fresh id).

The session ends when the embedder removes the iframe (the frame document unloads), when it
sends `disconnect`, or when the port's `close` event fires in browsers that fire one (no current
browser does, so an embedder that closes its port without `disconnect` leaves open requests
running until the iframe goes away). The frame then aborts every request (§5.4).

## 4. Messages

Every message is a structured-clone object `{ "type": <string>, ... }`. Unknown types get
`{ "type": "error", "code": "unknown_type" }`. Limits, each refused with `limit_exceeded`
(sizes count strings as UTF-8 and binary values by `byteLength`; nesting deeper than 16 levels is
refused too):

| Limit | Value |
| --- | --- |
| Message from the embedder | 1 MiB serialized |
| Request `id` | `^[A-Za-z0-9_-]{1,64}$`, unique among open requests |
| Open requests per session | 16, of which at most 4 streaming (§5.3) |
| Request body | 1 MiB |
| Non-streaming response body | 4 MiB, else the request fails with `response_too_large` |
| Chunk sent to the embedder (streaming; a buffered body is one chunk) | 64 KiB |
| Headers in a request | 16 |
| `connect` or `forget` in progress | 1 (a second one is refused) |

### 4.1 Embedder → frame

| Type | Fields | Purpose |
| --- | --- | --- |
| `hello` | — | Ask for `ready` |
| `status` | — | Ask for `status` |
| `connect` | `grants` (§6.1), `label?`, `confirm?` (§12, release 1.7) | Enroll, or reuse a credential that already covers `grants` |
| `request` | `id`, `method`, `url`, `headers?`, `body?`, `stream?` | Make a signed request (§5) |
| `abort` | `id` | Abort an open request |
| `disconnect` | — | Abort requests and drop the credential from memory; keep it stored |
| `forget` | — | Revoke the credential and delete the key, after the user confirms in the frame (§8) |

### 4.2 Frame → embedder

| Type | Fields |
| --- | --- |
| `ready` | `v: 1`, `release` (e.g. `"1.0"`), `embedder` (the recorded origin), `storage`: `"persistent"` or `"session"` (§7) |
| `status` | `state`: `none`, `pending`, `active`, `gate_pending`, `revoked`; `audiences`; `grants` (as issued, without the credential); `expires_at`; `shared_origin` (§8) |
| `show` | `reason`: `consent`, `enroll`, `approve`, `gate`, `confirm_forget`; `height` (CSS px). The embedder MUST make the iframe visible and at least that tall until `hide`. Sent again with a new `height` when the panel's height changes while shown (release 1.0 does not use `enroll`) |
| `hide` | — |
| `connected` | `audiences`, `grants`, `expires_at` |
| `head` | `id`, `status`, `headers` (filtered, §5.2) |
| `chunk` | `id`, `bytes` (`Uint8Array`) |
| `end` | `id` |
| `error` | `id?`, `code`, `message` (fixed text, §9) |

## 5. Requests

### 5.1 Policy

The frame MUST refuse a `request` unless all of these hold:

- the session is `active` or `gate_pending` (else `not_connected`, or `revoked` after `forget`);
- `url` parses, uses `https`, has no credentials, and its origin is exactly the registered origin
  of an audience in the credential's `aud` (for example `https://cronly.org` for `cronly.org`,
  `https://subetha.us` for `subetha.us`); the registered origin of a loopback audience name
  (`localhost:8790`, `app.localhost`) is `http://<name>`, which only development embedders MAY
  reach. Never devicebasedauth.org's own origin (else `forbidden_destination`);
- `method` is `GET`, `POST`, `PUT`, `PATCH` or `DELETE`, and `body` is absent, a string, an
  `ArrayBuffer` or a typed array, with no body on `GET` (else `forbidden_destination`);
- `headers` is a plain object whose every name is on the allowlist `Accept`, `Content-Type`,
  `Idempotency-Key`, `If-None-Match`, `Last-Event-ID`, `X-Dry-Run`, with string values (else
  `forbidden_header`). The embedder MUST NOT set `Authorization`, `DPoP`, `DBA-Confirmation`,
  `Cookie` or any other header.

The frame calls `fetch` with `credentials: "omit"`, `redirect: "error"`, `referrerPolicy:
"no-referrer"` and the embedder's `AbortSignal` equivalent.

### 5.2 Signing and responses

The frame adds `Authorization: DBA <credential>`, a DPoP proof for the method and URL, and a
confirmation where a grant requires one, exactly as the SDK's `fetchWithGates` does. It answers
`401 use_dpop_nonce` by retrying with the nonce (bounded by the grant's `samples`). On
`gate_pending` it posts `status` with `gate_pending` and `show { reason: "gate" }`, waits as the SDK
does, and either continues or ends the request with `gate_denied` (the audience answered
`gate_denied` or `step_up_denied`) or `gate_timeout` (still `gate_pending` after the SDK's five
minutes); a credential issued with `confirm` waits for its confirmation the same way.

Response headers passed to the embedder are those the browser lets the frame read: the
CORS-safelisted response headers (`Content-Type`, `Content-Length`, …) and the headers the
audience exposes to other origins through `Access-Control-Expose-Headers` (`ETag`, `Retry-After`,
subetha's `x-cost-micros` and `x-message-id`, …). `DPoP-Nonce`, `WWW-Authenticate` and
`Set-Cookie` are never passed. Names are lower-case. Bodies are passed unchanged; the frame does
not parse them (it reads a 403 body only after a gate wait, to tell denial from timeout).

### 5.3 Streaming

With `stream: true` the frame sends `head`, then `chunk` messages as bytes arrive, then `end`.
Streams have no total size limit but count against the 4-stream limit, and the frame MUST apply
backpressure: it holds at most one network read per stream, and reads the next one only after
posting every chunk of the last (transferring the bytes) and yielding a task, so a slow network
or a busy frame slows the upstream read through flow control. A port's queue on the embedder's
side cannot be observed, so an embedder that cannot keep up SHOULD `abort`. Without `stream`, the
frame buffers the body (4 MiB limit, checked against `Content-Length` first) and sends `head`,
one `chunk` (possibly empty) and `end` only once the whole body has arrived.

### 5.4 Abort

`abort { id }`, `disconnect`, the end of the session (§3) or `forget` aborts the fetch. The frame
sends `error { id, code: "aborted" }` for each request it aborts at the embedder's request
(`abort`, `disconnect`, `forget`). An `abort` for an unknown id is ignored.

## 6. Grants

### 6.1 Requested grants

`connect.grants` is a list of 1–16 grants, each `{ audience, actions, resources?, limits? }`:

- `audience` is a registered audience; `actions` are 1–16 names from its catalog
  (`cronly:read`, `subetha:publish`, …);
- `resources` follow `spec/evaluation.md` §3.2 and the audience's own syntax (cronly
  `job:<prefix>*`, subetha topics such as `@me/<prefix>_*`);
- `limits.spend_usd_per_month` is REQUIRED for any audience with billable actions. The frame
  cannot tell which audiences have them, so in v1 every grant MUST carry it; `limits.uses` is
  also accepted;
- `when`, `where`, `net` and `require` are not accepted from the embedder in v1 (refused with
  `forbidden_action`). The user MAY add them on the approval page;
- the grants name at most 8 audiences (the credential's limit).

Session actions (`cronly:session`, `subetha:session`, any `*:session`) and secret-writing actions
(`cronly:secrets:write`) MUST be refused with `forbidden_action`: an embedded app never manages the
account or stores secrets through the frame. So are devicebasedauth.org's own actions (`dba:*`) and
audience (§10), wildcard actions, and grants that fail `spec/evaluation.md` validation.

### 6.2 Reuse

If the stored credential for this embedder covers every requested grant and has not expired,
`connect` returns `connected` without asking. A requested grant is covered by one stored grant
with the same or wider actions and resources, a `spend_usd_per_month` at least as high (or none),
and the same `limits.uses`; `when`, `where`, `net` and `require` the person added on approval stay
as they are. A credential found stored makes the session `active` when the frame starts.
Otherwise the frame starts consent (§8). A credential never widens in place; a wider request is a
new enrollment, with a new key in a separate SDK slot, that replaces the old one after approval,
and the old credential is revoked. Declining keeps the old credential; an approval that arrives
after the person cancelled in the panel is revoked at once.

From release 1.6, before `connect` reuses a stored credential the frame asks DBA whether it was
revoked (`POST /api/v1/dpop-nonce`, free, signed by the device). If DBA answers `401 revoked`, the
frame deletes the key and starts consent (§8) in the same `connect`; declining leaves `revoked`.
Only DBA's answer counts, never a site's `401`. If DBA cannot be reached or does not answer within
five seconds, the credential is reused as before. When another tab has replaced the stored
credential, the frame uses the new one. Earlier releases keep offering a revoked credential until
it expires or the person uses `forget`.

## 7. Keys and storage

- The frame runs the browser SDK as `new DBA({ name: embedderOrigin })`, so each embedder origin
  has its own key and credential. Revoking one leaves the others alone.
- Browsers partition the frame's storage by top-level site, so a key exists per (top-level site,
  embedder origin). Apps on one site (for example `*.hashbin.page`) still get separate keys
  because the name differs.
- The frame MAY call `document.requestStorageAccess({ indexedDB: true })` from a click in its own
  panel where supported; release 1.0 does not, and uses the partitioned storage it is given.
  Where IndexedDB cannot be opened it keeps a session-only key in memory, reports
  `storage: "session"` and says on its panel that the device lasts only for this tab.
- The device label on the dashboard is the embedder origin and the browser name, as
  `https://app.example (Chrome on macOS)`.

## 8. Consent, enrollment and approval

- Consent and approval happen on top-level devicebasedauth.org pages, never only inside the iframe:
  the frame's panel (`show`) shows the embedder origin and a button, and that click opens the
  approval popup. A page that hides or overlays the iframe can therefore at most open a popup the
  user sees. The panel MUST NOT approve, spend or revoke on a click inside the iframe alone.
- The enrollment request carries a new field **`requested_by`** (the embedder origin; validated
  like `return_origin`: `https`, or `http` on `localhost`, `127.0.0.1` or `[::1]`, which both now
  accept). `return_origin` stays `https://devicebasedauth.org`. The approval page
  shows `requested_by` prominently above the grants, the price of the enrollment, and that the
  user's account pays it (Fragment Kit services plan, D6).
- **Shared origins.** When the embedder's host is on the frame's list of hosts that serve many
  apps from one origin (release 1.0: `github.io`, `gitlab.io`, `codeberg.page`, `bitbucket.io`,
  `srht.site`; release 1.2 adds `sharepoint.com` and `googleusercontent.com`; each with its
  subdomains), `status.shared_origin` is `true`, the panel says so, and the
  approval page warns that every app on that origin can use this device. The enrollment
  description (`POST /api/v1/enrollments/describe`) returns `requested_by` and `shared_origin`.
- `forget` shows `confirm_forget`; the panel's button opens the top-level page
  `/frame/vN/forget.html` (with a fresh id and the embedder origin in its fragment). When the user
  confirms there, it posts `{ source: "devicebasedauth-frame", type: "forget", nonce, confirmed }`
  to its opener; the frame then revokes the credential (`POST /api/v1/self/revoke`, as the SDK's
  `revoke`), deletes the key, and posts `status` with `revoked`. Declining ends with
  `error { code: "consent_declined" }`. Declining consent in the panel does the same for
  `connect`.

## 9. Errors

`code` is one of: `unknown_type`, `limit_exceeded`, `not_connected`, `forbidden_destination`,
`forbidden_header`, `forbidden_action`, `consent_declined`, `enrollment_expired`, `gate_denied`,
`gate_not_found` and `gate_mismatch` (1.4),
`gate_timeout`, `revoked`, `storage_unavailable`, `network_error`, `response_too_large`,
`aborted`. `message` is fixed text per code; it never contains a credential, proof, key, URL query
or response body. HTTP error responses from an audience are not frame errors: they arrive as
`head` with their status.

## 10. Security considerations

- **No secret crosses the port.** Tests MUST show that no credential, DPoP proof, access token or
  key material appears in any message to the embedder.
- **Destination lock.** The frame is a signing proxy only for registered audience origins. It is
  not a general fetch proxy, and it cannot reach devicebasedauth.org's own API on the
  embedder's behalf.
- **Clickjacking.** Covered by §8: approvals need a visible top-level popup.
- **Hostile embedders.** An embedder can spend only within the grants the user approved for that
  exact origin, up to each grant's `spend_usd_per_month`, and the user can revoke it from the
  dashboard.
- **Replays and nonces.** Proofs are made per request by the SDK, with audience nonces as today.

## 11. Conformance

The test suite (Vitest for the protocol, Playwright with a second loopback origin as embedder)
MUST cover: header policy on `/frame/` and elsewhere; first-message binding, opaque and
non-HTTPS refusal; every limit in §4; destination, method and header refusals; session and
secret actions refused; reuse and replacement in §6.2; no secret in any message; abort on the end
of the session (`disconnect` and removing the iframe in browsers; the port's `close` in unit
tests); streaming backpressure; `requested_by` on the approval page; the shared-origin warning;
`forget` revoking the credential. Release 1.4 adds `pending`, `gate_status`, `resume` (matching, mismatched body, another origin,
not yet allowed, already used), `cancel_gate`, a reload in between and the per-origin bound.
Release 1.6 adds reconnecting after a revocation, declining then, and an unreachable DBA.
They live in `packages/browser-sdk/frame/*.test.js`,
`src/frame-headers.test.js`, `scripts/build-frame.test.js` and `frontend/tests/frame.spec.js`; the
browser tests run the embedding code published on the "Static web apps" docs page.

## 12. Versions

Release 1.3 adds one exception to the self-origin/action prohibition in §5, §6 and §10:
`dba:circles:read` for audience `devicebasedauth.org`, exactly one `gate_[A-Za-z0-9]{8,64}`
resource and only `limits.spend_usd_per_month` from zero to $0.01. It permits only the
canonical `GET /api/v1/circles/<that gate>/policy`, without query, fragment, body or streaming;
only `Accept: application/json` may be supplied. Every other DBA path/action remains refused.
The server enforces the matching grant's monthly read-fee cap atomically on the credential
record, across concurrent calls/restarts, resetting at the UTC month boundary. Read fees count
even when the subsequent policy lookup fails; enrollment fees are separate. Old releases remain
immutable. This exposes aggregate policy only; neither a private roster nor action authority.

Release 1.4 adds durable gate requests (below) without the 1.3 exception; release 1.5 has both.
Release 1.6 adds the revocation check in §6.2 to 1.5; its messages are unchanged.
Release 1.7 adds an optional `confirm` to `connect`, the periodic confirmation to propose
(`credential.md` §9, "Proposing it"), and the error `invalid_confirm`. It is used only when a new
approval is asked for: a stored credential that covers the grants is reused as it is, because the
owner may have approved it without.
Release 1.8 behaves as 1.7, with the same messages and policy; only its source was
reorganized (task `^frame-docs-kit-release`).

A change that an existing embedder could notice is a new major (`/frame/v2/`), served alongside
v1. v1 releases are immutable. `ready.release` names the exact release.


## Protocol v1.1 extension: composite manifests (B11 J5)

Release 1.1 keeps the v1 binding handshake and adds optional inline `manifest` to `connect`.
Send either `grants` or `manifest`, never both. The manifest format is in `app-manifest.md`.
The frame validates its origins against the bound parent origin, applies the same forbidden-action
policy, and signs the manifest into interactive enrollment with `requested_by` from that parent.
The panel shows the app name and purpose before opening the approval popup. Keys and credentials
still never cross the MessagePort. Remote well-known manifests can be used with the SDK/enrollment
API; embedders pass the resulting inline object to the frame.

A stored credential is reused for a manifest only when its app name, origin and combined budget
match as well as covering the requested site grants. Changing app identity or the combined limit
requires approval again. `invalid_manifest` has fixed text and never echoes untrusted data.
The owner chooses daily (default) or hourly paid budget checks on the approval page; each site’s
hard cap applies independently. Shared-origin warnings and the one-device-per-origin rule remain.
The new `app-manifest.js` dependency participates in the frame release fingerprint.

## Protocol v1.4 extension: durable gate requests (B20 FK1)

Release 1.4 keeps every v1 message and adds a way to leave a gate request open across reloads
and long waits, instead of the five-minute wait of §5.2. Nothing changes for an embedder that does
not ask: a `request` without `durable: true` waits exactly as in 1.2. (Release 1.3, the capped
circle-policy read of B19, was released separately; 1.4 does not include it. Release 1.5 carries
both: the 1.3 circle-policy read and the 1.4 durable gate requests, with nothing else new.)

**Opening.** `request { …, durable: true }`. When the audience answers `gate_pending`, the frame
does not wait or show the gate panel: it answers at once

`pending { id, gate_request, not_before, expires_at, missing: null }`

with DBA's gate request id, the earliest time (Unix seconds) worth asking again, and the latest
entry deadline. It keeps a record in the embedder's slot (§7, so it survives a reload when the
storage is `persistent`): the gate request id, the credential's `cid`, the method, the URL, the
SHA-256 of the body and the request's `Idempotency-Key`. At most 8 records per embedder origin;
a ninth durable request is refused with `limit_exceeded` before anything is sent. A record lasts
until its last deadline plus five minutes, and only for the credential that made it.

**`gate_status { id?, gate_request }`** answers `gate_status { id?, gate_request, status,
expires_at, missing }`: `status` is `pending`, `allowed`, `denied` or `expired`; `missing` is plain
text of at most 200 characters ("1 of 2 gate entries waiting; decided by 2026-12-08 09:00 UTC"),
empty once settled. The frame reads it from DBA with the credential that asked
(`GET /api/v1/gate-requests/:id`, which answers that credential for its own request; one metered
read) and at most once per 2 seconds per request, answering repeats from the last read. A denied or
expired request's record is dropped.

**`resume { id, gate_request, request }`** sends the recorded request again. `request` has the
fields of `request` (§4.1) and passes the same policy (§5.1); the frame refuses it with
`gate_mismatch` unless its method, URL and body SHA-256 equal the record's, and sends it with the
record's `Idempotency-Key` whatever the embedder put there. The response arrives as for any
request (`head`, `chunk`, `end`); the record is then spent. Still undecided, the answer is
`pending` again for the same gate request; denied, `error { gate_denied }`. DBA keeps an approval
only five minutes (longer when the grant has `gates_reuse_s`), so an embedder that sees
`allowed` SHOULD resume at once.

**`cancel_gate { id?, gate_request }`** withdraws the request at DBA while it still waits
(`POST /api/v1/gate-requests/:id/cancel`, only for the credential that asked) and drops the
record; it answers `gate_cancelled { id?, gate_request, withdrawn }`, with `withdrawn: false` when
DBA had already settled or forgotten it.

**Binding.** Records live in the embedder's own slot, so another origin's frame has none to read,
resume or cancel (`gate_not_found`), and DBA answers status and withdrawal only to the device and
credential that opened the request. New error codes: `gate_not_found`, `gate_mismatch` (fixed
text, as in §9). Gate entries last at most a day (`timeout_s` ≤ 86400), or a week (604800) when every gate in
the entry is a webhook gate (B20 FK3); a site that passes `request.body_sha256` to `authorize`
binds the gate request to the request the frame recorded.

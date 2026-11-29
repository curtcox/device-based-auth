# Embeddable frame, protocol version 1

Status: **draft, not implemented** (STATUS S16). Nothing below is served yet; the site still sends
`frame-ancestors 'none'` on every page. The first consumer is Fragment Kit's `src/connect/`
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
- Responses under `/frame/` MUST send `Content-Security-Policy` with `frame-ancestors *` and
  otherwise the site's policy, with `connect-src` limited to `'self'` and the registered origins
  of first-party and registered audiences (§6). Every other path keeps `frame-ancestors 'none'`
  and `X-Frame-Options: DENY`; a test MUST check both.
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
   `http://127.0.0.1` and `http://[::1]` with any port, which it marks as development.
3. Where `location.ancestorOrigins` exists, its first entry MUST equal the embedder origin.
4. All further messages travel on the port. The frame ignores `window` messages after the first.

The session ends when either side closes the port or the embedder removes the iframe. The frame
then aborts every request (§5.4).

## 4. Messages

Every message is a structured-clone object `{ "type": <string>, ... }`. Unknown types get
`{ "type": "error", "code": "unknown_type" }`. Limits, each refused with `limit_exceeded`:

| Limit | Value |
| --- | --- |
| Message from the embedder | 1 MiB serialized |
| Request `id` | `^[A-Za-z0-9_-]{1,64}$`, unique among open requests |
| Open requests per session | 16, of which at most 4 streaming (§5.3) |
| Request body | 1 MiB |
| Non-streaming response body | 4 MiB, else the request fails with `response_too_large` |
| Chunk sent to the embedder | 64 KiB |

### 4.1 Embedder → frame

| Type | Fields | Purpose |
| --- | --- | --- |
| `hello` | — | Ask for `ready` |
| `status` | — | Ask for `status` |
| `connect` | `grants` (§6.1), `label?` | Enroll, or reuse a credential that already covers `grants` |
| `request` | `id`, `method`, `url`, `headers?`, `body?`, `stream?` | Make a signed request (§5) |
| `abort` | `id` | Abort an open request |
| `disconnect` | — | Abort requests and drop the credential from memory; keep it stored |
| `forget` | — | Revoke the credential and delete the key, after the user confirms in the frame (§8) |

### 4.2 Frame → embedder

| Type | Fields |
| --- | --- |
| `ready` | `v: 1`, `release` (e.g. `"1.0"`), `embedder` (the recorded origin), `storage`: `"persistent"` or `"session"` (§7) |
| `status` | `state`: `none`, `pending`, `active`, `gate_pending`, `revoked`; `audiences`; `grants` (as issued, without the credential); `expires_at`; `shared_origin` (§8) |
| `show` | `reason`: `consent`, `enroll`, `approve`, `gate`, `confirm_forget`; `height` (CSS px). The embedder MUST make the iframe visible and at least that tall until `hide` |
| `hide` | — |
| `connected` | `audiences`, `grants`, `expires_at` |
| `head` | `id`, `status`, `headers` (filtered, §5.2) |
| `chunk` | `id`, `bytes` (`Uint8Array`) |
| `end` | `id` |
| `error` | `id?`, `code`, `message` (fixed text, §9) |

## 5. Requests

### 5.1 Policy

The frame MUST refuse a `request` (code `forbidden_destination`) unless all of these hold:

- the session is `active`;
- `url` parses, uses `https`, has no credentials, and its origin is exactly the registered origin
  of an audience in the credential's `aud` (for example `https://cronly.org` for `cronly.org`,
  `https://subetha.us` for `subetha.us`). Development embedders MAY also reach audiences
  registered with a loopback origin;
- `method` is `GET`, `POST`, `PUT`, `PATCH` or `DELETE`;
- every header name in `headers` is on the allowlist `Accept`, `Content-Type`, `Idempotency-Key`,
  `If-None-Match`, `Last-Event-ID`, `X-Dry-Run`. The embedder MUST NOT set `Authorization`, `DPoP`,
  `DBA-Confirmation`, `Cookie` or any other header.

The frame calls `fetch` with `credentials: "omit"`, `redirect: "error"`, `referrerPolicy:
"no-referrer"` and the embedder's `AbortSignal` equivalent.

### 5.2 Signing and responses

The frame adds `Authorization: DBA <credential>`, a DPoP proof for the method and URL, and a
confirmation where a grant requires one, exactly as the SDK's `fetchWithGates` does. It answers
`401 use_dpop_nonce` by retrying with the nonce (bounded by the grant's `samples`). On
`gate_pending` it posts `status` with `gate_pending` and `show { reason: "gate" }`, waits as the SDK
does, and either continues or ends the request with `gate_denied` or `gate_timeout`.

Response headers passed to the embedder are limited to `Content-Type`, `Content-Length`, `ETag`,
`Retry-After`, and the headers the audience exposes to other origins through
`Access-Control-Expose-Headers` (for example subetha's `x-cost-micros` and `x-message-id`). `DPoP-Nonce`,
`WWW-Authenticate` and `Set-Cookie` are never passed. Bodies are passed unchanged; the frame does
not parse them.

### 5.3 Streaming

With `stream: true` the frame sends `head`, then `chunk` messages as bytes arrive, then `end`.
Streams have no total size limit but count against the 4-stream limit, and the frame MUST apply
backpressure by reading no faster than the port drains. Without `stream`, the frame buffers the
body (4 MiB limit) and sends one `chunk` and `end`.

### 5.4 Abort

`abort { id }`, closing the port, or `disconnect` aborts the fetch. The frame sends
`error { id, code: "aborted" }` for each request it aborts at the embedder's request.

## 6. Grants

### 6.1 Requested grants

`connect.grants` is a list of 1–16 grants, each `{ audience, actions, resources?, limits? }`:

- `audience` is a registered audience; `actions` are 1–16 names from its catalog
  (`cronly:read`, `subetha:publish`, …);
- `resources` follow `spec/evaluation.md` §3.2 and the audience's own syntax (cronly
  `job:<prefix>*`, subetha topics such as `@me/<prefix>_*`);
- `limits.spend_usd_per_month` is REQUIRED for any audience with billable actions;
- `when`, `where`, `net` and `require` are not accepted from the embedder in v1. The user MAY add
  them on the approval page.

Session actions (`cronly:session`, `subetha:session`, any `*:session`) and secret-writing actions
(`cronly:secrets:write`) MUST be refused with `forbidden_action`: an embedded app never manages the
account or stores secrets through the frame.

### 6.2 Reuse

If the stored credential for this embedder covers every requested grant (same or narrower
actions, resources and limits) and is not revoked, `connect` returns `connected` without asking.
Otherwise the frame starts consent (§8). A credential never widens in place; a wider request is a
new enrollment that replaces the old one after approval, and the old credential is revoked.

## 7. Keys and storage

- The frame runs the browser SDK as `new DBA({ name: embedderOrigin })`, so each embedder origin
  has its own key and credential. Revoking one leaves the others alone.
- Browsers partition the frame's storage by top-level site, so a key exists per (top-level site,
  embedder origin). Apps on one site (for example `*.hashbin.page`) still get separate keys
  because the name differs.
- The frame MAY call `document.requestStorageAccess({ indexedDB: true })` from a click in its own
  panel where supported. Where IndexedDB is unavailable it keeps a session-only key in memory,
  reports `storage: "session"` and says on its panel that the device lasts only for this tab.
- The device label on the dashboard is the embedder origin and the browser name.

## 8. Consent, enrollment and approval

- Consent and approval happen on top-level devicebasedauth.org pages, never only inside the iframe:
  the frame's panel (`show`) shows the embedder origin and a button, and that click opens the
  approval popup. A page that hides or overlays the iframe can therefore at most open a popup the
  user sees. The panel MUST NOT approve, spend or revoke on a click inside the iframe alone.
- The enrollment request carries a new field **`requested_by`** (the embedder origin; validated
  like `return_origin`). `return_origin` stays `https://devicebasedauth.org`. The approval page
  shows `requested_by` prominently above the grants, the price of the enrollment, and that the
  user's account pays it (Fragment Kit services plan, D6).
- **Shared origins.** When the embedder's host is on the frame's list of hosts that serve many
  apps from one origin (at least `*.github.io`), `status.shared_origin` is `true` and the approval
  page warns that every app on that origin can use this device.
- `forget` shows `confirm_forget`; after the user confirms in the popup, the frame revokes the
  credential (`POST /api/v1/self/revoke`, as the SDK's `revoke`) and deletes the key.

## 9. Errors

`code` is one of: `unknown_type`, `limit_exceeded`, `not_connected`, `forbidden_destination`,
`forbidden_header`, `forbidden_action`, `consent_declined`, `enrollment_expired`, `gate_denied`,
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
secret actions refused; reuse and replacement in §6.2; no secret in any message; abort on port
close; streaming backpressure; `requested_by` on the approval page; the shared-origin warning;
`forget` revoking the credential.

## 12. Versions

A change that an existing embedder could notice is a new major (`/frame/v2/`), served alongside
v1. v1 releases are immutable. `ready.release` names the exact release.

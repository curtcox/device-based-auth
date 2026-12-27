# Service conformance suite

Status: **implemented**: the REST API, the embeddable frame up to its gates, gate requests to
webhook gates, service circles and the account export (task `^service-conformance`, PRINCIPLES.md
§3.3.1). What it does not cover yet is in §5. Source: `packages/service-conformance/`.

The key words MUST, MUST NOT, SHOULD and MAY are used as in RFC 2119.

## 1. Purpose

Relying sites have vectors (`spec/vectors/`) that any verifier can be run against. The service's
own side, what devicebasedauth.org does for its callers, is written down in `frontend/openapi.json`,
`spec/conventions.md`, `spec/credential.md` and `spec/frame.md`. This suite checks a running
service against those documents from the outside, over HTTP and in a browser, so another
implementation of the service can be run against it the same way as this one.

The suite uses only what a client of the service sees. It does not read storage, call Durable
Objects or know how the reference is built. Two things a black box cannot do on its own, signing
in as an account's owner and putting money on an account, come from a setup adapter (§3).

## 2. What it checks

Every case has a stable id (`<slice>.<area>.<name>`) and names the spec it checks. A case passes or
fails; the failure message says what the service did. Cases needing a browser are reported as
skipped when the run has none.

| Id | Checks | Spec |
| --- | --- | --- |
| `rest.discovery.site` | `dba-site.json`: name, namespace, origin, every interface URL or `null`, `service_tokens`, DBA's `github` member | conventions |
| `rest.discovery.sites` | `dba-sites.json` lists the sites; DBA's entry equals `dba-site.json` | conventions |
| `rest.discovery.keys` | `jwks.json` has public ES256 keys only; OpenID metadata names it | credential.md |
| `rest.discovery.openapi` | The service's OpenAPI document offers every reference operation, with the same `x-access` and `x-billable` | openapi.json |
| `rest.discovery.prices` | `/api/v1/prices` gives integer µ$ prices; `/api/v1/quote` agrees for each | conventions; PRINCIPLES.md §4.2.4 |
| `rest.errors.*` | Unknown paths are JSON 404s, broken bodies JSON 400s, overlong `Idempotency-Key`s refused | conventions |
| `rest.cors` | Preflights answered; cost, balance and `DPoP-Nonce` headers exposed | conventions |
| `rest.access.anonymous` | Every non-public operation refuses a caller without credentials: JSON 401 | openapi.json `x-access` |
| `rest.access.bad-credential` | … and a credential that does not verify: JSON 401 | openapi.json, credential.md |
| `rest.access.scopes` | An API key with one scope gets a JSON 403 from every operation needing another scope, a session or a device | openapi.json `x-access` |
| `rest.devices.enroll` | Enrollment start, pending poll, describe, owner approval, a credential bound to the key with the requested audience and grants that a relying-site verifier accepts; a second approval is refused | credential.md |
| `rest.devices.dpop` | A credential needs a fresh proof for this method, URL and key; a replayed proof is refused; `use_dpop_nonce` comes with `DPoP-Nonce` | credential.md; RFC 9449 |
| `rest.devices.scope` | A device may call only what its `dba:` grants allow | evaluation.md |
| `rest.devices.revoke` | A device revokes itself; the service refuses it at once and a relying site sees it in the status list within two minutes (60 s to publish, 60 s cache) | credential.md §7 |
| `rest.principals.grantors` | A site with `grantable_by: "owner"` says so in its public record; another account cannot offer its actions (`grantor_not_accepted`); an invitation cannot be widened and only its maker approves it; the credential grants exactly the offer and names no home | grantors.md; home-links.md |
| `rest.principals.home` | `dk` is the same in two accounts; `link_home` names the first as `home`; that account lists the credential in `/held` and alone can give it up, which revokes it | home-links.md; device-key-ids.md |
| `rest.principals.sign-in` | A site that signs devices in: one device is one user again and from another account, another device is another user, a code works once, and a device without `sign-in` is `access_denied` | device-sign-in.md |
| `rest.principals.roles` | A role holds one device by default and refuses more (`role_full`); it is published signed, and a change shows within three minutes | roles.md |
| `rest.money.dry-run` | Every billable operation an owner can call quotes with `?dry_run=1` (`dry_run`, `operation`, `price_microdollars`, `balance_microdollars`, `sufficient`) and nothing changes | conventions |
| `rest.money.charge` | A billable call charges its quote, reported in `cost_microdollars`, `X-Cost-Microdollars` and `X-Balance-Microdollars` | conventions |
| `rest.money.insufficient` | A call the balance cannot cover is a 402 `insufficient_balance` with `required_microdollars` and `topup_url`, and does nothing | conventions |
| `rest.money.idempotency` | A repeated `Idempotency-Key` returns the first result at no cost; another body is a 422 | conventions |
| `rest.lists.cursor` | Lists page with `next_cursor` (string or `null`) and `cursor`, no item twice | conventions |
| `frame.headers.document` | Each release's frame document: frame-ancestors `*`, the narrow policy, the sibling sites in `connect-src`, no `X-Frame-Options`, no cookies, no referrer | frame.md §2 |
| `frame.headers.elsewhere` | Forget pages and other pages: frame-ancestors `'none'`, `X-Frame-Options: DENY` | frame.md §2 |
| `frame.releases.immutable` | Every reference release is published in `/frame/integrity.json`, and every file served matches its SHA-384 | frame.md §2, §12 |
| `frame.protocol.handshake` | `ready` (v, release, embedder, storage) for the first handshake only; a new embedder's state is `none` | frame.md §3, §4 |
| `frame.protocol.messages` | `unknown_type`, `not_connected` with the id, `limit_exceeded` for bad ids, messages over 1 MiB and nesting over 16; an abort for nothing is ignored | frame.md §4, §5, §9 |
| `frame.protocol.grants` | `connect` refuses session, wildcard and `dba:` actions, the service's own audience, conditions and grants without a spending limit (`forbidden_action`), without showing the panel | frame.md §6.1, §10 |
| `frame.protocol.origins` | The frame stays silent for an embedder on plain http that is not loopback | frame.md §3 |
| `frame.flow.connect` | On the newest release: `connect` shows consent; the panel opens a top-level approval page of the service whose enrollment names the embedder in `requested_by`; after the owner approves, `connected` and `hide`. A request reaches a registered loopback audience unchanged, without referrer or cookie, and verifies there; nonce, cookie and authentication headers never come back; no credential or proof reaches the embedder; other origins, the service itself, `Authorization`, other methods and bodies on GET are refused; a reload reuses the credential without asking | frame.md §5, §6.2, §8, §10 |
| `frame.flow.stream` | Streams come as `head`, chunks of at most 64 KiB, and end upstream on `abort` and on `disconnect` (both `aborted`); a request after `disconnect` is `not_connected` | frame.md §4, §5.3, §5.4 |
| `frame.flow.decline` | Declining in the panel ends `connect` with `consent_declined`, and nothing is issued | frame.md §8 |
| `frame.flow.forget` | `forget` shows `confirm_forget`, opens the top-level forget page; confirming there revokes the credential (the frame says `revoked`, a relying site sees it) | frame.md §8 |

| `gates.webhook.test` | Testing a webhook gate sends a signed `gate.test` (headers, issuer signature, `aud` the gate's URL, `exp` a minute on, no request details) and reports the service's answer | events.md §6 |
| `gates.webhook.request` | A use whose grant requires the gate is `gate_pending` with `gate_request { id, retry_after, deadline }`; the gate gets a signed `gate.request` naming entry, number, device, action, audience, `on_timeout` and a callback, with `exp` the deadline; an answer of allow at once allows the use | events.md §6; credential.md §8 |
| `gates.webhook.callback` | After a 202 the request stays pending; a late answer signed by another key is a 403, the gate's signed deny is accepted, a second answer is a 409, and the use is `gate_denied` | events.md §6 |
| `gates.webhook.evidence` | An answer whose `evidence` is about another request, or has a claim that is not listed, is a 400 `invalid_evidence` and settles nothing; sound evidence reaches the site unchanged in the decision's `gates` | events.md §6; credential.md §8 |
| `gates.extra` | `extra_gates` adds a request beside the grant's own and repeats itself in the answer; what the grant already asks adds nothing; a kind the account lacks is `extra_gate_missing` with `missing`; a refusal stands when asked again without it | credential.md §8 |
| `gates.webhook.binding` | A gate request bound to a body hash tells the gate `http { method, url, body_sha256 }`; the same body waits on the same request, another body opens another | events.md §6 |
| `circles.service.bind` | Binding a hashbin.org account to a circle: `?dry_run=1` quotes `trust_change` and creates nothing; another resource is refused and creates nothing; the exact consent binds, returning `circle_binding`, the aggregate `circle_policy`, the account and `expires_in: 0`, with no member names; a second binding for the service account is `circle_binding_exists`; the owner's list shows it | service-circles.md |
| `circles.service.status` | The operator's status read is exact, no-store and refused to others; a proposed `detach_service` shows as a `detach-service` release waiting a full day while the binding stays active; cancelling clears it | service-circles.md |
| `circles.service.enforce` | Once bound, even an ungated credential's action waits for the circle: the owner cannot answer for it, the members' quorum and the minimum wait must both pass, the allow names the binding, the circle's rule and what each approver is, uncached, and is used once | service-circles.md |
| `export.access` | `GET /api/v1/export` is the owner's: an API key and a device without the dashboard grant get `403 insufficient_scope` | account-export.md |
| `export.price` | `?dry_run=1` quotes `export` at the listed price and exports nothing; every page is charged exactly that price; an account that cannot pay gets `402` | account-export.md; conventions |
| `export.pages` | The first page carries `format`, `account`, an ISO `exported_at`, `first_page` and every whole section, with `settings`, `gates` and `api_keys` as the API lists them, and later pages none; with more credentials than a page holds, the paged sections take several pages of at most 200, together give every credential, device and audit event once, and the ledger has the charges; the export holds no API key secret or signed credential | account-export.md |
| `export.cursor` | An unknown cursor is `400 invalid_cursor` | account-export.md |

The reference documents are this repository's `frontend/openapi.json` and
`frontend/frame/integrity.json` (the frame releases a service serves; its files may differ from the
reference's, but each must match what it publishes).

## 3. Setup adapter

An adapter is an object with two functions. Both receive the suite's context first.

- `owner(ctx, name)` returns `{ authorization }`: an `Authorization` header value for a session of
  the owner of a new, empty account. `name` is unique to the run (letters, digits, `-`, `_`). The
  session MUST satisfy `x-access: "session"` and every user scope, as a signed-in owner's does.
- `fund(ctx, owner, microdollars)` adds that much DBA allowance to the owner's account, or throws.
- Optional: `audienceOperator(ctx, audience)` returns `{ authorization }` for the account that
  registered a first-party audience (`hashbin.org`), whose operator alone may bind and read
  service circles. Without it the `circles.*` cases are skipped. `local-dev` uses `LocalDev
  operator` (the reference's `OPERATOR_ACCOUNT` in local mode).
- Optional: `siteName(ctx, label)` returns a domain that any account of the run may register as an
  audience without proving it. Without it the `rest.principals.*` cases that need a site are skipped.
  `local-dev` uses `<label>.localhost`.
- Optional: `gateUrl(ctx, localUrl)` returns a URL the service accepts for a webhook gate and
  delivers to `localUrl`, the suite's approval service on loopback. A service in local mode
  accepts the loopback URL itself (the default); a deployed one needs a public https URL, such as a
  tunnel's, or the `gates.*` cases fail.

The frame cases also use the frame's own pages, as a person would: the panel's first button opens
the top-level popup and its last button declines, and the forget page's first button confirms. The
suite approves the frame's enrollment through `POST /api/v1/enrollments/approve` as the adapter's
owner, with the request taken from the popup's URL (the enrollment's `approval_url`).

The included `local-dev` adapter (`adapters/local-dev.js`) uses what the reference offers in local
mode only: `Authorization: LocalDev <name>` and `POST /api/v1/dev/deposit`. An implementation MAY
offer the same two hooks in its test mode and use it, or pass its own adapter module (`--adapter`).
The suite makes accounts but never deletes them; run it against a disposable deployment.

## 4. Running it

- In-process against this implementation: part of `npm test` (`src/service-conformance.test.js`),
  which also checks that the suite fails services with known faults. The browser cases are skipped
  there.
- Over HTTP against a fresh local server, browser cases included: `npm run test:conformance` (CI
  runs it).
- Against any service: `node packages/service-conformance/src/cli.js --origin <url> [--adapter
  <module>] [--only <id prefix>] [--browser] [--json]`. Exit status 1 when a case fails. Set
  `PW_CHROMIUM_PATH` when Playwright's own browser is not installed.

`rest.devices.revoke` waits up to two minutes for the status list (the in-process run fires the
publish alarm instead of waiting).

## 5. Not covered yet

- The frame's gates (`gate_pending`, durable gate requests, release 1.4), confirmations, composite
  manifests, the circle-policy exception (§12) and shared-origin warnings.
- Gates other than webhook gates (devices, TOTP, security keys, groups, circles), deadlines that
  pass with no answer, and confirmations (credential.md §9): they need a person, a clock or another
  account, and are tested against this implementation only.
- Frame limits that need many open requests (16 open, 4 streaming) and the 4 MiB response limit.
- The account export's other whole sections (links, identities, memberships and the rest) beyond
  being lists, and records removed by compaction: they need other accounts, sign-in providers or
  13 months.
- A service circle's release after its day, circle deletion, disclosure loss and the 32-binding
  limit: they need a clock, a day or storage the suite cannot reach.
- Response bodies beyond the fields named above: the OpenAPI document declares no response schemas.

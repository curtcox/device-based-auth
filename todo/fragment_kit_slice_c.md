# Fragment Kit Slice C: durable gates in the frame, circles and vault procedures

Backlog **B20**. Requested 2026-12-06 by the Fragment Kit (its
`todo/p2pmfa_notjustme_plan.md`, asks D-1…D-3; contract draft in its `docs/contracts.md`,
"Services, Slice C"). **FK1, FK2, FK3 and FK5 are built and in production** (2026-12-13; `^B20` in
[TASKS.md](../TASKS.md)); FK4 waits for notjustme.us to report spend. Owner decisions on the kit side: N1–N5,
accepted 2026-12-06. Written to be picked up cold.

## Why

Kit apps (Pages Online first) call cronly, subetha and HashBin through the embeddable frame.
When the user protects an account with a P2PMFA circle (B19) or a notjustme.us procedure, a
paid request is held by a gate whose wait is 24 hours or more. Frame 1.2 waits the SDK's five
minutes and then ends the request with `gate_timeout`; the app cannot pick it up again after a
reload, and retrying makes a new gate request. The kit will keep only non-secret ids
(gate request id, body digest, idempotency key) and re-supply the body on resume.

## Deliverables

### FK1 (kit ask D-1): frame release 1.4, durable gate requests

- When a request becomes `gate_pending`, the frame answers the embedder with a `pending`
  message instead of waiting: `{id, gate_request, not_before, expires_at, missing}`.
  `gate_request` is the id `authorize` already returns; `missing` is bounded plain text
  (≤ 200 characters, e.g. "2 of 3 approvals; earliest 2026-12-08 09:00 UTC").
- New embedder messages: `gate_status({gate_request})`, `resume({gate_request, request})` and
  `cancel_gate({gate_request})`. `resume` carries the same `request` shape as today; the frame
  refuses it (`gate_mismatch`) unless method, URL and SHA-256 of the body equal what the gate
  request recorded, and unless the gate now allows it. It reuses the original
  `Idempotency-Key`. Cancel withdraws the gate request for its requester only.
- The gate request is bound to the embedding origin and the credential that made it; another
  origin's frame cannot see or resume it. Bounded number of open gate requests per origin.
- Embedders asking for v1.2 or v1.3 behaviour keep the five-minute wait. No silent switch.
- Spec section in `spec/frame.md`, conformance tests, published bytes and hashes as for 1.2.

**Status (2026-12-06): built, local, not deployed.** Frame release 1.4 at `frontend/frame/v1.4/`
(`7f40c07`), opt-in with `request { durable: true }`; spec `spec/frame.md` "Protocol v1.4 extension".
Server: the asking credential reads its own request (`GET /api/v1/gate-requests/:id`) and withdraws
it (`POST …/cancel`) with no dba:* action (`7690f58`). As built, differently from the ask above:
the method/URL/body digest is kept by the frame in the embedder's slot, not by DBA (DBA's
`/authorize` never sees bodies; a resume that differs is refused in the frame); `pending.missing` is
null and `gate_status` carries the text; a resume before approval answers `pending` again. An
approval must still be used within five minutes (`APPROVED_TTL_MS`), so embedders resume as soon as
`gate_status` says `allowed`; webhook entries may now wait a week (FK3). Release 1.3 (B19) is now
merged into local `main` beside 1.4, and release 1.5 (`frontend/frame/v1.5/`) carries both. `frontend/llms-full.txt` has 11
bytes left under its limit. Browser tests: 5 of 6 `frame.spec.js` tests pass on v1.4 in Chromium
148; the sixth (nested opaque iframe) fails the same way on v1. The durable flow is covered by
Node tests (`packages/browser-sdk/frame/durable.test.js`), not yet in a browser.

### FK2 (kit ask D-2): ship B19 and frame 1.3

Merge and deploy the circle work already planned in `p2pmfa_circle.md` (C1–C4) and the frame
1.3 capped `dba:circles:read` policy read (`codex/p2pmfa-frame-circle-policy`). The kit quotes
a gated action's quorum and minimum wait from that read before the user's click.
No new scope here; this row only records the kit's dependency.

**Status (2026-12-06): merged locally, not deployed.** The B19 stack (`codex/p2pmfa-binding-review`)
is merged into local `main`; frame 1.3 is kept as released and 1.5 adds it to 1.4. Deploy remains.

### FK3 (kit ask D-3): `webhook` gates for long waits, bound to the request

For notjustme.us procedure-only secrets (kit decision N2): confirm, or add, that a `webhook`
gate can stay pending for days (up to the gate's own expiry, not the SDK's five minutes) and
that the webhook call carries the protected request's digest (method, audience URL, body
hash) and the gate request id, so the vault can bind its procedure request to exactly that
action. The vault answers allow/deny later; a missing answer at expiry denies.

**Status (2026-12-13): built, local, not deployed.** Owner decision: webhook entries only, up to
7 days. The vocabulary allows `timeout_s` up to 604800 (`GATE_LIMITS.maxWebhookTimeout`, in JS,
Python and Go, with vectors); a credential with such an entry carries `ver` 2. Issuance refuses an
entry over a day unless every gate in it is a webhook (`gate_timeout_too_long`); sign-in and
confirm gates stay at a day; a gate request opened for a non-webhook entry is clamped to a day.
`POST /api/v1/authorize` takes `request.body_sha256`: the gate request is then keyed by method, URL
and body hash (an approval for one body never lets another through), shown as `http` on the request,
and sent to webhooks as the `http` claim of `gate.request` (spec/events.md §6). `verifyOnline` in
JS (`check.body_sha256`), Python (`body_sha256=`) and Go (`Check.BodySHA256`) pass it. No price
change: a request row kept a week is within `gate_webhook`'s storage allowance. Tests:
`src/gates-long-webhook.test.js`. Left for the kit: compute the hash on the vault side and send it.

### FK4 (kit, found in C3): app manifests that name notjustme.us

Frame 1.1+ composite manifests accept only the sibling sites (cronly.org, subetha.us,
hashbin.org) as `aud`. An app that also asks for `notjustme:request` must therefore fall back
to plain `grants`, which loses the combined monthly budget DBA monitors for manifests (the kit
says so on its consent dialog). Ask: let a manifest name any registered audience, notjustme.us
first, with the same per-grant `budget_usd_per_month`, actions checked against the audience's
registered actions, and resources passed through (the owner may narrow `notjustme:request` to
`secret:<id>` when approving). Until then the kit sends plain grants whenever notjustme is
configured. Kit side: `src/connect/index.js` (`servicesManifest` refuses notjustme).

**Status (2026-12-06): blocked on an owner decision.** A manifest's combined budget needs every
site in it to be a joined site reporting per-credential spend (`credential_spend_version: 1`);
notjustme.us is neither. Either notjustme.us joins and reports spend, or DBA defines manifests with
unmetered audiences. The kit keeps sending plain grants meanwhile.

### FK5 (found in not-just-me K2): the app origin as a signed credential claim

A credential issued through the frame for plain `grants` records `requested_by` (the embedder's
origin) on the enrollment only; the credential itself names no app (manifest credentials carry
`app`). A site that wants to tell its own users "Pages Online at https://pages.hashbin.page asks"
(notjustme.us shows approvers which app opened a request, its STATUS K2) has nothing trustworthy to
show: the device name is self-asserted. Ask: when an enrollment has `requested_by`, put it in the
credential as a signed claim (for example `app: { origin }`, matching manifest credentials), and
document that sites may show it. Until then notjustme.us lets such apps open drills only.

**Status (2026-12-06): built, local, not deployed.** Approving an enrollment that has
`requested_by` (the frame always sends the embedder origin) issues the credential with a signed
`requested_by` claim (`spec/credential.md` §claims). Renewals keep it; existing credentials get it
only when re-enrolled. Named `requested_by`, not `app`, so verifiers never mistake it for a
manifest's app with a budget.

## Tests

Frame conformance for `pending`, `gate_status`, `resume` (matching, mismatched body, wrong
origin, not yet allowed, already used), `cancel_gate`, reload in between, and the per-origin
bound; webhook gate pending across a long wait, late allow, deny, expiry. A joined test against
the kit's browser contracts once the kit's C2 lands.

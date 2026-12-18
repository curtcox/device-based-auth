# P2PMFA: circle gates, minimum waits and delayed weakening

Owner accepted this dependency work on 2026-12-02 (P2PMFA D9). P2PMFA's design is
`../P2PMFA/todo/master_plan.md` §8; this plan is DBA B19. **On `main` and on in
production since 2026-12-17** (owner decision `^circles-production`; the `circles` flag turns it
off). HashBin's account-wide enforcement still waits on its own activation (`CIRCLE_ACTIVATION`).

## Deliverables

1. **C1: named circle roster.** Reuse group-gate invitation/answer mechanics, but the roster
   is named DBA accounts chosen by the protected person, independent of vendor groups.
   Invitations require the recipient's consent; no cold alerts. The owner sees every member,
   permission and pending change. Re-check membership at answer time. Distinct accounts,
   excluding the requester, satisfy m-of-n; any eligible member can veto. Replayed or stale
   answers cannot count. A timeout on an approval denies. Never a bare Approve prompt:
   show who asks, the request, affected protection and wait.
2. **C2: minimum-wait gate.** Server time sets a not-before deadline when the protected action
   is requested; approvals cannot shorten it. The existing gate timeout is not a minimum wait.
   Pure waits may become eligible at expiry; approvals still need their threshold. Any veto
   cancels. Durable server state survives client restarts, lost replies and retries. No owner,
   device, recovery route or job can execute the action early.
3. **C3: delayed weakening.** Shortening a wait, removing an approver, lowering a threshold,
   replacing a roster, deleting a gate, changing recovery or unlinking its enforcement cannot
   bypass existing protection. Stage a versioned pending change under the old policy, announce
   it to affected people, then activate after that policy's delay/approval. Strengthening is
   immediate. Expiry never resurrects a vetoed change. Concurrent edits are stale-checked.
4. **C4: visibility and abuse controls.** Stopping disclosure or notifications to someone is
   immediate, including while their approval role lapses slowly. Disclosure and approval are
   separate permissions. Revocation is visible; no covert watcher or silent membership edit.
   A notification outage is shown and cannot pretend a person was reached. Record a concise
   audit trail without leaking request details to former viewers.
5. **C5: provider links.** Add user-owned Twilio and ElevenLabs links using the existing provider
   adapter/broker conventions; secret storage, scopes, maximum-cost reservation, price-floor
   tests, revocation and no-secret logging. Inventory existing platform-link work before adding
   adapters. These links serve later guarded-line work and need no Phase 2 voice integration.

## Order and verification

Write versioned public API/spec contracts, limits and failure semantics first. Implement C1–C4
with AccountDO transactions, bounded indexes/alarms and existing cost accounting. Add verifier
vectors and client/docs changes together. Reserve notification costs before delivery and expose
quotes; never count a balance refusal or an undelivered alert as consent. Cost-covering prices
remain subject to DBA's own pricing rules; P2PMFA's at-cost proposal changes none of them.

Tests: m-of-n across separate local accounts; requester/self rejection; veto before and after
threshold; expiry, replay, roster changes and duplicate delivery; early execution despite full
approval; restart/clock-boundary behavior; every weakening path including recovery/deletion;
immediate stop-sharing while approval remains; provider outage/no funds; bounded fan-out.
A real joined-stack P2PMFA test must show a protected person cannot cancel a wait alone and
removing an approver is delayed and announced. Live two-minute alert acceptance remains an
owner-run staged test. No independent security review is claimed by this plan.

## Decisions and progress (2026-12-02)

- App-verification prerequisite (2026-12-03): immutable frame 1.3 permits one exact-circle
  aggregate policy GET with a server-enforced monthly read-fee cap up to one cent. All other
  self-origin destinations/actions stay refused. Real SDK/frame, concurrency, restart and UTC
  month-boundary tests cover the exception on `codex/p2pmfa-frame-circle-policy`. Not deployed.

- Aggregate-policy prerequisite (2026-12-03): `GET /circles/:id/policy` and the narrow
  `circles:read` scope expose effective server-time policy, aggregate authority/disclosure
  counts and pending change timing. Exact-gate device resources, account isolation, private
  roster exclusion and non-mutating due-policy projection are tested. This branch is
  `codex/p2pmfa-circle-policy-read`; no account-wide binding or production deployment is claimed.

- C2 is built: optional `min_wait_s` on a gate entry, preserved in all three verifiers,
  confirmation and sign-in settings. The server records `not_before` when opening a request;
  approval cannot shorten it, denial can veto while waiting, and a deleted approving gate
  denies. Shortening the field is recognized as weakening. Shared vectors and unit/browser
  tests cover the time boundary, cold restart and veto. Full suite and port conformance pass.
- C3 owner decision: weakening takes effect automatically after an **announced 24-hour
  wait**. Old-circle approval is not required: an approver must not be able to prevent their
  own removal indefinitely. Stopping disclosure is immediate. Cancelling a pending weakening
  preserves stronger protection and can be immediate. This does not let the owner cancel a
  protected action's wait in order to execute it early.
- Adding people who can approve an n-of-m request can expand the set of approving coalitions.
  After activation, give such new approval authority the same announced delay; a new watcher
  or veto-only helper does not gain approval power merely by joining.

- C1 API checkpoint: target-bound, expiring invitations with hashed tokens and idempotent
  prepaid creation; consented DBA-account roster, self exclusion and n-of-m veto; immediate
  independent source/recipient sharing controls. API integration tests cover replay, expiry,
  cancellation and blocked new approval authority after activation. Circle gates remain local-only;
  the UI and announced delayed changes are not complete.

- C3 runtime checkpoint: versioned changes, reviewed total quotes, idempotent charges, immediate
  strengthening, announced 24-hour automatic weakening, cancellation, durable bounded delivery
  retries and transactional lazy/alarm activation. Policy changes deny outstanding requests,
  requiring a fresh full wait. Source/recipient disclosure opt-outs remain immediate. The API
  contract is `spec/circles.md`. Full suite: 1,482 passing, five skipped. UI and broader
  recovery/service-binding bypass acceptance remain; this is not a production-ready C3 claim.

- C1/C3/C4 UI checkpoint: local dashboard setup, private invitation links, explicit consent,
  roster/role visibility, immediate disclosure controls, quoted change review, notice inbox and
  pending-change cancellation. Ten real Worker/browser gate tests pass, including two new circle
  flows in separate browser accounts and a 390px layout check (no horizontal overflow).
  Full unit/integration suite: 1,483 passing, five skipped. Circle features remain local-only.

- Recovery/enforcement checkpoint: a real recovery-code-issued dashboard credential retains the
  circle and pending deadline; ordinary deletion and parallel-circle creation cannot bypass it.
  Audience-enforced circle-only policies reject old ungated grants and owner-gate alternatives.
  A locked dashboard still exposes circle visibility, immediate opt-out and announced exits.
  After an announced deletion, its own sign-in bindings are removed, preserving other factors.
  Browser clock changes cannot end the server wait. Full suite: 1,487 pass, five skipped;
  three circle browser flows pass, alongside the earlier eight gate browser cases.
- Owner decision 2026-12-02: an authenticated DBA dashboard device may start a full announced
  24-hour circle deletion without fresh sign-in, even after losing other factors. A stolen
  authenticated device could also announce an exit, but cannot execute it early. The exception
  does not permit other policy changes or turning disclosure back on without fresh sign-in.
- Joined acceptance (2026-12-13): `docs/samples/joined-circle.mjs`, run last by
  `npm run test:joined`, on the real local DBA and Hashbin Workers. Hashbin binds the owner's
  account to a two-person circle with a 20 s minimum wait; a Hashbin session cannot publish
  (`circle_device_required`); the owner cannot approve their own request or delete the circle
  (`circle_change_required`); both approvals still wait out the minimum wait; removing an
  approver is delivered to both and waits a full day while Hashbin still requires the circle.
  CI's Hashbin pin is f28c602, the first with circle binding (`^joined-hashbin-pin`).

## C5 design (owner 2026-12-13: minimal operations, fees at their floor, proposed)

Twilio and ElevenLabs have no keyless workload identity, so these links hold the user's own API
secret. They reuse the provider-link record, lifecycle and caps (`src/providers/links/`,
`account/links.js`) with three differences:

- **Sealed secret.** `POST /api/v1/links` takes `secret` (Twilio: the auth token or an API key
  secret; ElevenLabs: an API key). The account object seals it at once (`seal`, context
  `lnk:<id>`) and stores only the sealed bytes; no response, log, audit row or export ever holds
  it. The adapter's `exchange` is "unseal"; there is no negative probe (no subject rule exists).
- **No token handout.** Every operation is `internal`, so `POST …/token` refuses them. DBA makes
  the call itself: `POST /api/v1/links/:id/call` `{ operation, input }` (scope `links:token`, the
  scope that already lets a caller use a link), billable `link_call`, charged before the vendor
  call like `link_token`, counted in the link's monthly DBA fee cap.
- **Operations.** Twilio `sms` `{ to, body ≤ 320 }` and `call` `{ to, say ≤ 500 }` (a fixed
  spoken message as escaped TwiML `<Say>`), from the link's `from` number. ElevenLabs `tts`
  `{ text ≤ 1000, voice_id? }`, answering the audio (≤ 2 MB). Numbers are E.164. The vendor's own
  charges go to the user's vendor account.

Target fields: Twilio `{ account_sid: AC…, from: +E.164, api_key_sid?: SK… }`; ElevenLabs
`{ voice_id? }` (the default voice). Verify calls a harmless read (Twilio's account resource,
ElevenLabs' `/v1/user`). Both adapters sit behind flags (`twilio_links`, `elevenlabs_links`,
default off, on in local mode) until a live check.

C5 built 2026-12-13: `src/providers/links/twilio.js`, `elevenlabs.js`, `POST /api/v1/links/:id/call`,
`link_call` 17 µ$ (proposed, floor), the dashboard form, `src/provider-links-secret.test.js`. Left: a live
check with real vendor accounts before the flags go on (`^secret-links-live`).

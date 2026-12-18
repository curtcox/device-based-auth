# Service-to-circle attachments (B19, local-only)

This is a DBA prerequisite for S4 account-wide protection. HashBin must still persist the
attachment on its own account and enforce it on every protected authentication path. This
attachment alone does not close alternative-login or API-key bypasses. The routes are deployed
but answer 404 outside `ENVIRONMENT=local` (`circleGatesAvailable`) until the owner turns circles
on in production (`^circles-production`).

## Initial consent

HashBin generates a lowercase UUID `binding` and pins its own stable `service_account` and
the selected circle `gate`. The person approves a device-bound DBA credential allowing
`hashbin:circle:manage` on the exact resource
`service-circle:<binding>:<gate>:<service_account>`. The account string is 1–128 letters,
digits, colons, underscores or hyphens. All three identities fit the grant's resource limit.

The registered hashbin.org operator calls `POST /api/v1/service-circles/bind`, with the same
credential, original device DPoP proof/request, audience, action and resource used by online
authorization, plus:

```json
{"service_circle":{"binding":"00000000-0000-4000-8000-000000000001","gate":"gate_example123","service_account":"hashbin_account","mode":"bind"}}
```

The exact management grant must match. The active circle must have at least two approving
people, enough still receiving disclosures, a minimum wait of 15 seconds and no pending
change or notice. The attachment and successful authorization commit in one account
transaction. A denial creates nothing. The response contains `circle_binding` (identity,
state, creation and release times), the aggregate `circle_policy`, original DBA `account`,
and `expires_in: 0`. No private roster is returned.

This endpoint charges the existing `trust_change` price, including denials. `?dry_run=1`
quotes it without creating or charging an attachment. No new price family is introduced.
At most 32 attachment identities are retained per DBA account, including released ones.
Capacity fails closed; released IDs cannot be resurrected. Another active binding for the
same audience and service account cannot replace the first. All are local-only.

## Each protected action

The service saves the successful original DBA account, binding, gate and service account
before accepting that the account is protected. An uncertain initial reply must be checked
through the original binding status; it must not silently create a replacement identity.

For every protected operation, the operator calls normal `POST /api/v1/authorize` with
`service_circle` containing those same saved identities and `mode: "enforce"`. The verifier's
`verifyOnline(request, check)` forwards this operator-supplied descriptor. `mode: "bind"`
uses the separate binding endpoint. The descriptor comes from trusted service storage,
never the incoming client request. The service independently matches the returned DBA
account and full binding identity before executing the operation.

DBA preserves every original grant constraint and adds the bound circle as a required
AND entry. Ungated grants and an owner alternative cannot replace it. Each action requires
the current quorum and full minimum wait, allows a helper veto, denies on timeout and
consumes its approval once. Approvals are separated by binding identity and policy version.
All decisions are uncached. Bearer tokens cannot authorize this path. An unavailable,
deleted, released, insufficient or undisclosed circle fails closed.

The service must also block its other sign-in and API-key paths while the attachment is
active, and deny a credential from another DBA account. Otherwise it is protecting only
one credential path. Recovery, credential replacement and new account creation must not
erase the original service-side binding. These are HashBin acceptance requirements.

## Announced release

The owner's dashboard lists attachments at `GET /api/v1/circles/:id/services`, and lets the
person review the exact service account, price and delayed release. It proposes the
existing quoted, idempotent circle change with `detach_service: "<binding UUID>"`. This
requires a recent sign-in and cannot be mixed with other policy edits. Notices name the
service account. The full 24 hours starts only after required durable inbox announcements
succeed. Canceling preserves the binding. A failed announcement never starts the clock.
Stopping disclosure does not release protection. The existing authenticated-device exit
exception applies only to full circle deletion, which releases attachments after its day.

The registered operator reads `POST /api/v1/service-circles/status` with exactly `audience`,
original DBA `account` and `binding`. It charges the existing `decision` price. A due release
is applied transactionally, even after restart or a late alarm. The no-store reply contains
the exact binding with `state: "released"` and `released_at`. A service may clear its saved
attachment only after independently matching this original-account reply. A 404, network
error, credential denial or missing roster is never proof of release. Retained owner lists
and operator reads agree on release after a circle deletion without bulk rewriting history.

Unit regressions cover exact consent, atomic denial, duplicate identity, original operator,
old and alternative credentials, no cache, one-use approvals, disclosure loss, local-only
guards, permanent capacity, restart, server-day boundaries, canceled release, failed
announcements and the existing cost-family request/write ceilings.

## App review metadata

Operator status also returns `release: null` or an exact attachment release summary:
`id`, `kind` (`detach-service` or `delete-circle`), `status` (`announcing` or `waiting`),
`requested_at`, nullable `announced_at`/`effective_at`, and `delivery_failed`. It contains no
private roster. A change to another attachment or to members alone is not this attachment's
release. Waiting release timing must retain the full announced day. Cancellation clears the
summary; due status projects the authoritative released binding, including after restart.
The status call remains within the existing decision operation budget; it does not consent
to or shorten a release.

The HashBin action catalog includes `hashbin:circle:read` and `hashbin:circle:check`, naming
one exact `service-circle:<binding>:<gate>:<service_account>` resource. Read is for local
attachment state and separately requested provider review. Check updates HashBin only from
its original authenticated binding status. Neither grants circle edits, release initiation,
publishing, or permission to waive the server wait. HashBin's own session is still required
to prepare the initial attachment draft.

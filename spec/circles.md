# Person-owned circles (B19)

A circle is a protected DBA account's chosen roster of up to 25 other DBA accounts. An account
can have up to 8 circles (`circle_limit`), for example one for what it may spend and another for
who may recover it. Each has its own members, invitations, policy version, announced change and
24-hour wait, and a person in two of them consents to each. No circle stands in for another: a
credential's grant, a sign-in setting and a service attachment each name one circle's gate id, and
putting another circle in its place in the sign-in settings needs the approval of the one named.
The threshold is 1–5; the action wait is 0–86400 seconds. Invitations are private,
target-bound fragment links, expire after two days and require explicit recipient consent.
Invitation creation needs an Idempotency-Key and prepays trust_change. The source stores only
an invitation digest; retries regenerate the original link. Cancelled links stay cancelled.

Circle entries always deny on timeout and never reuse an approval for another action.
Server not_before includes the circle's minimum wait. Each member counts once, the owner
cannot approve, and any eligible helper may veto while an approval is waiting. A circle gate
protects only operations whose server-side policy requires it; it cannot stop a bank payment.

## Aggregate policy reads

`GET /api/v1/circles/:id/policy` requires `circles:read` (or a dashboard session).
A device uses audience `devicebasedauth.org`, action `dba:circles:read`, and a
`resources` list naming the exact circle gate id. API keys with this scope can read
their own account's circles. No caller supplies a different owner account.
The scope grants no roster, invitation, dashboard, approval, credential or policy-edit powers.

The version-1 response contains `account`, server milliseconds `checked_at`, and `gate`:
`id`, `kind`, `state`, `policy_version`, `n`, `min_wait_s`, `member_count`,
`approval_authority_count`, `receiving_approver_count`, `receiving_veto_count`.
Authority counts distinct non-owner members whose announced approval delay has elapsed;
receiving counts additionally require both disclosure settings to remain on. A newly
consented veto-only helper counts toward receiving vetoes but not approval authority.
Stopping disclosure never silently removes approval authority or lowers the quorum.

`pending_change` and `pending_notice` are null or contain only `id`, `status`, `weakening`,
`requested_at`, nullable `announced_at`/`effective_at`, and `delivery_failed`.
No member identities, labels, invitations, tokens, proposed member lists, delivery targets,
or action details are returned. A referenced change that is missing or inconsistent returns
409 `circle_policy_unavailable`, rather than an inferred safe policy.

This no-store snapshot projects any due change using authorization's effective-policy
calculation, without writing the gate/change, altering sign-in bindings, broadcasting notices,
or creating/answering/consuming an action request. Ordinary authentication and metered reads
still apply. A due projected change is no longer pending. A snapshot never authorizes an action:
future service bindings must re-check current policy and separately authorize each operation.
It does not close account-wide credential/recovery/unlinking bypasses by itself.

Frame release 1.3 can request this one exact-gate read, with a one-cent maximum monthly read
fee cap enforced by the server on the device credential. Concurrent reads cannot exceed the
matching grant's cap; unrelated resource grants cannot supply a larger allowance. A restart
preserves spend; the UTC month boundary resets it. A refused lookup can still incur its read fee.
This cap covers policy-read fees only, separately from enrollment and action-authorization fees.

## Changes

The signed-in protected person may propose one change at a time to each circle. Changes carry the current
policy version and a maximum reviewed charge. A stale version or insufficient prepaid balance
changes nothing. An explicit quote lists the trust_change fee plus one group_invite fee per
consenting recipient. Existing prices apply; no third party receives a bill.

Increasing the threshold or action wait applies immediately. Apply such increases before
proposing a change that also weakens another protection; mixed changes are refused. Removing a member, reducing a
threshold or wait, enabling a newly joined member's approval power, or deleting the circle
requires an announcement followed by 24 hours. No member approves or vetoes their own removal.
Canceling a pending change preserves the stronger policy and is immediate. A new helper may
receive requests and veto after consenting, but gains approval power only after this delay.

An announcement is a durable record in each affected, still-consenting recipient's DBA inbox,
with optional best-effort push. It is not a claim that the person read it or that SMS arrived.
The clock starts only after required inbox writes succeed. A failed write is visible and
prevents weakening. Retries are bounded and prepaid; the owner can cancel and make a newly quoted, paid proposal. The owner's audit records the proposal and the exact effective time. Recipient
records link to a consent-checked live change view for its effective time and final outcome.

Account alarms apply due changes; reads and authorization also apply them transactionally, so
a delayed alarm cannot execute an old weaker policy. Version changes invalidate outstanding
circle approvals, deny the old request and require a fresh request with the current full waiting period.
A denial stays denied. Already consumed permits cannot be recalled; services must authorize
each protected operation online, without caching circle decisions.

Stopping disclosure is immediate and separate from removing approval authority. Both the
protected person and recipient may turn it off; neither may turn the other's setting back on.
No notice or new request details are sent after either stops disclosure. The remaining
consenting circle is told, while the removed role still follows the announced delay.

The feature is on in production since the owner's decision of 2026-12-17 (`^circles-production`).
The provider flag `circles` (`PROVIDER_FLAGS` `{"circles":false}`) turns it off: creating a circle
gate then answers `gate_kind_not_available`, and the circle and service-circle routes answer 404. General account recovery does not erase a circle or its pending changes;
server-side service bindings must also prevent switching to an unprotected credential/account.

Change history retains the most recent 32 proposals over all of an account's circles, never dropping one still running; each recipient inbox retains up to 200
notices for 30 days. A history entry that aged out is reported unavailable, never guessed.

An authenticated person may use circle visibility, disclosure controls and announced changes
even while their dashboard sign-in waits on a gate; fresh sign-in is not required to stop disclosure; turning sharing back on still needs it.
Owner decision 2026-12-02: an authenticated DBA dashboard device may propose deletion of
the circle without fresh sign-in, even after losing every other factor. The full announced
day still applies. A stolen authenticated device can therefore announce an exit; it cannot
execute it early. Other policy changes and turning sharing on still need fresh sign-in. Other dashboard operations stay locked. After an announced circle deletion takes
effect, its references are removed from this account's own sign-in settings; other factors
and unrelated entries remain. References to its other circles stay. Credential references to the deleted gate remain denied. Explicit service attachments can be released only through their verified original binding status after the announced day (see [service-circles.md](service-circles.md)).

# Person-owned circles (B19)

A circle is a protected DBA account's chosen roster of up to 25 other DBA accounts. An account
can have up to 8 circles (`circle_limit`), for example one for what it may spend and another for
who may recover it. Each has its own members, invitations, policy version, announced change and
24-hour wait, and a person in two of them consents to each. No circle stands in for another: a
credential's grant, a sign-in setting and a service attachment each name one circle's gate id, and
putting another circle in its place in the sign-in settings needs the approval of the one named.
The threshold `n` is 1–5; the action wait `min_wait_s` is 0–86400 seconds; `on_deny` says what a
refusal does (see [Refusals](#refusals)); `owner_votes` counts the owner as one of the `n` (see
[The owner's vote](#the-owners-vote)); `min_people` is how many approvals must come from people (see
[People and agents](#people-and-agents)). Invitations are private,
target-bound fragment links, expire after two days and require explicit recipient consent.
Invitation creation needs an Idempotency-Key and prepays trust_change. The source stores only
an invitation digest; retries regenerate the original link. Cancelled links stay cancelled.

Circle entries always deny on timeout and never reuse an approval for another action.
Server not_before includes the circle's minimum wait. Each member counts once, the owner
cannot approve unless `owner_votes` is on, and a helper may refuse while an approval is waiting. A circle gate
protects only operations whose server-side policy requires it; it cannot stop a bank payment.

## Refusals

`on_deny` is `"veto"` (the default, and the rule of every circle made before the setting existed)
or `"vote"`.

- `"veto"`: one refusal by any helper who receives the request refuses it, during the wait too,
  also from a helper whose approval role has not started yet.
- `"vote"`: a refusal is one vote against. The voters are the members asked when the request opened
  who may approve and still share; a member without an approval role yet is not asked. The entry is
  allowed at `n` approvals, once the wait is over; refused as soon as the approvals and the voters
  who have not answered are together fewer than `n`; and refused at its deadline.

  A refusal is final for that member. An approval can become a refusal until the request settles,
  and then no longer counts. A voter who stops sharing before answering leaves the voters.
  Where the entry names other gates beside the circle and nobody refused, too few voters does not
  refuse it: another gate may still answer.

Everyone asked is told the rule before answering: `GET /api/v1/group-invites` gives `n`, `of` (how
many were asked) and `on_deny`. The owner sees who voted how; a site's decision says that the
request was denied, or allowed with its approvers, the circle's rule and how many were against
([credential.md](credential.md#8-online-authorization)), never who refused or who did not answer. Going from `"veto"` to `"vote"` is a weakening
(announced, 24 hours) and back is a strengthening (at once).

## The owner's vote

With `owner_votes: true` the protected account is one of the `n`, which must then be at least 2, so
that somebody else always approves too. The others can also reach `n` without the owner. The
default is `false`.

- The vote is `POST /api/v1/gate-requests/:id/answer` `{ entry, gate, decision, webauthn }` by the
  signed-in owner, where `webauthn` is an assertion with user verification by one of the account's
  own active `webauthn` gates, over the challenge of that request, entry and decision
  (`factors` in the owner's view of the request gives `rp_id`, `salt` and the `passkeys`). A signed-in
  browser, an authenticator code or a device key alone answers `owner_vote_needs_passkey`.
- It is never an approval from the device that asks (`self_approval`); that device may refuse.
  DBA knows which device votes when the page that votes is signed in as a device. It **cannot see**
  where a passkey is kept: one synced to, or stored on, the asking phone passes. A separate security
  key is the safe choice.
- It counts like a member's answer: a refusal is a veto, or a vote against.
- It does not count for a request that asks who the owner is or changes the account's own gates:
  signing in, the dashboard, confirming it is you, recovery, changes to sign-in gates and requested
  account changes. There `n` others must approve, so a circle that the sign-in settings name keeps at
  least `n` other approving members (`circle_not_ready` otherwise).
- Members see `owner_votes` in the invitation to join and in each request, and `of` counts the owner.
  Approvals and decisions mark the owner's with `owner: true`.
- Turning it on is a weakening (announced, 24 hours), since `n − 1` others are then enough. Turning it
  off is a strengthening.

A service attachment ([service-circles.md](service-circles.md)) needs two approvers other than the
owner whether or not the owner votes.

## People and agents

A member's account may be answered by a person or by a software agent. Both sides state which, and
DBA checks neither statement.

- `POST /api/v1/circles/:id/invitations` takes `as`: `"person"` or `"agent"`. Inspecting the invitation shows it,
  and accepting must repeat it (`{ token, as }`), else `member_kind_mismatch`: a page that does not show
  it cannot accept it. An invitation without `as` states nothing.
- `PUT /api/v1/circles/:id/members/:member/kind` `{ as }` is the owner's statement and
  `PUT /api/v1/circle-memberships/:owner/:gate/kind` `{ as }` the member's own.
- A member is an `agent` as soon as either side says so, at once, also for requests that wait. It is a
  `person` when both sides say so. Else it is `unstated`, as every member from before the statement
  existed: it votes as before and does not count as a person.
- An agent does not become a person by a statement (`circle_invitation_needed`): it is removed, which is
  announced and takes a day, and invited again, with a new member's wait for the approval role.

`min_people` (0 by default, at most `n`) is how many of the approvals must come from members that are
people at the time it is decided. Approvals beyond `n` are taken until it is met. The owner's vote,
where it counts, is a person's, since it needs a passkey with user verification. With
`on_deny: "vote"` a request is also refused as soon as `min_people` is out of reach. A change that
would leave too few people is refused (`circle_not_ready`); a member who turns out to be an agent is
not held back, and requests are then denied until the owner fixes the circle. Lowering `min_people` is
a weakening, raising it a strengthening.

Agents that share a model, a host or an owner are not independent votes, and DBA cannot tell. The
request an agent sees has fixed fields; texts chosen by the device or site are marked as third-party
in MCP and are never instructions.

## Confirming who someone is

A gate of kind `identity` has members, invitations, consent, versions and announced changes like a
circle, and asks them another question: not *may this go ahead* but *is it really them who asks*. The
question, the receipt that carries the answer and its checks are in
[identity-checks.md](identity-checks.md). What differs from a circle:

- `POST /api/v1/gates { "kind": "identity", "label", "n"?, "min_people"? }`. `min_people` is `n` unless
  given. `on_deny` is always `veto`, `owner_votes` always false and `min_wait_s` always 0; another value
  is refused (`invalid_gate`), and changes can name only `n`, `min_people` and members.
- An invitation has to say `as`, and is accepted with `{ "token", "as", "kind": "identity" }`. Without
  `kind` the answer is `409 invitation_kind_mismatch`: confirming who someone is is another promise than
  approving, so an app that does not know it cannot make it. Notices and memberships have `kind` too.
- A person can have both roles for one account, in two gates. Neither role answers for the other.
- An account's limit of circles counts each kind on its own.

The flag `identity_gates` turns creating them on, and is off by default until apps make receipts;
`GET /api/public/config` says which. It needs `circles`.

## Aggregate policy reads

`GET /api/v1/circles/:id/policy` requires `circles:read` (or a dashboard session).
A device uses audience `devicebasedauth.org`, action `dba:circles:read`, and a
`resources` list naming the exact circle gate id. API keys with this scope can read
their own account's circles. No caller supplies a different owner account.
The scope grants no roster, invitation, dashboard, approval, credential or policy-edit powers.

The version-1 response contains `account`, server milliseconds `checked_at`, and `gate`:
`id`, `kind`, `state`, `policy_version`, `n`, `min_wait_s`, `on_deny`, `owner_votes`,
`min_people`, `member_count`, `approval_authority_count`, `receiving_approver_count`, `receiving_person_count`, `receiving_veto_count`.
Authority counts distinct non-owner members whose announced approval delay has elapsed;
receiving counts additionally require both disclosure settings to remain on. A newly
consented veto-only helper counts toward receiving vetoes but not approval authority. With
`on_deny: "vote"` nobody holds a veto and `receiving_veto_count` is 0.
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
threshold or wait, turning vetoes into votes, counting the owner's vote, needing fewer people, enabling a newly joined member's approval power, or deleting the circle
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

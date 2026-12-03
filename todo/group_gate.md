# The `group` gate: approvals by members of a vendor group (plan)

STATUS B17 VX7 (with B7's gate engine). Design and order of work for one gate kind, `group`, that
replaces the three separately named gates of the vendor plans (GitHub team, Entra group, Google
group): "this needs approval from any *n* members of team X". Written to be picked up cold; the
shared design it builds on is [vendor_integrations.md](vendor_integrations.md) §4 VX7, and the
gate engine is [done/additional_gates.md](../done/additional_gates.md) (B7).

## 1. What it is

A gate row on account A, `{ kind: "group", provider, org, group, n, exclude_owner, label }`,
used in grants and sign-in settings like any other gate (`require.gates`, `confirm`, sign-in
gates, audience policies naming kinds). A request entry that names it is satisfied when **n
distinct people** who are members of that group, each through **their own** devicebasedauth.org
account with a linked identity at that vendor, approve it.

It differs from every existing kind in one way: **the approvers are other accounts.** Every other
gate is answered by something A owns (A's browsers, A's devices, A's TOTP secret, A's webhook,
A's Duo user). That is what needs designing: who may be asked, how they are reached, what they
see, how their answer reaches A's request, who pays, and how it can't be used to spam people.

Examples:

- `hashbin:content:delete` on the release namespace needs 2 members of GitHub team `release`.
- Signing in to cronly as an admin needs 1 member of Entra group "SRE on call" to approve.
- A CI workload's credential for `subetha:publish` to `@acme/announcements` is confirmed every day
  by 1 member of Google group `comms`.

## 2. Decisions (built as proposed; §10 lists what the owner has not yet confirmed)

| # | Question | Proposal |
|---|----------|----------|
| 1 | Who are the approvers? | Members of the group in DBA's **roster** for it (§3), who have a DBA account with that vendor identity linked. People in the group with no DBA account cannot approve; the gate settings page shows how many members can. |
| 2 | What decides an entry? | **n distinct identities approve → allow. Any one member denies → deny** (a veto: a two-person rule where either person can stop it). A timeout settles by the entry's `on_timeout` as today; with `allow`, the gate is a veto window for the whole group. |
| 3 | Can A's owner be one of the n? | Not by default (`exclude_owner: true`): group gates exist for separation of duties. `false` allows it, e.g. "the owner or anyone in ops". The requesting device can never approve, as for every kind. |
| 4 | Who may create one? | Only an account whose own linked identity is a **live member** of that org (in the roster) when it creates the gate. So nobody can point a gate at a team they don't belong to and have DBA notify its members. |
| 5 | Which groups exist at all? | Only those an org admin made visible to DBA by the vendor's own consent: GitHub App installed with members read (GH1), Entra admin consent for group reads (MS1), Google Workspace admin domain-wide or Cloud Identity access (GO1). That consent is the org's opt-in. |
| 6 | How many people are notified? | All eligible members up to **25** per request; above that, a fresh random 25 each request, and the rest can still find it under Approvals → Group. |
| 7 | What does an approver see? | Who asks (A's owner, as A's own linked identity at the same vendor, e.g. "GitHub octocat"), the gate's label, and what the request is for (action, resource, audience, device name, coarse country), as the owner's approval page shows today. Nothing else of A's account. |
| 8 | What does A see of the approvers? | Each answer's vendor identity (provider, immutable id, display name), in the request, the decision log and the audit log. |
| 9 | What do audiences see? | `dba_gates` (sign-in) and confirmation `gates` gain `{ kind: "group", by: "answer", approvers: [{ provider, subject }] }`: immutable ids only, so a site can audit who approved without a lookup. |
| 10 | Who pays? | A, as for every gate: the `gate` price per request (existing, 22 µ$) plus a new **`group_invite`** price per notified approver (proposed below, §7). Answering is free for the approver. |

## 3. The roster

Approver lookup goes the other way from the membership cache built in VX7 (which, per account,
says what *its* identities belong to). A group gate needs "who is in group G", so it needs a
roster per group.

- **`RosterDO`**, one per `<provider>|<org>` (a GitHub organisation, an Entra tenant, a Google
  Workspace customer). It holds `{ group → { identity subject → { role?, as_of, expires_at } } }`
  plus `org` itself as the group `""`, bounded (10 000 identities per org, 1 000 groups).
- **Fed by the vendor adapters** (wave 2: GitHub `organization`/`membership`/`team` events and a
  daily reconcile; Graph change notifications on groups and a delta query; Google Directory
  `members.list` on a schedule). Until then, a local-only `POST /api/v1/dev/roster` feeds it for
  tests and samples, as `/api/v1/dev/memberships` does today.
- **One source of truth**: the roster becomes where membership facts land, and it writes the
  per-account membership records for members who are linked (registry `idn:` → account),
  replacing direct writes to `membership-set`. Offboarding (VX7) then starts from a roster change.
  This is the refactor of `recordMembership` in `src/services/identities.js`.
- **Eligible approvers of a gate**: the roster's live members of `group` (or of the org when
  `group` is absent), minus A when `exclude_owner`, mapped through the registry to accounts, minus
  accounts that muted A or turned group invites off (§6). Computed per request, so someone who left
  the team is never asked again.

The roster is reachable only by DBA itself: no route lists a group's members, to anyone. The gate
settings page sees counts ("12 members, 5 can approve with DBA"), not names.

## 4. Flow

```
 A's device ──/authorize──▶ A's AccountDO ──opens gate request (entry with group gate, n=2)
                                │
                                ├─ RosterDO(github|9919): eligible identities of team 4242
                                ├─ RegistryDO: identity → account (B, C, D …)
                                ├─ B, C, D AccountDOs: "group-invite" (a row each + push)
                                ▼
                 B's Approvals page / CLI / MCP lists the invite
                 B answers ──POST /api/v1/group-invites/:id/answer (B's session or device)
                                │
                 B's AccountDO checks its invite row, then the Worker calls
                 A's AccountDO "gate-group-answer" { request, entry, gate, approver, decision }
                                │
                 A re-checks: B's identity still linked to B (registry), still a live member
                 (RosterDO), not already counted, not A (if exclude_owner), not the requester
                                ▼
                 entry.gates[g].approvals += B; settles at n approvals or 1 deny
                 A tells the other invitees the request is settled (best effort)
```

### 4.1 Opening a request (A)

`openGateRequest` treats a `group` gate like a webhook gate: state `sent` when at least one
invite went out, `failed` when no eligible approver exists (then the entry waits for its timeout
like any unreachable gate, or denies at once when nothing at all can answer, as today's
`no_gate` rule says). Invites go out after the transaction, like webhook posts
(`deliverAsync`), so the decision isn't held up by fan-out. The request row records, per group
gate, the invited identities (for settle notices) and `approvals: []`.

### 4.2 The invite (B)

Each invitee account stores `ginv:<id>` `{ from_account, request, entry, gate, link, summary,
deadline, provider, identity }`, where `link` is a `dbag_`-style signed token naming A's request.
Invites are rate-limited per approver (30 per hour from all accounts, 10 per hour from one
account); beyond that the invite is dropped and A's request records `throttled`. B's browsers
and dashboard devices get a push notice ("octocat asks team release to approve
hashbin:content:delete on hashbin.org"); B's email only if B chose that level for group invites.
Invite rows end at the deadline (the alarm prunes them).

Routes on B (B's own access):

- `GET /api/v1/group-invites` (`approvals:read`, a new scope; dashboard sessions have it).
- `POST /api/v1/group-invites/:id/answer` `{ decision }` (`approvals:answer` from a device, or a
  session); a sign-in-like request (A signing in somewhere) also needs the number shown on A's
  sign-in page, as today's number matching does.
- `POST /api/v1/group-invites/mute` `{ account }` and a setting `group_invites: on|off`.

### 4.3 Counting the answer (A)

`answerRequest` gets a `group` branch: the answerer is `{ kind: "member", account, provider,
subject, display }`, never `owner` or `device` of A. A checks, in order: the gate still exists
and names that provider/org/group; the identity is linked to that account now (registry); it is a
live member now (RosterDO, one call); it was not counted already; it is not A's own identity
when `exclude_owner`; for a deny, nothing more. Then it appends to `approvals` (or sets the
entry's answer to deny) and the entry settles when `approvals.length ≥ n`. Two approvals from two
accounts with the same identity cannot happen (one identity, one account), so distinct identities
are distinct people as far as the vendor knows.

### 4.4 After settling

A posts "settled" to each invitee (best effort; the invite also ends at its deadline) so their
lists clear. Announcements to A's owner are as today (allow by timeout is announced and audited).
The answer record names the approvers for `dba_gates` and confirmation `gates` (decision 9).

## 5. Gate rows and validation

```json
{ "kind": "group", "label": "Release team", "provider": "github", "org": "9919", "group": "4242",
  "n": 2, "exclude_owner": true }
```

- `provider`: `github` | `entra` | `google` (the requirement names of §3.6a; `claude_org` and
  `openai_org` have no groups and no rosters, so not here).
- `org` / `group`: the same id forms as `require.github.org_id`/`team_id` etc. (evaluation.md
  §3.6a); `group` optional (any member of the org).
- `n`: 1–5. `exclude_owner`: boolean, default true.
- Creating one needs a recent sign-in (as every gate change), A's live membership in the org
  (decision 4), and an existing roster for the org (decision 5); it answers 409
  `roster_unavailable` with the consent the org admin has to give.
- `visibleGate` shows `provider`, `org`, `group`, `n`, `exclude_owner` and the counts; credentials
  carry the gate id and kind only, as today.
- `GATE_KINDS` gains `group` in all three verifiers (audience policies may name it), with vectors
  for a policy that accepts only `group` gates.

## 6. Abuse and privacy

- **No cold-calling**: only members may create a gate on their own group (decision 4); only
  org-consented groups have rosters (decision 5).
- **Fatigue**: per-approver invite limits (§4.2); the existing per-(device, gate) request limit;
  dedupe of waiting requests per subject; number matching for sign-in-like requests; mute and off.
- **No roster disclosure**: no route lists members; the settings page shows counts; an invite
  names the asker, not the other invitees. A sees only those who answered.
- **Stale membership**: re-checked at answer time (§4.3); a member removed after answering
  still counts for that request (it was true when they answered), which the audit row records.
- **Takeover of an approver's account** is bounded as for any DBA account (their own gates on
  their own sign-in); an org that wants more can require approvers' sessions to be gated (a later
  option, §10).
- Everything shown is escaped: device names, resources and display names are untrusted.

## 7. Money

Proposed operation `group_invite`, counted in `src/utils/cost-policy.js` and
`src/cost-counts.test.js`, priced to pass the floor rule:

| Cost per notified approver (worst case) | Count |
|------------------------------------------|-------|
| DO request to the approver's account, its invite row and its pruning delete | 1 DO request, 2 row writes |
| Push to up to 5 of the approver's browsers | 10 ms CPU |
| Settle notice back to the invite | 1 DO request, 1 row write |
| Registry and roster lookups, amortised per invite | ≤ 2 DO requests per request / invites |

Expected price around **8 µ$ per invite** (to be computed from `RATES`), so a request to 25
people costs 22 + 25 × 8 ≈ 222 µ$. Reserved at the maximum before fan-out, as everywhere;
an unpaid fan-out sends fewer invites rather than none, smallest first.

## 8. Spec and tools

- credential.md §8 (gates) and §9 (confirmations): the `group` kind and `approvers`.
- evaluation.md §3.8: `group` in the kinds a policy may list.
- spec/events.md: `gate.group_invite` and `gate.group_settled` for the approver's event feed.
- Dashboard: a "Group" gate form (provider, org and group chosen from the roster's groups A is in,
  by name, stored by id), an Approvals → Group tab, and the counts. CLI: `dba approvals` lists
  invites; `dba approvals allow <invite>`. MCP: the same tools as for approvals.

## 9. Order of work

| Step | Build | Needs |
|------|-------|-------|
| G1 | `RosterDO`, its dev feed, roster → per-account membership records (refactor of `recordMembership`), offboarding from roster changes | VX7 so far |
| G2 | Gate kind `group`: validation, creation rules (member, roster exists), `visibleGate`, `GATE_KINDS` in three verifiers + vectors | G1 |
| G3 | Invites: fan-out on open, invite rows, limits, mute/off, `GET/POST /api/v1/group-invites`, push notices | G2 |
| G4 | `answerRequest` group branch, n-of-m and veto, settle notices, `dba_gates`/confirmation `approvers` | G3 |
| G5 | `group_invite` operation and price (floor test, cost counts), docs, dashboard, CLI, MCP | G4; owner approves the price |
| G6 | Roster adapters per vendor (GitHub, Entra, Google) | each vendor's operator app (wave 2: GH1, MS1, GO1) |

G1–G5 are testable now with dev feeds and several local accounts (`alice` asks, `bob`, `carol`
and `dave` are the team), the same way the membership cache is.

## 10. Open questions for the owner

Built as proposed; the owner approved question 4 (30 µ$, in B7's gate prices) on 2026-11-29.

1. Veto (any deny denies) or "deny only when n approvals can no longer be reached"? Built: veto.
2. `exclude_owner` default true? Built: yes.
3. Fan-out cap of 25 with random sampling above it, or refuse groups above some size? Built: 25.
5. Should approvers have to pass their own sign-in gates to answer (`approver_gated: true`)?
   Proposed: later, as an option.
6. A group gate in the account's own sign-in gates? Built: no (risks locking A out).

## 11. Where it stands

G1–G6 are built; the owner approved `group_invite` at 30 µ$ and flag `group_gates` is on in
production.

- **G1** `RosterDO` (`src/durable-objects/roster-do.js`, `src/services/rosters.js`): every
  membership fact goes through the organisation's roster; the registry maps identity → rosters.
  Claude and OpenAI organisations get rosters too (group `""` only). Rosters are not pruned by an
  alarm; expired rows are ignored when read. Local feed: `POST /api/v1/dev/roster`.
- **G2** gate kind `group` in the three verifiers and vectors; `cleanGroupGate`/`createGate` in
  `src/durable-objects/gates.js`; refusals `roster_unavailable`, `unknown_group` (409),
  `not_a_member` (403). A group gate cannot be a dashboard sign-in gate (decision 6).
- **G3** invites (`src/durable-objects/account/group-invites.js`, `src/api/group-invites.js`):
  fan-out to at most 25 random members, 30 an hour (10 from one account), 200 live; mute and
  off. Delivery fails when nobody was invited or the asker is no longer a member.
- **G4** `POST /api/v1/group-invites/:id/answer`: identity and membership re-checked at answer
  time; any deny vetoes, `n` distinct approvals allow; `approvers` on decisions, ID tokens and
  confirmations (credential.md §9).
- **G5** `group_invite` charged per invite before fan-out; a short balance sends as many as it
  pays for. MCP `list_group_invites`/`answer_group_invite`, `dba approvals`, dashboard Group
  invites section and "Members of a group" gate form.
- **G6** daily roster syncs sharing `src/providers/platform/directory-sync.js` (3-day lapse,
  `directory_sync` 40 µ$ plus `directory_fact` 25 µ$ per fact): Google Directory on a workspace
  link (flag `google_directory`), Entra groups on an Azure graph link (`entra_directory`; daily
  read, not change notifications; guests skipped), GitHub organisation and teams on an
  installation (`github_directory`, plus GH7 webhooks). Dashboard sync panel on Provider links.
  The three directory flags are on in local dev only.

**Left**: live checks against real Google, Entra and GitHub ([live-checks.md](../docs/ops/live-checks.md));
email notices for invites; `gate.group_invite`/`gate.group_settled` events in spec/events.md; a
"can approve with DBA" count on the gate (it shows known members only).

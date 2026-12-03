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

## 2. Decisions proposed (owner to confirm; listed again in §10)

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

1. Veto (any deny denies) or "deny only when n approvals can no longer be reached"? Proposed: veto.
2. `exclude_owner` default true? Proposed: yes.
3. Fan-out cap of 25 with random sampling above it? Or refuse groups larger than some size?
4. The `group_invite` price (§7), and whether D37's family table should hold it (it is a gate
   price, B7's family, not a vendor operation, so proposed: B7's table).
5. Should approvers' own sessions have to pass their own sign-in gates to answer (a per-gate
   `approver_gated: true`)? Proposed: later, as an option.
6. Should a group gate be allowed in the account's own sign-in gates (A cannot sign in to DBA
   without a teammate)? Proposed: no at first; it risks locking A out when the team is away.

## 11. Progress

- **2026-11-29, G1.** `src/durable-objects/roster-do.js` (binding `ROSTERS`, migration `v2`),
  `src/services/rosters.js`, tests `src/durable-objects/roster-do.test.js` and
  `src/rosters.test.js`. Every membership fact now goes through the organisation's roster
  (`recordMembership` moved to `src/services/rosters.js`); a linked member's account gets its
  record from there, the registry keeps identity → rosters (`idr:`), and linking an identity seeds
  its records from the rosters that already know it. A role change replaces the record under the
  old role and counts as a loss for offboarding. The local feed is `POST /api/v1/dev/roster`
  (it replaces `/api/v1/dev/memberships`). Decisions: Claude and OpenAI organisations get rosters
  too (group `""` only), so there is one path for every provider; an Entra fact must name the
  identity's own tenant; rosters are not pruned by an alarm (expired rows are ignored when read
  and replaced when written; the bounds count them until then). **Ops**: add the `RosterDO`
  namespace id to `COST_SAFETY_DO_NAMESPACES` once the deploy has created it.
- **2026-11-29, G2.** `group` is in `GATE_KINDS` in the three verifiers, with vectors for an
  audience that accepts only group gates. `cleanGroupGate` and `createGate` in
  `src/durable-objects/gates.js` (provider github/entra/google, org and group in the
  `require.<provider>` id forms, `n` 1–5 default 1, `exclude_owner` default true); the route
  (`src/api/gates.js`) refuses `roster_unavailable` (409, naming the consent the org admin gives)
  and `unknown_group` (409, a group with no known member), and the account refuses
  `not_a_member` (403) unless one of its live membership records is of that org. `GET
  /api/v1/gates` adds each group gate's roster `members` count (unbilled, like the rest of the
  route: at most 20 roster reads). `answerRequest` now refuses any kind it has no branch for, so a
  group gate cannot be answered by the owner or anyone else before G4. **Group gates are
  creatable only where `ENVIRONMENT` is `local`** (`groupGatesAvailable`) until G4 counts
  members' answers; G4 removes that. Tests: `src/group-gates.test.js`.
- **2026-11-29, G3.** `src/durable-objects/account/group-invites.js` (both halves, mixed into
  AccountDO), `src/api/group-invites.js`, registry op `identity-accounts` (one call maps a
  roster's identities to accounts), tests `src/group-invites.test.js`. After the decision answers,
  `deliverAsync` fans out: roster members → accounts, one per account, minus A when
  `exclude_owner`, a random 25; each invitee's account drops the invite when invites are off, A is
  muted, the identity was unlinked, or the rate limit (30 an hour, 10 from one account) or 200 live
  invites is reached, and otherwise stores `ginv:<id>` and pushes a notice. The gate's delivery
  turns `failed` when nobody was invited, or when **A itself is no longer a live member of the
  org** (an ex-member cannot keep asking its people). The invitees are kept on A's request row for
  G4 and never shown to A. Routes (signed-in owner only; device, CLI and MCP access with G5):
  `GET /api/v1/group-invites`, `POST …/settings { enabled }`, `POST …/:id/mute`,
  `DELETE …/mutes/:id`; muting also deletes that asker's waiting invites, off deletes all.
  Decision 6 is applied: a group gate cannot be in the dashboard's own sign-in gate (`invalid_gates`).
  The fan-out is not charged beyond the `gate` price until G5's `group_invite` price; group gates
  stay local only. Email notices for invites are left for G5.
- **2026-11-29, G4.** `POST /api/v1/group-invites/:id/answer { decision, number? }` on the
  invited account: the Worker re-checks the identity is still linked to that account (registry)
  and still a live member of the group (roster), then relays it to the asking account
  (`group-answer`), whose `answerRequest` branch (`answerAsMember` in gate-requests.js) checks the
  member was invited, has not answered, and is not the owner when `exclude_owner`. Any deny
  settles the entry (veto, decision 1 as proposed); `n` distinct approvals allow it. Sign-in-like
  requests need the number, as for other approvers. Once settled, every invitee's invite is
  deleted (best effort; invites also end at the deadline); a request settled another way leaves
  invites until the deadline, and answering one then gets `request_settled`. A sees approvals by
  vendor identity on the request; decisions, ID tokens (`dba_gates`) and confirmations carry
  `approvers: [{ provider, subject }]` (credential.md §9). Tests: `src/group-answers.test.js`.
  **Changed from G2's note**: group gates stay local only until G5, because fanning out invites
  in production unpriced would cost more than the `gate` price covers.
- **2026-11-29, G5.** Operation `group_invite` (src/utils/cost-policy.js; measured in
  `src/group-costs.test.js`, which also meters `ROSTERS` now): worst case 18 µ$ per invite, floor
  and **proposed price 30 µ$** (§7's estimate of 8 µ$ left out the rows of a member's answer,
  which dominate). Charged per invite before fan-out (`chargeInvites`): a balance short of all of
  them sends as many as it pays for, and none marks the gate `failed` (reason `unpaid`).
  Production is held by the shared flag **`group_gates`** (default off, on locally); turning it on
  (`PROVIDER_FLAGS`) is the owner's approval of the price (§10 question 4). Listing and answering
  invites are open to a device holding `dba:approvals:answer` (its description now says so; the
  registry keeps the old text until its next action change, as seeding adds actions only);
  settings and mutes stay with the signed-in owner. MCP tools `list_group_invites` and
  `answer_group_invite`; `dba approvals` lists invites and answers `ginv_…` ids; dashboard:
  a Group invites section on Approvals (approve, deny, mute, number prompt for sign-ins, on/off)
  and a "Members of a group" gate form on Gates that picks from the account's own memberships
  (`frontend/js/dashboard-group-gates.js`), checked in the browser against `dev:local`.
  Not done: email notices for invites; spec/events.md events (`gate.group_invite`,
  `gate.group_settled`); the "can approve with DBA" count on the gate (shows known members only).
- **2026-11-29.** The owner approved `group_invite` at 30 µ$ (§10 question 4); `group_gates` now
  defaults on, so group gates are available in production (`{"group_gates":false}` in
  `DBA_PROVIDER_FLAGS` turns them off). Until G6, production rosters are empty (no adapter feeds
  them and the dev route is local only), so creating one answers `roster_unavailable`.
- **2026-12-03 (G6, Google).** Google rosters come from a Directory sync on a workspace link
  (`src/providers/platform/directory-google.js`, flag `google_directory`): `PUT
  /api/v1/google/directory/<link>` names a Groups Reader admin and up to ten groups, and each day
  the link's ProviderDO alarm reads their members (nested ones included) as that admin by
  delegation and writes what changed into `google|<customer id>` through `recordMembership`.
  Organisation facts are the link's domain users seen in a synced group; leaving a group or
  suspension is written at once, other facts live 3 days and are rewritten every other day, so a
  stopped sync lapses rather than revoking in bulk. Each run is charged `directory_sync` (40 µ$)
  plus `directory_fact` (25 µ$) per fact, before it writes. Not tried against real Google
  (`docs/ops/live-checks.md` §2.1c). GitHub's GH7 webhook adapter feeds rosters already (no daily
  reconcile yet).
- **2026-12-03 (G6, Entra).** Entra rosters come from a Graph sync on an Azure link of kind
  `graph` (`src/providers/platform/directory-entra.js`, flag `entra_directory`): `PUT
  /api/v1/microsoft/directory/<link>` names up to ten group object ids, and each day the link's
  ProviderDO alarm (`microsoft:link:<id>`) reads their transitive user members with an app-only
  token (AccountDO `app-token`; the app needs `GroupMember.Read.All` with admin consent) into
  `entra|<tenant id>`. The Google sync's core moved to `directory-sync.js`, so both share the
  diff, the 3-day lapse, the batches and the prices. **Decisions:** a daily read rather than Graph
  change notifications and a delta query (one code path, no subscription to renew; a removal shows
  within a day); a tenant link rather than the operator app MS1, which waits on D32; guests
  (`userType` Guest) are skipped, since their object id here is not the one they sign in with; a
  disabled account (`accountEnabled` false) is written out at once. Not tried against real Entra
  (`docs/ops/live-checks.md` §2.2a).
- **Dashboard group sync panel (2026-12-03).** A Google workspace link's or an Azure graph link's
  card on the Provider links page has a group sync panel (`frontend/js/dashboard-directory.js`,
  with the pure parts in `directory-form.js`): it loads the sync's state when opened, shows
  counts only, and starts, changes or stops the sync once the link is verified. The
  `google_directory` and `entra_directory` flags are now on in local dev only.
- **GitHub reconcile (2026-12-03, G6).** GitHub rosters are now also read daily
  (`src/providers/platform/directory-github.js`, flag `github_directory`): `PUT
  /api/v1/github/directory/<installation id>` by an account that connected an organisation
  installation with Members (read), naming up to ten team slugs; the installation's ProviderDO
  alarm reads the organisation's members (owners as `admin`) and the teams with a `members: read`
  installation token into `github|<org id>`, at the Google/Entra prices. It seeds an organisation
  installed before anyone joined or left and repairs missed webhooks; webhook facts now live 3
  days like the reconcile's. Not tried against real GitHub (live-checks "GitHub membership
  reconcile").
- **Next**: G6 is built for all three vendors; what is left is live checks and the ops items.

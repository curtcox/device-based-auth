# Several approvers, and identity confirmed by more than one party (plan)

Status: **built 2026-12-27.** Task `^multi-party`; each part below names its task. `identity` gates stay off
(flag `identity_gates`) until P2PMFA makes the receipt of §7. The rules in force are in `spec/`. It extends circles
([spec/circles.md](../spec/circles.md), [p2pmfa_circle.md](../todo/p2pmfa_circle.md)) and the gate engine
([additional_gates.md](additional_gates.md)); [group_gate.md](../todo/group_gate.md) shares its answers.
§11 holds the owner's answers to its open questions.

## 1. What the owner asked for

An action that needs several named people, in three forms, each an option:

| Form | Example | How |
|------|---------|-----|
| A. *k* of *n* others **and** the owner | 3 of 4 named approvers plus the owner's passkey for `example:records:delete` | Two gate entries: the circle, and the owner's passkey. A grant can say this today; §5 lets a **site** demand it |
| B. The same, where one refusal is enough | As A, and any of the 4 can stop it | `on_deny: "veto"`, which is how circles work today (§4) |
| C. *k* of *n*, the owner being one of the *n* | Any 3 of these 5, me included | `owner_votes` on the circle (§4) |

And confirming *who someone is* by more than one party, which is a different question with a different list of
people (§7).

Rules that hold for every part:

1. **Everything denies on timeout.** An entry with a circle or identity gate denies whatever its `on_timeout`
   says, as circles do today, and an approver who cannot be reached counts as silence, never as a yes.
2. **Nobody approves their own request.** Not the requesting device, and not its account, except the owner's
   one vote in form C under the conditions of §4.
3. **A weakening is announced and waits 24 hours** (`CIRCLE_LIMITS.weakeningMs`); a strengthening applies at
   once. Each part below says which is which. One change never mixes the two.
4. **A change of rule ends what is waiting.** Raising `policy_version` already denies open requests
   (`circle_changed`); every new setting takes part in it.
5. **Money:** no new price. A circle costs `gate` plus `group_invite` per member asked, a change costs
   `trust_change` plus its notices, a decision `decision`. A part that adds work re-measures its operation in
   `src/cost-counts.test.js`; a price that then fails the floor goes to the owner first.

## 2. What is there today

- One circle per account (`circle_exists`), up to 25 members, a threshold `n` of 1–5, a minimum wait, one
  pending change.
- A gate entry is an OR of gates (`any`); the entries of a grant (1–3) are an AND. Grants name gates **by
  id**.
- One refusal settles a circle or group entry (`answerAsMember` in `src/durable-objects/gate-requests.js`).
- A site's action policy is `{ require, kinds, fail_open }`. It is met when **one** entry's gates are all of
  listed kinds, so a site that lists `circle` accepts a circle of one person with a threshold of 1.
- A decision's `gates` says `kind`, `by` and the approvers' ids, not which gate or what its rule was.
- Members answer from a signed-in browser or a device holding `dba:approvals:answer`. API keys are refused,
  but the device may be an agent, and nothing says so.

## 3. Versions: how an old party refuses what it does not know

**Grants do not change.** They name gate ids, and what a gate demands lives at devicebasedauth.org, which is
the only party that decides gates. So no part needs grant vocabulary 3, and no credential has to be issued
again. Keep it that way: a new member in a gate entry would need `ver` 3 in three verifiers, for a rule they
cannot check.

What does change, and what an older party does with it:

| Change | Read by | An older one |
|--------|---------|--------------|
| `gates.all` in an action's policy (§5) | Evaluators, in three languages | Reads only `require` and `kinds`. The catalog therefore serves `require: true, kinds: []` beside `all`: offline the grant is online-only, and online no kind is in an empty list, so it answers `gate_required`. It refuses; it never ignores. A vector holds this for each port |
| `extra_gates` in `POST /api/v1/authorize` (§8) | The service | Ignores unknown fields. The answer therefore echoes `extra_gates`, and the client (`verifyOnline`) treats an allow without the echo as `extra_gates_unsupported` and denies |
| New fields in a decision's `gates` (§6) | Sites | Ignores them. They say more about an allow, and never turn one into something else |
| Gate kind `identity` (§7) | Evaluators see kinds as text | An unknown kind meets only a policy that lists it or lists none. One that lists none asks for *a* gate, which it gets |
| Members' `as`, `on_deny`, `owner_votes` | Dashboard, CLI, MCP | Shown as they are; an older CLI prints the circle without them. Changes carry the policy version, so an old client cannot reset a field it does not know: a change names only what it changes |

## 4. Circles: more than one, votes, the owner's vote, agents

A circle gains these settings. Existing circles keep today's meaning by default.

```json
{ "kind": "circle", "label": "Records", "n": 3, "min_wait_s": 300,
  "on_deny": "veto", "owner_votes": false, "min_people": 0 }
```

### More than one circle (`^mp-circles`)

- Up to **8** live circles for each account. `circle_exists` becomes `circle_limit`. Rows and routes already
  carry the gate's id; what assumes one circle is `createGate`, and the dashboard's Circle page, which gets a
  list.
- Each circle has its own members, invitations, version, pending change and 24-hour clock. A person may be in
  several, with separate consent for each.
- **A weaker circle cannot stand in for another**, because every reference is to one id or to a minimum:
  - a grant and a service binding name one gate id;
  - replacing circle A by circle B in the sign-in settings already counts as loosening, since an entry's gates
    must be among those it had, and needs approval by the current gates. Add a test with two circles;
  - a site's policy names kinds, so it needs the minimums of §5. Until a site sets them, two circles are no
    weaker than today's one, whose threshold its owner could also choose freely.
- Deleting a circle removes references to that circle only (`withoutGate` takes an id already).

### Votes (`^mp-votes`)

`on_deny: "veto"` (default) or `"vote"`. With `vote`, a refusal is one vote against. The voters are the
members asked when the request opened who may approve and still share. The entry is refused as soon as
`approvals + voters who have not answered < n`, allowed at `n` approvals after the minimum wait, and denied at
its deadline.

- A refusal is final for that member. An approval can still become a refusal until the request settles, as a
  veto can today during the wait; the approval is then taken off the count.
- A member who stops sharing or is removed leaves the voters. If `n` can then not be reached, it is refused.
- A member who may not approve yet (the 24 hours after joining) can veto in `veto` mode and has no vote in
  `vote` mode.
- Everybody asked sees the rule before answering: "One refusal stops this" or "This needs 3 of 4".
- `veto → vote` weakens. `vote → veto` strengthens.

### The owner's vote (`^mp-owner-vote`)

`owner_votes: true` counts the owner as one of the `n`. The remaining `n − 1` must still be other accounts,
and `n` is at least 2.

- The vote is a WebAuthn assertion by one of the account's `webauthn` gates with user verification, over the
  challenge the approval page already uses. A signed-in browser, a TOTP code or a device key is not enough
  (`owner_vote_needs_passkey`).
- It never comes from the requesting device: the page that takes it proves its own DBA device, when it has
  one, and a match is `self_approval`. **What this cannot see:** a passkey that is synced to, or kept on, the
  requesting phone. The docs say so and recommend a separate security key.
- It does not count for requests that ask who the owner is (`SIGN_IN_LIKE`: sign-in, dashboard,
  re-verification, recovery) or for a change of the owner's own gates. There the owner's identity is what is
  in doubt.
- Turning it on weakens, since `n − 1` others are then enough. The confirmation says: "The others can also
  reach 3 without you." Turning it off strengthens.

### Agents as members (`^mp-agent-members`)

Each member is recorded as `person` or `agent`. The invitation says which, the recipient accepts exactly that,
and either side can later change `person` to `agent` at once (it only takes away). `agent` to `person` needs a
new invitation and gets the 24 hours.

- Members from before this have accepted neither, so they are `unstated`: they vote as before and do not count
  as people. The dashboard asks both sides to confirm.
- `min_people` (0 to `n`) is how many of the approvals must come from `person` members. Lowering it weakens.
  With `owner_votes` the owner counts as a person, because the vote needs a passkey with user verification.
- In `vote` mode a request is also refused when `min_people` can no longer be reached.
- Agents get the request as fixed fields and never as instructions, with the texts chosen by the site or
  device marked `thirdParty` in MCP, as the group invite tool does now.
- `src/api/group-invites.js` says that an approver is a person; its comment and the docs change with this.
- The docs say: agents that share a model, a host or an owner are not independent votes, and DBA cannot tell.
  `as` is what two accounts stated to each other, not something DBA checked.

## 5. A site's policy asks for each of several things (`^mp-policy-all`)

```json
{ "action": "example:records:delete", "description": "Delete a record",
  "gates": { "require": true, "kinds": [], "fail_open": false,
    "all": [ { "kinds": ["webauthn"] },
             { "kinds": ["circle"], "approvals": 3, "people": 2, "min_wait_s": 300, "others_only": true } ] } }
```

- `all` has 1–3 requirements. Each must be met by a **different** entry of the grant. An entry meets one when
  **every** gate in its `any` does, since any of them may be the one that answers. With at most 3 of each,
  trying every order (6) is enough; entries that share a gate count as one, since that gate could answer both; taking the first match is wrong when one entry could meet two
  requirements, so a vector covers that.
- In a requirement: `kinds` (needed), `approvals` (a circle's or group's `n` is at least this), `people` (its
  `min_people`), `min_wait_s`, and `others_only` (not a circle with `owner_votes`). A gate of a kind that has
  no such number counts as `approvals: 1`, `people: 0`.
- The site writes `all`; DBA adds `require: true` and `kinds: []` itself, and refuses `all` with a non-empty
  `kinds`.
- The evaluator gets `context.gates`, `{ <id>: { kind, approvals, people, min_wait_s, owner_votes } }`, as
  well as `gate_kinds`. Refusal: `gate_required`, with the index of the first requirement that is not met in
  the online answer, so that the approval page can say what to add. `meetsPolicy` in the account object goes
  through the same function from `packages/verify`, not a second copy.
- The numbers are read when the decision is made, from the policy in force then. A circle weakened yesterday
  stops meeting the policy today.
- Account owners can add entries and never remove a requirement, as now. The approval page shows the site's
  requirements and offers the gates that meet each.
- Work: the evaluator in JS, Python and Go, `spec/evaluation.md` §3.8, vectors (old form, `all`, distinct
  entries, `kinds: []` read by the old rule), the catalog check in `src/api/audiences.js`, the CLI's audience
  plan, MCP. It changes `packages/verify`, so it is a release.

## 6. What a decision says (`^mp-decision-evidence`)

Each item of `gates` in an allowed online decision gains `gate`, `rule` and, for each approver, `as`:

```json
{ "kind": "circle", "by": "answer", "gate": "gate_9fK2mQ7x",
  "rule": { "approvals": 3, "of": 4, "on_deny": "vote", "people": 2, "min_wait_s": 300, "owner_votes": false, "version": 7 },
  "approvers": [ { "provider": "dba", "subject": "acct_…", "as": "person" } ],
  "against": 1, "opened_at": 1798200000, "settled_at": 1798200400 }
```

- `rule` is the one the request was opened and settled under (a change in between denies it).
- Never sent: labels, the members who were asked and did not answer, who voted against, contact details,
  pending changes.
- Only the site that asked for the decision gets it, in that answer. Confirmations and ID tokens keep the
  short form, because they are kept and passed on.
- `requirement` names the policy requirement or extra gate (§8) an entry met, so that a site need not work it
  out.
- The verifier passes it on as it is; the shape goes in `spec/credential.md` §8 and the conformance suite.

## 7. Confirming who someone is (`^mp-identity-gate`)

Approving *what* is done and confirming *who* asks are different questions. A new gate kind, `identity`, has
its own list of members, built on the circle's rows, invitations, consent, versions and announced changes,
with `n` 1–5 and no `owner_votes`. A member of a circle is not a confirmer until they accept that too, and an
answer to one never counts for the other.

- **The question** names the person, the exact request (the same digest that a gate request is bound to) and a
  word code: four words from a fixed list, drawn at random for the request. The person who asks sees
  the same words. The confirmer has to hear them from that person, in person or on a call the *confirmer*
  placed to a number they already had.
- **The answers:** "I checked, it is them", with `method` `in_person` or `call_back`; "Not them"; "Something
  is wrong". The last two both refuse at once, whatever `on_deny` says, and the owner's other devices get a
  security notice.
- **How long it holds:** one request, never reused (`gates_reuse_s` does not apply), and an answer older than
  10 minutes when the last entry settles has expired (`identity_check_expired`): ask again.
- **In the decision:** `{ "kind": "identity", "checked": [ { "method": "call_back", "at": … } ], … }`, so a
  site can tell a check from an approval. A policy asks for it with `{ "kinds": ["identity"], "approvals": 2
  }`.
- **The receipt** is a statement signed by the confirmer's device (`dba-statement+jwt`,
  [spec/credential.md](../spec/credential.md) §10) with `question`, `method`, `at` and the request's digest.
  P2PMFA makes it (`^identity-receipt` there). Its spec says that today's signed yes is not a gate answer, so
  this is a new, versioned payload that P2PMFA adopts, and DBA takes the answer only with it. The format is
  defined here, in [spec/identity-checks.md](../spec/identity-checks.md) (owner decision 2026-12-27).
- An agent can be a confirmer only where the owner allows it (`min_people` defaults to `n` here), and never
  with `in_person`.

## 8. More proof for one request (`^mp-extra-gates`)

```json
{ "audience": "example.org", "action": "example:records:delete", "…": "…",
  "extra_gates": [ { "kinds": ["identity"], "approvals": 1 } ] }
```

- 1–2 requirements in the form of §5. The site names kinds and numbers, never the account's gate ids, which it
  does not know.
- They only **add** to the grant's and the policy's entries. A requirement that an entry of the grant already
  meets adds nothing; for each other one DBA adds an entry of up to 5 of the account's gates that meet it.
  None: the decision is refused with `extra_gate_missing` and `missing: [index]`, and nobody is asked.
- **Nothing under way is reset.** Each extra requirement is a gate request of its own beside the grant's, with
  its own deadline (as built; joining the waiting request would have given one request two payers). Approvals,
  waits and deadlines stay, an approval that came first is kept until the others can arrive, and all are spent
  only when all allow. Once added they stand for the life of that request, so asking again without them does
  not drop them.
- `extra_gates` must be the site's own words, never copied from what the device sent. `verifyOnline(request, {
  extraGates })` takes it from code.
- **Who pays:** the site. The account's owner agreed to the gates in its grants, not to what a site adds, and
  could otherwise be made to pay by a site that always asks. Today gates are charged to the credential's
  account, so this is a new charge path, reserved at its maximum before anyone is asked. The limit of 10 gate
  requests an hour for each device and gate applies too.
- The answer echoes `extra_gates` (§3).

## 9. Signed evidence from a webhook gate (`^mp-gate-evidence`)

A webhook gate's answer may carry `evidence`: up to 2 compact JWS, 4 KiB each, which reach the site unchanged
in that entry of the decision.

- `typ: dba-gate-evidence+jwt`; claims `kind` (`place`, …), `sub` (the device it is about), `method`, `iat`,
  `exp`, `strength` (`low`, `medium`, `high`, as the witness states it) and `req`, the gate request's id. No
  other claims: raw audio, pictures and coordinates have nowhere to go.
- DBA checks the signature with the gate's own registered key, `req`, `iat` and `exp`, and the size, and
  refuses the whole answer otherwise (`invalid_evidence`). It does not judge what is stated, and the docs say
  so. The site checks the signature again with a key it already trusts: DBA is only the carrier.
- The callback's limit rises from 8 KiB to 12 KiB. The evidence is deleted with the request; it is not in the
  audit log, which keeps its digest.
- First user: a witness device at a known place (notjustme.us `^place-proof`).

## 10. What can go wrong

| Case | What happens | Test (`^mp-abuse-tests`) |
|------|--------------|------|
| Approvers out of reach | Silence; denied at the deadline. The owner sees that nobody could be reached | A circle with every push failing |
| Two accounts under one owner | Two votes. DBA cannot know; consent, `as` and the member list are what the owner has. The docs say so. (One vendor identity can be linked to one account only) | The invitation names the account, and only that account can use it |
| One approver answers twice | `already_answered`; from two devices it is still one account | Two devices of one account at the same moment |
| An answer replayed on a changed request | Bound to the request's id, digest and rule version | Change the body, the resource and the version in turn |
| The owner's account is taken over | The thief can announce a weaker circle, not have it before 24 hours; members are told and the owner's devices can cancel | Each new setting, plus a second circle and a new gate in the sign-in settings |
| A thief makes a new circle of their own accounts | It meets nothing that names the old id. A site's policy accepts it if the numbers fit, so a site that needs *these* people uses a service binding ([spec/service-circles.md](../spec/service-circles.md)) | Policy with minimums against a fresh circle |
| The site's policy changes while a request waits | Judged by the policy in force at the decision | Raise `approvals` in between |
| An agent is talked into approving by text in the request | Such text is marked as third-party and `min_people` keeps a person in it; it can still happen, and the docs say so | The MCP answer marks each such field |
| The words are read to the wrong person | "Not them" stops it; the page tells the confirmer to place the call | Page text has a browser test |
| A site asks for extra gates to run up costs | It pays | Balance of each side afterwards |
| Members leave until `n` cannot be met | A change that would do it is refused (`circle_not_ready`); a member who stops sharing makes requests deny until the owner fixes it | Existing, for each circle |

## 11. Questions for the owner

**Answered 2026-12-25: the owner accepted every assumed answer** (`^mp-answers`).

1. **How many circles for each account?** Assumed 8. Each can hold 25 members and has its own notices, so more
   costs storage that nobody pays for.
2. **Should the threshold go above 5?** Assumed no. Every current example fits, and a request asks up to 25
   people anyway.
3. **Who pays for a site's extra gates?** Assumed the site (§8). The other choice, the account, needs no new
   charge path but lets a site spend an owner's balance.
4. **Should a site keep seeing approvers' DBA account ids?** Assumed yes, as today. The other choice is an id
   for each site, so that two sites cannot compare who approved; it would change what decisions say now.
5. **Do members from before `person` and `agent` count as people?** Assumed no, until both sides have said so
   (§4). It changes nothing for circles that do not set `min_people`.
6. **Is 10 minutes right for an identity check?** Assumed yes: long enough for a call, too short to be
   collected ahead.

## 12. Order of work

1. `^mp-circles`: everything after it needs more than one list of people.
2. `^mp-votes`, then `^mp-owner-vote` and `^mp-agent-members`: one setting each, sharing the change and
   version code. Extend `cleanCircleChange` with a table of settings and which direction weakens, before
   adding the first, rather than a branch for each.
3. `^mp-policy-all`, with a release of the verifiers.
4. `^mp-decision-evidence`: small, and what a site needs to check the rest.
5. `^mp-identity-gate`, with the receipt defined here for P2PMFA to adopt.
6. `^mp-extra-gates`, `^mp-gate-evidence`: independent of each other.
7. `^mp-abuse-tests`: each part brings its own rows of §10; this task is the end-to-end pass over the joined
   stack.

Each part changes the API, the dashboard, the CLI and MCP, the specs and `frontend/docs/gates.html`, and is
switched by the `circles` flag it extends (`identity` gets its own flag, off until P2PMFA uses it).

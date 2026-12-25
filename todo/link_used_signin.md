# Link a sign-in that already has an account of its own

Status: **designed 2026-12-24, not built; waits for the owner's answer to §4.** Written to be picked up
cold. Task: `^md-link-used-signin` in [TASKS.md](../TASKS.md), part of `^multi-device`.

## 1. The problem

A person's real account is **A**. Their Google or GitHub sign-in opens another one, **B**, because it was
used once by mistake. They want that sign-in to open A. `POST /api/v1/account/clerk-link` refuses with
`clerk_user_has_account` as soon as B has a balance, any ledger row, or a credential or API key, live or not
(`op_clerk_history`). Since `^md-ask-first` a sign-in no longer opens an account by itself, so new cases are
rarer; the people who have B already are not helped by that.

## 2. What cannot be done

**B is not merged into A.** Credentials are signed with B's id, sites know the person as B, and money is held
in tally for B. Moving any of it would rewrite records other services rely on. So only the sign-in moves, and
B stays the account it is, reached by its other ways in.

## 3. The design

1. **From A**, with a recent sign-in, as today: Account, "Add a Google or GitHub sign-in", choose it.
2. **Proof of control of B.** The session token must be a sign-in to B from the last ten minutes (`fva`), not
   only a valid one. If B's dashboard has a sign-in gate, that session must have passed it; otherwise the
   answer names B's dashboard as the place to do so. Neither side's check is loosened.
3. **What B keeps** is shown before anything changes: its id, balance, live devices, keys and registered
   sites, and how it can still be opened. The person presses once more.
4. **B needs another way in**, by the rule unlinking already uses (`otherWayIn`: a dashboard device, recovery
   codes, a passkey or device gate, or an address verified here), unless it holds nothing that matters. "Nothing"
   is judged by `keepsOpen` in `account/dormancy.js`, which keeps any kind of record it does not know.
5. **Both accounts are told** by security email and push, and both write it to their audit trail.
6. **Undo:** unlinking the sign-in from A gives it back to B, because B's own record still exists.

The order of writes stays the one in `src/api/clerk-link.js`: A first, then B, then Clerk, so a failure in the
middle leaves a sign-in that opens nothing new and can be linked again.

Build `^md-several-signins` first: A may have a sign-in already, and one account holds only one today.

Tests: a used B with and without another way in; an old session token; B's sign-in gate; both audit entries
and notices; the undo; Clerk failing between the writes; and the page, at phone width, for each answer.

## 4. For the owner to decide

What must be true of B before its sign-in may leave it?

- **It keeps another way in (proposed).** Money and devices stay in B, usable from them. The page says so.
- **It is empty.** Simpler to explain, but the person must first spend or move the balance and revoke every
  device, which is most of the work they came to avoid.

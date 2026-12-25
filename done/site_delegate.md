# Run a site from another of its owner's accounts

Status: **built 2026-12-24 as option 2**, which the owner approved as proposed: no settings changes, a
7-day wait, one delegate per site. How to use it: [the docs](../frontend/docs/staging.html). Task:
`^site-delegate`, from [owner_requests.md](../todo/owner_requests.md).

Online decisions, events and changes for a site need the account that owns it. An owner who now
works from another account has to sign in to the old one for each. Two ways out: move the site to
the other account, or name that account as one that may act for the site.

## What a takeover does today

`dba audiences takeover SITE`, then `--allow` from the owning account, **does not cover the built-in
sites**. `askable` in `src/durable-objects/registry/takeovers.js` refuses any record with
`first_party` (403 `takeover_refused`), and both asking and moving go through it, so an owner's
consent does not help. Their owner is `OPERATOR_ACCOUNT`, written into the record once, when the
registry first adds the site (`seed` in `src/durable-objects/registry-do.js`). Changing the setting
later moves no site that is already registered.

It does cover every other site. `--allow` skips the 7-day wait, and the new account proves the
domain twice. The site keeps its name, namespace, catalog and settings.

## What follows the owner

| Thing | Today | After a takeover |
|---|---|---|
| Online decisions (`/authorize`), circle bindings, event tokens and receipts | Only the owner's keys and devices; the calling account pays | The old account's keys answer 403 at once; the new account's must be in place |
| API keys | Belong to an account, not a site | Not moved. Make new ones in the new account and replace them on the server; a key limited to the site stops being useful |
| Changes to the site's settings, address lists | Only the owner | Settings move; address lists are removed |
| Revocation webhook, server keys, account-change events | On the site's record | Removed: set them again. Until then the site hears of no revocation |
| Listed issuing accounts (`grantable_by`), redirect URIs on other hosts | On the site's record | The list becomes "the owner", and the URIs are removed |
| Credentials the old owner issued for the site | In the old account | All revoked, its own devices' included: enroll them again |
| Credentials other accounts issued | In those accounts | Unchanged |
| Sign-ins with the site (OpenID Connect) | The owner pays | The new owner pays |
| Site events and shared balances | Consents are kept by each person's account and name the site | Unchanged. They work again once the new account's key is on the server |
| Balances linked to the old account at other sites | Each links one DBA account | Not moved, and nothing here should move them |
| Balance, ledger and decision log | In the account that was charged | History stays in the old account |
| New actions for a built-in site | Added only while `OPERATOR_ACCOUNT` owns it | Would silently stop: `seed` compares the owner |
| Docs problem reports | Read by `OPERATOR_ACCOUNT`, whoever owns a site | Unchanged |

## Option 1: hand over built-in sites too

Let `takeover` run on a `first_party` site when its owner agrees. That needs:

- a kind of handover both accounts approve and that still waits (`--allow` ends the wait today);
- a handover that keeps the webhook and server keys, because for an owner's own two accounts removing
  them only breaks the site, and that does not revoke the owner's own devices;
- `seed` to add actions to a built-in site whoever owns it, and a rule for a registry that is built
  again from configuration, which would give the site back to `OPERATOR_ACCOUNT`;
- a planned outage: the old key stops as the site moves, and the new one works only from then on.

It cannot be undone except by a second handover.

## Option 2: name an account that may act for the site

The site keeps its owner. Its record gets one optional field, `delegate: { account, since }`, and the
checks that now compare the owner ask one function, `mayActFor(audience, account)`, instead:

- `/authorize` and circle binding (`src/api/authorize.js`), circle status (`src/api/service-circles.js`),
  event tokens and receipts (`src/api/joined-events.js`), and the sites a key can be limited to
  (`src/api/keys.js`).
- The account that calls pays, as now, and the decision is in its own ledger.
- The delegate cannot change settings, hand the site over, name another delegate or publish lists.
  Those stay with the owner, and so do sign-in costs and `grantable_by: "owner"`.

The arrangement is asked for by the owner and accepted by the other account:

1. The owner names the account (a recent sign-in, or a change request from a device).
2. The other account accepts, with a recent sign-in or an approved change request too. An account
   cannot be made to pay for, or appear to run, a site it did not accept.
3. It takes effect 7 days after both have agreed, the wait a takeover has. Both accounts get a notice
   when it is asked for, accepted, started and ended.
4. Either account ends it at once, with no wait. The next request is refused; an
   event token already given out lasts its five minutes.

A takeover, and an owner change of any kind, drops the delegate. Only the two accounts see the field:
`GET /audiences/{name}` does not show it. A record without it behaves as today, so storage only gains
a field. When the registry cannot be read, the answer is a refusal, as now.

**Tests:** a delegate before acceptance, during the wait, after it, and after either side ends it;
settings, lists, handover and a second delegate refused; a built-in site and an ordinary one; a device
grant and a key limited to the site; takeover drops it; both notices sent once.

## Recommendation

**Option 2.** It is smaller where it counts: one field, one function in five checks, and the wait and
notices the takeover already has. It revokes nothing, needs no new webhook or server keys and no
outage (the new account's key can be tried while the old one still works), covers built-in and ordinary
sites alike, and can be ended at once. Option 1 changes how built-in sites are kept, and a mistake there
is hard to take back. It is only better if the old account is to be closed, which nobody has asked for.

## What the owner was asked (all answered as proposed)

1. Option 2, or a full handover?
2. May the delegate also change the site's settings? The proposal says no: whoever sets the webhook,
   server keys and redirect URIs controls the site's sign-ins. Without it, changes still need the
   owning account, by its dashboard or a device enrolled in it (`dba enroll --site SITE` names it).
3. Is a 7-day wait right even when both accounts have agreed? It protects against someone who holds a
   session in both for a moment.
4. One delegate per site is enough?

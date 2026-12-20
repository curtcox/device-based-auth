# Sibling sign-in rollout

The owner chose direct DBA sign-in alongside Clerk (D7). All three integrations are merged and
deployed in their own repos. Status: [TASKS.md](../TASKS.md) S1 (cronly, live check left), S2
(hashbin, done), S15 (subetha, done).

| Site | Sign-in | Account association | Revocation |
|------|---------|---------------------|------------|
| cronly.org | `/app.html`: DBA browser credential granting `cronly:session`, alongside Clerk | Sign in with Clerk, then Account → devicebasedauth.org → Link | Status lists and `https://cronly.org/api/dba/events` |
| hashbin.org | DBA browser credential granting `hashbin:session`, alongside Clerk | Sign in with Clerk, then Account Settings → devicebasedauth.org → Link | Status lists and `https://hashbin.org/api/dba/events` |
| subetha.us | `/console/`: direct DBA OIDC; Clerk optional | First DBA sign-in opens or creates the linked account | Status lists; the console session is a separate, revocable 30-day admin token |

## Production prerequisites

1. The DBA operator account (owner of the first-party audience records) is funded: OIDC
   sign-ins and online decisions charge it; each user's issue/renew charges that user.
2. `node scripts/verify-production.mjs` checks health, issuer keys, status lists and every
   first-party action and callback against the deployed registry.
3. Both revocation webhooks are registered in DBA → Audiences and answer signed test events.
4. cronly's cost monitor lists all six of its Durable Object namespaces in `CRONLY_DO_NAMESPACES`.
5. Optional online-only grants (`require.online`, gates, usage limits) need an `authorize` API
   key of the audience owner, stored as `DBA_API_KEY` in each sibling's production environment.
   Never put it in frontend code or this repo. Without it those grants fail closed.

## Live acceptance (cronly)

Use existing accounts and stay within the owner's approved prepaid-credit limit. Keep a normal
Clerk session available. Revoke only the test credentials made for this check. Do not switch
accounts without the owner's permission.

1. Sign in with Clerk, link the DBA account on the account page, complete the OIDC consent, and
   check the sibling shows the same DBA account id.
2. Use the DBA sign-in option and approve a test browser credential for `cronly:session`. The
   device session opens the account, survives a reload and reads data.
3. Account-sensitive routes (creating API keys, changing the link) still need the Clerk session;
   the route tests cover refusal, so don't mint a real API key to check it.
4. Revoke that test credential in DBA. After the revocation refresh, the device session is
   refused and ordinary Clerk sign-in still works.

Record the outcome in S1. A public smoke check or webhook test alone does not complete it.

## Device messages (subetha.us)

subetha.us carries device messages ([spec/messages.md](../spec/messages.md)) like any text. It also takes
one whose `via` is `subetha.us/<topic>` as the authorization for its own publish. Another carrier that
offers this follows the "Carriers" section of that spec, and checks its message handling with
`spec/vectors/messages.json`.

# Who may issue credentials for an audience (`grantable_by`)

Status: in production once deployed. Part of [todo/device_principals.md](../todo/device_principals.md)
DP1. Implemented by `acceptsGrantor` in `packages/verify/src/grantors.js`, used by devicebasedauth.org
and by `createVerifier`; the Python and Go verifiers take a static `accounts` list.

An audience's record (`GET /api/v1/audiences/{name}`) may carry `grantable_by`, set by its owner:

| Value | Who may issue credentials whose `aud` names the audience |
|-------|------------------------------------------------------------|
| absent, `null` or `"any"` | Any account, for its own devices. The default. |
| `"owner"` | Only the account that owns the audience (`owner`). |
| a list of 1–20 account ids | Those accounts and the owner. |

A value a verifier cannot read means `"owner"`. A device of another person gets a credential from an
accepted account by enrolling there: it signs its own enrollment request and that account's owner
approves it, so the credential's `acct` is the granting account. devicebasedauth.org refuses to
issue, renew, exchange for an access token, sign in to, or decide online for a credential naming the
audience from any other account (`403 grantor_not_accepted`; online decisions see a change within a
minute). Naming the audience is refused, not only its actions: a site may accept any credential naming
it to identify the account. A device's own account can always narrow further by granting fewer of its
devices; no setting here widens what an account grants.

## Verifiers

A verifier that loads the audience's record (`createVerifier({ catalog: true })`) applies its
`grantable_by` after checking revocation ([credential.md](credential.md) §5, step 4), for requests and
for device statements. Any verifier may also be given `accounts` (Python `accounts=`, Go
`Options.Accounts`): the only `acct` values it accepts. Either refusal is `403 grantor_not_accepted`.

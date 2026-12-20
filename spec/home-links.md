# Home links, held credentials, home rules and invitations

Status: in production once deployed. Part of [todo/device_principals.md](../todo/device_principals.md)
DP1. Code: `src/services/home-links.js`, `src/durable-objects/account/home-links.js`,
`src/api/device-links.js`, `src/services/invitations.js`.

Two rules shape all of this:

- **Ownership is optional.** A device needs no owner, no home account and no link. A display
  authorized to show a restaurant's menu holds a credential from the restaurant's account and
  nothing else. Sites must not need a link.
- **Everyone with a say can narrow; nobody can widen what another refused.** A site's owner says
  which accounts may issue credentials for it ([grantors.md](grantors.md)); a device's home
  account can say which of its own linked devices may accept those credentials from others.

## Linking a device to its home account

A device that already holds a current credential from some account (its "home") may ask, when it
enrolls in another account, to say so. Its signed enrollment request (`dba-enroll+jwt`, also for
enrollment tokens) carries:

| Member | Meaning |
|--------|---------|
| `prior_credential` | The device's current credential from the home account, for the key that signs the request ([device-key-ids.md](device-key-ids.md)). |
| `link_home` | `true` to link that credential's account as the device's home. Needs `prior_credential` (`400 invalid_request` otherwise). |

The approver sees the link before deciding (`home: { acct, name }` in
`POST /api/v1/enrollments/describe`), and the credential issued carries it as the `home` claim
([credential.md](credential.md) §3): `acct` is the home account, `name` the device's name there.
The CLI does this with `dba --profile NAME enroll --link-home PROFILE`, where PROFILE holds the home
credential, and the browser SDK with `enroll({ …, link_home: otherSlot })`; both reuse that key.

devicebasedauth.org checks, when it issues, that the presented credential is unrevoked and still
the key's (`409 invalid_prior_credential`), and that the home rules below allow it
(`403 home_rule_refused`, with `audience` and `dk`), both before anything is charged. Access
tokens copy `home`. A link to the issuing account itself is dropped: a home account's own
credentials need none.

Linking costs `home_link`, charged with the issue (the held entry below, and telling the home
account when the credential is revoked). Without `link_home` nothing about the home account
travels: not its id, not the device's name there.

## Held from others

The home account sees every credential other accounts issued to its linked devices:

- `GET /api/v1/held` (scope `credentials:read`): `{ items: [{ acct, cid, dk, name, aud, actions,
  issued_at, exp, renewed_at? }], next_cursor }`, 50 a page (`?cursor=`), `?dk=` for one device.
  An entry leaves the list when its issuer revokes the credential, and 30 days after it expires.
- `DELETE /api/v1/held/{acct}/{cid}` (scope `credentials:revoke`): the device gives it up. The
  credential is revoked in its issuing account at once, as if that account had revoked it
  (status list, revocation webhooks). Only the home account the credential names can do this
  (`404` for anyone else).

## Home rules

A home rule says, for one audience, which linked devices may accept credentials for it from other
accounts:

- `PUT /api/v1/home-rules/{audience}` (scope `credentials:issue`, charged `trust_change`):
  `{ devices: [dk…], actions?: [action…] }`. With `actions`, the rule covers only credentials
  granting one of them (wildcards overlap both ways); without, any credential naming the audience.
  Up to 50 devices and 20 actions; an empty `devices` lets no linked device accept it. Up to 50
  rules (`409 too_many_rules`).
- Linked devices not listed are refused at issuance and at renewal (`403 home_rule_refused`).
- Credentials they already hold that the rule now refuses are revoked by the same request (up to
  200; the response lists `revoked`, `failed` and how many `remaining`, which renewal refuses
  anyway and the owner can give up one by one).
- `GET /api/v1/home-rules` lists them; `DELETE /api/v1/home-rules/{audience}` removes one.

This is how an owner says "only this laptop signs in to the portal" when the portal's owner does
the granting. A device that never linked is outside its home's rules, by design: an owner limits
only the devices that said they are theirs. A site that needs the limit to hold accepts only
linked devices, or only credentials from accounts it chose ([grantors.md](grantors.md)).

## Invitations

An invitation is an account's signed offer of audiences and grants, so a device can ask exactly
that account for exactly that, and nobody can substitute a stranger's approval or a wider request:

- `POST /api/v1/invitations` (scope `credentials:issue`, free, nothing stored):
  `{ aud, grants, lifetime_seconds?, expires_in_seconds? }` (validated as for issuing, including
  [grantors.md](grantors.md); valid 7 days by default, at most 30). Answers `{ invitation, account,
  aud, grants, lifetime_seconds, expires_at }`.
- The device puts `invitation` in its enrollment request (`POST /api/v1/enrollments` only, without
  an app manifest) and leaves `aud`, `grants` and `requested_account` out, or sends them unchanged
  (`400 invalid_invitation` otherwise, or for an expired or altered invitation).
- The enrollment is pinned to the inviting account (`requested_account`; anyone else's approval
  is refused with `409 account_mismatch`), and `describe` shows `invited: true`. The approver
  can still change what is granted before approving.

An invitation needs no link and says nothing about who owns the device.

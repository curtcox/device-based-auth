# Device key ids (`dk`)

Status: in production once deployed. Part of [todo/device_principals.md](../todo/device_principals.md)
DP1. Helpers: `deviceKeyId` and `credentialDeviceKeyId` in `packages/verify/src/device-key.js`.

A device's **key id** is `dk_` followed by the RFC 7638 SHA-256 thumbprint (base64url, 43
characters) of the first key it enrolled with. It names the device, not its owner: authorizing a
device never needs an owner, a home account or any claim about who holds it.

## Where it appears

- Every device credential devicebasedauth.org issues carries it as the `dk` claim
  ([credential.md](credential.md) §3); access tokens (§6) copy it.
- `sub` (`dev_…`) is per account and changes when the key rotates; `cnf.jkt` changes when the key
  rotates; `dk` changes in neither case.
- A credential issued before `dk` existed has none. Its renewal adds the id of the key it was
  issued for, and verifiers treat a credential without `dk` as `dk_` + its `cnf.jkt`
  (`credentialDeviceKeyId`).
- Old verifiers ignore the claim, as they ignore every unknown top-level claim.

## Keeping it

- **Renewal and rotation** keep `dk`. Rotation already proves possession of the old and the new
  key (credential.md §5, renewal), so each step of a device's key history is proven.
- **Another account.** The same key enrolling elsewhere gets the same `dk` without doing anything,
  as long as it never rotated. After a rotation, the device adds `prior_credential` to its signed
  enrollment request (`dba-enroll+jwt`, also for enrollment tokens): its current credential for the
  same key, from any account. devicebasedauth.org checks the signature and that `cnf.jkt` is the
  key that signed the request when the request is read (`400 invalid_prior_credential` otherwise),
  and, when it issues, that the credential is unrevoked and still that key's in its own account
  (`409 invalid_prior_credential`, before anything is charged). The new credential then carries
  that credential's `dk` and nothing else from it: not its account, grants or name.

## What it proves

`dk` is a name devicebasedauth.org vouches for, not a proof of possession. Anyone can ask an
account of their own to issue a credential for someone else's public key, and it would carry that
key's id, but it is useless without the private key: every use still needs a DPoP proof (or a
statement or other signature) by the key in `cnf.jkt`. Relying parties that name devices by `dk`
(in `resources`, or the device messages and roles of later parts of the plan) must therefore also
check which accounts they accept ([grantors.md](grantors.md)).

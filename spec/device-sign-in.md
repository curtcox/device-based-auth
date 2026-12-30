# Device sign-in

Status: in production once deployed. Part of [todo/device_principals.md](../todo/device_principals.md)
DP4. Code: `src/api/device-sign-in.js`, `packages/verify/src/device-sessions.js`,
`frontend/js/authorize-device.js`.

"Sign in with devicebasedauth.org" normally names an **account**: anyone who has one can sign in, and is
the same user from all their devices. A site may instead sign **devices** in. Then each device is its own
user, and only a device that was let in can become one. Who owns it, if anyone, does not matter.

## 1. The site's choice

The audience's owner sets `sign_in_subject: "device"` (default `"account"`) with
`POST` or `PATCH /api/v1/audiences`, the [setup file](audience-setup.md) or the dashboard. It needs the
action `<namespace>:sign-in` in the catalog, and they cannot be parted afterwards
(`400 invalid_sign_in_subject`).

**`<namespace>:sign-in` is the only action that signs a device in.** Holding others, such as
`portal:login:request`, is not enough. It is granted like any action, so it can carry places, hours,
networks, uses and gates. The site's own demand for gates is the `gates` policy of that catalog entry;
`sign_in_gates` is for account sign-ins and cannot be set together with this.

## 2. Signing in

The site sends the browser to `/oauth/authorize` with an ordinary OpenID Connect request (authorization
code, PKCE S256). There, the browser signs in with a credential it holds for the site. With none, it
asks to be let in: an ordinary enrollment for `<namespace>:sign-in`, which any account the site accepts
([grantors.md](grantors.md)) may approve.

A device without a browser does the same with `POST /api/v1/device-sign-in` (`dba sign-in URL`), sending
the request's parameters as JSON, authenticated by its credential for the site and a DPoP proof:

| Answer | Meaning |
|--------|---------|
| `{ redirect }` | The `redirect_uri` with `code`, `state` and `iss`. The code works once, within 60 seconds, with the PKCE verifier. |
| `{ redirect, denied }` | The same address with `error=access_denied`. `denied` is the reason: a code of [evaluation.md](evaluation.md), `grantor_not_accepted`, or `acr_not_met`. |
| `{ pending, gate_request }` | A gate of the grant waits. Ask again after `retry_after` seconds. |
| `409 account_sign_in` | The site signs accounts in. (`/oauth/authorize` answers `409 device_sign_in` the other way round.) |
| `403 wrong_audience` | The credential is not for this site. |

A site can name the one device it wants, by its `sub` there, with OpenID Connect's `claims` or
`id_token_hint`. Any other device gets `error=login_required` (`denied: "device_mismatch"`).

The grants are evaluated as by `POST /api/v1/authorize`, with the network address devicebasedauth.org
sees. Rules that only the site could measure (`net.client.latency`, relays) are not met. The sign-in
gates and networks of the issuing account's own settings do not apply: they guard signing in as that
account, and the device does not.

The site pays `login_device` when it exchanges the code.

## 3. What the site learns

The ID token and `/oauth/userinfo` carry:

| Claim | Meaning |
|-------|---------|
| `sub` | The device, as `pds_` + 43 characters. The same through renewal, key rotation and credentials from different accounts; different at every site. |
| `acct` | The account that issued the credential. **Not the user:** two devices let in by one account share it, and one device may be let in by several. |
| `home` | The device's home account, if it linked one ([home-links.md](home-links.md)). |
| `dev`, `cid`, `device_name` | The device's record in the issuing account, its credential, and its name there. |
| `sid` | The session id for this credential at this site (`sid_…`). Revoking the credential sends a `sessions.revoked` event naming `{ sid, sub, revoked_at }` to the site's `revocation_webhook` ([events.md §5b](events.md#5b-revoked-sign-in-sessions)). |
| `amr`, `acr`, `dba_gates` | As for accounts: `dba_device`, and how gates passed. |

`sub` is an HMAC of the [device key id](device-key-ids.md) under a random key kept for that site alone. A
site cannot compute it from the key id or compare it with another site's, but it can link the two where
it also receives the device's credential, and sites that share `cid` or `acct` can compare those.

Changing `sign_in_subject` changes every `sub`: existing users look new.

## 4. Device-bound sessions

A site whose pages sign each request needs no redirect. `createDeviceSessions({ verifier, namespace })`
starts a session from a signed request whose grants allow `<namespace>:sign-in`, names its user by the
device key id, and ends it when the credential expires or is revoked (within the 15 minutes verifiers
cache status lists, or at once where the site receives [revocation events](events.md)). Grants with gates
or counted uses need §2.

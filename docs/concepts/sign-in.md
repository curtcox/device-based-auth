---
title: "Sign in with devicebasedauth.org"
summary: "A registered audience can sign its users in over OpenID Connect: the authorization code flow with PKCE, an ES256 ID token, and 18 µ$ charged to the site per sign-in."
links:
  uses: [dba:op/get_well_known_openid_configuration, dba:op/get_oauth_authorize, dba:op/post_oauth_token, dba:op/get_oauth_userinfo, dba:op/post_api_v1_device_sign_in]
  see_also: [dba:concept/audience, dba:concept/gate, dba:concept/microdollars]
---
A site's `client_id` is its audience name, and the `redirect_uris` it registered are the only
places a code is sent. The person approves on devicebasedauth.org, where the account's sign-in
gates and the site's own `sign_in_gates` are asked first. The site exchanges the code within 60
seconds at `/oauth/token` with its PKCE verifier and gets an ID token whose `sub` is the opaque
account id (with `sid`, `dev` and `cid` when a device signed in), valid for 10 minutes. `sid`
identifies that device's session at your site alone; when the device is revoked,
devicebasedauth.org posts a signed `sessions.revoked` event naming `{ sid, sub, revoked_at }` to
your audience's `revocation_webhook` (up to the 32 most recent sites per device credential) so you
can end that device's session without signing out the person's other devices. The `login`
price is charged to the site's owner, never to the person signing in. Owner-registered
confidential clients (Firebase, for example) may use a client secret instead of PKCE.

**Name, email and GitHub login.** A site may add the scopes `profile`, `email` and `github`. The consent page
shows the exact values and sends only those the person ticks or types; signing in works without any, and the token response's `scope` leaves out `email` and `github`
when they were declined. In the ID token and from `/oauth/userinfo`:

| Scope | Claims |
|---|---|
| `email` | `email`, `email_verified` (always `true`) and `email_verified_by`: `devicebasedauth.org`, or `clerk` for the address of a Google or GitHub sign-in |
| `github` | `github`: `id`, `login`, `verified_by` and `verified_at`. Match people by `id`; a login can change hands |
| `profile` | `name`, which the person typed and nobody checked (`name_verified: false`) |

Keep identifying the account by `sub`. A site that does not ask learns only the account id, and the device when
one signed in.

A site can sign **devices** in instead, each as its own user (`sign_in_subject: "device"`): only a device
whose grants allow `<namespace>:sign-in` gets in, whoever owns it, and `sub` names the device at that site
alone. Guide: [Let devices sign in to your site](https://devicebasedauth.org/docs/device-to-device.html#sign-in).

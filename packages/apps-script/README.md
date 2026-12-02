# DBA for Google Apps Script

Source for `DBA.fetch(url, options)` (STATUS B17 VX5/VX14, B16 GO9). It trades the effective
user's Google ID token for a policy-scoped DBA bearer token, then calls Hashbin, Cronly or Subetha.
No vendor API key or device private key is needed. The exchange costs the existing
`workload_exchange` price; the target site charges its ordinary fees to the linked account.

The source and example run in CI, including against real local DBA and Subetha Workers. This
has **not** run on Google's Apps Script runtime. There is no published library script ID yet;
`google_apps_script_workloads` stays off in production until the
[live check](../../docs/ops/live-checks.md#26-apps-script-workload-exchange-vx5-go9).

## Set up

1. Create an Apps Script project, copy [dba.js](dba.js) into a script file and use
   [appsscript.json](appsscript.json) as its manifest. If you create a versioned library, add it
   to the calling project with identifier **DBA**; the calling project's manifest must also
   include `openid` and `https://www.googleapis.com/auth/script.external_request`. When pasting
   directly into the calling project, the public entry point is `fetch` instead of `DBA.fetch`.
2. Authorize the calling script. From its `ScriptApp.getIdentityToken()`, read just `aud` (the
   script project's OAuth client id) and `sub` (the effective user's immutable id). Do not log
   or share the token. Google's [setup guide](https://developers.google.com/apps-script/guides/services/cloud-run)
   explains the audience. An installable trigger runs as its creator; a web app may run as its
   owner. Pin the user the script actually executes as.
3. On DBA, create a `google` workload trust policy through `POST /api/v1/workload/trust-policies`
   with `match: { apps_script_client_id, subject }`, using those exact `aud` and `sub` values.
   Set `bearer_allowed: true`, name the destination site in `aud`, and grant only the actions and
   resources needed. For the notification example, grant `subetha:publish` on your exact topic.
   The DBA account must already be linked to that site. Policy creation needs recent sign-in
   and costs `trust_change`. The operator must enable the feature flag for a live check.
4. Copy [the notification example](../../docs/samples/apps-script.js) into the calling project.
   Call `notifyFromScript` with the policy id, granted topic and message. If you pasted the
   library into this same project, change `DBA.fetch` in the example to `fetch`.

This runs in an authorized execution, such as an editor run or installable trigger. A Sheets
custom function cannot request the user's authorization and cannot use this path.

## Fetch options and token reuse

The options are `UrlFetchApp.fetch` options plus `dba: { policy }`. The destination hostname
chooses the bearer audience; only HTTPS on `hashbin.org`, `cronly.org` and `subetha.us` is allowed.
The helper supplies `Authorization`, refuses a caller-supplied authorization header, always
validates HTTPS certificates and always disables redirects. It returns the native `HTTPResponse`;
`muteHttpExceptions` works as in UrlFetchApp. It never retries a site request automatically.

The returned DBA token is stored in **UserProperties**, with a user lock around exchange, for
at most five minutes (five seconds of safety margin). CacheService may evict early, so it cannot
reliably keep the only result of a single-use exchange. Library properties are shared across
including scripts for that user; keys therefore also include caller script id, effective user
`sub`, script OAuth client id, policy and destination. The Google ID token itself is never saved.
These boundaries follow Google's [library resource rules](https://developers.google.com/apps-script/guides/libraries).

**Google may reuse its ID token longer than five minutes.** DBA's workload exchange is
single-use, including across policies on the same account. While the saved DBA token is valid,
repeated calls to the same site and policy use it. After expiry, an unchanged Google token
produces `google_token_reused` until Google issues a fresh token. A different destination or
policy also needs a fresh Google token. This helper does not make long-running or frequent
triggers reliable by bypassing replay protection; the live check must establish Google's actual
refresh behavior. For sustained workloads, use a Google service-account workload with a fresh
ID token per exchange, or a device credential on a host that can keep its key.

Failures have an `error.code`; token-exchange failures do not include arbitrary response bodies.
`provider_not_available` means the production flag is off, `insufficient_balance` needs a deposit,
and `policy_mismatch` means the actual script/user differs from the policy. If a narrow policy's
token exceeds the UserProperties per-value limit, the helper refuses it with `token_too_large`.

Delete the policy or revoke its bearer service record under Credentials to end the tokens;
relying parties enforce revocation after their status-list cache expires. The helper keeps no
refresh token and performs no automatic exchange after a site refuses a saved token.

## Verification

- `npx vitest run packages/apps-script/dba.test.js src/workload-apps-script.test.js` exercises
  policy matching, replay, grant isolation, caching, user/script boundaries, refusal handling
  and credential-forwarding protections.
- `npm run test:joined` executes the actual library and notification example through an Apps
  Script service shim: two real Subetha publishes, one paid DBA exchange, an out-of-grant
  publish refused and policy revocation enforced. Only Google and Apps Script services are fake.

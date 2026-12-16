# Composite app manifests (J5)

The validator is shared by the issuer and browser frame. Inline manifests and exact-origin
well-known URLs are accepted by interactive enrollment; fleet tokens and recovery cannot bypass
app approval. The frame accepts inline manifests in its optional v1.1 connect extension.

Conformance vectors: [`vectors/app-manifest.json`](vectors/app-manifest.json).

An app manifest is a JSON object with exactly these fields:

- `dba_app`: integer `1`.
- `name`: plain text, 1–100 characters.
- `purpose`: plain text, 1–1,000 characters, explaining what the app does across sites.
- `origins`: 1–8 distinct exact HTTPS origins (HTTP is allowed for loopback development).
  The enrollment's `requested_by` must be one of them.
- `grants`: 1–3 entries, each for a distinct first-party sibling audience. Each has `aud`,
  explicit namespaced `actions`, optional `resources`, and `budget_usd_per_month`.
  Wildcards in actions, session permissions, and Cronly secret administration
  (`cronly:secrets:write`) are refused.
- `budget_usd_per_month`: the combined soft monthly budget.

Budgets are nonnegative JSON numbers, exactly representable in integer micro-dollars (up to
six decimal places). Each grant becomes a credential grant with a
`limits.spend_usd_per_month` caveat. The site's own prepaid ledger enforces that limit.
The combined budget may be smaller than the sum of the site limits. It requires separate
monitoring, whose delay and cost must be disclosed at approval; it is not an atomic shared
wallet or an offline guarantee.

The owner can remove permissions, restrict resources, add constraints, and lower the site or
combined budgets at approval. Approval cannot increase the manifest's request. One resulting
credential carries every approved audience and `app: { name, origin }` for display and grouping.
App identity is separate from the device key and credential ID.

Inline manifests are a statement by the requesting device, not proof of website ownership.
The frame supplies `requested_by` from its bound parent origin, overriding app-provided values.
A remotely fetched manifest must be at `/.well-known/dba-app.json` on that exact origin, with
no redirects. Display the origin alongside the name, including the shared-origin warning.


Approvals require active joined sharing for every app site, a recent owner sign-in, and live
discovery advertising `credential_spend_version: 1` and `credential_spend_covers_recurring: true`.
The latter covers background charges caused by the credential, such as scheduled jobs and
auto-renewals. Foreground-only spend maps cannot enable composite budget consent. Monitoring supports hourly (3,600 seconds)
and daily (86,400 seconds) schedules, chosen by the owner; daily is the default. It uses filtered, current-month
`spent_month_by_credential` counters; stale or missing counters are errors, never zero.
Each check costs the minimum cost-floor `app_budget_check` price (30 µ$), plus normal sibling
reads. Hashbin charges 1¢ each ($0.30 per 30 days daily, $7.20 hourly). Monitoring costs sit
outside the app's own grant allowance. Issuance charges its normal price plus the first check;
later checks prepay before any token is signed or summary fetched.

At most 32 monitored app credentials are indexed per account. Alarms process one app at a time.
A known partial total that reaches the limit is sufficient to stop the app; a partial lower
total reports `unavailable`. Reaching the limit revokes the credential, or ends its confirmation
and blocks further confirmations until the next UTC month. Old offline confirmations last until
their expiry. Revoked credentials stay revoked. Expiry, missing funds or missing sharing stops
monitoring. After fixing funds/sharing, an owner explicitly resumes with
`GET /api/v1/credentials/:cid/budget`. Revoking an app with `POST /api/v1/revoke-app` matches
both its exact name and origin and covers all credential pages.

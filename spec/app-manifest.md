# Composite app manifests (J5)

Implementation is in progress in `todo/joined_accounts.md`. The validator is shared by the
issuer and browser frame; accepting manifests in public enrollment and monitoring the overall
budget are separate rollout steps.

An app manifest is a JSON object with exactly these fields:

- `dba_app`: integer `1`.
- `name`: plain text, 1–100 characters.
- `purpose`: plain text, 1–1,000 characters, explaining what the app does across sites.
- `origins`: 1–8 distinct exact HTTPS origins (HTTP is allowed for loopback development).
  The enrollment's `requested_by` must be one of them.
- `grants`: 1–3 entries, each for a distinct first-party sibling audience. Each has `aud`,
  explicit namespaced `actions`, optional `resources`, and `budget_usd_per_month`.
  Wildcards in actions, session permissions, and Cronly secret administration are refused.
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

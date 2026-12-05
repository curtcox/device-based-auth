# Cross-site API conventions

DBA, hashbin.org, cronly.org and subetha.us converge on these interfaces with backwards
compatible aliases. This is the target contract, not a claim that every site implements it.
Implementation progress lives in each repository's status file (DBA B11).

- Money is a safe integer number of micro-dollars in `*_microdollars` fields. Hashbin keeps
  cents fields and converts cents to micro-dollars by multiplying by 10,000 at API boundaries.
- `?dry_run=1` quotes a billable operation without side effects:
  `{ operation, price_microdollars, balance_microdollars?, sufficient? }`. Subetha also keeps
  `X-Dry-Run: 1`.
- **Dry runs over MCP** (for the gateway's `quote_plan`): a `tools/call` whose `params._meta`
  holds `"org.devicebasedauth/dry_run": true` is answered without side effects, charge or
  reservation, with `structuredContent: { dry_run: true, operation, price_microdollars,
  balance_microdollars?, sufficient? }` (the `?dry_run=1` quote). A site lists the tools that honour
  it with `"dry_run": true` in its `dba-tools/1` catalog; DBA sends the meta to no other tool,
  since a server that ignores `_meta` would run the call. A tool that cannot be quoted without
  running it simply leaves `dry_run` out.
- Billable responses expose `X-Cost-Microdollars` and, when the caller may read it,
  `X-Balance-Microdollars` through CORS. Existing site-specific headers remain aliases.
- Errors are JSON `{ error, code, ... }`. Balance refusals use HTTP 402 with
  `required_microdollars` and a deposit link.
- Lists use opaque `cursor` and `next_cursor`. Existing offset/sequence inputs remain aliases.
- Billable POSTs honor `Idempotency-Key`; repeating the same request has one ledger effect.
  Reusing a key with another body is refused.
- `<namespace>:account:read` permits account summaries, never content, jobs or topics.
  Hashbin retains `hashbin:balance:read` as an alias.
- `/.well-known/dba-site.json` describes name, namespace, origin, OpenAPI, llms.txt, MCP,
  summary, link, deposit and event-JWKS URLs. Absent interfaces are `null`. A site that answers
  link checks (`link-check` in `service_tokens`, `spec/credential.md` §6d) also gives
  `link_status_url` and `signin_url`, the page where signing in with DBA creates a linked
  account; both are `null` elsewhere.
  DBA's entry adds `github`: `app_slug` and `install_url` of DBA's GitHub App (`null` until it
  is registered), the `oidc_audience` an Actions workflow requests, and `actions_repo`.
  DBA's `/.well-known/dba-sites.json` lists the four sites. Discovery is metadata, not a
  health check; clients must handle unavailable interfaces independently.
- Summaries use the shape in `todo/joined_accounts.md` §5.2; an unlinked DBA account gets
  HTTP 403 `account_not_linked`. Service tokens perform no device enrollment or device rent.
- Account export and deletion cover the caller's own data; link removal and closure emit
  signed account events when the event fabric is implemented.

A sibling advertises `service_tokens: ["joined-view"]` only in a deployment that handles
service tokens without device enrollment or rent. DBA checks that site's own discovery document
before consent issuance and each summary refresh, before sending any bearer token.

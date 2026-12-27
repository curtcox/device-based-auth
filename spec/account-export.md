# Account export, `dba-account-export/1`

An account's owner can take everything devicebasedauth.org keeps for the account with
`GET /api/v1/export` (PRINCIPLES.md §3.1.1). This is the format of what it answers.

## Calling it

- Access: a signed-in owner's dashboard session (`SESSION`). API keys and device credentials
  without the dashboard grant get `403 insufficient_scope`.
- Price: each page is charged the `export` price (see `GET /api/v1/prices`), reserved before
  anything is read. `?dry_run=1` quotes it. A balance that cannot cover it gets `402`.
- Paging: the first call takes no `cursor`. Each answer carries `next_cursor`; call again with
  `?cursor=<next_cursor>` until it is `null`. A cursor is opaque; an unknown one gets
  `400 invalid_cursor`.

## A page

```json
{
  "format": "dba-account-export/1",
  "account": "user_…",
  "exported_at": "2026-12-13T12:00:00.000Z",
  "first_page": true,
  "settings": { },
  "gates": [], "api_keys": [], "enrollment_tokens": [], "links": [], "identities": [],
  "trust_policies": [], "address_lists": [], "assertion_issuers": [], "memberships": [],
  "oauth_clients": [], "agent_keys": [], "push_subscriptions": [], "audiences": [],
  "credentials": [], "devices": [], "audit": [], "ledger": [],
  "next_cursor": "eyJhdWRpdCI6…",
  "cost_microdollars": 25
}
```

**Whole sections** come only on the first page (`first_page: true`). Each is the same list the
API gives the owner for that kind of record, with the same fields:

| Section | Same as |
|---------|---------|
| `settings` | `GET /api/v1/account/settings` |
| `gates` | `GET /api/v1/gates` |
| `api_keys` | `GET /api/v1/keys` (no secrets: they are shown once, when made) |
| `enrollment_tokens` | `GET /api/v1/enrollment-tokens` |
| `links` | `GET /api/v1/links` |
| `identities` | `GET /api/v1/identities` |
| `trust_policies` | `GET /api/v1/workload/trust-policies` |
| `address_lists` | `GET /api/v1/address-lists` (each list's ranges are published, signed, at its `uri`, and read with `GET /api/v1/address-lists/{id}`) |
| `assertion_issuers` | `GET /api/v1/assertion-issuers` |
| `memberships` | the account's group memberships |
| `oauth_clients` | `GET /api/v1/oauth-clients` |
| `agent_keys` | `GET /api/v1/agent-keys` |
| `push_subscriptions` | the browsers subscribed to security notices |
| `audiences` | `GET /api/v1/audiences?mine=1` |

**Paged sections** come on every page that still has records for them, up to 200 records each,
and are absent once they are finished:

| Section | Records | Order |
|---------|---------|-------|
| `credentials` | as `GET /api/v1/credentials` (without the signed credential itself) | by credential id |
| `devices` | the account's enrolled devices | by device id |
| `audit` | as `GET /api/v1/audit` | newest first |
| `ledger` | the account's charges and daily aggregates | newest first |

Concatenating a section's records across pages gives every record once.

## As one file

**Download my data** on the dashboard's Account page saves all the pages joined into one document
of the same format: the first page, each paged section with every page's records in order,
`cost_microdollars` their sum, and `next_cursor` `null`.

## What it leaves out

- Secrets: API key and token secrets, recovery codes, TOTP seeds and webhook signing keys. The
  export carries what the owner can already see; secrets are never shown again after they are
  made.
- Money held in tally. Balances, top-ups and refunds are tally's to export.
- Records already deleted by compaction (13 months after they stopped mattering; see
  `docs/business/pricing.md`).

Adding a section keeps `dba-account-export/1`; changing what an existing section means changes
`format`. Readers ignore sections they do not know.

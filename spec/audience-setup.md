# Site setup file (`dba-audience/1`)

A site that supports devicebasedauth.org publishes one JSON file describing the audience it wants.
Its owner then registers it by entering the domain at
[Audiences](https://devicebasedauth.org/app.html#audiences) and choosing Register.

`GET https://{hostname}/.well-known/dba-audience.json` answers `200` with JSON of at most 64 KiB,
without a redirect and without needing credentials:

```json
{
  "format": "dba-audience/1",
  "hostname": "example.com",
  "accounts": ["acct_…"],
  "link_url": "https://example.com/account",
  "audience": {
    "namespace": "example",
    "description": "Example: notes you can share.",
    "catalog": [
      { "action": "example:session", "description": "Sign in to example.com." },
      { "action": "example:notes:read", "description": "Read your notes." }
    ],
    "redirect_uris": ["https://example.com/auth/dba/callback"],
    "revocation_webhook": "https://example.com/hooks/dba"
  }
}
```

| Member | Meaning |
| --- | --- |
| `format` | `dba-audience/1`. |
| `hostname` | The exact host serving the file (with the port, for loopback development). A file copied to another host is refused. |
| `accounts` | At most 10 devicebasedauth.org account ids that may register this audience. May be empty: then nobody new can. Account ids are public; they are shown on audience records. |
| `link_url` | Optional. Where a visitor connects their own account to this site: https, on the hostname or a subdomain. |
| `audience` | `namespace`, and any of `description`, `catalog`, `redirect_uris`, `revocation_webhook`, `accept_access_tokens`, `sign_in_gates`, `server_keys`, `connector`, `grantable_by` and `sign_in_subject`, with the meaning and limits they have in `POST /api/v1/audiences`. `catalog` is needed to register. |

Other members are refused, so a misspelled one is noticed. The file is public: put no secret in it.

## Ownership

Being able to publish at this path shows control of the host, and the file names the account, so no
[domain proof](domain-proof.md) is needed. Both halves are required: a person cannot claim a site
that does not name them, and a site cannot register itself to someone who does not ask.

The file only decides who may make a **new** registration. An audience that is registered stays
with its owner, whatever the file says later.

## `POST /api/v1/audiences/{name}/setup`

Needs a session, an API key with `audiences:write`, or a device grant of `dba:audiences:write`
(whose `resources` may name the exact hostname). The body is `{}`, or:

- `preview: true` to change nothing;
- `digest` from an earlier `review`, to apply exactly those changes.

The answer is `200` with an `outcome`:

| `outcome` | Meaning |
| --- | --- |
| `registered` | The audience was new and is now registered to the caller (`audience`). |
| `ready` | With `preview`: it would be registered as `audience`. |
| `current` | It is the caller's, and matches the file. |
| `review` | It is the caller's, and the file differs: `changes`, and their `digest`. Nothing was changed. |
| `updated` | The changes named by `digest` were applied. |
| `registered_elsewhere` | Another account owns it. `link_url` is where the caller connects their own account to the site, or null. If the caller runs the site, they can [take it over](domain-proof.md#taking-over-a-registered-audience). |
| `account_not_listed` | The file does not name the caller's `account`. |
| `unsupported` | There is no usable file: `reason` is `missing`, `unreachable`, `http_error` (redirects included), `invalid_document` or `namespace_changed`, often with a `detail`. |

`changes` maps each field to `{ from, to }`, and `catalog` to `{ added, removed, changed }`. A field
the file leaves out is left alone, and so is a gate policy the owner set on an action the file
mentions without `gates` (`"gates": null` removes it). The order of actions and redirect URIs does
not count. The namespace cannot change.

The digest covers both the old and the new values. If either changed since the review, the answer is
a new `review` and nothing is applied. DBA never applies a changed file by itself: whoever takes over
a site's files cannot thereby redirect its sign-ins.

Each call charges the read price, paid before the file is fetched, and the audience price as well
when it registers or updates. `?dry_run=1` quotes the two together without fetching.

The MCP tool `setup_audience` and `dba audiences setup DOMAIN` use the same route. An app connected over
OAuth may call it only for the audiences its owner named on the consent page.

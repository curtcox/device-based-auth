# Audience domain ownership proof

A site that publishes a [setup file](audience-setup.md) needs no proof: the file names the accounts
that may register it. This is for the others, and for registering with values of your own.

Before registration, a caller can request publication instructions and verify the result without
creating an audience. The proof is for one DBA account and one exact hostname.

1. Send `POST /api/v1/audiences/{name}/domain-proof` with a DBA session, API key with
   `audiences:write`, or device credential with `dba:audiences:write`. A device may restrict the
   grant's `resources` to the exact hostname. The response contains `url`, `expires_at` (Unix
   seconds), and `document`.
2. Publish `document` as JSON at `https://{name}/.well-known/devicebasedauth.json`. It contains
   `format: "dba-domain-proof/1"`, `hostname`, `account`, `challenge`, and `expires_at`. Publish
   these fields verbatim. Each request issues a distinct public challenge valid for 15 minutes. DBA rejects
   redirects. A parent domain, sibling subdomain, or alternate hostname cannot serve the proof.
3. Send `POST /api/v1/audiences/{name}/domain-proof/verify` with the same account. Each live check
   charges the read price. `?dry_run=1` quotes it without contacting the host. A successful check
   returns `verified: true`, `method: "challenge"` and `expires_at`. A negative check returns
   `verified: false` and a machine-readable `reason`: `missing`, `unreachable`, `http_error`,
   `invalid_document`, `account_mismatch`, `hostname_mismatch` or `invalid_or_expired_challenge`.
   Correct publication or obtain a fresh challenge before retrying. The MCP tools
   `audience_domain_proof` and `verify_audience_domain_proof` take `{ "name": "example.org" }`
   and use the same routes.
4. Register through `POST /api/v1/audiences` while the same document is still live. Registration
   checks the document again and charges its own audience price. Once registration succeeds,
   remove the proof. A proof may be checked repeatedly until it expires. It binds only this
   hostname and account and creates no reusable credential or saved verification.

Existing manual registration with `{ "account": "…" }` still works through the registration
route. The automation check requires the versioned challenge. Local development accepts
`http://localhost` and its configured loopback hostnames and ports. Registration retains its
local loopback shortcut.

## Publisher REST API

HashBin and cronly expose `/api/dba/domain-proof`. SubEtha exposes `/v1/dba/domain-proof`.
On other hosts, publish with your normal deployment tooling. Use the management path on the
exact origin returned in `url`, with that deployment's `X-DBA-Domain-Proof-Key` header.

| Method | Result |
| --- | --- |
| `PUT` | Publish the `document` JSON. A `200` returns the stored document and its `ETag`. |
| `GET` | Inspect the active document and its `ETag`. Expect `404` when no proof is active. |
| `DELETE` | Send the saved `ETag` in `If-Match`. A `204` means the proof was removed or already absent. A `412` means the active proof changed. A missing or malformed `If-Match` returns `428`. |

Anyone can read the active document at `/.well-known/devicebasedauth.json`. It expires
automatically. Keep the publishing key in the environment that operates that origin.

The [executable REST and MCP example](../docs/samples/domain-proof.mjs) takes a sibling's
publishing URL, `DBA_API_KEY` and `DBA_DOMAIN_PROOF_KEY`. It publishes, verifies, and removes
the proof without registering an audience. Omit `--mcp` for REST. To register an audience in
your own automation, keep the proof live until registration succeeds.

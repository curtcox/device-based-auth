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

## Taking over a registered audience

An audience belongs to the account that registered it. When whoever runs the domain can no longer
use that account, another account can take the audience over:

1. Publish a current proof (above) that names the new account. `{ "account": "…" }` alone is not
   enough here.
2. Send `POST /api/v1/audience-takeovers/{name}`. The answer's `outcome` is `unproven` (with a
   `reason` as above and the `url`), or `waiting` with `takeover.due_at` (Unix milliseconds), 7 days
   later.
3. DBA tells the current owner at once and again a day before the wait ends, by push and email, and
   shows the request on every page of their dashboard. The owner can refuse
   (`DELETE /api/v1/audience-takeovers/{name}`, free), or hand the site over without the rest of the
   wait (`POST …/{name}/allow`, or a change request of kind `audience_handover` from a device).
4. After `due_at` and before `expires_at` (7 more days), publish a new proof and send the same
   `POST` again. The outcome is `moved`.

| When it moves | |
| --- | --- |
| Kept | The hostname, namespace, action catalog, descriptions, gate policies, connector and sign-in settings. Devices that sign in as themselves keep their ids. |
| Removed | The revocation webhook and account events, address lists, server keys, the account named to act for the site, and redirect URIs on other hosts. A list of issuing accounts becomes `"owner"`. |
| Revoked | Every credential the old owner issued that names the audience, also one that names other sites too. Credentials of other accounts are untouched. |

- **A hijacked domain.** Whoever controls the domain for a moment can only start the wait. They
  must still control it 7 days later, with a proof made then, and the owner has been told twice. The
  emails do not depend on the owner's balance or email settings: the asking account pays for them. An
  owner with no push subscription and no email address sees the request only on the dashboard.
- **A stale proof file.** A proof is good for 15 minutes, and each step needs a new one.
- **Repeated requests.** One request runs per site. After a refusal nobody can ask for that site
  for 7 days, and after a withdrawal not until a day after it was made.
- An owner who keeps refusing keeps the audience. DBA's own sites cannot be taken over.
- Asking charges the read and audience prices and three notices; moving charges the read and
  audience prices; a check that fails charges the read price. Calling again while waiting is free.

`dba audiences takeover DOMAIN` does the same, as do the MCP tools `take_over_audience`,
`list_audience_takeovers` and `end_audience_takeover`.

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

# Provenance statements

Status: draft, STATUS B17 VX12. Conformance vectors: [`vectors/provenance.json`](vectors/provenance.json),
passed by the JavaScript (`verifyProvenance`), Python (`verify_provenance`) and Go
(`VerifyProvenance`) verifiers.

A **provenance statement** is devicebasedauth.org's signed record that a publisher put content
with a given SHA-256 on a site, where the content came from, and how DBA knows that. hashbin shows
it on the content page ("From alice/site at a94a8fe, fetched by devicebasedauth.org"; "Made with
Claude, as the publisher says"). The same format serves every source: GitHub (GH5), Claude (AN11),
ChatGPT and Codex (OA11), Microsoft 365 (MS13) and Google (GO12).

## 1. Format

A compact JWS signed by the issuer (`ES256`, a `kid` from the issuer's JWKS) with
`typ: dba-provenance+jwt`:

```json
{ "iss": "https://devicebasedauth.org", "aud": "hashbin.org", "sub": "user_2abc…",
  "jti": "prv_0123456789ABCDEF", "iat": 1798500000,
  "content": { "sha256": "b5bb9d80…", "size": 4, "media_type": "text/plain" },
  "source": { "kind": "github.commit", "asserted_by": "proxy",
              "repository": "alice/site", "repository_id": "123456", "sha": "a94a8fe5…", "path": "dist/index.html" } }
```

| Claim | Meaning |
|-------|---------|
| `iss` | The issuer. |
| `aud` | The one site the content is published on. |
| `sub` | The publishing account: the same id sites get as `sub` at sign-in and `acct` in credentials. |
| `jti` | `prv_` and 16 characters; unique per statement. |
| `iat` | When DBA signed it. Statements do not expire. |
| `content` | `sha256` (64 lower-case hex digits, required), `size` (bytes) and `media_type` (lower case), both optional. Nothing else. |
| `source` | `kind` (§2), `asserted_by` (§3) and the members the kind requires or allows. Nothing else. |

No other claims are allowed. `url` members are `https://` URLs of at most 2048 characters; every
other source member is a string of 1–255 characters.

## 2. Source kinds

| Kind | Required | Optional | Made with |
|------|----------|----------|-----------|
| `upload` | | | |
| `github.commit` | `repository`, `repository_id`, `sha` | `path`, `ref` | |
| `github.release` | `repository`, `repository_id`, `sha`, `tag` | `asset` | |
| `github.gist` | `gist_id`, `revision` | `path` (the file in the Gist) | |
| `github.actions` | `repository`, `repository_id`, `sha`, `ref`, `workflow_ref`, `run_id` | `github_host` | |
| `claude.artifact` | | `url`, `version_id` | Claude |
| `claude.file` | `file_id` | | Claude |
| `chatgpt.work`, `chatgpt.site` | | `url` | ChatGPT |
| `codex` | | `url` | Codex |
| `microsoft.onedrive`, `microsoft.sharepoint`, `microsoft.word`, `microsoft.powerpoint` | `drive_id`, `item_id`, `version` | | Microsoft 365 |
| `microsoft.excel` | `drive_id`, `item_id`, `version` | `worksheet` (the sheet exported as CSV) | Microsoft 365 |
| `google.drive`, `google.docs`, `google.sheets`, `google.slides` | `file_id`, `revision` | | Google Workspace |
| `google.photos` | `media_item_id` | | Google Photos |
| `google.ai_studio`, `gemini.canvas` | | `url` | Gemini |

Sources are always fixed versions (a commit SHA, a revision, an eTag), never a moving branch or
path. A new kind is a change to this table, the vectors and all three verifiers.

## 3. How DBA knows

`asserted_by` says how much the statement proves about the source; the content hash, the site,
the publisher and the time are always DBA's own.

| Value | Meaning |
|-------|---------|
| `proxy` | DBA's proxy fetched the content at that version with the publisher's grant and hashed it. |
| `workload` | The source members come from a workload credential DBA verified (e.g. `wl.github` from GitHub Actions OIDC, spec/credential.md §6c). |
| `publisher` | The publisher said so; DBA checked only the format. AI vendors' origins are never fetched by DBA, so `claude.*`, `chatgpt.*`, `codex`, `google.ai_studio` and `gemini.canvas` sources are always `publisher`. |

hashbin takes statements at `POST /api/content/<cid>/provenance` from the content's publisher and
shows them publicly at `GET /api/content/<cid>/provenance` and on the content page (its
`docs/provenance.md`).

Pages must show `publisher` sources as claims ("as the publisher says"), never as verified.
Sigstore build attestations (GitHub) are verified by hashbin separately and shown beside the
statement.

## 4. Getting one

`POST /api/v1/provenance` with a credential holding `provenance:sign` (an API key, a connected app,
or a device grant for `dba:provenance:sign`):
`{ "site": "hashbin.org", "content": { "sha256": "…" }, "source": { "kind": "github.commit", … } }`.
DBA checks the format, signs a statement naming the caller's account with `asserted_by:
"publisher"` and answers `{ statement, payload }`; it charges `provenance_sign` and stores nothing.
A **GitHub Actions workload credential** (spec/credential.md §6c, with its DPoP proof) may call
the same route without `provenance:sign` and without `source`: DBA signs a `github.actions`
statement with `asserted_by: "workload"` whose members are the credential's verified `wl.github`
values (`repository`, `repository_id`, `sha`, `ref`, `workflow_ref`, `run_id`), for a `site` among
the credential's audiences (else `wrong_audience`), charged to the policy owner's account.
Statements asserted by `proxy` come from `POST /api/v1/<vendor>/import` (`github`, `microsoft`,
`google`) with `{ "site": "hashbin.org", "source": { … } }` and a credential for that vendor's
audience: DBA reads one fixed version of one file with the caller's grant, exactly as its proxy
would, and answers the bytes with the statement in the `DBA-Provenance` header (and the hash in
`DBA-Content-SHA256`). Sources:

| Vendor | `source` | Statement |
|--------|----------|-----------|
| GitHub | `repository_id`, `path`, and `sha` or `ref` (resolved to its commit first) | `github.commit` with that `sha` |
| Microsoft | `drive_id`, `item_id`, and for an `.xlsx` workbook optionally `format: "csv"` with `worksheet` (a sheet's name) | `microsoft.word`, `.excel` or `.powerpoint` by extension, else `microsoft.sharepoint` (a document library) or `microsoft.onedrive`; `version` is the item's `eTag`. A CSV export is `microsoft.excel` with `worksheet`: the sheet's used range, values only, as RFC 4180 CSV (`text/csv`) |
| Google | `file_id`, and `format` for Docs (`pdf`, `html`, `markdown`, `text`, `docx`), Sheets (`csv`, `pdf`, `xlsx`) and Slides (`pdf`, `pptx`) | `google.drive` at `headRevisionId`, or `google.docs`, `.sheets` or `.slides` at the file's `version` number |

Microsoft and Google versions are read before and after the download; a file that changed in
between answers 409 `import_source_changed` and no statement. Files are limited to 10 MiB
(413 `import_too_large`). It charges `provider_proxy` per vendor call (at most three),
`provider_proxy_mib` per started MiB above the first, and `provenance_sign`.

## 5. Verifying

Check the signature against the issuer's JWKS, `typ`, `iss`, every claim (§1–§3), and, when you
know them, your site in `aud` and the content's hash. Error codes: `invalid_format`, `wrong_type`,
`unknown_kid`, `invalid_signature`, `wrong_issuer`, `invalid_claims`, `wrong_audience`,
`wrong_content`. Verify once when the content is published and keep the result: issuer keys
leave the JWKS after rotation, after which an old statement can no longer be checked again.

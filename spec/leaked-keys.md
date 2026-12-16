# Leaked-key notices

task B12 GH8 ([todo/github_integration.md](../todo/github_integration.md) §12). devicebasedauth.org
is the one endpoint of GitHub's secret scanning partner programme for all four sites. GitHub posts
the secrets it found in public to `POST /api/v1/github/secret-scanning`, signed with its ECDSA
P-256 keys; DBA checks the signature, revokes its own keys (`dbak_`, `dbae_`, `dbag_`) and forwards
each sibling's keys to that site.

Conformance vectors: [`vectors/leaked-keys.json`](vectors/leaked-keys.json), regenerated only explicitly with
`node scripts/generate-message-vectors.mjs --resign`.

## The notice

`POST` with `Content-Type: application/jwt` to the site's route:

| Site | Prefixes | Route |
|------|----------|-------|
| hashbin.org | `hbk_`, `hba_` | `/api/dba/leaked-keys` |
| cronly.org | `crk_`, `tk_` | `/api/dba/leaked-keys` |
| subetha.us | `se_` | `/v1/dba/leaked-keys` |

The body is a compact JWS, `typ: "leaked-keys+jwt"`, signed with DBA's issuer key (the keys at
`https://devicebasedauth.org/.well-known/jwks.json`, as for site events), at most 64 KiB:

```json
{ "iss": "https://devicebasedauth.org", "aud": "hashbin.org", "jti": "leak_…", "iat": 1800000000,
  "keys": [{ "token": "hbk_…", "type": "hashbin_api_key", "url": "https://github.com/…", "source": "content" }] }
```

`keys` holds 1–50 entries; `url` and `source` are GitHub's and optional. Verify with
`verifyLeakedKeys(jws, { jwks, issuer, audience: "<site>" })` from `@devicebasedauth/verify`: one
trusted key for `kid`, `iss`, `aud` equal to the site's own name, `iat` within ten minutes.

## The site's answer

For each key, in order: if it is a live key of the site, revoke it and tell its owner where it was
found (only a `https://github.com/` URL is shown); then answer

```json
{ "results": [{ "label": "true_positive" }, { "label": "false_positive" }] }
```

`true_positive` means the token is (or was) a real key of the site; `false_positive` that it is
not. Any other answer leaves the keys unjudged, and GitHub reports them again later. Revoking is
idempotent, so a notice seen twice does no harm. Compare keys by their stored digest only; never log
the token. Answer within five seconds.

# Device client certificates from a customer's own CA (^B6)

Status (2026-12-13): **done** (CA1–CA4). The prices `ca_create` and `ca_upload` await the owner's
approval with the other proposed prices (docs/business/pricing.md, open questions). CA1 built (`src/services/customer-ca.js`: CA key, CSR, chain checks; 21 tests on
openssl-signed chains from `scripts/generate-ca-fixtures.mjs`). CA2 built: routes in
`src/api/certificate-authorities.js` (`CA_ROUTES`), records in `src/durable-objects/account/certificate-authorities.js`,
scopes `certificates:read/write` (registry `seeded:v22`), prices `ca_create` 35 and `ca_upload` 111 µ$ (floors,
proposed; counts in `src/utils/cost-policy-ca.js`), tests in `src/certificate-authorities.test.js` and
`src/cost-counts-ca.test.js` (a JS test PKI in `test-utils/ca.js`). CA3 built: `POST /api/v1/certificate { ca }` (`src/api/certificates.js`; the account's
`issue-under-ca` checks state and audiences, charges the token price and counts in one step; the key
is unsealed in the Worker for that request only); `openssl verify -x509_strict` passes the chain to a test root.
CA4 built: dashboard page `#cas` (`frontend/js/dashboard-cas.js`, Playwright test), `dba ca` and
`dba certificate --ca` (`packages/cli/commands/ca.js`), the guide `frontend/docs/certificates.html`,
spec/credential.md §6a, and the CI sample `docs/samples/customer-ca.mjs` (openssl root, `openssl verify
-x509_strict`, a TLS server trusting only that root). The sample found that device certificates must
name the CA by its own certificate's subjectKeyIdentifier (openssl's is SHA-1), now kept at upload. Owner decisions 2026-12-13: an account
brings its own CA or intermediate, and `POST /api/v1/certificate` issues device client certificates
chained to it (mTLS for IoT devices and Cloudflare API Shield); CSR only, no private key uploads;
a year of storage is folded into `ca_create` and `ca_upload` (§9).

## 1. Why

Today `POST /api/v1/certificate` (task B3, `src/api/certificates.js`, `src/services/x509.js`)
issues a short-lived X.509 client certificate for a device's own key, signed by a CA derived from
DBA's issuer key (`/.well-known/dba-ca.pem`). A site that trusts that CA trusts every DBA account's
devices; it must then read the certificate's `urn:devicebasedauth:account:` URI to tell whose they
are. Fleets and gateways often have a PKI already: their brokers, load balancers and API Shield
trust *their* root, and they want DBA's revocable, approved devices to present certificates that
chain to it, without trusting anyone else's devices.

## 2. Shape

An account registers a **certificate authority** (`ca_…`). DBA makes the CA's key pair itself and
answers with a certificate signing request (CSR). The owner signs the CSR with their own root or
intermediate, offline, in their own PKI, and uploads the signed certificate with its chain. From
then on a device of that account asks `POST /api/v1/certificate` with `{ "ca": "ca_…" }` and gets a
certificate signed by that CA.

```
owner PKI root ──signs──▶ DBA-held issuing CA (key made and sealed by DBA) ──signs──▶ device cert (device key)
```

The customer's root key never reaches DBA, and the issuing CA's key never leaves DBA (sealed at rest
like TOTP secrets, `src/services/sealing.js`). The customer controls how far that CA reaches through
what they write into the certificate they sign: its lifetime, `pathLenConstraint: 0`, an
`extKeyUsage` of clientAuth, name constraints. Deleting it in DBA, or letting it expire, ends
issuance; certificates already out live at most 24 hours.

(Uploading an existing CA's *private key* is not offered: owner decision, §9 Q1.)

## 3. API

| Route | Access | What |
|-------|--------|------|
| `POST /api/v1/cas` `{ label, subject?: { cn, o? }, audiences? }` | `certificates:write` (new scope), recent sign-in | Make the key pair; answer `{ id, state: "pending", csr }` (PEM, PKCS#10, P-256, signed by the new key). Billable: `ca_create`. |
| `PUT /api/v1/cas/{id}/certificate` `{ chain }` | `certificates:write`, recent sign-in | PEM: the signed CA certificate first, then its parents (≤ 4). Checked (§4); `state: "active"`. A later upload replaces it (renewal by re-signing the same CSR). |
| `GET /api/v1/cas`, `GET /api/v1/cas/{id}` | `certificates:read` | Label, state, subject, chain summary (subjects, not-after, fingerprints), audiences, issued count. Never the key. |
| `DELETE /api/v1/cas/{id}` | `certificates:write`, recent sign-in | Destroys the sealed key. Audited. |
| `POST /api/v1/certificate` `{ ca?, lifetime_seconds? }` | `DEVICE` (unchanged) | With `ca`: signed by that CA, chain returned as `chain_pem`. The CA must be the device's own account's, `active`, and (when it lists `audiences`) one of the credential's audiences must be among them. |

Errors: `unknown_ca` (404), `ca_not_active` (409), `ca_chain_invalid` (400, with which check),
`ca_audience_mismatch` (403), `ca_expired` (409).

## 4. Checking an uploaded chain

All with WebCrypto in the Worker; a small DER *reader* joins the existing writer (`src/services/der.js`).

1. The first certificate's public key is the key DBA made for this CA (byte-equal SPKI).
2. It has `basicConstraints` `CA: true`, with no `pathLenConstraint` or one that allows 0 below
   it; `keyUsage` includes `keyCertSign` if present; if `extKeyUsage` is present it includes
   clientAuth.
3. Each certificate is signed by the next (ECDSA P-256/P-384/P-521 or RSA PKCS#1 v1.5, with SHA-256
   or more; nothing weaker; RSA-PSS parents are not read yet), issuer names chain, and the last is self-signed or simply the last
   given (the customer's trust anchor need not be uploaded; then 3 checks only what was given).
4. Every certificate is valid now and the CA certificate for at least another day.
5. If the CA certificate has name constraints, DBA's device certificate names (§5) must satisfy
   them; otherwise refuse with the constraint that fails.

The CA certificate's `notAfter` caps every device certificate it signs. An expired CA turns
`ca_expired` and issues nothing.

## 5. Device certificates under a customer CA

The same as today's (`deviceCertificate`): the device's own P-256 key, subject CN the device id,
SAN URIs `urn:devicebasedauth:device:…`, `…:credential:…`, `…:account:…`, EKU clientAuth only,
`CA: false`, 5 min–24 h (default 1 h), never past the credential or the CA certificate. Issuer name
and authority key id are the customer CA's. Serial: 16 random bytes. DBA keeps no copy; it counts
issuances per CA (`GET` shows the count) and audits nothing per certificate (as today).

## 6. Storage and money

- AccountDO `ca:<id>`: label, sealed private key (PKCS#8 under the account's sealing scope),
  public JWK, CSR, chain (≤ 5 certificates, ≤ 16 KiB), audiences, state, timestamps, counter. At most
  10 CAs per account.
- Prices (`src/utils/pricing.js`, `cost-policy.js` counts): `ca_create` (key generation, CSR
  signing, one row) and `ca_upload` (chain parse and signature checks: CPU), each at its floor and
  marked proposed, each including a year of the record's storage (§9 Q2); issuing under a CA stays
  the `token` price unless its CPU count says otherwise (one ECDSA signature, as today). A CA whose
  certificate expired more than a year ago, with no upload since, is deleted (its key destroyed).
  As built (CA2): kept until a year after its last payment (create or upload) or a year after its
  certificate's notAfter, whichever is later; the account's alarm deletes it (`ca.expired_deleted`).
- As built (CA2): the key is made and sealed in the Worker (sealing AAD binds account and CA id),
  so the account's object never holds it in the clear. The chain is checked in the Worker before
  the account's object charges `ca_upload`: a refused chain costs nothing, like other input
  validation; the rate limit bounds its CPU. The CA certificate's subject (DER) is kept as
  `issuer_name` for CA3's device certificates.

## 7. Surfaces

- Dashboard: "Certificate authorities" page (create, download CSR, paste chain, delete, issued
  count).
- CLI: `dba ca create|upload|list|delete`, `dba certificate --ca ca_…` (prints cert + chain PEM).
- Docs: a page on mTLS with your own PKI (API Shield: upload *your* root, not DBA's bundle), the
  OpenAPI summaries, spec/credential.md §6a (customer CAs), errors catalog.
- Samples (CI-executed; as built in Node with openssl rather than Python): makes a throwaway root, signs the CSR, uploads
  the chain, gets a device certificate and verifies the chain to its root; a second run shows a
  CA certificate with `pathLenConstraint` 0 and name constraints accepted, and one without
  `CA: true` refused.

## 8. Steps

| Step | What | Done when |
|------|------|-----------|
| CA1 ✅ | DER reader; certificate and CSR parsing; chain checks (§4) with vectors from openssl-made chains (EC and RSA parents) | Unit tests pass on good and bad chains |
| CA2 ✅ | `POST /api/v1/cas` (key, sealed; CSR), `PUT …/certificate`, GET, DELETE; scopes, audit, prices | Integration tests; price-floor test |
| CA3 ✅ | `POST /api/v1/certificate { ca }`, chain in the answer, audience restriction, caps | Integration test verifies chain to a test root |
| CA4 ✅ | Dashboard page, CLI, docs page, OpenAPI, sample | Samples pass in CI; Playwright test |

## 9. Owner decisions (2026-12-13)

1. **Upload an existing CA's private key too?** Decided: no; CSR only (§2). Customers who want
   their root itself to sign can still sign DBA's CSR with it; DBA never holds a key it did not
   make. Accepting keys means DBA stores a customer's root, whose compromise reaches beyond DBA.
2. **Rent for a CA record.** Decided: fold a year's storage into the prices. A CA lives for years and holds a sealed key. The option was: fold a year's
   storage into `ca_create` and `ca_upload` (a renewal re-uploads), so nothing is kept unpaid past
   the CA certificate's own lifetime plus a year; or charge monthly rent once `^record-rent`
   settles how.

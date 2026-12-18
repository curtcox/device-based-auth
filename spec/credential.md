# Device credential format, version 1

Status: in production. Implemented by `packages/verify` (JavaScript, the reference), with ports in
`packages/verify-python` and `packages/verify-go`; the choice of JWS awaits the owner's approval
(task D2). Conformance vectors: [`vectors/credentials.json`](vectors/credentials.json) (signatures),
[`vectors/evaluation.json`](vectors/evaluation.json) (grant evaluation; see
[evaluation.md](evaluation.md)).

The key words MUST, MUST NOT, SHOULD and MAY are used as in RFC 2119.

## 1. Overview

A **device credential** is a compact JWS (RFC 7515) signed by devicebasedauth.org with ES256
(ECDSA P-256, SHA-256, raw `r‖s` signature). Its payload is plain JSON that lists what one device
may do. The credential is bound to a key pair the device generated itself: every use is
accompanied by a **DPoP proof** (RFC 9449) signed with the device's private key. The issuer never
sees that private key.

Credentials are not secret, but they are useless without the private key. Anyone can read one by
base64url-decoding its middle segment.

## 2. Header

| Member | Value |
|--------|-------|
| `typ` | `dba-device+jwt` (credential) or `dba-access+jwt` (short-lived access token, §6) |
| `alg` | `ES256` — the only algorithm. Verifiers MUST reject anything else. |
| `kid` | Issuer key id; look it up in `https://devicebasedauth.org/.well-known/jwks.json`. |

## 3. Payload

| Claim | Required | Meaning |
|-------|----------|---------|
| `iss` | yes | `https://devicebasedauth.org` |
| `sub` | yes | Device id, `dev_` + 8–64 alphanumerics. Stable for a device key within an account. |
| `acct` | yes | The issuing devicebasedauth.org account (1–128 of `[A-Za-z0-9_-]`). Relying parties map it to a local account (account linking). |
| `aud` | yes | Non-empty array of audience names (site domains) the credential is valid for. |
| `cid` | yes | Credential id, `crd_` + 8–64 alphanumerics. Stable across renewals; revoking it revokes every version. |
| `jti` | yes | Unique id of this version, `<cid>.<version>` (a random `tok_…` id on access tokens, §6). |
| `iat`, `nbf`, `exp` | yes | NumericDate seconds. `exp > nbf`. Verifiers allow 60 s clock skew. |
| `cnf.jkt` | yes (device) | RFC 7638 SHA-256 thumbprint of the device public key. Absent on access tokens. |
| `device` | no | `{ name, kind, key_protection }` for display (devicebasedauth.org always includes it; `name` is plain text of at most 100 characters). `kind` ∈ `browser`, `phone`, `desktop`, `server`, `cli`, `agent`, `iot`, `workload` (a workload credential, §6c), `other`, `service` (issuer-managed service record, §6b), `connector` (an MCP client's connector token, §6d). `key_protection` ∈ `webcrypto-nonextractable`, `secure-enclave`, `android-keystore`, `tpm`, `os-keychain`, `software`. Self-reported unless `device.attestation` is present (§3a). |
| `grants` | yes | 1–32 grants; see [evaluation.md](evaluation.md). |
| `status.status_list` | yes | `{ idx, uri }` — the credential's bit in an IETF OAuth Token Status List. |
| `ver` | yes | Grant vocabulary version: `1`, or `2` when any grant has `net` (evaluation.md §3.10), a polygon area (evaluation.md §3.4) or a gate entry with `timeout_s` over 86 400 (evaluation.md §3.6, webhook gates only); a credential with any of these and `ver` 1 is invalid. Issuers use `1` whenever they can, so older verifiers keep accepting those credentials. |
| `svc` | no | Issuer-managed service purpose (`joined-view`, §6b; `connector`, §6d); only on short-lived tokens. No device key exists for a service record. |
| `sub_<provider>` | no | The owner's linked identity at a vendor (`sub_github`, `sub_microsoft`, `sub_google`, `sub_anthropic`, `sub_openai`), present if and only if a grant asks for it with `require.subject` (§3b). |
| `requested_by` | no | The origin that asked for this device through the embeddable frame, as the owner approved it. Kept across renewals. Sites may show it; it is not proof a page there holds the key and adds no authority. |
| `confirm` | no | `{ gates, every_s, net? }`: the credential authenticates only while the device holds a confirmation (§9) issued within the last `every_s` seconds (300–604 800). `gates` lists the gate entries that confirm it ([evaluation.md](evaluation.md) §3.6). When present, every grant also carries `require.confirmation: true`, so verifiers that predate confirmations deny the credential instead of ignoring this claim. |

Unknown top-level claims MUST be ignored. Unknown **grant** members MUST make that grant deny.

### Example

```json
{
  "iss": "https://devicebasedauth.org",
  "sub": "dev_7Q2M9X4K1B",
  "acct": "user_2abc",
  "aud": ["hashbin.org"],
  "cid": "crd_K3J8P1W6ZQ",
  "jti": "crd_K3J8P1W6ZQ.1",
  "iat": 1795017600, "nbf": 1795017600, "exp": 1797609600,
  "cnf": { "jkt": "0ZcOCORZNYy-DWpqq30jZyJGHTN0d2HglBV3uiguA4I" },
  "device": { "name": "Laptop — Firefox", "kind": "browser", "key_protection": "webcrypto-nonextractable" },
  "grants": [{
    "actions": ["hashbin:content:write"],
    "when": { "tz": "America/Chicago", "windows": [{ "days": ["mon","tue","wed","thu","fri"], "from": "08:00", "to": "18:00" }] },
    "where": { "source": "network", "countries": ["US"] },
    "limits": { "spend_usd_per_month": 5 }
  }],
  "status": { "status_list": { "idx": 48213, "uri": "https://status.devicebasedauth.org/v1/lists/7" } },
  "ver": 1
}
```

## 3a. Device key attestation

`device.attestation` is present only when the issuer verified platform evidence, at enrollment,
that the device key was generated inside secure hardware. Devices cannot set it: the issuer drops
any `attestation` a device or API caller puts in `device`. Verifiers may rely on it as far as they
trust the issuer; it says nothing about the device after `verified_at`, and it is removed when a
credential rotates to a new key.

| Member | Meaning |
|--------|---------|
| `format` | `android-key` (Android Key Attestation), `apple-appattest` (Apple App Attest) or `tpm` (TPM 2.0). |
| `security_level` | `tee`, `strongbox`, `secure_enclave` or `tpm`: where the key lives. Software keys are never attested. |
| `tpm_manufacturer` | `tpm` only: the TPM vendor id from the attestation key's certificate (e.g. `NTC`, `IFX`, `INTC`, `AMD`). |
| `app_id` | `apple-appattest`: the app (`TEAMID.bundle.id`) that Apple attested and that reported the key. `android-key`: `android:<package>:<SHA-256 of the app's signing certificate, lowercase hex>`, from the key description's `attestationApplicationId`, present only when it names exactly one package and one signing certificate. Android's OS (not the secure hardware) fills this in, so evaluators trust it only alongside `verified_boot: "verified"` and `device_locked: true` (evaluation.md §3.6). |
| `environment` | `apple-appattest` only: `production` (App Store, TestFlight, enterprise) or `development`. |
| `verified_boot` | `verified`, `self_signed`, `unverified`, `failed` or `unknown` (Android root of trust), when reported. |
| `device_locked` | Whether the bootloader was locked, when reported. |
| `attestation_version` | The Keymaster/KeyMint attestation version. |
| `verified_at` | NumericDate the issuer checked the evidence. |

With an attestation, `key_protection` is set by the issuer (`android-keystore`, `secure-enclave` or `tpm`).

**Android.** The device asks `POST /api/v1/enrollments/attestation-challenge` for a challenge (a
43-character string, valid 10 minutes), generates its P-256 signing key in the Android Keystore
with `setAttestationChallenge(<the challenge's ASCII bytes>)`, and adds
`attestation: { format: "android-key", challenge, x5c }` to its enrollment request, `x5c` being the
key's certificate chain (base64 DER, leaf first). The issuer accepts it only when:

1. the chain has 2–8 certificates, each signed by the next, the last by itself, and its public key
   is a pinned Google hardware attestation root;
2. no certificate is expired (the leaf's `notBefore` is set by the device clock and not checked)
   or on Google's attestation revocation list (if the list cannot be fetched, enrollment fails
   with `503 attestation_unavailable` rather than continuing unattested);
3. the KeyDescription extension (OID 1.3.6.1.4.1.11129.2.1.17) is in the leaf **only** — otherwise
   an attested signing key could sign a forged leaf;
4. the leaf's public key is the enrolled key, and the hardware-enforced list says it was generated
   on the device (`origin` GENERATED), as an EC P-256 key with purpose SIGN, at TEE or StrongBox
   level for both attestation and KeyMint;
5. the challenge in the extension equals the request's `challenge`, which the issuer made and has
   not expired.

The issuer also reads `attestationApplicationId` (tag 709) into `app_id` as above; an unreadable or
ambiguous value (a shared UID's several packages, a rotated signing key's several digests) leaves
`app_id` out rather than failing the enrollment.

**Apple.** App Attest cannot attest an arbitrary key: Apple attests a key of its own and says
which app, on a genuine Apple device, holds it. So the app generates its P-256 signing key in the
Secure Enclave (`kSecAttrTokenIDSecureEnclave`), gets a challenge as above, calls
`DCAppAttestService.generateKey()` and then `attestKey(keyId, clientDataHash:)` with
`clientDataHash = SHA-256("<challenge>.<JWK thumbprint (RFC 7638) of the Secure Enclave key>")`,
and adds `attestation: { format: "apple-appattest", challenge, app_id, key_id, object }` to its
enrollment request (`key_id` and `object` base64; `app_id` is `TEAMID.bundle.id`). The issuer
follows Apple's "Validating apps that connect to your server" and accepts it only when:

1. `object` is CBOR with `fmt` `apple-appattest` and an `x5c` of the credential certificate and
   its intermediate; the certificate is signed by the intermediate, the intermediate by the pinned
   Apple App Attestation Root CA, and neither is outside its validity period;
2. the certificate's extension 1.2.840.113635.100.8.2 holds
   `SHA-256(authData ‖ SHA-256("<challenge>.<thumbprint>"))`, with the enrolled key's thumbprint
   and a challenge the issuer made and has not expired;
3. `key_id` is the SHA-256 of the certificate's public key and is also `authData`'s credential id;
4. `authData`'s RP id hash is `SHA-256(app_id)`, its counter is 0, and its AAGUID names the
   production or development environment.

The app's receipt (for Apple's fraud-metric service) is not used. What this proves is that a
genuine copy of `app_id` reported the key, so it is only as good as that app: the
`secure_enclave` level counts for `require.attestation` only in grants that also name the app
(`require.app_ids`, evaluation.md §3.6).

**TPM 2.0.** The device creates its P-256 signing key inside the TPM (on Windows, the Platform
Crypto Provider) and has the TPM's attestation identity key (AIK) certify it with `TPM2_Certify`,
passing `qualifyingData = SHA-256("<challenge>.<JWK thumbprint of the key>")` (on Windows, the
`NCryptCreateClaim` nonce with the "Windows AIK" as authority). It adds
`attestation: { format: "tpm", challenge, alg, x5c, sig, cert_info, pub_area }`: `alg` is the
COSE algorithm of the AIK's signature (`-257` RS256 or `-65535` RS1), `x5c` the AIK certificate
then its CA certificates (base64 DER, root left out), and `sig`, `cert_info` (the `TPMS_ATTEST`)
and `pub_area` (the key's `TPMT_PUBLIC`) base64. The issuer follows the WebAuthn `tpm`
attestation format (§8.3) and accepts it only when:

1. the chain has 1–5 certificates, each signed by the next and the last by the pinned Microsoft
   TPM Root Certificate Authority 2014, none outside its validity period, and the last not on the
   root's CRL (signed by the root and current to within 7 days past its `nextUpdate`; if it
   cannot be fetched, enrollment fails with `503 attestation_unavailable`); Microsoft issues AIK
   certificates only to TPMs whose endorsement certificate it has checked;
2. the AIK certificate has extended key usage 2.23.133.8.3, is not a CA, and names the TPM
   manufacturer in its subject alternative name;
3. the AIK certificate's key signed `cert_info` (RS1 is accepted: the AIK is a restricted key, so
   the TPM signs only structures it built itself, with at most 64 caller-chosen bytes);
4. `cert_info` is a TPM-generated `TPM_ST_ATTEST_CERTIFY` whose `extraData` is the qualifying data
   above, for a challenge the issuer made and has not expired, and whose certified name is the
   name of `pub_area` (SHA-256, SHA-384 or SHA-512);
5. `pub_area` is an ECC NIST P-256 key equal to the enrolled key, with `fixedTPM`, `fixedParent`,
   `sensitiveDataOrigin` and `sign` set: generated in this TPM and unable to leave it.

AIK certificates themselves carry no revocation pointer.

**TPM 2.0 by EK credential activation.** A TPM whose attestation key (AK) has no certificate from
Microsoft (most Linux machines) proves instead that its AK lives beside its endorsement key (EK),
whose certificate the TPM manufacturer issued. It takes one extra round trip, and the result is the
same `{ format: "tpm", security_level: "tpm", tpm_manufacturer }` claim:

1. With a challenge, the device sends `POST /api/v1/enrollments/tpm-activation` with
   `{ challenge, ek_certificate, ek_chain, ak_pub_area, pub_area, cert_info, sig }`: its RSA-2048
   EK certificate (DER, base64), optional CA certificates above it, the AK's public area (a
   restricted signing key with `fixedTPM`, `fixedParent` and `sensitiveDataOrigin`, not a
   decryption key), and a `TPM2_Certify` of the device key by the AK (`TPMS_ATTEST` and its
   `TPMT_SIGNATURE`, RSASSA or ECDSA). The issuer checks that the EK certificate chains to a TPM
   manufacturer's EK CA (Infineon, STMicroelectronics, Nuvoton, Intel, Nationz; the list Keylime
   keeps), that it names the TPM manufacturer, that the AK signed `cert_info`, and that `cert_info`
   names exactly `pub_area`, a P-256 key with the attributes above (rule 5). The certify's
   `extraData` is not checked: freshness comes from step 2.
2. The issuer answers with a fresh 32-byte secret wrapped by `TPM2_MakeCredential` for that EK and
   the AK's name (`id_object`, `encrypted_secret`, and both as tpm2-tools' `credential_blob` file),
   and an `activation` token valid 10 minutes holding the challenge, the device key's thumbprint,
   the manufacturer and the secret's SHA-256. Only the TPM holding that EK can unwrap the secret, and
   only while the AK is loaded in it (`TPM2_ActivateCredential`).
3. The enrollment request carries `attestation: { format: "tpm-ek", challenge, activation, secret }`
   (the secret base64); the issuer checks the token is for this challenge and the enrolled key and
   that the secret hashes to the one it wrapped.

EK certificates' validity periods are not checked, since an EK identifies a TPM for its life and
many genuine EK certificates come from since-expired intermediates. The EK certificate and any CA in
`ek_chain` are checked against the CRL distribution points they name (CRL signed by its issuer and
current; enrollment fails closed with 503 when a list cannot be fetched; skipped for a CA that has
itself expired, and for pinned anchors). Only RSA-2048 EKs (TCG template L-1) are supported.

Any failure refuses the enrollment with `400 invalid_attestation`; a device that wants a credential
without attestation omits the member.

## 3b. Subject claims

A grant with `require.subject: ["github", …]` (evaluation.md §3.6) asks that the credential show
its audiences who owns it at that vendor, so a site can tell offline which GitHub user, Entra user,
Google, Claude or OpenAI account the device belongs to. devicebasedauth.org fills each
`sub_<provider>` claim from the account's linked identities when the owner approves the
credential; it refuses to issue when the account has no identity, or more than one, linked at that
provider (`409 identity_not_linked`, `identity_ambiguous`), and never adds one to a workload
credential (§6c) or to a credential a device delegates unless the delegating credential carries it.

| Member | Meaning |
|--------|---------|
| `instance` | The vendor instance: `github.com` (or a GitHub Enterprise host), the Entra tenant id, `accounts.google.com`, `claude.ai`, `chatgpt.com`. |
| `id` | The vendor's immutable user id (GitHub user id, Entra object id, Google `sub`, …). Match on this. |
| others | Shown names as the vendor reported them at linking: `login` (GitHub), `upn` and `email` (Microsoft), `email` (the others). They can change; never authorize on them. |

Verifiers treat the claims as structural (§5 step 2, `invalid_claims`): for every provider some
grant asks for, the claim is an object of at most 8 members, all strings of 1–255 characters,
including `instance` and `id`; a `sub_<provider>` claim for one of the five providers that no
grant asks for is also invalid. Other claims beginning `sub_` are ignored like any unknown claim.
Access tokens (§6) carry the claims their remaining grants ask for. Unlinking the identity revokes
every credential carrying it.

```json
"grants": [{ "actions": ["cronly:jobs:write"], "require": { "subject": ["github"] } }],
"sub_github": { "instance": "github.com", "id": "583231", "login": "octocat" }
```

## 4. Presenting a credential

```
Authorization: DBA <credential>
DPoP: <proof>
```

The proof is a JWS with header `{ "typ": "dpop+jwt", "alg": "ES256", "jwk": <device public JWK> }`
and payload:

| Claim | Meaning |
|-------|---------|
| `jti` | Random, 8–128 characters, single use. |
| `htm` | HTTP method, upper case. |
| `htu` | Request URL without query or fragment: `scheme://host[:port]/path`. |
| `iat` | Seconds. Accepted from 120 s before to 60 s after the verifier's clock. |
| `ath` | base64url SHA-256 of the credential string. |
| `nonce` | Only when the verifier issued one. |
| `loc` | Optional device-reported location `{ lat, lon, acc_m, t }` (§5 of evaluation.md). |

**Nonce challenges (RFC 9449 §8).** A verifier whose replay cache may have lost proofs it saw (it
keeps them in memory and has just started) cannot tell a fresh proof from a replayed one. It may
answer `401` with `WWW-Authenticate: DPoP error="use_dpop_nonce"` and a `DPoP-Nonce` header; the
device makes a new proof with `nonce` set to that value and sends the request once more, and puts
the latest nonce it was given by that origin in its later proofs. devicebasedauth.org's own API
does this for the first 60 s after an account's object starts: a proof with an `iat` earlier
than 60 s after the start (the window in which an earlier object could have accepted it) must
carry the object's nonce. The error body also carries `code: "use_dpop_nonce"` and `dpop_nonce`.
Clients that cannot send a request twice (a curl command line) get the nonce first from
`POST /api/v1/dpop-nonce`, which costs nothing. A verifier that measures round-trip time for a grant's
`net.client.latency` uses the same challenge, with a nonce that encodes its own clock
(evaluation.md §3.10). Sites that do the same with their own replay cache
can rely on the browser SDK (v1.4.0+) answering the challenge; timed nonces are answered by the
CLI and the browser SDK from v1.5.0.

## 5. Verification

A verifier MUST:

1. Decode the JWS; require `typ`, `alg: ES256`, a known `kid`; verify the signature.
2. Require `iss`, structurally valid claims, its own audience in `aud`, and `nbf − 60 ≤ now < exp + 60`.
3. Verify the DPoP proof: signature by `header.jwk`; `jkt(header.jwk) == cnf.jkt`; `htm`, `htu`,
   `iat` window, `ath`; and `jti` not seen before (keep a replay cache for at least 3 minutes).
4. Check revocation: bit `idx` of the status list at `uri` must be 0. Status lists are themselves
   JWTs (`typ: statuslist+jwt`) signed by the issuer with `sub` equal to `uri`; cache them for at
   most their `ttl` (the service publishes 60 s; verifiers SHOULD cache ≤ 5 minutes).
5. If the request carries `DBA-Confirmation`, verify it (§9) and refuse the request when it does
   not verify; a confirmation presented as this credential's and that is not is never ignored.
6. Evaluate the grants for the requested action ([evaluation.md](evaluation.md)), passing the
   verified confirmation's `iat`, `exp` and `by_timeout`, and the audience's catalog entry for
   the action (evaluation.md §3.8).

Evaluation (6) comes last; the reference library checks revocation (4) together with 1–2,
before the proof. If the JWKS or status list cannot be fetched, verifiers MUST fail closed (deny).

**Failure codes**, shared by the reference library and its ports: `credential_required` (no
`Authorization: DBA` credential or DBA access token in the request), `access_tokens_not_accepted`
(a verifier set to refuse them, §6), `invalid_format`, `wrong_type`,
`unknown_kid`, `invalid_signature`, `wrong_issuer`, `invalid_claims`, `wrong_audience`,
`not_yet_valid`, `expired` (steps 1–2); `proof_required`, `invalid_proof`, `key_mismatch`,
`stale_proof`, `use_dpop_nonce`, `replayed_proof` (step 3); `revoked`, `status_unavailable`
(step 4); a confirmation's codes (§9) prefixed `confirmation_` (step 5); `jwks_unavailable` when
the JWKS cannot be fetched, and `catalog_unavailable` when a verifier set to load the audience's
catalog has no copy of it. Conformance vectors: `credentials` and `proofs` in
[`vectors/credentials.json`](vectors/credentials.json).

**Withdrawn issuer keys.** When an issuer key is compromised the service removes it from the JWKS,
so every credential it signed fails step 1 (`unknown_kid`) once verifier caches refresh; verifiers
that see an unknown `kid` SHOULD refetch the JWKS before denying, and need nothing else. Devices
replace such a credential with `POST /api/v1/credentials/{cid}/renew`, which accepts it only if the
account's registry holds that exact credential (byte for byte) and it is unrevoked and unexpired;
the renewal is signed by the current key, keeps `cid` and the status index, and is free. Any other
DBA API answers such a credential with 401 `reissue_required`.

## 6. Access tokens

`POST /api/v1/token` exchanges a credential + proof for a bearer token with `typ: dba-access+jwt`,
lifetime ≤ 10 minutes, one audience, a random `jti` (`tok_…`), the same grants (without `require.confirmation`, §9), the same `status`
and `device`, and no `cnf` or `confirm`. It is
presented as `Authorization: Bearer <token>` and verified the same way minus step 3. Audiences MAY
refuse access tokens.

## 6a. X.509 client certificates

For relying parties that authenticate with mutual TLS (for example Cloudflare API Shield), a device
can exchange its credential for an X.509 v3 certificate over its own key:
`POST /api/v1/certificate` with `{ "lifetime_seconds": 300–86400 }` (default 3600), authenticated
by the credential and a DPoP proof. The certificate never outlives the credential.

| Field | Value |
|-------|-------|
| Signature | `ecdsa-with-SHA256` by the CA certificate of the active issuer key |
| Issuer | `O=devicebasedauth.org, CN=devicebasedauth.org device CA <kid>`; the CA certificates are published at `/.well-known/dba-ca.pem` (one per issuer key, path length 0) |
| Subject | `O=devicebasedauth.org, CN=<device id>` (the credential's `sub`) |
| Subject public key | The device's P-256 key (`cnf.jkt` of the credential) |
| Validity | `notBefore` 60 s in the past; `notAfter` at most 24 h later, never past `exp` |
| subjectAltName | URIs `urn:devicebasedauth:device:<sub>`, `urn:devicebasedauth:credential:<cid>`, `urn:devicebasedauth:account:<acct>` |
| Extensions | basicConstraints `CA:FALSE` (critical), keyUsage `digitalSignature` (critical), extendedKeyUsage `clientAuth`, subject and authority key identifiers (first 20 bytes of SHA-256 over the public point) |

A certificate carries **no grants** and mTLS cannot see revocation: it only proves that the client
holds a device key that devicebasedauth.org vouched for within the last day. Relying parties look up
the credential named in the subjectAltName (or require the credential as well) to decide actions,
and keep certificate lifetimes short.

### Under the account's own certificate authority

An account may register certificate authorities of its own (`/api/v1/cas`, up to 10): devicebasedauth.org
makes each one's P-256 key, keeps it sealed and never returns it, and answers a PKCS#10 CSR asking for
`basicConstraints CA:TRUE, pathLenConstraint 0` and `keyUsage keyCertSign, cRLSign`. The owner signs it
in their own PKI and uploads the chain (the CA certificate first, then its parents, at most 5). The chain
must be for that key, every certificate a CA allowed to sign what is below it (path lengths, keyUsage,
extendedKeyUsage including `clientAuth` when present), each signed by the next with ECDSA or RSA PKCS#1
v1.5 over SHA-256 or more, all valid now and the CA certificate for at least another day. Name
constraints on URIs or directory names are refused (the device certificate's names could not meet them).

`POST /api/v1/certificate` with `{ "ca": "ca_…" }` then issues the same certificate as above, except:

| Field | Value |
|-------|-------|
| Signature | `ecdsa-with-SHA256` by the account's CA key |
| Issuer | The CA certificate's subject, byte for byte |
| Validity | Also never past the CA certificate's `notAfter` |
| Authority key identifier | The CA certificate's subjectKeyIdentifier (when it has none, as above) |

The answer adds `chain_pem` (the uploaded chain) for the client to present after its certificate. The
CA must be the credential's own account's and active; when it lists audiences, one of the credential's
audiences must be among them (`403 ca_audience_mismatch`). A relying party trusts the owner's root, not
devicebasedauth.org's CA, so it accepts only that account's devices.

## 6b. Issuer-managed service credentials

A joined-view service credential is an explicit, revocable record in the consenting owner's
account, with `kind: "service"`, `purpose: "joined-view"`, selected audiences and only actions
flagged `service: true` in those audiences' catalogs. It has a status-list bit but no device key,
`cnf`, exported credential, or device row. It cannot publish, run, spend, or sign in.

DBA mints `dba-access+jwt` tokens from it with exactly one audience, a lifetime of at most
300 seconds (never past the service record's expiry), `svc: "joined-view"`, and
`device: { name: "devicebasedauth.org joined view", kind: "service" }`. `sub` is a synthetic
`dev_…` identity for compatibility; it does not identify a device or a public key. The token
carries only that audience's read grants and the service record's status entry. Revocation uses
the normal status list and revocation webhook protocol. Tokens never leave DBA except in the
Authorization header of its server-to-server summary request.

Relying parties opt in explicitly. A service read MUST NOT create a device row, incur device
rent, grant a session, or appear in a user's devices. Its audit actor is
"devicebasedauth.org joined view". Older verifiers ignore `svc` as an unknown claim; read-only
grants preserve their authorization behavior. Services MUST still enforce the token's actions.

## 6c. Workload credentials

A workload credential (task B17 VX5) is an ordinary device credential issued to a key a workload
generated for itself (a GitHub Actions runner, a Google service account's job) in exchange for the
workload's own OIDC token, under a **trust policy** the account owner created
(`POST /api/v1/workload/trust-policies`, then `POST /api/v1/workload/token`). It differs only in:

- `device.kind` is `workload` and `device.name` says where it ran ("GitHub Actions acme/site run 42").
- A `wl` claim records what the workload proved, by immutable id, plus the policy:
  `{ "policy": "wtp_…", "github": { "repository_id", "repository_owner_id", "repository", "ref",
  "sha", "run_id", "run_attempt", "workflow_ref", "job_workflow_ref"?, "environment"?,
  "event_name", "actor_id", "runner_environment" } }`,
  `{ "policy": "wtp_…", "google": { "sub", "email"?, "apps_script_client_id"?, "spiffe_id"? } }`,
  or `{ "policy": "wtp_…", "entra": { "tid", "oid", "role", "azp"?, "kind"? } }`. Values are the issuer's strings, each at
  most 300 characters. Names (`repository`, `email`) are for audit display only.
- Its lifetime is the policy's `token_lifetime_s` (300 to 3,600 seconds) or less, and it is never
  renewed: the workload exchanges a fresh token instead.
- Its grants are exactly the policy's; a policy cannot grant `dba:` actions.

Verifiers treat it like any device credential (`cnf`, DPoP, status list). Sites MAY show `wl` in
audit logs and MAY refuse workload credentials for actions they reserve for people. A site that
reserves all its actions for people sets `createVerifier({ …, refuseWorkloads: true })` (Python
`refuse_workloads=True`, Go `RefuseWorkloads`): a verified credential with a `wl` claim or device
kind `workload` (`isWorkload` / `is_workload` / `IsWorkload`) is then refused with 403
`workload_not_accepted`; a site that refuses only some actions checks `isWorkload(result.payload)`
itself. The credential vectors mark these cases with `workload`.

**Bearer form.** A policy created with `bearer_allowed: true` also answers an exchange that sends
`requested_token_type: "urn:ietf:params:oauth:token-type:access_token"` (and `audience`, unless
the policy has one) instead of `public_jwk`, for steps that cannot keep a key (a `curl` in a
workflow). The answer is an access token (§6, `dba-access+jwt`, no `cnf`) for that one audience
with the policy's grants in its namespace, the `wl` claim, and a lifetime of at most 300 seconds.
Its `cid` and status entry are the policy's own service record (`purpose: "workload-bearer"`,
listed under Credentials): deleting the policy, or revoking that record, ends every bearer token it
issued. Sites that refuse access tokens refuse these too.

**Apps Script.** A `google` policy may match `{ apps_script_client_id, subject }` instead of
`{ service_account_id, email? }` (never both). Google signs `ScriptApp.getIdentityToken()` for
the effective user, with the script project's OAuth client id as `aud`; the caller cannot choose
DBA as its audience. DBA MUST verify that exact audience, the exact immutable user `sub`
(`subject`), and, when present, `azp` equal to the same client id. Multiple audiences are refused.
The resulting `wl.google` carries `sub` and `apps_script_client_id`; it grants only the policy's
permissions and does not link an identity or create a connector. Without a vendor `jti`, the
single-use key includes the issuer, user, issue time and script client id, so separate scripts
do not collide and a second policy cannot re-exchange the same token. Apps Script may cache the
result until its expiry; Google may return the same ID token on repeated calls. The existing
`workload_exchange` price applies. This surface is behind `google_apps_script_workloads`
(off in production until a live Google check; service-account policies remain available).

## 6d. Connector tokens

A connector record (task B17 VX6) is what an owner creates by connecting an MCP client (Claude,
ChatGPT, Claude Code, …) to a first-party site's MCP server with DBA as the authorization server.
There is one record per client: a service credential (`kind: "service"`, `purpose: "connector"`)
with a status-list bit, a synthetic `dev_…` subject, no device key, and one grant per site the
owner allowed. A consent for another site's MCP URL extends the same record; revoking it (one
Revoke under Credentials, or a rotated-away refresh token presented again outside its grace
window) ends every site.

**Client-certificate CA binding (`cnf.ca`, VX6/OA1 §6.3).** A connector token (`at+jwt`) MAY carry
`cnf: { "ca": "<CA identifier>" }` (a non-empty string up to 256 characters naming the expected
issuing CA's Subject Key Identifier or Distinguished Name; behind `chatgpt_mtls` for ChatGPT).
Verifiers accepting such a token MUST require a verified mTLS client certificate (e.g. Cloudflare
`request.cf.tlsClientAuth` with `certPresented === "1"` and `certVerified === "SUCCESS"`) whose
issuer matches `cnf.ca`, refusing missing or mismatched certificates with 401. Request workspace
metadata (`openai/organization`) is trusted for `require.chatgpt_workspace` ONLY when this check
passes.

One consent can cover several sites: the consent screen offers the other first-party sites, and
those the owner ticks (none to begin with; `also` in `POST /oauth/authorize`, site names) are added to the
record with their read-only default actions, never narrowing what a site already had. When the
client later authorizes one of those sites, the consent page first posts the request with
`only_if_granted: true`; if the client's live record already grants every action asked for, the
answer is the redirect with a code (no screen, no recent sign-in, and nothing the record had is
taken away), otherwise `{ consent_required: true }` and the screen is shown.

**Monthly limits.** The screen offers a monthly limit for each site and says when there is none.
`budgets` in `POST /oauth/authorize` (`{ "hashbin.org": 5, "cronly.org": null }`, dollars; `null`
removes a limit) puts them in each site's grant as `limits.spend_usd_per_month`, which the site
enforces for the record's `cid`. A site not named, or a consent without a screen, keeps its limit.
`{ consent_required: true }` carries the current `budgets`. A change applies from the next token.

The client receives, per site, a bearer token with header `typ: "at+jwt"` and the payload of an
access token (§6) plus:

- `svc: "connector"` and `client_id` (the client's CIMD URL or `dbamcp_` id, at most 512 characters);
- `aud` naming exactly one site (`hashbin.org`), and only that site's grant;
- `device: { "name": "<client> (connector)", "kind": "connector" }`;
- a lifetime of at most 3,600 seconds and no `cnf`.

The client renews it with a refresh token for that site, which rotates on every use (ChatGPT's
stays the same: its known-client entry asks for stable refresh tokens). For 120 seconds after a
rotation, while its successor is unused, the token just rotated away still works and gets exactly
the same successor again (each successor is derived from its predecessor), so racing or retried
refreshes from one client converge instead of revoking the record. A record lasts a year from its
latest consent.

**Unpaid refreshes.** A refresh is charged to the account, and an MCP client reads a refused one as
a dead connection. So for a site that handles it (subetha.us), a refresh the balance can't pay for
still succeeds: the token is free, lives 120 seconds and carries `unpaid: true`. A site that gets
such a token MUST keep the connection and refuse to act on it, answering each call with a 402 that
says to add credit at the issuer. The next refresh after a top-up is charged and gives an ordinary
token. For other sites, and for `/mcp/all`, the refresh fails with `temporarily_unavailable` and
the refresh token keeps working.

Sites opt in: `createVerifier({ …, acceptConnectorTokens: true })` (or `createSiteAuth`) claims
`Authorization: Bearer` tokens whose header is `at+jwt` and whose payload says
`svc: "connector"`, verifies them like access tokens (signature, issuer, audience, time, status
list) and reports `kind: "connector"`; the Python (`accept_connector_tokens=True`) and Go
(`AcceptConnectorTokens`) verifiers do the same and pass the same vectors. Without the option they are refused with
`connector_tokens_not_accepted`; `typ: "any"` never includes them. Sites SHOULD accept them only
on their MCP endpoint unless they decide otherwise, and MUST still enforce the grant's actions
and spend caps.

**Link checks.** Before the owner approves a client for a site, the consent page asks
`GET /api/v1/oauth/site-link?resource=…` (dashboard session) whether the account is linked
there, and when the answer is no it offers the site's `signin_url` (create an account by signing
in with DBA) and `link_url` (link an existing one). Approval is never blocked. DBA asks only a
site whose `dba-site.json` lists `link-check` in `service_tokens` and gives `link_status_url`:
it sends `GET` there with `Authorization: Bearer` and a JWS it signs with its issuer key,
header `typ: "dba-link-check+jwt"`, payload `{ iss, aud: [site], acct, svc: "link-check", jti,
iat, exp }` with a 60-second lifetime, and no status list. The site verifies it with the issuer's
JWKS (issuer, audience, type, lifetime of at most 120 seconds, `svc`) and answers
`{ site, linked: boolean }`, nothing more, uncached. Anything else is `linked: null`, and the page says nothing. subetha.us
answers at `/v1/dba/link-status`.

 may also get a record's token without
a consent screen by presenting, at `/oauth/token`, a vendor's assertion about the owner: an RFC
8693 token exchange with an Entra SSO access token for DBA's API or a Google Workspace add-on ID
token (naming a linked identity), or an RFC 7523 `jwt-bearer` grant with an ID-JAG
(`typ: oauth-id-jag+jwt`) from an issuer the account registered, matched by the account's
verified email and usable once. Either way the answer is the same token format for 15 minutes,
without a refresh token; nothing (account, link, record or grant) is ever created from one.

## 7. Status lists

Status lists follow the IETF OAuth Token Status List draft: 1 bit per credential, byte
`floor(idx / 8)`, bit `idx mod 8` (least significant first), zlib-compressed and base64url-encoded
in the `status_list.lst` claim with `bits: 1`. Revocations are published within 60 seconds.

A list carries `exp` (the service signs lists for 24 hours and re-signs them every 12); verifiers
refuse a list without one, or past it, as `status_unavailable`. The issuer never clears a bit
(indexes are not reused; a reinstated device gets a new credential and index), so verifiers keep
every bit they have seen set, OR-ing each newly fetched list into the one they hold: an older copy
served by a stale cache cannot bring a revoked credential back.

A credential's `idx` is an integer from 0 to 2³¹−1; any other value makes the credential
`invalid_claims`. Verifiers compute the byte and bit with integer arithmetic, never with 32-bit
bitwise operators, and read bits past the end of a list as 0.

## 7a. Named address lists

A grant's `net.client.addresses.lists` (spec/evaluation.md §3.10) names lists by `id` (`adl_…`)
and `uri`. The issuer publishes each list at its `uri` as a compact JWS signed with an issuer key
(header `typ: "dba-addresses+jwt"`, `kid`), served as `application/jwt` with
`Cache-Control: public, max-age=60`:

```json
{ "iss": "https://devicebasedauth.org", "sub": "https://status.devicebasedauth.org/v1/addresses/adl_…",
  "id": "adl_…", "ver": 7, "iat": 1795000000, "exp": 1795086400,
  "cidrs": ["192.0.2.0/24", "2001:db8:42::/48"] }
```

- `cidrs` holds up to 10,000 IPv4 or IPv6 ranges, sorted and without duplicates.
- `ver` grows by one with every change. A verifier never replaces a copy it holds with one of a
  lower `ver` (no rollback to a wider list).
- `exp` is `iat` + 24 hours; the issuer re-signs a list every 20 hours for 13 months after its
  last change, after which it expires. A deleted list is published as a tombstone
  (`"deleted": true`, `"cidrs": []`, a higher `ver`) that matches nothing, and is removed two
  days later.
- A verifier accepts the document only if the signature verifies with an issuer key, `iss` is the
  issuer, `sub` is the URI it fetched and `id` the id the grant names, and `exp` has not passed
  (60 s skew).
  It uses a copy for at most `max-age` (60 s), may keep using it for up to 10 minutes more while
  fetches fail, and otherwise treats the list as unavailable (`address_list_unavailable:<id>`).

devicebasedauth.org issues grants only for lists of the issuing account, at their canonical URI.
Lists are readable by anyone who holds the URI, which every audience shown the credential has.

## 8. Online authorization

Constraints that need state (`limits.uses`, `require.step_up`, `require.online`) cannot be checked
offline. Verifiers send those requests to `POST /api/v1/authorize` (metered, billed to the
audience's account), which also sees revocations instantly.

Gated grants (`require.gates`, `require.step_up`, and actions whose audience requires gates) are
online only too: `/authorize` answers `{ allow: false, code: "gate_pending", gate_request: { id,
retry_after, deadline } }` (`code: "step_up_required"` for a `step_up` grant) until the gates
settle, and the caller retries. A refusal by a gate is `gate_denied` (`step_up_denied`).

## 9. Confirmations

A credential with a `confirm` claim authenticates only while its device holds a recent
**confirmation**: a JWS signed by the issuer (`ES256`, a `kid` from the JWKS) with
`typ: dba-confirmation+jwt`, issued after the credential's `confirm.gates` approved it.

```json
{ "iss": "https://devicebasedauth.org", "sub": "dev_…", "aud": ["hashbin.org"],
  "cid": "crd_…", "cnf": { "jkt": "<same as credential>" },
  "iat": 1795017600, "exp": 1795046400,
  "gates": [{ "kind": "dba-device", "by": "answer" }], "by_timeout": false }
```

| Claim | Meaning |
|-------|---------|
| `iss` | The issuer. |
| `sub`, `cid`, `cnf.jkt` | The device, credential and device key it confirms: equal to the credential's. `cid` is stable across renewals, so a renewal keeps a confirmation; a key rotation (new `cnf.jkt`) needs a new one. |
| `aud` | The credential's audiences. |
| `iat`, `exp` | When it was issued, and `iat + confirm.every_s`. |
| `gates` | How each gate entry passed: `{ kind, by: "answer" \| "timeout" }`, plus, for a `group` gate (members of a vendor group approving through their own accounts), `approvers: [{ provider, subject }]`: the immutable vendor ids of the members who approved. Sign-in ID tokens carry the same list as `dba_gates`, and allowed online decisions as `gates`. Informational. |
| `by_timeout` | `true` when any entry passed because nobody answered before its timeout (an allow-on-timeout entry). Audiences can refuse those (evaluation.md §3.8). |
| `orgs` | Optional. `true` when devicebasedauth.org checked, just before signing, that the owner's linked identities meet every organisation requirement of the credential's grants (evaluation.md §3.6a); such a confirmation lets those grants pass offline until it expires. Absent otherwise. |

The device sends it with the credential and proof as `DBA-Confirmation: <jws>`. A verifier checks
the signature with the issuer's JWKS, `typ`, `iss`, that `cid`, `sub` and `cnf.jkt` equal the
presented credential's, and its own audience in `aud`; failures use the codes `invalid_format`,
`wrong_type`, `unknown_kid`, `invalid_signature`, `wrong_issuer`, `invalid_claims`
(missing or malformed claims, `exp ≤ iat`, `by_timeout` not a boolean), `wrong_credential`,
`key_mismatch` and `wrong_audience`. Time is checked by the evaluator (evaluation.md §3.6), with
the same 60 s skew as credentials. Conformance vectors: `confirmations` in
[`vectors/credentials.json`](vectors/credentials.json), checked against the `valid credential`.

Online, devicebasedauth.org uses its own record of the credential's last confirmation instead of
the header, so the account owner can end it at once (`POST /api/v1/credentials/{cid}/unconfirm`,
"Stop trusting this device now"); offline verifiers stop accepting the device within `every_s` at
most, or at once on revocation.

**Getting one.** The device calls `POST /api/v1/credentials/{cid}/confirm` with its credential and
a DPoP proof. DBA opens a gate request for the credential's `confirm.gates` and answers
`{ status: "pending", gate_request }` until they pass (ask again every `retry_after` seconds), then
`{ status: "confirmed", confirmation, expires_at }`; a refusal is `{ status: "denied" }`. Devices
should ask again at about two thirds of `every_s`, early enough for the gates' timeouts.

**Where from.** `confirm.net` (optional) is a `net` block with only `client`, using
`addresses.cidrs`, `addresses.dns` and `latency` (evaluation.md §3.10): the confirm request itself
must come from an allowed address, and with `latency` answer a timed DPoP nonce challenge
(`401 use_dpop_nonce` with `rtt`) in time. Otherwise `403 net_not_allowed` with `reasons`, and no
gate request is opened, so a device away from the office cannot refresh its confirmation.

For an interrupted interactive workflow, enrollment start and confirmation requests may include
`approval_timeout_seconds`, an integer from 1 to 345600 (96 hours), defaulting to 900 (15 minutes). Enrollment
tickets remain approvable for that window. With an explicit preference, the decision receipt
remains pollable for the same window after approval or denial; omitted preferences retain the
existing one-hour receipt retention. Periodic confirmation extends only gates that deny on
timeout; an explicitly signed automatic-allow deadline is preserved. This controls the pending
request, not the issued credential's lifetime or the confirmation's `every_s` validity. Omitting
the field uses 15 minutes for enrollment and pending deny-on-timeout confirmation gates
(or a longer signed gate deadline). The CLI also defaults to 15 minutes; use `--wait 345600`
when a 96-hour approval window is preferred.

**What needs one.** Every grant of a credential with `confirm` carries `require.confirmation`
(issuance adds it; it cannot be set by hand), so its offline and online uses need a current
confirmation. Renewal and rotation need one too. Access tokens (§6) and X.509 certificates (§6a)
never outlive it, and tokens carry the grants without `require.confirmation` (they have no device
key to bind a confirmation to). Credentials with `dba:*` grants cannot carry `confirm`.


### First-party broker revocation observers

An interactively approved server credential may carry `revocation_observers`, containing the
requesting Cronly or Subetha broker. It receives the existing signed revocation webhook when
configured, without gaining an audience or any action grant. Audiences and observers together
remain bounded to eight sites. Requests may also pin `requested_account` to the DBA account
already linked to the broker; approval by another signed-in account is refused before charging.
These are explicit enrollment metadata, not proof of website ownership. Fleet redemption and
recovery cannot add them. The approval page shows the pinned account and notification recipient.

## 10. Device statements

A **statement** is a payload chosen by a relying party and signed by a credential's device key,
so the relying party keeps evidence it can check offline instead of devicebasedauth.org's word
(for example, "this custodian's own device approved request *digest*"). DBA never sees it.

Header: `{ "alg": "ES256", "typ": "dba-statement+jwt", "cid": "<the credential's cid>",
"jwk": <the device's public key> }`. Payload: the caller's members, plus `aud` (one audience, a
string, which must be one of the credential's audiences) and `iat` (set by the signer). A
statement is at most 16384 characters.

```json
{ "typ": "notjustme-approval/1", "request": "<base64url SHA-256 of the request>",
  "answer": "approve", "jti": "<random>", "aud": "notjustme.us", "iat": 1795017700 }
```

The browser SDK signs one with `dba.signStatement({ aud, payload })` and the CLI with
`dba statement sign`; neither shows UI of its own, so the relying party must make clear what the
user is agreeing to. A verifier first verifies the credential, including revocation (§5, §7),
then the statement, with these codes in this order:

| Code | When |
|------|------|
| `invalid_format` | Not a compact JWS, or longer than 16384 characters. |
| `wrong_type` | `typ` is not `dba-statement+jwt`, or `alg` is not `ES256`. |
| `invalid_statement` | The header `jwk` is not a P-256 public key; or `aud` is not a string, or `iat` not a NumericDate. |
| `key_mismatch` | The `jwk` thumbprint (RFC 7638) is not the credential's `cnf.jkt`. |
| `invalid_signature` | The signature does not verify with that key. |
| `wrong_credential` | The header `cid` is not the credential's. |
| `wrong_audience` | `aud` is not among the credential's audiences, or is not the verifier's audience. |
| `stale_statement` | `iat` is more than 60 s in the future, or older than the verifier's maximum age (default 300 s) plus 60 s. |

`invalid_statement` for claims is checked after the signature, so a forged statement is reported
as `key_mismatch` or `invalid_signature`. A statement proves only that the device key signed the
payload at about `iat`; replay protection (for example a `jti` or a digest of one request) is the
relying party's to put in the payload and check. In JavaScript, `createVerifier(...).verifyStatement(statement, credential)`
does both steps. Conformance vectors: `statements` in [`vectors/credentials.json`](vectors/credentials.json),
each checked against the `valid credential` with its `aud` replaced by `credential_aud`, at
`now`, with `max_age_s`.

# Device key attestation: how the issuer checks it

Status: in production. Moved out of [credential.md](credential.md) §3a, which defines the
`device.attestation` claim these checks produce; the code is `src/services/attestation.js`,
`apple-attestation.js`, `tpm-attestation.js` and `tpm-activation.js`. Evaluators use the claim
as [evaluation.md](evaluation.md) §3.6 describes.

A device that wants its key attested adds `attestation` to its signed enrollment request
(`dba-enroll+jwt`), in one of the formats below.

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

The issuer also reads `attestationApplicationId` (tag 709) into `app_id` (credential.md §3a); an unreadable or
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

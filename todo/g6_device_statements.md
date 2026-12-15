# G6: device-signed statements over a caller's digest

Backlog **^g6-statements**. Requested by notjustme.us (its `docs/dba-requests/g6-device-statements.md`,
gap G6 in its `docs/requirements.md` §5; filed here 2026-12-15 as part of its task F5).
**GS1 and GS2 built 2026-12-15** (verify, Python and Go ports, SDK v1.8.0, `dba statement`); GS3
waits until notjustme.us asks for it (^g6-gs3). Written to be picked up cold.

## Why

notjustme.us checks every approval itself instead of trusting a DBA "allow". An approval is a
statement that the approver's own device signs over one request, for example:

```json
{ "typ": "notjustme-approval/1", "aud": "notjustme.us", "request": "<base64url SHA-256 of the request>",
  "answer": "approve", "iat": 1796570000, "jti": "<random>" }
```

The relying party verifies the signature offline against the device key in the approver's
readable credential (`cnf`) and checks the credential is unrevoked through the status list.

Today only `dba-device` gate answers are device-signed; owner, TOTP and circle answers are DBA's
record, and neither the browser SDK nor the CLI can sign a caller-supplied payload. Any relying
party that wants evidence it can check itself needs this, and P2PMFA circle approvals can use it.
Device keys never leave the device, so DBA still holds nothing worth stealing.

## Deliverables

### GS1: browser SDK and CLI sign a statement

`dba.signStatement({ aud, payload })` returns a compact JWS signed by the device key:

- protected header `{ alg, typ: "dba-statement+jwt", cid: <credential cid>, jwk: <device public key> }`
  (credentials carry only the key's thumbprint, so the key travels in the header, as in DPoP);
- claims: the caller's `payload` members, plus `aud` and `iat` (set by the SDK; the payload may not
  override them).
- refuses (`audience_not_granted`) unless `aud` is one of the credential's audiences;
- shows no UI of its own: the calling site supplies the context.

CLI: `dba statement --aud A [--payload FILE|-]` prints the JWS. The frame gets it in its next
release only if a kit app asks.

### GS2: `@devicebasedauth/verify` checks it

`verifyStatement(jws, { credential, audience, maxAgeSeconds, statusList? })` checks the signature
against the header `jwk` whose thumbprint must be the credential's `cnf.jkt`, `typ`, `cid` = the credential's `cid`, `aud`, `iat` freshness
(and not in the future beyond skew), and the credential's status when a status list is given.
Returns the claims. Conformance vectors in `spec/vectors/` (valid, wrong key, wrong aud, stale,
revoked, wrong typ); Python and Go ports pass the same vectors. Spec text in `spec/`.

### GS3 (optional): bind a fresh online decision

A grant may require that a statement for an action follow a fresh online decision (TOTP,
webhook gate), with the decision id in the signed header, so a relying party can check both.
Size it once GS1–GS2 ship and notjustme.us says it wants it.

## Cost

Signing and verifying are local: no route, no charge, no `OPERATIONS` change for GS1–GS2.

## Fallback until it lands (notjustme.us side)

A DPoP proof whose `nonce` is the request digest, sent to a vault endpoint (`htu`) dedicated to
that request, verified with the existing `verifyRequest`.

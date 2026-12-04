---
title: "DPoP proof"
summary: "A DPoP proof is a one-time JWS signed by the device key over the request method and URL, sent with every credential use."
spec: spec/credential.md
links:
  uses: [dba:op/get_api_v1_whoami, dba:op/post_api_v1_dpop_nonce]
  see_also: [dba:concept/credential, dba:concept/device]
---
Every request carries `Authorization: DBA <credential>` and `DPoP: <proof>` (RFC 9449). The
proof names the method, the URL, the time and a unique `jti`, and is signed by the key whose
thumbprint the credential carries. A replayed proof is refused (`replayed_proof`). Servers may hand
out a nonce to include in later proofs.

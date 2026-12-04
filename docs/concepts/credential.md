---
title: "Credential"
summary: "A credential is a signed, readable list of what one device may do, for which sites, when and where."
spec: spec/credential.md
links:
  uses: [dba:op/post_api_v1_inspect, dba:op/get_api_v1_credentials]
  see_also: [dba:concept/grant, dba:concept/dpop-proof, dba:concept/revocation]
---
A device credential is a compact JWS signed by devicebasedauth.org (ES256). Its payload is plain
JSON: the account, the device, the [audiences](dba:concept/audience) it is valid for, its
[grants](dba:concept/grant), its lifetime and its place in a [status list](dba:concept/status-list).
Anyone can read one; it is useless without the device's private key.

## Lifetime

A credential has an id (`cid`) that stays the same across [renewals](dba:concept/renewal), and
revoking that id revokes every version. Verifiers allow 60 seconds of clock skew.

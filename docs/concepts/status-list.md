---
title: "Status list"
summary: "A status list is a public bit array, one bit per credential, that verifiers read to see revocations without asking anyone."
spec: spec/credential.md
links:
  uses: [dba:op/get_status_v1_lists_shard]
  see_also: [dba:concept/revocation]
---
Each credential names its bit (`status.status_list.idx`) and its list's URL. Lists are IETF OAuth
Token Status Lists served from a CDN, so checking them is free and reveals nothing about which
credential a verifier is checking.

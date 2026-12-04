---
title: "Workload credential"
summary: "A workload credential is a short-lived credential a CI job or cloud workload gets by exchanging its own identity token, with no stored secret."
spec: spec/credential.md
vendors: [github]
links:
  uses: [dba:op/post_api_v1_workload_token]
  see_also: [dba:concept/trust-policy]
---
The workload generates a key, presents its platform's identity token and names a
[trust policy](dba:concept/trust-policy); DBA checks the token and issues a credential bound to the
key for up to an hour. See [building with GitHub](/docs/github.html).

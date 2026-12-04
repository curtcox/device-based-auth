---
title: "Service credential"
summary: "A service credential is an issuer-managed record with no device key, used for narrow server-to-server reads such as joined balances."
spec: spec/credential.md
links:
  see_also: [dba:concept/joined-account]
---
It carries `svc` (its purpose) and lives only as short-lived tokens. Because it has no key, it
cannot sign requests or act beyond its read-only purpose.

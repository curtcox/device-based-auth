---
title: "Job credential"
summary: "A job credential lets a scheduled cronly job act on another site with its own narrow, revocable grant."
links:
  see_also: [dba:concept/credential, dba:concept/joined-account]
---
The job's credential is issued to cronly for that one job, names only the actions the job needs,
and is revoked with the job. Its uses appear in the account's audit log like any device's.

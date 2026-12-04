---
title: "Trust policy"
summary: "A trust policy says which outside identities (a GitHub Actions job, a Google or Entra workload) may get a workload credential, and with what grants."
vendors: [github, google, microsoft]
links:
  uses: [dba:op/post_api_v1_workload_trust_policies]
  see_also: [dba:concept/workload-credential]
---
The policy matches claims of the outside identity token (repository, ref, environment, project)
and fixes the audiences, grants and token lifetime. Changing one is billed as a trust change.

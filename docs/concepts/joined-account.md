---
title: "Joined account"
summary: "Joined accounts link one devicebasedauth.org account to its hashbin, cronly and subetha accounts, with revocable read-only sharing."
links:
  uses: [dba:op/get_api_v1_joined, dba:op/post_api_v1_joined]
  see_also: [dba:concept/service-credential, dba:concept/site-event]
---
After linking on each sibling, the owner chooses which balances to share. DBA then reads cached
summaries with a service credential that has no device key and cannot act. See
[joined accounts](/docs/joined.html).

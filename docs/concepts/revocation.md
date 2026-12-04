---
title: "Revocation"
summary: "Revoking a credential sets its status-list bit, notifies sites with a revocation webhook and is prepaid at issue."
links:
  uses: [dba:op/delete_api_v1_credentials_cid, dba:op/post_api_v1_revoke_app, dba:op/post_api_v1_revoke_all]
  see_also: [dba:concept/status-list, dba:concept/credential]
---
Revocation is free and works at a zero balance: its cost is paid when the credential is issued.
Verifiers see it in the [status list](dba:concept/status-list) within its cache lifetime, and at
once where a site set a revocation webhook. Revoking an app revokes every credential with that app
name and origin.

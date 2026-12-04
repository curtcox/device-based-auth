---
title: "Renewal"
summary: "Renewal gives a credential a fresh expiry with the same id, key and grants, optionally rotating to a new key."
links:
  uses: [dba:op/post_api_v1_credentials_cid_renew]
  see_also: [dba:concept/credential]
---
Devices renew before expiry (the SDK and CLI do it automatically at about two-thirds of the
lifetime). A rotation proves possession of a new key and moves the credential to it. Accounts can
cap renewals per credential per month.

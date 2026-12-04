---
title: "Account"
summary: "An account owns devices, credentials, gates, API keys and a prepaid micro-dollar balance."
links:
  uses: [dba:op/get_api_v1_account, dba:op/post_api_v1_signup]
  see_also: [dba:concept/device, dba:concept/credential, dba:concept/gate]
---
An account is created by signing in on the dashboard or by paying a first deposit from a device
([accounts without a password](/docs/accounts.html)). Credentials carry the account in their
`acct` claim, which relying parties map to their own users.

## Money

The balance is prepaid in [micro-dollars](dba:concept/microdollars). There is no subscription:
each billable operation is charged when it happens and refused with HTTP 402 when the balance
cannot pay.

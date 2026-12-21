---
title: "Enrollment token (fleets)"
summary: "An enrollment token lets many devices enroll at once with grants the owner fixed in advance, with no approval link."
links:
  uses: [dba:op/post_api_v1_enrollment_tokens, dba:op/post_api_v1_enrollments_redeem, dba:op/post_api_v1_change_requests]
  see_also: [dba:concept/enrollment]
---
The owner creates a `dbae_…` token with audiences, grants, a use count and an expiry. Each device
redeems it with its own key and gets its credential at once. Devices can narrow but never widen
the token's grants.

A device without the dashboard asks for one with a change request (`enrollment_token_create`, or
`dba enrollment-tokens create`): the owner approves the exact template and price, and the secret is
sealed to the asking device, collected once, and kept in its OS secret store.

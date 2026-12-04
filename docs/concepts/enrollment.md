---
title: "Enrollment"
summary: "Enrollment is how a device asks for a credential: it signs a request with its new key and the account owner approves it."
links:
  uses: [dba:op/post_api_v1_enrollments, dba:op/post_api_v1_enrollments_approve, dba:op/get_api_v1_enrollments_id]
  see_also: [dba:concept/approval, dba:concept/fleet-token, dba:concept/app-manifest]
---
The device sends a signed `dba-enroll+jwt` request naming the audiences and grants it wants, and
gets back an approval link. The owner opens it, can narrow the grants, budgets and lifetime, and
approves; the device then collects its credential. Fleets skip the approval with an
[enrollment token](dba:concept/fleet-token).

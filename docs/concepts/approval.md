---
title: "Approval"
summary: "An approval is the account owner deciding, on the approval page, what an enrolling device actually gets."
links:
  uses: [dba:op/post_api_v1_enrollments_describe, dba:op/post_api_v1_enrollments_approve, dba:op/post_api_v1_enrollments_deny]
  see_also: [dba:concept/enrollment]
---
The approval page shows who is asking (the device, the web origin, the app name) and what it asks
for, in plain words. The owner can lower budgets, remove actions and shorten the lifetime before
approving, or deny. Approval never happens on the device that asked.

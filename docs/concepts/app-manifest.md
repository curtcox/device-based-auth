---
title: "App manifest"
summary: "A dba_app:1 manifest asks for one credential for up to three sibling sites, each with its own grant and monthly budget."
spec: spec/app-manifest.md
links:
  uses: [dba:op/post_api_v1_enrollments]
  see_also: [dba:concept/joined-account, dba:concept/enrollment]
---
A browser app names itself, its exact origins, its purpose, one grant and budget per site and a
combined monthly budget. One approval gives it a multi-site credential; each site's ledger
enforces its own cap, and the combined budget is checked daily or hourly.

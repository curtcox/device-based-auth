---
title: "Provenance statement"
summary: "A provenance statement is a signed record of where published content came from, such as the GitHub workflow run that built it."
spec: spec/provenance.md
vendors: [github]
links:
  uses: [dba:op/post_api_v1_provenance]
  see_also: [dba:concept/workload-credential]
---
DBA signs it only for facts it verified itself (a workload credential from Actions, a linked
account), and hashbin shows it beside the content.

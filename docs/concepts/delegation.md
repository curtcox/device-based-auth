---
title: "Delegation"
summary: "Delegation lets a credential issue a narrower credential for another key, never wider than its own grants."
spec: spec/evaluation.md
links:
  see_also: [dba:concept/grant, dba:concept/credential]
---
A delegated grant is checked against its parent: it can only remove actions, add constraints or
lower limits. Copied use limits spend the parent's counter, so delegating never adds uses.

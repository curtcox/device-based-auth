---
title: "Action"
summary: "An action names one thing a credential may do at an audience, such as hashbin:content:write."
spec: spec/evaluation.md
links:
  see_also: [dba:concept/grant, dba:concept/audience]
---
Actions are `namespace(:segment)*:last`. A grant lists action patterns: an exact pattern matches
only itself, and `ns:a:*` matches any action starting with `ns:a:`. Each audience publishes the
actions it understands in its catalog. Actions under `dba:` act on devicebasedauth.org itself;
the sensitive ones need re-verification on the dashboard.

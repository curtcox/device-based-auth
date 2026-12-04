---
title: "Resource"
summary: "A resource narrows an action to particular things, such as one alias or one topic."
spec: spec/evaluation.md
links:
  see_also: [dba:concept/grant, dba:concept/action]
---
Grants list resource patterns (default `*`). `*` matches anything, `prefix*` matches resources
starting with the prefix, and anything else is an exact match. A request with no resource matches
only `*`.

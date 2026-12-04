---
title: "Grant"
summary: "A grant is one rule in a credential: actions, optionally resources, times, places, networks, limits and requirements."
spec: spec/evaluation.md
links:
  uses: [dba:op/post_api_v1_inspect, dba:op/post_api_v1_authorize]
  see_also: [dba:concept/action, dba:concept/constraint, dba:concept/caveat]
---
A request is allowed when at least one grant passes, and a grant passes only when every check in
it passes. Nothing is allowed by default. Each failing check adds a reason code, so a denial says
exactly why.

## Members

- `actions` (required): [action](dba:concept/action) patterns.
- `resources`: [resource](dba:concept/resource) patterns, default `*`.
- `when`, `where`, `net`: [constraints](dba:concept/constraint).
- `limits`: use counts, and [caveats](dba:concept/caveat) such as a monthly spend.
- `require`: online use, step-up, linked identities, [gates](dba:concept/gate).

An unknown member makes the grant deny, so an old verifier never ignores a new rule.

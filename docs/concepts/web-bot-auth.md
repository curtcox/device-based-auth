---
title: "Web Bot Auth"
summary: "Web Bot Auth lets an agent sign its HTTP requests so sites can tell it from anonymous traffic and refuse what they do not allow."
links:
  see_also: [dba:concept/device, dba:concept/dpop-proof]
---
Agents with a DBA credential sign requests with their device key; sites verify the signature and
apply their agent-traffic rules.

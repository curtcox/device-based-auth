---
title: "Site event"
summary: "A site event is a signed notice one sibling sends another, such as cronly run.finished or hashbin content.published."
spec: spec/site-events.md
links:
  uses: [dba:op/post_api_v1_joined_events, dba:op/post_api_v1_joined_event_token]
  see_also: [dba:concept/joined-account]
---
Events are delivered to a subetha topic the owner chose and can trigger cronly jobs. The owner
consents per source and type, with a monthly budget: on the dashboard's Sites page, or by approving
a `joined_events_enable` change request that `dba site-events share` or the MCP tool
`share_site_events` asks for ([how](/docs/joined.html#site-events)).

---
title: "Agent key"
summary: "An agent key gives a hosted agent a capped, 30-day credential for the gateway only, revocable from the dashboard or CLI."
links:
  uses: [dba:op/post_api_v1_agent_keys, dba:op/post_api_v1_agent_keys_exchange]
  see_also: [dba:concept/gateway]
---
Created with `dba agent-key create`, it names the actions the agent may use and a monthly cap.
Calls past the cap are refused with `agent_key_cap_reached`.

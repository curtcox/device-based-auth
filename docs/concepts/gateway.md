---
title: "MCP gateway"
summary: "The gateway (/mcp/all) is one MCP server that exposes the tools of all four sites under one credential, quoting billable tools first."
links:
  uses: [dba:op/post_mcp_all, dba:op/get_api_v1_gateway_policy]
  see_also: [dba:concept/agent-key]
---
Agents connect once and see the tools each site's catalog allows them. Billable tools can be
quoted with the dry-run convention before running.

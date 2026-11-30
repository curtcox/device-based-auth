---
name: give-an-agent-access
description: Explain to the owner how to give an unattended agent (a sandbox, CI job or scheduled task) narrow, revocable access to the sites, and which permission policy to use.
---

# Give an agent access

An agent that runs without the owner present needs its own access, never the owner's sign-in.
Explain the options; the owner does the setup on devicebasedauth.org, which needs their recent
sign-in. You cannot create keys or widen access yourself.

## Choose

- **An OAuth connection held by the agent's host** (best when the host supports it, such as a
  vault that refreshes tokens): connect the host through the consent screen with only the actions
  the agent needs.
- **An agent key** (`dbag_…`): for sandboxes and environment variables where OAuth cannot run. The
  owner creates it while signed in to devicebasedauth.org (`POST /api/v1/agent-keys`) with exactly
  the site actions the agent needs (for example `cronly:read` and `cronly:run`) and a lifetime of
  1 to 90 days (30 by default). The agent sends it as `Authorization: Bearer` to
  `https://devicebasedauth.org/mcp/all`. It is listed under Credentials, where revoking it stops
  it at once.
- **A device credential** for agents on the owner's own machines or CI: enrolled once, with a key
  that never leaves the machine. This is the strongest option.

## Permission policy

`https://devicebasedauth.org/api/v1/gateway/policy?host=managed-agents` (or `responses`, or
`codex`) returns a policy generated from the tools' annotations: read-only tools run without
asking, destructive tools always ask, and other writes follow the host's default. Suggest it to
the owner rather than allowing every tool.

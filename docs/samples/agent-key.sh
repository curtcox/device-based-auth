#!/usr/bin/env bash
# A hosted agent (Codex cloud, a Managed Agents environment variable, any sandbox that can only
# send a header) reaches hashbin, cronly and subetha through the gateway with an agent key: a
# dbag_ key limited to chosen actions, 30 days and a monthly spending cap (STATUS B17 VX9).
#
#   DBA_ORIGIN=http://localhost:8787 bash docs/samples/agent-key.sh
#
# Creating the key needs a recent dashboard sign-in, so in real use step 1 is the dashboard's
# API keys page. Local mode's LocalDev header stands in for that session here.
set -euo pipefail

export DBA_ORIGIN="${DBA_ORIGIN:-http://localhost:8787}"
SESSION="Authorization: LocalDev sample-agent-key"
json() { node -e 'let s="";process.stdin.on("data",d=>s+=d).on("end",()=>{const v=JSON.parse(s);console.log(eval("v"+process.argv[1]))})' "$1"; }
curl -sS -X POST "$DBA_ORIGIN/api/v1/dev/deposit" -H "$SESSION" -H 'Content-Type: application/json' -d '{"amount_microdollars":1000000}' >/dev/null

# 1. An agent key for running cronly jobs, valid 30 days. The cap here leaves room for one site
#    token and one listing only, to show what the agent sees when it is reached; a real cap is
#    dollars a month.
read_price=$(curl -sS "$DBA_ORIGIN/api/v1/quote?op=read" | json .quote_microdollars)
token_price=$(curl -sS "$DBA_ORIGIN/api/v1/quote?op=token" | json .quote_microdollars)
cap=$((read_price + token_price))
created=$(curl -sS -X POST "$DBA_ORIGIN/api/v1/agent-keys" -H "$SESSION" -H 'Content-Type: application/json' \
  -d "{\"name\":\"Codex cloud\",\"actions\":[\"cronly:read\",\"cronly:run\"],\"days\":30,\"monthly_cap_microdollars\":$cap}")
DBA_AGENT_KEY=$(echo "$created" | json .key)
echo "Agent key for $(echo "$created" | json .gateway), cap $(echo "$created" | json .cap_microdollars) µ\$ a month"

# 2. In Codex cloud, store the key as a network secret named DBA_AGENT_KEY allowed only for the
#    gateway's host, and point Codex at the gateway (~/.codex/config.toml, or the environment's):
CODEX_HOME="${CODEX_HOME:-$(mktemp -d)}"
cat > "$CODEX_HOME/config.toml" <<'TOML'
[mcp_servers.dba]
url = "https://devicebasedauth.org/mcp/all"
bearer_token_env_var = "DBA_AGENT_KEY"
TOML
#    Which tools Codex may call without asking, from their annotations:
curl -sS "$DBA_ORIGIN/api/v1/gateway/policy?host=codex" | json '.enabled_tools.length' | sed 's/^/Tools enabled for Codex: /'

# 3. Or the agent calls a site's own MCP server: the key trades for an hour-long token for that
#    site alone (that site's actions only; revoking the key ends it within minutes).
site=$(curl -sS -X POST "$DBA_ORIGIN/api/v1/agent-keys/exchange" -H "Authorization: Bearer $DBA_AGENT_KEY" -H 'Content-Type: application/json' -d '{"site":"cronly.org"}')
echo "Site token for $(echo "$site" | json .resource), $(echo "$site" | json .expires_in) s"
#    It goes to that URL as Authorization: Bearer <access_token>.

# 4. What the agent's MCP client sends to the gateway: the key itself as a bearer token.
mcp() { curl -sS -X POST "$DBA_ORIGIN/mcp/all" -H "Authorization: Bearer $DBA_AGENT_KEY" -H 'Content-Type: application/json' -d "$1"; }
mcp '{"jsonrpc":"2.0","id":1,"method":"tools/list"}' | json '.result.tools.map(t=>t.name).join(" ")' | sed 's/^/Tools: /'

# 5. At the cap, every tool answers a tool error until next month or until the owner raises it.
mcp '{"jsonrpc":"2.0","id":2,"method":"tools/call","params":{"name":"explain_setup","arguments":{}}}' | json '.result.content[0].text' | sed 's/^/Refused: /'

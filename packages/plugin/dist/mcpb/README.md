# devicebasedauth.org sites Desktop Extension (.mcpb)

Connects Claude Desktop (or any MCPB host) to https://devicebasedauth.org, hashbin.org, cronly.org or subetha.us using your machine's enrolled device key and DPoP proofs via `dba mcp`. The private key stays in your OS keychain or TPM and never leaves this computer.

## Setup

1. Install the CLI: `npm install -g @devicebasedauth/cli` (Node 22+).
2. Enroll this computer: `dba enroll --aud devicebasedauth.org --action dba:account:read --action dba:credentials:read` (or for a sibling site such as `--aud hashbin.org`).
3. Install the `.mcpb` bundle in Claude Desktop and pick the `site` and `profile`.

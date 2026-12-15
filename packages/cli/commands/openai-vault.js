/**
 * `dba openai vault add` (B14 OA5, todo/openai_integration.md §9.2): connects an OpenAI Agents
 * API vault to DBA's gateway (vault-connect.js) and stores an `mcp_oauth` credential in it with
 * POST /v1/vaults/{vault_id}/credentials, using OPENAI_API_KEY from this machine (never sent to
 * DBA). OpenAI refreshes it from then on. It then prints what a session needs: `vault_ids` and the
 * MCP tool, with `allowed_tools` from the gateway's `host=agents-api` policy.
 */
import { UsageError } from '../errors.js';
import { checkOpenaiVaultId, openaiVaultCredential, redactedCredential, agentsApiMcpTool } from '../vault.js';
import { connectVault, json } from './vault-connect.js';
import { out, note } from './profile.js';

export const OPENAI_API_ORIGIN = 'https://api.openai.com';

/** The request storing the credential (exported for tests). */
export function storeRequest(vault, credential, { apiKey, origin = OPENAI_API_ORIGIN }) {
  return [`${new URL(origin).origin}/v1/vaults/${encodeURIComponent(vault)}/credentials`, {
    method: 'POST',
    headers: { Authorization: `Bearer ${apiKey}`, 'Content-Type': 'application/json', 'OpenAI-Beta': 'agents=v1' },
    body: JSON.stringify(credential)
  }];
}

export async function openaiVault(profile, options, positionals) {
  if (positionals[0] !== 'add') throw new UsageError('Usage: dba openai vault add --vault vault_… [--resource gateway|MCP-URL] [--scope "ACTIONS"] [--openai-origin URL] [--print]');
  const vault = checkOpenaiVaultId(options.vault);
  const apiKey = process.env.OPENAI_API_KEY;
  if (!options.print && !apiKey) throw new UsageError('Storing in a vault needs OPENAI_API_KEY (a key with api.vaults.write), or run with --print and add the credential yourself');
  const store = (id, credential) => json(fetch(...storeRequest(id, credential, { apiKey, origin: options['openai-origin'] })));
  const { resource } = await connectVault(profile, options, { vault, clientName: `Agents API vault ${vault}`, credential: openaiVaultCredential, store, redact: redactedCredential, refresher: 'OpenAI' });
  const origin = new URL(profile.origin).origin;
  let allowed;
  if (resource === `${origin}/mcp/all`) {
    const policy = await fetch(`${origin}/api/v1/gateway/policy?host=agents-api`).then(r => r.ok ? r.json() : null).catch(() => null);
    allowed = policy?.allowed_tools;
  }
  note('Create sessions (POST /v1/agents/sessions, OpenAI-Beta: agents=v1) with:');
  out(JSON.stringify({ vault_ids: [vault], agent: { tools: [agentsApiMcpTool(resource, allowed)] } }, null, 2));
}

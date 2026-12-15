/**
 * `dba claude vault add` (task B17 VX9, AN5 §8.1): connects a Managed Agents vault to DBA's
 * gateway (vault-connect.js), then the Anthropic SDK in this process (the owner's own
 * `ant auth login` profile or ANTHROPIC_API_KEY, never sent to DBA) stores the tokens in the
 * vault. With --print the credential is written to stdout instead, for `ant` or the Console.
 */
import { UsageError } from '../errors.js';
import { checkVaultId, vaultCredential, redactedCredential } from '../vault.js';
import { connectVault } from './vault-connect.js';

export async function claude(profile, { options, positionals }) {
  if (positionals[0] !== 'vault' || positionals[1] !== 'add') throw new UsageError('Usage: dba claude vault add --vault vlt_… [--resource gateway|MCP-URL] [--scope "ACTIONS"] [--print]');
  const vault = checkVaultId(options.vault);
  await connectVault(profile, options, { vault, clientName: `Managed Agents vault ${vault}`, credential: vaultCredential, store: storeInVault, redact: redactedCredential, refresher: 'Anthropic' });
}

/** Create the credential with the Anthropic SDK, which reads the owner's own Anthropic credentials. */
async function storeInVault(vault, credential) {
  let Anthropic;
  try { ({ default: Anthropic } = await import('@anthropic-ai/sdk')); } catch {
    throw new UsageError('Storing in a vault needs the Anthropic SDK (npm install -g @anthropic-ai/sdk), or run with --print and add the credential with the Console or `ant`');
  }
  const client = new Anthropic();
  return client.beta.vaults.credentials.create(vault, credential);
}

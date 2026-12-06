/**
 * `dba mcp` (STATUS B17 VX9, AN4 §7.2): stdio MCP bridge signed with this machine's device key
 * and DPoP proofs. Everything on stdout is JSON-RPC 2.0; diagnostics go only to stderr.
 */
import { createInterface } from 'node:readline';
import { createMcpBridge, mcpEndpoint } from '../mcp.js';
import { buildWindowsAgentManifest } from '../windows-agent.js';
import { out, note, usableDevice } from './profile.js';
import { usableConfirmation } from './gates.js';

/** Run the stdio JSON-RPC loop until stdin closes, or print the Windows ODR manifest with `--windows-manifest`. */
export async function mcpCommand(profile, { options, positionals }) {
  if (options['windows-manifest']) {
    const manifest = buildWindowsAgentManifest({
      site: options.site ?? positionals[0] ?? 'gateway',
      profile: profile.name || 'default'
    });
    out(JSON.stringify(manifest, null, 2));
    return;
  }
  const url = mcpEndpoint(profile.origin, options.site ?? positionals[0] ?? 'dba');
  // Fail fast if this profile has no enrolled credential yet.
  await usableDevice(profile);
  const bridge = createMcpBridge({
    url,
    getDevice: () => usableDevice(profile),
    getConfirmation: device => usableConfirmation(profile, device)
  });

  const rl = createInterface({ input: process.stdin, crlfDelay: Infinity });
  let chain = Promise.resolve();
  for await (const line of rl) {
    chain = chain.then(async () => {
      const replies = await bridge.handleLine(line);
      for (const reply of replies) process.stdout.write(`${JSON.stringify(reply)}\n`);
    }).catch(error => {
      note(`dba mcp: ${error.message || error}`);
    });
    await chain;
  }
}

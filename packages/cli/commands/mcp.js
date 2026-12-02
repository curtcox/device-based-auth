/**
 * `dba mcp` (STATUS B17 VX9, AN4 §7.2): stdio MCP bridge signed with this machine's device key
 * and DPoP proofs. Everything on stdout is JSON-RPC 2.0; diagnostics go only to stderr.
 */
import { createInterface } from 'node:readline';
import { createMcpBridge, mcpEndpoint } from '../mcp.js';
import { note, usableDevice } from './profile.js';
import { usableConfirmation } from './gates.js';

/** Run the stdio JSON-RPC loop until stdin closes. */
export async function mcpCommand(profile, { options, positionals }) {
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

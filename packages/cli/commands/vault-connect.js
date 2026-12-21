/**
 * The OAuth half of `dba claude vault add` and `dba openai vault add` (B17 VX9 AN5, B14 OA5): a
 * loopback server on 127.0.0.1 receives the code, DBA's token endpoint redeems it, and the caller
 * turns the tokens into its vendor's credential, then stores it (or prints it with --print).
 * The vendor's own credentials stay on this machine and never reach DBA.
 */
import { mcpTarget, pkcePair, newState, registrationBody, authorizeUrl, callbackCode, tokenRequest } from '../vault.js';
import { loopback, openBrowser } from './browser-sign-in.js';
import { out, note } from './profile.js';

/**
 * Connect a vault to DBA's gateway (or one site's MCP server) and store the result.
 * @param {object} profile the CLI profile (its origin is DBA's)
 * @param {object} options --resource, --scope, --print, --json
 * @param {{ vault: string, clientName: string, credential: Function, store: Function, redact: Function, refresher: string }} vendor
 */
export async function connectVault(profile, options, { vault, clientName, credential: makeCredential, store, redact, refresher }) {
  const origin = new URL(profile.origin).origin;
  const resource = mcpTarget(origin, options.resource ?? 'gateway');
  const server = await json(fetch(`${origin}/.well-known/oauth-authorization-server`));

  const { listening, callback } = loopback();
  const port = await listening;
  const redirectUri = `http://127.0.0.1:${port}/callback`;
  try {
    const client = await json(fetch(server.registration_endpoint, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(registrationBody(vault, redirectUri, clientName)) }));
    const { verifier, challenge } = await pkcePair();
    const state = newState();
    const url = authorizeUrl(server.authorization_endpoint, { clientId: client.client_id, redirectUri, challenge, state, resource, scope: options.scope });
    note(`Approve the connection for vault ${vault} in your browser (resource ${resource}):`);
    note(url);
    openBrowser(url);
    const code = callbackCode(await callback, state, server.issuer);
    const tokens = await json(fetch(server.token_endpoint, { method: 'POST', headers: { 'Content-Type': 'application/x-www-form-urlencoded' }, body: tokenRequest({ code, clientId: client.client_id, redirectUri, verifier, resource }) }));
    const credential = makeCredential({ resource, tokens, clientId: client.client_id, tokenEndpoint: server.token_endpoint, vault });
    if (options.print) {
      note('The credential below holds live tokens; store it in the vault and do not keep a copy.');
      out(JSON.stringify(credential, null, 2));
      return { resource, credential: null };
    }
    const created = await store(vault, credential);
    note(`Stored ${created?.id ?? 'the credential'} in ${vault} for ${resource}${tokens.scope ? ` (${tokens.scope})` : ''}.`);
    note(`${refresher} refreshes it from now on. Revoke the connection on the dashboard's Credentials page to cut the vault off.`);
    if (options.json) out(JSON.stringify(redact(credential), null, 2));
    return { resource, credential: created };
  } finally {
    callback.close();
  }
}

export async function json(pending) {
  const response = await pending;
  const body = await response.json().catch(() => ({}));
  if (!response.ok) throw new Error(`${new URL(response.url).pathname}: ${body.error_description || body.error?.message || body.error || response.status}`);
  return body;
}

/**
 * The OAuth half of `dba claude vault add` and `dba openai vault add` (B17 VX9 AN5, B14 OA5): a
 * loopback server on 127.0.0.1 receives the code, DBA's token endpoint redeems it, and the caller
 * turns the tokens into its vendor's credential, then stores it (or prints it with --print).
 * The vendor's own credentials stay on this machine and never reach DBA.
 */
import { createServer } from 'node:http';
import { spawn } from 'node:child_process';
import { mcpTarget, pkcePair, newState, registrationBody, authorizeUrl, callbackCode, tokenRequest } from '../vault.js';
import { out, note } from './profile.js';

const WAIT_MS = 10 * 60 * 1000;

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

/** A one-shot server on 127.0.0.1 resolving with the callback URL it receives. */
function loopback() {
  let resolveUrl; let rejectUrl;
  const received = new Promise((resolve, reject) => { resolveUrl = resolve; rejectUrl = reject; });
  const server = createServer((req, res) => {
    const url = new URL(req.url, 'http://127.0.0.1');
    if (url.pathname !== '/callback') { res.writeHead(404).end(); return; }
    res.writeHead(200, { 'Content-Type': 'text/plain; charset=utf-8', 'Cache-Control': 'no-store' }).end('Done. You can close this tab and return to the terminal.\n');
    resolveUrl(`http://127.0.0.1${req.url}`);
  });
  const timer = setTimeout(() => rejectUrl(new Error('No answer from the browser within 10 minutes')), WAIT_MS);
  const listening = new Promise((resolve, reject) => { server.once('error', reject); server.listen(0, '127.0.0.1', () => resolve(server.address().port)); });
  const callback = received.finally(() => clearTimeout(timer));
  callback.close = () => { clearTimeout(timer); server.close(); };
  return { listening, callback };
}

/** Best effort: the URL is printed either way. */
function openBrowser(url) {
  const [command, args] = process.platform === 'darwin' ? ['open', [url]] : process.platform === 'win32' ? ['explorer.exe', [url]] : ['xdg-open', [url]];
  try { spawn(command, args, { stdio: 'ignore', detached: true }).on('error', () => {}).unref(); } catch { /* printed above */ }
}

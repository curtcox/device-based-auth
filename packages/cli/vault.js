/**
 * `dba claude vault add` (task B17 VX9, AN5 §8.1): connect a Claude Managed Agents vault to the
 * gateway connector (or one site's MCP server) through DBA's OAuth on this machine, then hand
 * Anthropic the tokens as an `mcp_oauth` vault credential that Anthropic refreshes itself.
 *
 * Each vault gets its own public client (dynamic registration, loopback redirect, named after the
 * vault), so its connector record is its own: listed and revoked alone, never shared with other
 * vaults or with this machine's other uses of DBA. Nothing here touches the network; the command
 * (commands/claude.js) does the I/O.
 */
import { sha256b64u } from '@devicebasedauth/verify';

const B64URL = /^[A-Za-z0-9_-]+$/;

/** A PKCE verifier (43 characters of base64url) and its S256 challenge. */
export async function pkcePair() {
  const verifier = Buffer.from(crypto.getRandomValues(new Uint8Array(32))).toString('base64url');
  return { verifier, challenge: await sha256b64u(verifier) };
}

/** A random state value for one authorization. */
export const newState = () => Buffer.from(crypto.getRandomValues(new Uint8Array(16))).toString('base64url');

/**
 * The MCP server the vault credential is for, which is also the OAuth `resource`: `gateway` (the
 * default; every site behind one consent), or an MCP URL such as https://hashbin.org/mcp.
 */
export function mcpTarget(origin, which = 'gateway') {
  if (which === 'gateway') return `${new URL(origin).origin}/mcp/all`;
  let url;
  try { url = new URL(which); } catch { throw new Error('--resource must be "gateway" or an MCP server URL such as https://hashbin.org/mcp'); }
  if (url.protocol !== 'https:' && !['localhost', '127.0.0.1', '[::1]'].includes(url.hostname)) throw new Error('--resource must use https');
  url.hash = '';
  return url.href;
}

/** A vault id as Anthropic writes it. */
export function checkVaultId(id) {
  if (typeof id !== 'string' || !/^vlt_[A-Za-z0-9]{8,64}$/.test(id)) throw new Error('--vault must be a Managed Agents vault id (vlt_…)');
  return id;
}

/** The /oauth/register body: a public client for this vault, sending codes to this machine only. */
export function registrationBody(vault, redirectUri, clientName = `Managed Agents vault ${vault}`) {
  return { client_name: clientName, redirect_uris: [redirectUri], token_endpoint_auth_method: 'none', grant_types: ['authorization_code', 'refresh_token'], response_types: ['code'] };
}

/** The consent URL the owner opens in a browser. */
export function authorizeUrl(origin, { clientId, redirectUri, challenge, state, resource, scope }) {
  const url = new URL('/oauth/authorize', origin);
  for (const [k, v] of Object.entries({ client_id: clientId, redirect_uri: redirectUri, response_type: 'code', code_challenge: challenge, code_challenge_method: 'S256', state, resource, ...(scope ? { scope } : {}) })) url.searchParams.set(k, v);
  return url.href;
}

/**
 * The code from the loopback callback, after checking `state`. Throws with the authorization
 * server's own error (the owner declined, say) when there is no code.
 */
export function callbackCode(callbackUrl, state, issuer) {
  const params = new URL(callbackUrl).searchParams;
  if (params.get('state') !== state) throw new Error('The sign-in answered with a different state; start again');
  // RFC 9207: the answer must come from DBA's own authorization server.
  if (issuer && params.has('iss') && params.get('iss') !== issuer) throw new Error(`The answer came from ${params.get('iss')}, not ${issuer}`);
  if (params.get('error')) throw new Error(`Not connected: ${params.get('error_description') || params.get('error')}`);
  const code = params.get('code');
  if (!code || code.length > 2048) throw new Error('The sign-in returned no code');
  return code;
}

/** The token request redeeming the code (form fields). */
export function tokenRequest({ code, clientId, redirectUri, verifier, resource }) {
  if (!B64URL.test(verifier)) throw new Error('bad PKCE verifier');
  return new URLSearchParams({ grant_type: 'authorization_code', code, client_id: clientId, redirect_uri: redirectUri, code_verifier: verifier, resource });
}

/**
 * The Managed Agents credential (`client.beta.vaults.credentials.create(vault, …)`): an
 * `mcp_oauth` credential for the MCP server, with the refresh settings Anthropic needs to keep it
 * alive (DBA's token endpoint, this vault's public client, the resource, the granted scope).
 * DBA rotates refresh tokens; Anthropic keeps the newest.
 */
export function vaultCredential({ resource, tokens, clientId, tokenEndpoint, vault, now = Date.now() }) {
  if (!tokens?.access_token || !tokens.refresh_token) throw new Error('DBA returned no refresh token, so Anthropic could not keep the connection alive');
  return {
    display_name: `devicebasedauth.org (${new URL(resource).host}${new URL(resource).pathname})`.slice(0, 255),
    metadata: { source: 'dba claude vault add', vault },
    auth: {
      type: 'mcp_oauth',
      mcp_server_url: resource,
      access_token: tokens.access_token,
      ...(tokens.expires_in ? { expires_at: new Date(now + tokens.expires_in * 1000).toISOString() } : {}),
      refresh: {
        client_id: clientId,
        refresh_token: tokens.refresh_token,
        token_endpoint: tokenEndpoint,
        token_endpoint_auth: { type: 'none' },
        resource,
        ...(tokens.scope ? { scope: tokens.scope } : {})
      }
    }
  };
}

/** The same credential with its tokens masked, for printing. */
export function redactedCredential(credential) {
  const mask = s => `${String(s).slice(0, 6)}…`;
  return { ...credential, auth: { ...credential.auth, access_token: mask(credential.auth.access_token), refresh: { ...credential.auth.refresh, refresh_token: mask(credential.auth.refresh.refresh_token) } } };
}

/** An OpenAI Agents API vault id (vault_…). */
export function checkOpenaiVaultId(id) {
  if (typeof id !== 'string' || !/^vault_[A-Za-z0-9_-]{3,64}$/.test(id)) throw new Error('--vault must be an Agents API vault id (vault_…)');
  return id;
}

/**
 * The Agents API credential (POST /v1/vaults/{vault_id}/credentials, B14 OA5 §9.2): `mcp_oauth`
 * for the MCP server, with the refresh settings OpenAI needs (DBA's token endpoint, this vault's
 * public client). DBA's refresh grant needs no resource: the connection remembers it.
 */
export function openaiVaultCredential({ resource, tokens, clientId, tokenEndpoint, now = Date.now() }) {
  if (!tokens?.access_token || !tokens.refresh_token) throw new Error('DBA returned no refresh token, so OpenAI could not keep the connection alive');
  return {
    name: `devicebasedauth.org (${new URL(resource).host}${new URL(resource).pathname})`.slice(0, 255),
    auth: {
      type: 'mcp_oauth',
      mcp_server_url: resource,
      access_token: tokens.access_token,
      ...(tokens.expires_in ? { expires_at: new Date(now + tokens.expires_in * 1000).toISOString() } : {}),
      refresh: { token_endpoint: tokenEndpoint, client_id: clientId, refresh_token: tokens.refresh_token, token_endpoint_auth: { type: 'none' } }
    }
  };
}

/**
 * The Agents API MCP tool for a session's `agent.tools`, pointing at the server the credential is
 * for; the session attaches the vault with `vault_ids`. `allowedTools` comes from the gateway's
 * `host=agents-api` policy.
 */
export function agentsApiMcpTool(resource, allowedTools) {
  return { type: 'mcp', server_label: 'devicebasedauth', transport: { type: 'http', server_url: resource }, connection_origin: 'service', ...(allowedTools?.length ? { allowed_tools: allowedTools } : {}) };
}

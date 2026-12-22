/**
 * Registered clients (task B17 VX6, MS §10.1, todo/vendor_integrations.md §4): the dashboard's
 * Clients section, where an admin registers a confidential OAuth client by hand for a product that
 * asks for a client id and secret (Teams Developer Portal, Copilot Studio manual mode, Power
 * Platform connectors, Gemini Enterprise, Looker Studio connectors).
 *
 * The client is the same stateless, signed client as /oauth/register gives (issueClient), so the
 * token endpoint treats both alike and the secret exists only in this response. The account keeps
 * a memo row per client (name, product, redirects, method; never the secret or its digest) so the
 * page can list what was registered and whether this account has connected it. Forgetting a row
 * changes nothing at the token endpoint: a client is cut off by revoking its connections (each
 * user's own), and a lost secret is replaced by registering again. Free, like /oauth/register.
 */
import { assert, readJson } from '../utils/errors.js';
import { rpc } from '../utils/rpc.js';
import { randomId } from '../utils/ids.js';
import { digest } from '../auth/tokens.js';
import { SECRET_METHODS } from '../auth/client-secrets.js';
import { CLIENT_PRESETS, clientPreset, presetAllows } from '../auth/client-presets.js';
import { cleanRedirectUri } from '../auth/known-clients.js';
import { mcpResource } from '../auth/mcp-token.js';
import { MAX_REDIRECTS, issueClient } from './mcp-oauth.js';
import { issuerName } from '../services/issuer.js';
import { gatewayResource } from '../services/gateway.js';
import { connectorSites } from '../services/connectors.js';

/** What a product's admin pastes besides the id and secret. */
const endpoints = env => ({
  issuer: issuerName(env),
  authorization_endpoint: `${env.APP_ORIGIN}/oauth/authorize`,
  token_endpoint: `${env.APP_ORIGIN}/oauth/token`,
  refresh_endpoint: `${env.APP_ORIGIN}/oauth/token`,
  resources: { mcp: mcpResource(env), gateway: gatewayResource(env), ...Object.fromEntries(connectorSites(env).map(s => [s.site.name, s.resources[0]])) }
});

/** GET, POST and DELETE /api/v1/oauth-clients[/:id] (SESSION). */
export async function oauthClients(route, request, env, auth) {
  if (request.method === 'GET') {
    const listed = await rpc(env.ACCOUNTS, auth.account, 'oauth-client-list');
    return { ...listed, presets: CLIENT_PRESETS, endpoints: endpoints(env) };
  }
  if (request.method === 'DELETE') {
    assert(/^ocl_[0-9A-Za-z]{8,32}$/.test(route.params.id ?? ''), 'not_found', 'Registered client not found', 404);
    return rpc(env.ACCOUNTS, auth.account, 'oauth-client-forget', { id: route.params.id });
  }
  const body = await readJson(request, 8192);
  const preset = clientPreset(body.preset ?? 'other');
  assert(preset, 'invalid_preset', `preset must be one of ${CLIENT_PRESETS.map(p => p.id).join(', ')}`);
  const name = String(body.name ?? '').replace(/[\p{Cc}\p{Cf}]/gu, '').trim().slice(0, 80);
  assert(name, 'invalid_name', 'name is required');
  const given = body.redirect_uris ?? preset.exact;
  assert(Array.isArray(given) && given.length >= 1 && given.length <= MAX_REDIRECTS, 'invalid_redirect_uri', `redirect_uris must list 1–${MAX_REDIRECTS} URLs`);
  const redirects = [...new Set(given.map(cleanRedirectUri))];
  const misfit = redirects.find(r => !presetAllows(preset, r));
  const shapeHint = preset.prefix ? ` (it starts with ${preset.prefix}${preset.suffix ? ` and ends with ${preset.suffix}` : ''})` : preset.example ? ` (for example ${preset.example})` : '';
  assert(!misfit, 'invalid_redirect_uri', `${misfit} is not a ${preset.name} redirect${shapeHint}; choose Other to register any https redirect`);
  const method = body.token_endpoint_auth_method ?? preset.method;
  assert(SECRET_METHODS.includes(method), 'invalid_client_metadata', `token_endpoint_auth_method must be ${SECRET_METHODS.join(' or ')}`);
  // The resource the client is for, when the product cannot send one (Power Platform's generic
  // OAuth provider sends no `resource`); without it, DBA's own /mcp as before.
  const resource = body.resource ?? null;
  assert(resource === null || Object.values(endpoints(env).resources).includes(resource), 'invalid_target', `resource must be one of ${Object.values(endpoints(env).resources).join(', ')}`);
  const issued = await issueClient(env, { name, redirects, method, resource, owner: auth.account });
  const id = randomId('ocl', 16);
  const row = await rpc(env.ACCOUNTS, auth.account, 'oauth-client-save', { id, client_id: issued.client_id, client: await digest(issued.client_id), name: issued.client_name, preset: preset.id, redirect_uris: redirects, method, resource });
  return Response.json({ ...row, ...issued, ...(resource ? { resource } : {}), endpoints: endpoints(env) }, { status: 201, headers: { 'Cache-Control': 'no-store' } });
}

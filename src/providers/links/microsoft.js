/**
 * Azure links (task B15 MS2, todo/microsoft_integration.md §7): a federated identity credential
 * on the user's own app registration or user-assigned managed identity trusts DBA's workload
 * issuer, with the exact subject and audience `api://AzureADTokenExchange`. Entra trusts only
 * RS256 federated issuers. A new credential fails with AADSTS70021 for some minutes, so
 * verification retries for up to 15 minutes. Entra matches custom issuers exactly, so the
 * negative probe runs at creation only.
 */
import { assert } from '../../utils/errors.js';
import { postForm, vendorJson, lifetimeOf } from './http.js';
import { MINUTE } from '../../utils/time.js';

const GUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;
const SCOPES = { graph: 'https://graph.microsoft.com/.default', foundry: 'https://ai.azure.com/.default', management: 'https://management.azure.com/.default' };

export default {
  provider: 'microsoft', alg: 'RS256', kinds: ['graph', 'foundry', 'management'],
  operations: { graph: { kind: 'graph', scope: SCOPES.graph }, foundry: { kind: 'foundry', scope: SCOPES.foundry }, management: { kind: 'management', scope: SCOPES.management } },
  probePolicy: { weekly: false },
  // While the new credential propagates, Entra answers AADSTS70021 (no matching federated identity record).
  retryWindowMs: 15 * MINUTE,
  retryable: error => /AADSTS70021/.test(error.message || '') || error.vendorCode === 'invalid_client' && /70021/.test(error.message || ''),

  cleanTarget(body) {
    const t = body.target ?? {};
    const tid = String(t.tenant_id ?? '').toLowerCase(); const cid = String(t.client_id ?? '').toLowerCase();
    assert(GUID.test(tid) && GUID.test(cid), 'invalid_link', 'target.tenant_id and target.client_id must be the directory (tenant) id and the application (client) id, both GUIDs');
    assert(t.subscription_id === undefined || GUID.test(String(t.subscription_id).toLowerCase()), 'invalid_link', 'target.subscription_id must be a GUID');
    assert(t.foundry_resource === undefined || /^[a-z0-9][a-z0-9-]{1,62}[a-z0-9]$/.test(String(t.foundry_resource)), 'invalid_link', 'target.foundry_resource must be your Foundry (Azure AI Services) resource name, e.g. my-foundry');
    return { tenant_id: tid, client_id: cid, ...(t.subscription_id ? { subscription_id: String(t.subscription_id).toLowerCase() } : {}), ...(t.foundry_resource ? { foundry_resource: String(t.foundry_resource) } : {}) };
  },

  audience() { return 'api://AzureADTokenExchange'; },

  async exchange(jwt, link, { fetcher, scope = SCOPES[link.kinds[0]], now = Date.now() }) {
    const answer = await postForm(fetcher, `https://login.microsoftonline.com/${link.target.tenant_id}/oauth2/v2.0/token`, { client_id: link.target.client_id, scope, grant_type: 'client_credentials', client_assertion_type: 'urn:ietf:params:oauth:client-assertion-type:jwt-bearer', client_assertion: jwt });
    return { access_token: answer.access_token, expires_in: lifetimeOf(answer, now) };
  },

  /** With a management link, list subscriptions (answers even with no role); otherwise the token is the check. */
  async verifyCall(token, link, { fetcher }) {
    if (!link.kinds.includes('management')) return;
    await vendorJson(fetcher, 'https://management.azure.com/subscriptions?api-version=2022-12-01', { headers: { Authorization: `Bearer ${token.access_token}` } });
  },

  setupSnippets(link, { issuer, subject, audience }) {
    const name = `dba-${link.id.slice(4).toLowerCase()}`;
    return {
      az: `az ad app federated-credential create --id ${link.target.client_id} --parameters '${JSON.stringify({ name, issuer, subject, audiences: [audience], description: 'devicebasedauth.org link' })}'`,
      bicep: `resource fic 'Microsoft.ManagedIdentity/userAssignedIdentities/federatedIdentityCredentials@2023-01-31' = {\n  name: '${name}'\n  parent: identity\n  properties: { issuer: '${issuer}', subject: '${subject}', audiences: [ '${audience}' ] }\n}`
    };
  }
};

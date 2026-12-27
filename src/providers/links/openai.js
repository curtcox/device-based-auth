/**
 * OpenAI links (task B14 OA6, todo/openai_integration.md §10): workload identity federation at
 * auth.openai.com with an identity provider and service account the user sets up in the dashboard.
 * The exchange is the one OpenAI's own SDK makes (openai 7.82.1, auth/workload-identity-auth): JSON,
 * not a form. RS256, the algorithm every OpenID Connect verifier must take: OpenAI does not say which
 * others it does. Behind the `openai_wif` flag until its live check.
 */
import { assert } from '../../utils/errors.js';
import { postJson, vendorJson, lifetimeOf, TOKEN_EXCHANGE, JWT_TOKEN_TYPE } from './http.js';

export default {
  provider: 'openai', alg: 'RS256', kinds: ['api'], flag: 'openai_wif',
  operations: { responses: { kind: 'api' }, batches: { kind: 'api' }, realtime: { kind: 'api' }, audio: { kind: 'api' }, webhooks: { kind: 'api' }, vector_stores: { kind: 'api' } },
  probePolicy: { weekly: true },

  cleanTarget(body) {
    const t = body.target ?? {};
    assert(/^[A-Za-z0-9_-]{4,64}$/.test(String(t.identity_provider_id ?? '')) && /^[A-Za-z0-9_-]{4,64}$/.test(String(t.service_account_id ?? '')), 'invalid_link', 'target.identity_provider_id and target.service_account_id must be the ids from your OpenAI dashboard');
    return { identity_provider_id: t.identity_provider_id, service_account_id: t.service_account_id };
  },

  audience(_link, env) { return `${env.ISSUER || 'https://devicebasedauth.org'}/workload/openai`; },

  async exchange(jwt, link, { fetcher, now = Date.now() }) {
    const answer = await postJson(fetcher, 'https://auth.openai.com/oauth/token', { grant_type: TOKEN_EXCHANGE, subject_token: jwt, subject_token_type: JWT_TOKEN_TYPE, identity_provider_id: link.target.identity_provider_id, service_account_id: link.target.service_account_id });
    return { access_token: answer.access_token, expires_in: lifetimeOf(answer, now) };
  },

  async verifyCall(token, _link, { fetcher }) {
    await vendorJson(fetcher, 'https://api.openai.com/v1/models', { headers: { Authorization: `Bearer ${token.access_token}` } });
  },

  setupSnippets(link, { issuer, subject, audience }) {
    return { dashboard: [
      `In the OpenAI dashboard's workload identity settings, the identity provider ${link.target.identity_provider_id} must be of type OIDC, with issuer ${issuer}, audience ${audience} and standard OIDC discovery.`,
      `Add a service account mapping to it: the claim sub equal to exactly "${subject}", for service account ${link.target.service_account_id}, with only the permissions this link needs.`
    ].join('\n') };
  }
};

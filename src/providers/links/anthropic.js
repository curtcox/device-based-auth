/**
 * Anthropic links (STATUS B13 AN6, todo/anthropic_integration.md §9): a federation issuer and an
 * exact-subject rule in the user's Claude Console organization. Behind the `anthropic_wif` flag:
 * the request shape below follows RFC 8693 and must be re-checked against Anthropic's WIF
 * reference in the live check (AN12) before the flag is turned on.
 */
import { assert } from '../../utils/errors.js';
import { postForm, vendorJson, lifetimeOf, TOKEN_EXCHANGE, JWT_TOKEN_TYPE } from './http.js';

export default {
  provider: 'anthropic', alg: 'ES256', kinds: ['api'], flag: 'anthropic_wif',
  operations: { messages: { kind: 'api' }, batches: { kind: 'api' }, agents: { kind: 'api' }, usage: { kind: 'api' }, files: { kind: 'api' } },
  probePolicy: { weekly: true },

  cleanTarget(body) {
    const t = body.target ?? {};
    assert(/^[A-Za-z0-9_-]{4,64}$/.test(String(t.organization_id ?? '')), 'invalid_link', 'target.organization_id must be your Anthropic organization id');
    assert(t.workspace_id === undefined || /^[A-Za-z0-9_-]{4,64}$/.test(t.workspace_id), 'invalid_link', 'target.workspace_id must be a workspace id');
    return { organization_id: t.organization_id, ...(t.workspace_id ? { workspace_id: t.workspace_id } : {}) };
  },

  audience() { return 'https://api.anthropic.com'; },

  async exchange(jwt, link, { fetcher, now = Date.now() }) {
    const answer = await postForm(fetcher, 'https://api.anthropic.com/v1/oauth/token', { grant_type: TOKEN_EXCHANGE, subject_token: jwt, subject_token_type: JWT_TOKEN_TYPE, organization_id: link.target.organization_id, workspace_id: link.target.workspace_id });
    return { access_token: answer.access_token, expires_in: lifetimeOf(answer, now) };
  },

  async verifyCall(token, _link, { fetcher }) {
    await vendorJson(fetcher, 'https://api.anthropic.com/v1/models?limit=1', { headers: { Authorization: `Bearer ${token.access_token}`, 'anthropic-version': '2023-06-01' } });
  },

  setupSnippets(link, { issuer, subject, audience }) {
    return { console: [`In Console → Settings → Workload identity: add a federation issuer ${issuer}.`, `Add a rule matching subject exactly "${subject}" and audience "${audience}", targeting a service account with the least role that works${link.target.workspace_id ? ` in workspace ${link.target.workspace_id}` : ''}.`].join('\n') };
  }
};

/**
 * Anthropic links (task B13 AN6, todo/anthropic_integration.md §9): a federation issuer and an
 * exact-subject rule in the user's Claude Console organization. The exchange is the RFC 7523
 * jwt-bearer grant of platform.claude.com/docs/en/manage-claude/wif-reference (read 2026-12-27):
 * JSON, naming the rule to evaluate. Behind the `anthropic_wif` flag until its live check.
 *
 * The rule must name the link's subject, so it can only be written once the link exists: the link
 * is made without `federation_rule_id`, which its first Verify then takes (`finishTarget`).
 */
import { assert } from '../../utils/errors.js';
import { postJson, vendorJson, lifetimeOf, JWT_BEARER } from './http.js';

function ruleId(value) {
  assert(/^fdrl_[A-Za-z0-9]{4,64}$/.test(String(value ?? '')), 'invalid_link', 'target.federation_rule_id must be the id of your federation rule (fdrl_…)');
  return value;
}

export default {
  provider: 'anthropic', alg: 'ES256', kinds: ['api'], flag: 'anthropic_wif',
  operations: { messages: { kind: 'api' }, batches: { kind: 'api' }, agents: { kind: 'api' }, usage: { kind: 'api' }, files: { kind: 'api' } },
  probePolicy: { weekly: true },

  cleanTarget(body) {
    const t = body.target ?? {};
    assert(/^[A-Za-z0-9_-]{4,64}$/.test(String(t.organization_id ?? '')), 'invalid_link', 'target.organization_id must be your Anthropic organization id');
    assert(t.workspace_id === undefined || /^[A-Za-z0-9_-]{4,64}$/.test(t.workspace_id), 'invalid_link', 'target.workspace_id must be a workspace id');
    return { organization_id: t.organization_id, ...(t.workspace_id ? { workspace_id: t.workspace_id } : {}), ...(t.federation_rule_id === undefined ? {} : { federation_rule_id: ruleId(t.federation_rule_id) }) };
  },

  /** Target members the owner knows only after setting the link up at Anthropic. */
  lateTarget: ['federation_rule_id'],

  /** The target with the members that the first Verify brings. */
  finishTarget(target, late) {
    assert(late && typeof late === 'object' && Object.keys(late).join() === 'federation_rule_id', 'invalid_link', 'target takes only federation_rule_id here');
    return { ...target, federation_rule_id: ruleId(late.federation_rule_id) };
  },

  audience() { return 'https://api.anthropic.com'; },

  async exchange(jwt, link, { fetcher, now = Date.now() }) {
    const answer = await postJson(fetcher, 'https://api.anthropic.com/v1/oauth/token', { grant_type: JWT_BEARER, assertion: jwt, federation_rule_id: link.target.federation_rule_id, organization_id: link.target.organization_id, workspace_id: link.target.workspace_id });
    return { access_token: answer.access_token, expires_in: lifetimeOf(answer, now) };
  },

  async verifyCall(token, _link, { fetcher }) {
    await vendorJson(fetcher, 'https://api.anthropic.com/v1/models?limit=1', { headers: { Authorization: `Bearer ${token.access_token}`, 'anthropic-version': '2023-06-01' } });
  },

  setupSnippets(link, { issuer, subject, audience }) {
    return { console: [
      'In the Claude Console, open https://platform.claude.com/keys/workload-identity and choose Connect workload, then Custom OIDC (you need the admin role).',
      `Issuer URL: ${issuer} (JWKS source: discovery).`,
      `Match: subject exactly "${subject}" (no trailing *) and audience "${audience}".`,
      `Scope: workspace:developer, or workspace:inference if this link only calls models.${link.target.workspace_id ? ` Workspace: ${link.target.workspace_id}.` : ' Enable it for one workspace.'}`,
      'Then give this link the rule\'s id (fdrl_…) and verify it. If Verify fails, the authentication history on that Console page says why.'
    ].join('\n') };
  }
};

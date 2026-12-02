// Hand-written cases for organisation requirements (spec/evaluation.md §3.6a, STATUS B17 VX7).
// Expectations are stated here, never computed from the implementation.
const NOW = 1795017600;
const W = ['hashbin:content:write'];
const ctx = (extra = {}) => ({ now: NOW, action: 'hashbin:content:write', ...extra });
const ORG = '9919'; const TEAM = '4242';
const TENANT = '11111111-2222-3333-4444-555555555555'; const GROUP = 'aaaaaaaa-bbbb-cccc-dddd-eeeeeeeeeeee';
const CLAUDE = '0b6f8e2a-1c3d-4e5f-8a9b-0c1d2e3f4a5b'; const OPENAI = 'org-AbCdEf123456';
const gh = (extra = {}) => [{ actions: W, require: { github: { org_id: ORG, ...extra } } }];
const member = (extra = {}) => ({ provider: 'github', org: ORG, member: true, ...extra });
const ORGS_OK = { iat: NOW - 600, exp: NOW + 600, by_timeout: false, orgs: true };

export const orgCases = [
  ['org requirement offline is online-only', gh(), ctx(), false, null, [['online_required']]],
  ['org requirement offline passes with a confirmation that checked orgs', gh(), ctx({ confirmation: ORGS_OK }), true, 0, [[]]],
  ['a confirmation without orgs does not cover org requirements', gh(), ctx({ confirmation: { ...ORGS_OK, orgs: undefined } }), false, null, [['online_required']]],
  ['orgs must be exactly true', gh(), ctx({ confirmation: { ...ORGS_OK, orgs: 'true' } }), false, null, [['online_required']]],
  ['an expired orgs confirmation does not cover org requirements', gh(), ctx({ confirmation: { ...ORGS_OK, iat: NOW - 7200, exp: NOW - 61 } }), false, null, [['online_required']]],
  ['an orgs confirmation within clock skew after exp still covers', gh(), ctx({ confirmation: { ...ORGS_OK, iat: NOW - 7200, exp: NOW - 59 } }), true, 0, [[]]],
  ['an orgs confirmation from the future does not cover', gh(), ctx({ confirmation: { ...ORGS_OK, iat: NOW + 61, exp: NOW + 7200 } }), false, null, [['online_required']]],
  ['online, a matching membership allows', gh(), ctx({ online: true, memberships: [member()] }), true, 0, [[]]],
  ['online, no membership denies', gh(), ctx({ online: true }), false, null, [['org_membership_required']]],
  ['online, member false denies', gh(), ctx({ online: true, memberships: [member({ member: false })] }), false, null, [['org_membership_required']]],
  ['online, another organisation does not count', gh(), ctx({ online: true, memberships: [member({ org: '9920' })] }), false, null, [['org_membership_required']]],
  ['online, another provider does not count', gh(), ctx({ online: true, memberships: [member({ provider: 'entra' })] }), false, null, [['org_membership_required']]],
  ['online, a team requirement needs that team', gh({ team_id: TEAM }), ctx({ online: true, memberships: [member()] }), false, null, [['org_membership_required']]],
  ['online, a team membership satisfies the team requirement', gh({ team_id: TEAM }), ctx({ online: true, memberships: [member(), member({ group: TEAM })] }), true, 0, [[]]],
  ['online, an organisation requirement needs an organisation record, not a team one', gh(), ctx({ online: true, memberships: [member({ group: TEAM })] }), false, null, [['org_membership_required']]],
  ['online, a role requirement needs that role', gh({ role: 'admin' }), ctx({ online: true, memberships: [member()] }), false, null, [['org_membership_required']]],
  ['online, the role satisfies a role requirement', gh({ role: 'admin' }), ctx({ online: true, memberships: [member({ role: 'admin' })] }), true, 0, [[]]],
  ['online, a record with a role satisfies a requirement without one', gh(), ctx({ online: true, memberships: [member({ role: 'admin' })] }), true, 0, [[]]],
  ['online, every organisation requirement must hold', [{ actions: W, require: { github: { org_id: ORG }, entra: { tenant_id: TENANT, group_id: GROUP } } }], ctx({ online: true, memberships: [member()] }), false, null, [['org_membership_required']]],
  ['online, entra group and github org together', [{ actions: W, require: { github: { org_id: ORG }, entra: { tenant_id: TENANT, group_id: GROUP } } }], ctx({ online: true, memberships: [member(), { provider: 'entra', org: TENANT, group: GROUP, member: true }] }), true, 0, [[]]],
  ['online, google, claude and openai organisations', [{ actions: W, require: { google: { customer_id: 'C01abc234' }, claude_org: { org_id: CLAUDE }, openai_org: { org_id: OPENAI } } }], ctx({ online: true, memberships: [{ provider: 'google', org: 'C01abc234', member: true }, { provider: 'claude_org', org: CLAUDE, member: true }, { provider: 'openai_org', org: OPENAI, member: true }] }), true, 0, [[]]],
  ['org reasons come after confirmation reasons', [{ actions: W, require: { confirmation: true, github: { org_id: ORG } } }], ctx({ online: true }), false, null, [['confirmation_required', 'org_membership_required']]],
  ['another grant still allows', [...gh(), { actions: W }], ctx({ online: true }), true, 1, [['org_membership_required'], []]],
  ['a numeric org id is invalid', [{ actions: W, require: { github: { org_id: 9919 } } }], ctx({ online: true }), false, null, [['invalid_grant']]],
  ['a missing org id is invalid', [{ actions: W, require: { github: { team_id: TEAM } } }], ctx({ online: true }), false, null, [['invalid_grant']]],
  ['an unknown requirement member is invalid', gh({ team_slug: 'ops' }), ctx({ online: true, memberships: [member()] }), false, null, [['invalid_grant']]],
  ['an uppercase tenant id is invalid', [{ actions: W, require: { entra: { tenant_id: GROUP.toUpperCase() } } }], ctx({ online: true }), false, null, [['invalid_grant']]],
  ['google has no role member', [{ actions: W, require: { google: { customer_id: 'C01abc234', role: 'admin' } } }], ctx({ online: true }), false, null, [['invalid_grant']]],
  ['a github role other than admin is invalid', gh({ role: 'member' }), ctx({ online: true, memberships: [member()] }), false, null, [['invalid_grant']]],
  ['an org requirement that is not an object is invalid', [{ actions: W, require: { github: ORG } }], ctx({ online: true }), false, null, [['invalid_grant']]]
];

// require.subject (spec/evaluation.md §3.6, credential.md §3b): validated here, claims checked at
// verification (credentials.json).
const subj = subject => [{ actions: W, require: { subject } }];
orgCases.push(
  ['require.subject naming providers constrains nothing at evaluation', subj(['github', 'microsoft']), ctx(), true, 0, [[]]],
  ['require.subject with every provider is valid', subj(['github', 'microsoft', 'google', 'anthropic', 'openai']), ctx(), true, 0, [[]]],
  ['require.subject must not be empty', subj([]), ctx(), false, null, [['invalid_grant']]],
  ['require.subject must not repeat a provider', subj(['github', 'github']), ctx(), false, null, [['invalid_grant']]],
  ['require.subject must name a known provider', subj(['gitlab']), ctx(), false, null, [['invalid_grant']]],
  ['require.subject uses provider ids, not requirement names', subj(['entra']), ctx(), false, null, [['invalid_grant']]],
  ['require.subject must be a list', subj('github'), ctx(), false, null, [['invalid_grant']]]
);

// require.chatgpt_workspace (OA10 §13.2): offline check against mTLS-verified workspace metadata.
const ws = chatgpt_workspace => [{ actions: W, require: { chatgpt_workspace } }];
orgCases.push(
  ['chatgpt_workspace allows offline when workspace matches', ws('org-Ws123456'), ctx({ chatgpt_workspace: 'org-Ws123456' }), true, 0, [[]]],
  ['chatgpt_workspace denies offline when missing', ws('org-Ws123456'), ctx(), false, null, [['chatgpt_workspace_required']]],
  ['chatgpt_workspace denies when another workspace is presented', ws('org-Ws123456'), ctx({ chatgpt_workspace: 'org-Other999' }), false, null, [['chatgpt_workspace_required']]],
  ['chatgpt_workspace reason comes after org_membership_required', [{ actions: W, require: { github: { org_id: ORG }, chatgpt_workspace: 'org-Ws123456' } }], ctx({ online: true }), false, null, [['org_membership_required', 'chatgpt_workspace_required']]],
  ['chatgpt_workspace rejects short or non-string ids', ws('bad'), ctx({ chatgpt_workspace: 'bad' }), false, null, [['invalid_grant']]],
  ['chatgpt_workspace rejects whitespace', ws('org with space'), ctx({ chatgpt_workspace: 'org with space' }), false, null, [['invalid_grant']]]
);

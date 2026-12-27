/**
 * Workload trust page (task B17 VX5, src/api/workload.js): the policies that let a CI job or a
 * cloud workload trade its own identity token for a short-lived credential, with no stored secret.
 * What a workload must match is typed by the owner as the vendor's immutable ids.
 */
import { api } from './api.js';
import { h, mono, date, num, dl, table, field, splitList, money, pretty, copyButton } from './html.js';
import { describeGrant } from '/lib/verify/index.js';
import { enc, confirmButton, onSubmit, state, goTo } from './dashboard.js';
import { pageIntro, labeled, checkLabel, withHelp } from './help.js';
import { audienceBoxes, chosenAudiences, grantsField, grantsFrom } from './grants-form.js';

const PATH = '/api/v1/workload/trust-policies';

/** What a policy can trust. `kind` is the API's; each field is one of its match conditions, required unless `optional`. */
const SOURCES = {
  github: {
    kind: 'github', label: 'GitHub Actions', source: 'github',
    fields: [
      { name: 'repository_id', label: 'Repository id', placeholder: '712345678', help: ['The repository\'s number, which survives a rename. ', h('code', {}, 'gh api repos/OWNER/NAME --jq ".id, .owner.id"'), ' prints it and the owner\'s; for a public repository so does opening https://api.github.com/repos/OWNER/NAME.'] },
      { name: 'repository_owner_id', label: 'Owner id', placeholder: '1234567', help: 'The number of the person or organization that owns the repository (owner.id in the same answer), so a repository given to someone else stops matching.' },
      { name: 'ref', label: 'Branches and tags', value: 'refs/heads/main', list: true, help: 'Which refs may use it, one per line, such as refs/heads/main or refs/tags/v*. A * is allowed only at the end. Anyone who can push to one of them can use this policy.' },
      { name: 'workflow_ref', label: 'Only this workflow', placeholder: '.github/workflows/release.yml', optional: true, help: 'Optional: the workflow file\'s path in the repository. Empty allows every workflow on those refs.' },
      { name: 'environment', label: 'Only this environment', placeholder: 'production', optional: true, help: 'Optional: a GitHub environment the job must name, so its reviewers and rules apply first. Empty allows a job with none.' },
      { name: 'event_name', label: 'Only these events', placeholder: 'push', list: true, optional: true, help: 'Optional: events such as push or release, one per line. Empty allows all but pull requests. If you name a pull_request event, the grants may only read.' }
    ]
  },
  google: {
    kind: 'google', label: 'Google Cloud service account', source: 'google',
    fields: [
      { name: 'service_account_id', label: 'Service account\'s unique id', placeholder: '104839485739485739485', help: ['Its number, not its email, which can be reused: ', h('code', {}, 'gcloud iam service-accounts describe EMAIL --format="value(uniqueId)"'), '. Anything running as this account can use the policy.'] },
      { name: 'email', label: 'Service account\'s email', placeholder: 'deploy@project.iam.gserviceaccount.com', optional: true, help: 'Optional: shown here so you recognize it. It is not checked.' }
    ]
  },
  google_agent: {
    kind: 'google', label: 'Google agent identity (SPIFFE)', source: 'env',
    fields: [
      { name: 'spiffe_id', label: 'SPIFFE id', placeholder: 'spiffe://trust-domain/path', help: 'The agent\'s or workload\'s exact SPIFFE id. A * is not allowed.' },
      { name: 'issuer', label: 'Token issuer', placeholder: 'https://sts.googleapis.com', optional: true, help: 'Optional: the Google issuer address in its tokens (iss), on googleapis.com. Empty expects https://accounts.google.com.' }
    ]
  },
  entra: {
    kind: 'entra', label: 'Microsoft Entra workload', source: 'azure',
    fields: [
      { name: 'tenant_id', label: 'Tenant id', help: 'Your Entra tenant\'s id (a GUID).' },
      { name: 'object_id', label: 'Object id', help: 'The object id of the managed identity or service principal (a GUID), not its application id.' },
      { name: 'azp', label: 'Application id', optional: true, help: 'Optional: the application (client) id the token must be issued through.' },
      { name: 'role', label: 'App role', placeholder: 'Workload.Exchange', optional: true, help: 'Optional: the role of devicebasedauth.org\'s app that you gave it. Empty expects Workload.Exchange.' }
    ]
  }
};

const LABELS = Object.fromEntries(Object.values(SOURCES).flatMap(s => s.fields.map(f => [f.name, f.label])));
const sourceOf = policy => policy.kind === 'google' && !policy.match.service_account_id
  ? policy.match.spiffe_id ? SOURCES.google_agent : { label: 'Google Apps Script', source: 'env' }
  : SOURCES[policy.kind];

const usage = policy => policy.uses ? `${num(policy.uses)} times, last ${date(policy.last_used_at)}` : 'Never';

/** How the workload uses the policy: a GitHub Actions step, or the command. */
function useSnippet(policy) {
  if (policy.kind !== 'github') return `dba workload token --policy ${policy.id} --source ${sourceOf(policy).source}`;
  return `permissions:
  id-token: write   # lets the job ask GitHub for its OIDC token
  contents: read

steps:
  - uses: curtcox/dba-actions/setup-dba@<commit sha>
    with:
      policy: ${policy.id}`;
}

async function policyView(id) {
  const policy = await api(`${PATH}/${enc(id)}`);
  const snippet = useSnippet(policy);
  return [
    h('p', {}, h('a', { href: '#workload' }, '← Workload trust')),
    h('h1', { id: 'trust-policy' }, policy.name),
    pageIntro({
      what: 'One trust policy: what a workload must match, what it may then do, and how to use it in the job.',
      why: 'Come here to copy the policy\'s id into a workflow, to see whether it is used, or to remove it. A policy cannot be changed: add a corrected one, move the job to it, then remove this one.',
      more: h('p', {}, 'Read more in ', h('a', { href: '/docs/concepts/trust-policy.html' }, 'Trust policy'), ' and ', h('a', { href: '/docs/github.html#actions' }, 'GitHub Actions'), '.')
    }),
    dl([
      ['Policy id', mono(policy.id)],
      ['Trusts', sourceOf(policy).label],
      ...Object.entries(policy.match).map(([name, value]) => [LABELS[name] ?? name, mono([value].flat().join(', '))]),
      ['Sites', policy.aud.join(', ')],
      ['Credentials last', `At most ${policy.token_lifetime_s / 60} minutes`],
      ['Bearer tokens', policy.bearer_allowed ? ['Allowed (', h('a', { href: `#credential/${enc(policy.bearer_cid)}` }, 'their record'), ')'] : 'Not allowed'],
      ['Added', date(policy.created_at)], ['Used', usage(policy)]
    ], { id: 'policy-details' }),
    h('h2', {}, 'What it may do'), h('ul', { id: 'policy-grants' }, policy.grants.map(g => h('li', {}, describeGrant(g)))),
    h('h2', {}, 'Use it in the job'), h('pre', { class: 'code' }, snippet),
    h('div', { class: 'actions' }, withHelp(copyButton('Copy', () => snippet, { id: 'copy-policy-use' }), policy.kind === 'github'
      ? 'Copies this part of a workflow file. Put the commit you reviewed in place of <commit sha>; later steps can run dba.'
      : 'Copies the command the workload runs. It gets its own identity token, makes a key and prints where the credential is kept.')),
    h('h2', {}, 'Remove'),
    confirmButton('Remove policy', `Remove “${policy.name}”?`, async () => {
      await api(`${PATH}/${enc(id)}`, { method: 'DELETE' });
      goTo('#workload', `Removed ${policy.name}. Its workloads get no more credentials.`);
    }, { help: [h('strong', {}, 'Cannot be undone. '), `Jobs using this policy fail at their next exchange, and its bearer tokens stop. A credential already given to a job lasts until it expires, at most ${policy.token_lifetime_s / 60} minutes, unless you revoke it on the Credentials page. Free. Needs a recent sign-in.`] })
  ];
}

/** The conditions of one source; those not chosen are disabled, so they are neither checked nor sent. */
const sourceFields = ([id, source], chosen) => h('fieldset', { 'data-source': id, hidden: id !== chosen, disabled: id !== chosen },
  h('legend', {}, source.label),
  source.fields.map(f => labeled(f.label, f.list
    ? h('textarea', { name: f.name, rows: 2, spellcheck: 'false', required: !f.optional, placeholder: f.placeholder ?? '', value: f.value ?? '' })
    : h('input', { name: f.name, spellcheck: 'false', required: !f.optional, placeholder: f.placeholder ?? '' }), f.help)));

function matchFrom(form, source) {
  const values = source.fields.map(f => [f.name, f.list ? splitList(field(form, f.name)) : field(form, f.name)]);
  return Object.fromEntries(values.filter(([, value]) => value.length));
}

function addForm(audiences) {
  const offered = Object.entries(SOURCES).filter(([, s]) => state.config.trust_kinds.includes(s.kind));
  const [first] = offered[0];
  const select = h('select', { name: 'source' }, offered.map(([id, s]) => h('option', { value: id }, s.label)));
  const sets = offered.map(entry => sourceFields(entry, first));
  select.addEventListener('change', () => { for (const set of sets) set.hidden = set.disabled = set.dataset.source !== select.value; });
  const result = h('div', { id: 'policy-result' });
  const form = h('form', { class: 'stack', id: 'trust-policy-form' },
    labeled('Name', h('input', { name: 'name', placeholder: 'Publish from main', maxlength: 100, required: true }), 'Your name for the policy, such as the job it is for. It is shown here and in your security notices.'),
    labeled('Trusts', select, 'Who signs the workload\'s identity token. The conditions below are checked against that token.'),
    sets,
    audienceBoxes(audiences.filter(a => a.name !== state.config.audience), 'The sites the workload may use. Every action in the grants must belong to a site ticked here.'),
    grantsField('What the workload may do, and no more. Workloads cannot be given devicebasedauth.org actions (dba:*).', pretty([{ actions: ['hashbin:content:write'] }])),
    labeled('Credentials last (minutes)', h('input', { name: 'minutes', type: 'number', min: '5', max: '60', step: '1', value: '15', required: true }), 'How long each credential lasts, 5 to 60 minutes. It is never renewed: the job asks again.'),
    checkLabel(h('input', { name: 'bearer_allowed', type: 'checkbox' }), ' Allow five-minute bearer tokens', 'For steps that cannot keep a key, such as a plain curl. Whoever holds such a token can use it until it expires, so leave this off when the job can run dba.'),
    h('div', { class: 'actions' }, withHelp(h('button', { type: 'submit' }, 'Add trust policy'), [h('strong', {}, 'Lets code outside this account act for it, paid from your balance. '),
      `Costs ${money(state.config.prices.trust_change)} now, and ${money(state.config.prices.workload_exchange)} each time a job gets a credential or token. You get a security notice. Needs a recent sign-in.`])));
  return onSubmit(form, result, async () => {
    const grants = grantsFrom(form, result);
    if (!grants) return;
    const source = SOURCES[select.value];
    const added = await api(PATH, { method: 'POST', body: {
      kind: source.kind, name: field(form, 'name'), match: matchFrom(form, source), aud: chosenAudiences(form), grants,
      token_lifetime_s: Number(field(form, 'minutes')) * 60, bearer_allowed: form.elements.namedItem('bearer_allowed').checked
    } });
    goTo(`#workload/${added.id}`, `Added ${added.name} for ${money(added.cost_microdollars)}. Put its id in the job, as shown below.`);
  });
}

/** The page: every policy, or one (#workload/wtp_…). */
export async function workloadView(id) {
  if (id) return policyView(id);
  const [{ items }, audiences] = await Promise.all([api(PATH), api('/api/v1/audiences', { auth: false })]);
  return [
    h('h1', { id: 'workload' }, 'Workload trust'),
    pageIntro({
      what: 'Let a CI job or a cloud workload get short-lived credentials by proving which job it is, with no secret stored in it.',
      why: 'Use a trust policy for GitHub Actions and for services on Google Cloud, instead of an API key or an enrollment token kept in their settings: there is nothing to leak or rotate.',
      more: [
        'The job sends the identity token its own platform signed for it. If the token matches a policy here, the job gets a credential bound to a key it just made, with the policy\'s sites and grants.',
        h('p', {}, 'Read more in ', h('a', { href: '/docs/concepts/trust-policy.html' }, 'Trust policy'), ' and ', h('a', { href: '/docs/github.html#actions' }, 'GitHub Actions'), '. From a terminal: ', h('code', {}, 'dba workload policies'), '.')
      ]
    }),
    items.length
      ? table(['Name', 'Trusts', 'Sites', 'Used', ''], items.map(p => [h('a', { href: `#workload/${enc(p.id)}` }, p.name), sourceOf(p).label, p.aud.join(', '), usage(p), mono(p.id)]), { id: 'trust-policies' })
      : h('p', { class: 'muted', id: 'trust-policies' }, 'No trust policies: no CI job or cloud workload can get credentials.'),
    h('h2', {}, 'Add a trust policy'), addForm(audiences.items)
  ];
}

/**
 * The dashboard's Audiences page: sites the account owns, their usage, revocation webhook and gate
 * policies.
 */
import { api } from './api.js';
import { h, usd, num, badge, notice, table, field, splitList } from './html.js';
import { GATE_KINDS as POLICY_GATE_KINDS, describeGateRequirement, policyRequirements } from '/lib/verify/index.js';
import { state, enc, flash, errorBox, busy, refreshStrip, render, reveal } from './dashboard.js';
import { takeoverOffer, ownTakeovers } from './dashboard-takeover.js';
import { siteDelegate, delegatedSites } from './dashboard-delegate.js';
import { pageIntro, labeled, checkLabel, withHelp, describe, helpId } from './help.js';

async function myAudiences(all) {
  // GET /api/v1/audiences?mine=1 needs the caller's account; fall back to reading each audience.
  try { return (await api('/api/v1/audiences?mine=1')).items; } catch { /* fall back */ }
  state.accountInfo ||= await api('/api/v1/account');
  const details = await Promise.all(all.filter(a => !a.first_party).map(a => api(`/api/v1/audiences/${enc(a.name)}`, { auth: false }).catch(() => null)));
  return details.filter(a => a && a.owner === state.accountInfo.account);
}

/** Online decisions, sign-ins and their cost per month (GET /api/v1/audiences/:name/usage). */
function audienceUsage(usage) {
  if (!usage) return h('p', { class: 'muted small' }, 'Usage could not be loaded.');
  const months = usage.items.filter((m, i) => i === 0 || m.decisions || m.logins);
  return [
    h('h4', {}, 'Verification and spend'),
    table(['Month', 'Online decisions', 'Sign-ins', 'Spend'], months.map(m => [m.period, num(m.decisions), num(m.logins), usd(m.spent_microdollars)]), { class: 'audience-usage' }),
    h('p', { class: 'muted small' }, `Online decisions cost ${usd(state.config.prices.decision)} each and sign-ins ${usd(state.config.prices.login)}, paid by you as the site's owner. Offline verification is free and never reported here.`)
  ];
}

/** What to save: account changes only when they differ, and never without an address. */
function webhookChanges(form, audience) {
  const revocation_webhook = field(form, 'revocation_webhook') || null;
  const account_events = form.querySelector('[name="account_events"]').checked && !!(revocation_webhook || !audience.account_events);
  return { revocation_webhook, ...(account_events !== !!audience.account_events ? { account_events } : {}) };
}

/** Revocation webhook (spec/events.md): set or clear the URL, and send a signed test event. */
function audienceWebhook(audience) {
  const out = h('div', {});
  const form = h('form', { class: 'stack webhook-form' },
    labeled('Revocation webhook', h('input', { name: 'revocation_webhook', type: 'url', value: audience.revocation_webhook || '', placeholder: `https://${audience.name}/webhooks/devicebasedauth`, autocomplete: 'off' }),
      `Optional; https on ${audience.name.replace(/:\d+$/, '')} or a subdomain. devicebasedauth.org then posts a signed event there whenever a credential for this site is revoked, so your site can stop accepting it at once. Empty it and save to stop the events.`),
    checkLabel(h('input', { name: 'account_events', type: 'checkbox', checked: !!audience.account_events }), 'Also send my account’s security changes',
      `Posts a signed event to the same address when someone changes your gates, recovery codes, API keys, connected apps, linked sign-ins or limits, or issues a credential that can act on your account. It names the kind of change and its id in your activity log, nothing more. Tick it if your site should react, for example by raising an alarm. Each event costs ${usd(state.config.prices.account_event)}. Turning it on needs a recent sign-in; turning it off sends one last event.`),
    h('div', { class: 'actions' },
      withHelp(h('button', { type: 'submit' }, `Save for ${usd(state.config.prices.audience)}`), `Saves the webhook address (or removes it when empty). Charges ${usd(state.config.prices.audience)}.`),
      audience.revocation_webhook ? withHelp(h('button', { type: 'button', class: 'secondary', dataset: { action: 'test' } }, `Send test event (${usd(state.config.prices.read)})`),
        `Posts a signed webhook.test event to the saved address now and shows what your endpoint answered. Use it to check your endpoint. Charges ${usd(state.config.prices.read)}.`) : null),
    out);
  form.addEventListener('submit', event => {
    event.preventDefault();
    busy(form, async () => {
      try {
        const saved = await api(`/api/v1/audiences/${enc(audience.name)}`, { method: 'PATCH', body: webhookChanges(form, audience) });
        // Flash once the page is drawn again, so whatever is clicked next is not replaced under it.
        await refreshStrip(); await render(); flash('success', saved.revocation_webhook ? `Revocation webhook for ${saved.name} saved.` : `Revocation webhook for ${saved.name} removed.`);
      } catch (error) { reveal(out, errorBox(error)); }
    });
  });
  form.querySelector('[data-action="test"]')?.addEventListener('click', () => busy(form, async () => {
    try {
      const result = await api(`/api/v1/audiences/${enc(audience.name)}/webhook-test`, { method: 'POST' });
      reveal(out, result.delivered
        ? notice('success', `Delivered: your endpoint answered HTTP ${result.status}.`)
        : notice('error', `Not delivered: ${result.status ? `your endpoint answered HTTP ${result.status}` : result.error || 'no answer'}. Answer 2xx within 5 seconds, without redirecting.`));
      await refreshStrip();
    } catch (error) { reveal(out, errorBox(error)); }
  }));
  return form;
}

/** Who a sign-in names (sign_in_subject, spec/device-sign-in.md): the person's account, or the device. */
function audienceSignInSubject(audience) {
  const action = `${audience.namespace}:sign-in`;
  const select = h('select', { name: 'sign_in_subject' },
    h('option', { value: 'account', selected: audience.sign_in_subject !== 'device' }, 'The person’s account'),
    h('option', { value: 'device', selected: audience.sign_in_subject === 'device' }, 'The device itself'));
  const out = h('div', {});
  const form = h('form', { class: 'stack sign-in-subject-form' },
    h('h4', {}, 'Who signs in'),
    labeled('Signed in as', select,
      'The person’s account: anyone with a devicebasedauth.org account can sign in, and is the same user from all their devices. The device itself: each device is its own user, and only one holding a credential that allows ', h('code', {}, action), ' gets in. Needs that action in your catalog.'),
    h('div', { class: 'actions' }, withHelp(h('button', { type: 'submit' }, `Save for ${usd(state.config.prices.audience)}`),
      `Changes who signs in to ${audience.name} from now on. Your site then gets different user ids (sub) than before, so people who signed in the other way look like new users. Charges ${usd(state.config.prices.audience)}.`)));
  form.addEventListener('submit', event => {
    event.preventDefault();
    busy(form, async () => {
      try {
        await api(`/api/v1/audiences/${enc(audience.name)}`, { method: 'PATCH', body: { sign_in_subject: select.value } });
        await refreshStrip(); await render(); flash('success', `Saved who signs in to ${audience.name}.`);
      } catch (error) { reveal(out, errorBox(error)); }
    });
  });
  return [form, out];
}

/**
 * Who may issue credentials naming this site (grantable_by, spec/grantors.md): any account
 * for its own devices, only this one, or this one and listed accounts.
 */
function audienceGrantors(audience) {
  const current = audience.grantable_by ?? 'any';
  const mode = Array.isArray(current) ? 'list' : current;
  const select = h('select', { name: 'grantable_by' },
    h('option', { value: 'any', selected: mode === 'any' }, 'Any account, for its own devices'),
    h('option', { value: 'owner', selected: mode === 'owner' }, 'Only this account'),
    h('option', { value: 'list', selected: mode === 'list' }, 'This account and the accounts listed below'));
  const accounts = h('textarea', { name: 'grantor_accounts', rows: 2, placeholder: 'acct_…, one per line or separated by commas' }, Array.isArray(current) ? current.join('\n') : '');
  const out = h('div', {});
  const form = h('form', { class: 'stack grantors-form' },
    h('h4', {}, 'Who may issue credentials for this site'),
    labeled('Issued by', select,
      'Any account: people give their own devices your actions, and your site tells accounts apart by acct. Only this account (or listed accounts): every device that uses your site holds a credential you issued, by approving that device’s enrollment request. People can still limit which of their devices they let use your site either way.'),
    labeled('Other accounts', accounts,
      'Only with “this account and the accounts listed below”: up to 20 devicebasedauth.org account ids, for example a colleague who also approves devices for this site. Your own account is always included.'),
    h('div', { class: 'actions' }, withHelp(h('button', { type: 'submit' }, `Save for ${usd(state.config.prices.audience)}`),
      `Saves who may issue credentials for ${audience.name}. Narrowing it also stops credentials other accounts already issued: they are not renewed, get no access tokens or sign-ins, and online decisions refuse them within a minute; verifiers that load your record refuse them too. Widening it again lets them work. Charges ${usd(state.config.prices.audience)}.`)));
  form.addEventListener('submit', event => {
    event.preventDefault();
    busy(form, async () => {
      try {
        const chosen = select.value;
        const grantable_by = chosen === 'list' ? splitList(accounts.value) : chosen;
        const saved = await api(`/api/v1/audiences/${enc(audience.name)}`, { method: 'PATCH', body: { grantable_by } });
        await refreshStrip(); await render(); flash('success', `Saved who may issue credentials for ${saved.name}.`);
      } catch (error) { reveal(out, errorBox(error)); }
    });
  });
  return [form, out];
}

/** A catalog gate policy in words (spec/evaluation.md §3.8). */
function describeGatePolicy(policy) {
  if (!policy?.require && policy?.fail_open !== false) return '—';
  const kinds = policy.all ? `: ${policyRequirements(policy).map(describeGateRequirement).join('; and separately ')}` : policy.kinds ? ` (${policy.kinds.join(', ')})` : '';
  return [policy.require ? `gates required${kinds}` : null, policy.fail_open === false ? 'no allow by timeout' : null].filter(Boolean).join('; ');
}

/**
 * Gate policies for an audience the owner registered: per catalog action, and for signing in.
 * Each row: require gates, optionally of some kinds, and refuse approvals that passed by timeout.
 * They apply at once, also to credentials issued before (task B7 G3).
 */
function audienceGatePolicies(audience) {
  const out = h('div', {});
  const kindsText = policy => (policy?.kinds || []).join(', ');
  // One hint per column, shared by every row's control in it.
  const column = (name, text) => h('li', { id: helpId() }, h('strong', {}, name), ': ', text);
  const help = {
    require: column('Require gates', 'tick to accept a grant for this action only if it names gates, so someone or something must approve each use. Credentials already issued without such gates are refused for it.'),
    kinds: column('Of kinds', ['optional, with Require gates: the gate kinds that count, comma-separated (', POLICY_GATE_KINDS.join(', '), '). Empty accepts any kind. A row that asks for several separate approvals shows them instead: change those in your setup file, with the command line or through the API; unticking Require gates removes them.']),
    strict: column('No allow by timeout', 'tick to refuse a use that was approved only because nobody answered in time.')
  };
  const row = (key, label, policy) => h('tr', { dataset: { key } },
    h('td', {}, key ? h('code', {}, key) : label),
    h('td', {}, describe(h('input', { type: 'checkbox', class: 'policy-require', checked: !!policy?.require, 'aria-label': `Require gates for ${label}` }), help.require)),
    h('td', {}, policy?.all ? h('span', { class: 'policy-all small', dataset: { all: JSON.stringify(policy.all) } }, describeGatePolicy({ ...policy, fail_open: true })) : describe(h('input', { class: 'policy-kinds', value: kindsText(policy), placeholder: 'any kind', spellcheck: 'false', 'aria-label': `Gate kinds for ${label}` }), help.kinds)),
    h('td', {}, describe(h('input', { type: 'checkbox', class: 'policy-strict', checked: policy?.fail_open === false, 'aria-label': `Refuse allow by timeout for ${label}` }), help.strict)));
  const rows = [...(audience.catalog || []).map(c => row(c.action, c.action, c.gates)), row('', 'Signing in (OpenID Connect)', audience.sign_in_gates)];
  const form = h('details', { class: 'gate-policies' }, h('summary', {}, 'Gate policies'),
    h('p', { class: 'hint' }, 'Require that grants for an action name gates (an approval from the owner, a phone, a security key…), optionally of certain kinds, and refuse approvals that passed only because nobody answered. Kinds: ', POLICY_GATE_KINDS.join(', '), '. Policies apply at once, also to credentials already issued; offline verifiers that load your catalog deny those actions with online_required.'),
    h('ul', { class: 'button-help' }, help.require, help.kinds, help.strict),
    h('table', {}, h('thead', {}, h('tr', {}, h('th', {}, 'Action'), h('th', {}, 'Require gates'), h('th', {}, 'Of kinds'), h('th', {}, 'No allow by timeout'))), h('tbody', {}, rows)),
    h('div', { class: 'actions' }, withHelp(h('button', { type: 'button', class: 'save-policies' }, `Save for ${usd(state.config.prices.audience)}`),
      `Saves every row at once. Takes effect immediately for all credentials, including ones already issued: uses that no longer meet a policy are refused. Charges ${usd(state.config.prices.audience)}.`)), out);
  const read = tr => {
    const require = tr.querySelector('.policy-require').checked;
    const all = tr.querySelector('.policy-all')?.dataset.all;
    const kinds = all ? [] : splitList(tr.querySelector('.policy-kinds').value);
    const strict = tr.querySelector('.policy-strict').checked;
    const policy = { ...(require ? { require: true } : {}), ...(require && kinds.length ? { kinds } : {}), ...(require && all ? { all: JSON.parse(all) } : {}), ...(strict ? { fail_open: false } : {}) };
    return Object.keys(policy).length ? policy : null;
  };
  form.querySelector('.save-policies').addEventListener('click', () => busy(form, async () => {
    const policies = new Map([...form.querySelectorAll('tbody tr')].map(tr => [tr.dataset.key, read(tr)]));
    const catalog = (audience.catalog || []).map(c => ({ action: c.action, description: c.description, ...(policies.get(c.action) ? { gates: policies.get(c.action) } : {}) }));
    try {
      await api(`/api/v1/audiences/${enc(audience.name)}`, { method: 'PATCH', body: { catalog, sign_in_gates: policies.get('') } });
      flash('success', `Gate policies for ${audience.name} saved.`); await refreshStrip(); await render();
    } catch (error) { reveal(out, errorBox(error)); }
  }));
  return form;
}

const SETUP_PROBLEMS = {
  missing: 'This site does not publish a setup file yet.',
  unreachable: 'The site did not answer.',
  http_error: 'The site answered with an error or a redirect instead of its setup file.',
  invalid_document: 'The site\'s setup file cannot be used.',
  namespace_changed: 'The site\'s setup file names another action namespace.'
};

/** One field's difference between the registration and the site's setup file. */
function describeChange(field, change) {
  if (field === 'catalog') return [
    ...change.added.map(e => h('li', {}, 'Adds ', h('code', {}, e.action), ` — ${e.description || 'no description'}`)),
    ...change.removed.map(e => h('li', {}, h('strong', {}, 'Removes '), h('code', {}, e.action), '. Grants that name it stop working for new credentials.')),
    ...change.changed.map(({ action, from, to }) => h('li', {}, 'Changes ', h('code', {}, action), `: ${from.description || 'no description'} → ${to.description || 'no description'}`,
      JSON.stringify(from.gates) === JSON.stringify(to.gates) ? null : [' (gates: ', describeGatePolicy(from.gates), ' → ', describeGatePolicy(to.gates), ')']))
  ];
  const show = value => value === null || value === undefined ? 'none' : typeof value === 'string' ? value || 'none' : Array.isArray(value) && value.every(v => typeof v === 'string') ? value.join(', ') || 'none' : JSON.stringify(value);
  const label = { description: 'Description', redirect_uris: 'Redirect URIs', revocation_webhook: 'Revocation webhook', accept_access_tokens: 'Accepts access tokens', sign_in_gates: 'Sign-in gates', server_keys: 'Server keys', connector: 'Connector', grantable_by: 'Who may issue credentials', sign_in_subject: 'Who signs in' }[field] || field;
  return h('li', {}, `${label}: `, h('span', { class: 'muted' }, show(change.from)), ' → ', show(change.to));
}

/**
 * Register a site, or bring its registration up to date, from the setup file it publishes
 * (spec/audience-setup.md), and show the answer in `out`. `manual` opens the form for sites
 * that publish none.
 */
async function setUp(name, out, { digest, manual } = {}) {
  const result = await api(`/api/v1/audiences/${enc(name)}/setup`, { method: 'POST', body: digest ? { digest } : {} });
  await refreshStrip();
  const done = async text => { flash('success', text); await render(); };
  switch (result.outcome) {
    case 'registered': return done(`Registered ${result.name}. It is ready to accept devicebasedauth.org credentials.`);
    case 'updated': return done(`Updated ${result.name} from its setup file.`);
    case 'current': return reveal(out, notice('success', `${result.name} is registered and up to date.`));
    case 'review': {
      const apply = h('button', { type: 'button' }, `Apply update for ${usd(state.config.prices.audience + state.config.prices.read)}`);
      const box = h('div', { class: 'panel audience-review' }, h('h3', {}, `${result.name} has changed`),
        digest ? h('p', {}, 'The site changed its setup file since you last looked. Nothing was applied.') : null,
        h('ul', {}, Object.entries(result.changes).flatMap(([field, change]) => describeChange(field, change))),
        h('div', { class: 'actions' }, withHelp(apply, `Changes the registration to exactly what is listed here, at once. An action that is removed, or a redirect URI that is dropped, stops working. Charges ${usd(state.config.prices.audience + state.config.prices.read)}.`)));
      apply.addEventListener('click', () => busy(box, async () => { try { await setUp(name, out, { digest: result.digest, manual }); } catch (error) { reveal(out, errorBox(error)); } }));
      return reveal(out, box);
    }
    case 'registered_elsewhere': return reveal(out, notice('info', `${result.name} is already registered by its owner, so there is nothing to register. `,
      result.link_url ? [h('a', { href: result.link_url, rel: 'noopener' }, `Connect your account at ${result.name}`), ' to use your devices there.'] : 'Sign in there to use your devices with it.', takeoverOffer(result.name)));
    case 'account_not_listed': return reveal(out, notice('warn', h('p', {}, `${result.name} supports one-click setup, but does not name your account as its owner. If you run it, add this account id to its configuration, then register again:`), h('pre', { class: 'code' }, result.account)));
    default:
      manual?.(result.name);
      return reveal(out, notice('warn', SETUP_PROBLEMS[result.reason] || 'The site cannot be set up from its domain alone.', result.detail ? ` ${result.detail}.` : '',
        ' ', result.registered ? 'Its registration is unchanged.' : 'You can enter its details below instead, or ', result.registered ? null : h('a', { href: '/docs/site-setup.html' }, 'add a setup file to the site'), result.registered ? null : '.'));
  }
}

/** The button that compares an owned audience with its site's setup file. */
function audienceUpdate(audience) {
  const out = h('div', {});
  const box = h('div', {}, h('div', { class: 'actions' }, withHelp(h('button', { type: 'button', class: 'secondary', dataset: { action: 'check-setup' } }, `Check the site for updates (${usd(state.config.prices.read)})`),
    `Reads the setup file ${audience.name} publishes and shows how it differs from this registration. Nothing changes until you apply it. Charges ${usd(state.config.prices.read)}.`)), out);
  box.querySelector('button').addEventListener('click', () => busy(box, async () => { try { await setUp(audience.name, out); } catch (error) { reveal(out, errorBox(error)); } }));
  return box;
}

/** A domain as people type or paste it: scheme, path and case do not matter. */
const hostOf = text => text.trim().toLowerCase().replace(/^https?:\/\//, '').replace(/[/?#].*$/, '').replace(/\.$/, '');

/** Page #audiences: register sites and manage the ones this account owns. */
export async function audiences() {
  const all = (await api('/api/v1/audiences', { auth: false })).items;
  const mine = await myAudiences(all);
  state.accountInfo ||= await api('/api/v1/account');
  const takeovers = (await api('/api/v1/audience-takeovers').catch(() => null))?.items ?? [];
  const delegates = (await api('/api/v1/audience-delegates').catch(() => null))?.items ?? [];
  const usage = await Promise.all(mine.map(a => api(`/api/v1/audiences/${enc(a.name)}/usage`).catch(() => null)));
  const form = h('form', { class: 'stack', id: 'audience-form' },
    h('div', { class: 'row' },
      labeled('Domain name', h('input', { name: 'name', required: true, placeholder: 'example.com', autocomplete: 'off' }),
        'Your site’s domain, in lower case. Credentials name it as the site they are for, and it is your OpenID Connect client id. It cannot be changed later.'),
      labeled('Action namespace', h('input', { name: 'namespace', required: true, placeholder: 'example', pattern: '[a-z0-9\\-]{1,32}' }),
        'A short prefix, 1–32 lower-case letters, digits or dashes, that every action of your site starts with. First come, first served; it cannot be changed later.')),
    labeled('Description', h('input', { name: 'description', maxlength: 300, placeholder: 'What your site does, shown on approval pages' }),
      'Optional, up to 300 characters. People see it when they approve a device for your site, and anyone can read it in the list below.'),
    labeled('Action catalog', h('textarea', { name: 'catalog', rows: 5, required: true, spellcheck: 'false', placeholder: 'example:session Sign in to example.com\nexample:notes:read Read notes\nexample:notes:write Write notes' }),
      'One per line: the action (namespace, a colon, then a verb), a space, then what it allows in plain words. Up to 200. Grants name these actions, and people read your words when approving.'),
    labeled('OpenID Connect redirect URIs', h('textarea', { name: 'redirect_uris', rows: 2, spellcheck: 'false', placeholder: 'https://example.com/auth/dba/callback' }),
      'Optional, one per line, up to 10: where people are sent back after signing in to your site with devicebasedauth.org. https, or http on a loopback address such as localhost. Leave empty if your site does not use sign-in.'),
    h('div', { class: 'actions' }, withHelp(h('button', { type: 'submit' }, `Register for ${usd(state.config.prices.audience)}`),
      `Claims the domain and namespace for this account and charges ${usd(state.config.prices.audience)}. The record (domain, namespace, description, actions, redirect URIs and your account id) becomes public, and there is no way here to delete it. You pay for each online decision and sign-in your site asks for.`)));
  const out = h('div', {});
  const manual = h('details', { id: 'audience-manual' }, h('summary', {}, 'Register a site without a setup file'),
    notice('info', h('p', {}, h('strong', {}, 'Prove you control the domain. '), 'Before registering, publish this JSON at ', h('code', {}, 'https://<your domain>/.well-known/devicebasedauth.json'), ':'),
      h('pre', { class: 'code' }, JSON.stringify({ account: state.accountInfo.account })),
      state.config.local ? h('p', { class: 'small' }, 'Local mode skips the check for localhost and *.localhost names.') : null),
    form, out);
  const setupOut = h('div', { id: 'audience-setup-result', 'aria-live': 'polite' });
  const setup = h('form', { class: 'stack', id: 'audience-setup-form' },
    labeled('Domain name', h('input', { name: 'domain', required: true, placeholder: 'example.com', autocomplete: 'off', autocapitalize: 'none', spellcheck: 'false' }),
      'The domain of a site you run that supports devicebasedauth.org. The site must name this account as its owner.'),
    h('div', { class: 'actions' }, withHelp(h('button', { type: 'submit' }, 'Register'),
      `Reads the site’s setup file and registers it for this account. The record becomes public, and there is no way here to delete it. Charges ${usd(state.config.prices.audience + state.config.prices.read)}, or ${usd(state.config.prices.read)} if there is nothing to register. You pay for each online decision and sign-in the site asks for.`)));
  setup.addEventListener('submit', event => {
    event.preventDefault();
    const openManual = name => { manual.open = true; form.querySelector('[name="name"]').value = name; };
    busy(setup, async () => { try { await setUp(hostOf(field(setup, 'domain')), setupOut, { manual: openManual }); } catch (error) { reveal(setupOut, errorBox(error)); } });
  });
  form.addEventListener('submit', event => {
    event.preventDefault();
    busy(form, async () => {
      const catalog = field(form, 'catalog').split('\n').map(line => line.trim()).filter(Boolean).map(line => { const [action, ...rest] = line.split(/\s+/); return { action, description: rest.join(' ') }; });
      try {
        const registered = await api('/api/v1/audiences', { method: 'POST', body: { name: field(form, 'name'), namespace: field(form, 'namespace'), description: field(form, 'description'), catalog, redirect_uris: splitList(field(form, 'redirect_uris')) } });
        flash('success', `Registered ${registered.name}.`); await refreshStrip(); await render();
      } catch (error) { reveal(out, errorBox(error)); }
    });
  });
  return [
    h('h1', {}, 'Audiences'), pageIntro({
      what: 'Register a site or API you run as an audience, so it can accept devicebasedauth.org credentials, and manage the ones you own: their usage, revocation webhook and the approvals each action needs.',
      why: 'Come here when you build a site that should check devices’ credentials or let people sign in with devicebasedauth.org. If you only use other people’s sites, you do not need this page.',
      more: [
        'An audience is a site or API that accepts devicebasedauth.org credentials. It owns an action namespace and publishes a catalog of actions that grants can name; its OpenID Connect client id is its domain name.',
        'Your site can check credentials itself, offline and free. Online decisions and sign-ins it asks devicebasedauth.org for are charged to you as the site’s owner, as is each change saved here.',
        h('p', {}, 'Read more in ', h('a', { href: '/docs/concepts/audience.html' }, 'Audience'), ', ', h('a', { href: '/docs/concepts/action.html' }, 'Action'), ' and ', h('a', { href: '/docs/concepts/gate.html' }, 'Gate'), '; prices are on the ', h('a', { href: '/pricing.html' }, 'pricing'), ' page.')
      ]
    }),
    h('h2', {}, 'Yours'),
    mine.length ? mine.map((a, i) => h('div', { class: 'panel', dataset: { audience: a.name } }, h('h3', {}, a.name, ' ', h('span', { class: 'muted small' }, `${a.namespace}:*`)), h('p', {}, a.description || ''),
      table(['Action', 'Allows', 'Gates'], (a.catalog || []).map(c => [h('code', {}, c.action), c.description, describeGatePolicy(c.gates)])),
      a.sign_in_gates ? h('p', { class: 'small' }, 'Signing in: ', describeGatePolicy(a.sign_in_gates)) : null,
      a.redirect_uris?.length ? h('p', { class: 'small' }, 'Redirect URIs: ', a.redirect_uris.join(', ')) : null,
      audienceUpdate(a), audienceUsage(usage[i]), audienceWebhook(a), audienceGrantors(a), siteDelegate(a.name, delegates), a.redirect_uris?.length ? audienceSignInSubject(a) : null, audienceGatePolicies(a))) : h('p', { class: 'muted' }, 'You have not registered an audience.'),
    delegatedSites(delegates), ownTakeovers(takeovers),
    h('h2', {}, 'Register an audience'),
    h('p', {}, 'Enter the domain of a site that supports devicebasedauth.org. The site supplies the rest. ', h('a', { href: '/docs/site-setup.html' }, 'How a site adds support')),
    setup, setupOut, manual,
    h('h2', {}, 'All audiences'),
    table(['Name', 'Namespace', 'Description'], all.map(a => [[h('strong', {}, a.name), a.first_party ? [' ', badge('active', 'first party')] : null], h('code', {}, `${a.namespace}:*`), a.description || '']))
  ];
}

/**
 * The dashboard's Audiences page: registering sites, and the sites the account owns with their usage,
 * revocation webhook and who may use them. What a site is (dashboard-site-record.js) and the approvals
 * its actions need (dashboard-site-policies.js) have their own forms.
 */
import { api } from './api.js';
import { h, usd, num, badge, notice, table, field, splitList } from './html.js';
import { state, enc, flash, errorBox, busy, refreshStrip, render, reveal } from './dashboard.js';
import { takeoverOffer, ownTakeovers } from './dashboard-takeover.js';
import { siteDelegate, delegatedSites } from './dashboard-delegate.js';
import { describeGatePolicy, sitePolicies } from './dashboard-site-policies.js';
import { readRecord, recordFields, siteRecord } from './dashboard-site-record.js';
import { pageIntro, labeled, checkLabel, withHelp } from './help.js';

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
    recordFields(),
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
      try {
        const registered = await api('/api/v1/audiences', { method: 'POST', body: { name: field(form, 'name'), namespace: field(form, 'namespace'), ...readRecord(form) } });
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
      audienceUpdate(a), siteRecord(a), audienceUsage(usage[i]), audienceWebhook(a), audienceGrantors(a), siteDelegate(a.name, delegates), a.redirect_uris?.length ? audienceSignInSubject(a) : null, sitePolicies(a))) : h('p', { class: 'muted' }, 'You have not registered an audience.'),
    delegatedSites(delegates), ownTakeovers(takeovers),
    h('h2', {}, 'Register an audience'),
    h('p', {}, 'Enter the domain of a site that supports devicebasedauth.org. The site supplies the rest. ', h('a', { href: '/docs/site-setup.html' }, 'How a site adds support')),
    setup, setupOut, manual,
    h('h2', {}, 'All audiences'),
    table(['Name', 'Namespace', 'Description'], all.map(a => [[h('strong', {}, a.name), a.first_party ? [' ', badge('active', 'first party')] : null], h('code', {}, `${a.namespace}:*`), a.description || '']))
  ];
}

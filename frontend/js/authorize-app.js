/**
 * An app (MCP client) asks to use the account (authorize.js): through one site's connector, the
 * gateway to all of them, or DBA's own MCP server. Claude's auto-connect setup is the one request
 * that connects nothing.
 */
import { api } from './api.js';
import { accountCard } from './account-card.js';
import { switchAccount } from './sign-in.js';
import { h, replace, notice } from './html.js';
import { labeled, checkLabel, withHelp, describe } from './help.js';
import { reportable } from './report-offer.js';
import { noteAppRequest } from './consent-report.js';
import { sitePicker } from './authorize-audiences.js';
import { appWebsitesField, registersApps } from './app-websites.js';
import { SCOPE_TEXT, root, request, refusedBecause, follow, decider, confirmFirst, choice } from './authorize-decide.js';

/** Monthly limits (site → dollars) an earlier consent gave this client; null until the server has said. */
let currentLimits = null;
/** The websites an earlier consent let its new apps use, as the server named them. */
let currentWebsites = {};

/**
 * A connector the owner already allowed (perhaps on another site's screen, task B17 VX6): the
 * server answers with the redirect at once, or says the screen is needed. Any failure shows it.
 */
async function alreadyAllowed() {
  // The limits this client already has, so a wider request starts from them.
  try {
    const result = await api('/oauth/authorize', { method: 'POST', body: { ...request, approve: true, only_if_granted: true } });
    if (!result.redirect || result.denied) { currentLimits = result.budgets ?? {}; currentWebsites = result; return false; }
    replace(root, notice('info', 'You allowed this before; returning to the app…'));
    follow(result.redirect);
    return true;
  } catch { return false; }
}

/** Exact, or both on a loopback address with the same path (any port): the server's own rule. */
function redirectMatches(registered, presented) {
  if (registered === presented) return true;
  try {
    const a = new URL(registered); const b = new URL(presented); const loop = u => u.protocol === 'http:' && ['localhost', '127.0.0.1', '[::1]'].includes(u.hostname);
    return loop(a) && loop(b) && a.pathname === b.pathname && a.search === b.search && !b.hash;
  } catch { return false; }
}

/** Only web addresses become links, whatever the server says. */
const webLink = (href, text, id) => { try { const u = new URL(href); return ['https:', 'http:'].includes(u.protocol) ? h('a', { href: u.href, target: '_blank', rel: 'noopener', id }, text) : null; } catch { return null; } };

/**
 * A site the account has no account linked at yet (task B17 VX6): say so before approval, with
 * the site's own ways to create or link one, and check again on request. The client may still be
 * allowed (its calls are refused until the account is linked). Says nothing when the site can't tell.
 */
function siteLinkNotice(client, resource) {
  const box = h('div', { id: 'site-link' });
  const check = async () => {
    const r = await api(`/api/v1/oauth/site-link?resource=${encodeURIComponent(resource)}`).catch(() => null);
    if (!r || r.linked !== false) { replace(box, r?.linked === true && box.childElementCount ? notice('success', `Your ${r.site} account is linked.`) : null); return; }
    const create = r.signin_url && webLink(r.signin_url, `create a ${r.site} account`, 'site-signup');
    const link = webLink(r.link_url, 'link the account you have', 'site-link-existing');
    replace(box, notice('warn',
      h('strong', {}, `You don’t have a ${r.site} account linked to devicebasedauth.org yet.`),
      ` ${client.client_name} can connect, but it can’t do anything on ${r.site} until you `,
      create ? [create, ' (sign in there with devicebasedauth.org) or '] : null, link ?? 'link one there', '. ',
      withHelp(h('button', { type: 'button', class: 'link', id: 'site-link-again', onclick: check }, 'Check again'), `Asks ${r.site} again, after you have created or linked an account there.`)));
  };
  check();
  return box;
}

/**
 * The most a client may spend in a month at one site, chosen here and kept in that site's grant.
 * Blank is allowed, and said plainly. `read()` gives dollars, null for no limit, or undefined (the
 * server keeps what it has) when the page could not learn whether there is a limit to remove.
 */
function limitField(site) {
  const input = h('input', { type: 'number', name: `limit-${site}`, min: '0', max: '1000000', step: '0.01', inputmode: 'decimal', placeholder: 'No limit', value: currentLimits?.[site] === undefined ? '' : String(currentLimits[site]) });
  const note = h('span', {});
  const say = () => replace(note, input.value === '' && !input.validity.badInput ? !currentLimits ? `Blank keeps any limit this app already has at ${site}; with none, only your balance there stops it.` : `No limit set: only your balance at ${site} and that site’s own limits stop it.` : `${site} refuses anything beyond this until the next calendar month (UTC).`);
  input.addEventListener('input', say); say();
  const read = () => {
    if (!input.checkValidity()) { input.focus(); throw new Error(`The monthly limit for ${site} must be dollars and cents, or blank for no limit.`); }
    return input.value === '' ? currentLimits ? null : undefined : Number(input.value);
  };
  return { site, read, el: labeled(`Monthly limit at ${site} ($)`, input, ['The most this app may spend at ', site, ' in a month, in dollars and cents. ', note]) };
}

/** The registered client this request names, or null after saying why it cannot go on. */
async function loadClient() {
  const query = `client_id=${encodeURIComponent(request.client_id)}${request.resource ? `&resource=${encodeURIComponent(request.resource)}` : ''}`;
  const client = await api(`/oauth/client?${query}`, { auth: false }).catch(error => ({ error }));
  if (client.error) { refusedBecause('This app registration is not valid. Ask the app to connect again.', client.error); return null; }
  const asked = (request.scope || '').split(' ').filter(Boolean);
  noteAppRequest(client, asked, isOidcSignIn(client, asked) ? [] : askedScopes(client, client.connector).unknown);
  if (!client.redirect_uris.some(r => redirectMatches(r, request.redirect_uri))) { refusedBecause(`The return address ${request.redirect_uri} is not one this app registered. For your safety you will not be sent there.`); return null; }
  return client;
}

/**
 * Confidential OIDC sign-in (e.g. Firebase Identity Platform, task B17 GO11): no MCP resource,
 * only OIDC scopes (openid / profile / device).
 */
const isOidcSignIn = (client, rawScopes) => client.oidc_capable && !request.resource && !client.connector && rawScopes.includes('openid') && rawScopes.every(s => SCOPE_TEXT[s]);

/**
 * What the app asks for: a connector for one of the sites (hashbin, cronly, subetha) asks for that
 * site's own actions, written with or without its namespace; any other app for DBA's API scopes.
 */
function askedScopes(client, site) {
  const known = site ? site.actions : client.scopes;
  const bare = s => site && s.startsWith(`${site.namespace ?? site.site.split('.')[0]}:`) ? s.slice(s.indexOf(':') + 1) : s;
  // Sign-in scopes are no permissions of an app: the server leaves them out too (actionScopes, src/auth/scopes.js).
  const signIn = s => s === 'openid' || s === 'offline_access' || (SCOPE_TEXT[s] && !known[s]);
  const asked = (request.scope || '').split(' ').filter(s => s && !signIn(s)).map(bare);
  const scopes = asked.length ? asked : site ? site.default_actions : client.default_scopes;
  return { known, scopes, unknown: scopes.filter(s => !known[s]) };
}

/** The other sites, which can be connected on this same screen, each with its read-only defaults. */
function otherSites(site) {
  const others = (site?.others || []).map(o => ({ ...o, box: h('input', { type: 'checkbox', name: 'also', value: o.site }), limit: limitField(o.site) }));
  for (const o of others) { const show = () => { o.limit.el.hidden = !o.box.checked; }; o.box.addEventListener('change', show); show(); }
  return others;
}

/** The sites asked for (through the gateway: every site it names actions of), each of which gets a limit. */
function namedSites(site, scopes) {
  if (!site) return [];
  return site.gateway ? site.sites.filter(s => scopes.some(a => a.startsWith(`${s.namespace}:`))).map(s => s.site) : [site.site];
}

/** The websites it may register apps for, when it asks to register any; nothing to show or send otherwise. */
function websitesPart(client, site, scopes) {
  const asks = site && scopes.some(s => registersApps(site.gateway ? s : `${site.namespace}:${s}`));
  if (!asks) return { el: null, read: () => ({}) };
  const field = appWebsitesField(client.client_name, { now: currentWebsites });
  return { read: field.read, el: [h('h3', {}, 'Where it may register apps'), field.el] };
}

/** Where the app will act, in words. */
function connectTarget(site) {
  if (site?.gateway) return `your ${site.site} accounts through devicebasedauth.org’s gateway (one connector for all of them)`;
  return site ? `your ${site.site} account through its MCP server` : 'your devicebasedauth.org account through the MCP server, the way an API key would';
}

/** What connecting costs and how to undo it: shown, and part of Allow's help. */
function costNote(client, site) {
  return site
    ? h('p', { class: 'small muted', id: 'connector-note' }, `Connecting is paid from your devicebasedauth.org balance as an issuance, and each hourly refresh as a token. ${client.client_name} gets one connection for all the sites you allow; it appears under Credentials, where one Revoke ends it everywhere within minutes.`)
    : h('p', { class: 'small muted' }, 'Reads it makes are paid from your balance like an API key’s, with no monthly limit. It appears under API keys in the dashboard, where you can revoke it at any time; it stops working at once.');
}

/** Who the app is (as it claims, or as devicebasedauth.org knows it), and what to watch for. */
function appIntro(client, site) {
  const target = connectTarget(site);
  return [
    client.known
      ? h('p', { id: 'known-client' }, h('strong', {}, `${client.client_name} by ${client.known.vendor}`), ` — ${client.known.consent} It wants to use ${target}.`)
      : h('p', {}, 'An app that calls itself ', h('strong', {}, client.client_name), ` wants to use ${target}. The name is the app’s own claim; check the return address below.`),
    site && !site.gateway && !site.third_party && client.resource ? siteLinkNotice(client, client.resource) : null,
    site?.third_party ? h('p', { class: 'small', id: 'third-party-site' }, `${site.site} is run by its owner, not by devicebasedauth.org. devicebasedauth.org checked only that its owner controls ${site.site}; what it does with these permissions is up to it.`) : null,
    client.loopback_only ? notice('warn', 'This app can only receive the answer on this computer (a local address). Allow it only if you just started it yourself, here.') : null
  ];
}

/** The optional read-only connections to the other sites. */
function othersSection(client, others) {
  if (!others.length) return null;
  const otherHelp = o => `Also lets ${client.client_name} use your ${o.site} account, with only the read actions named, so it can connect there later without asking you. Leave it unticked to keep ${o.site} out of it.`;
  return [
    h('h3', {}, 'Also connect, read-only (optional)'),
    h('ul', { id: 'connector-others', class: 'plain' }, others.map(o => h('li', {}, checkLabel(o.box, [' ', h('strong', {}, o.site), ` — ${Object.values(o.default_actions).join('; ')}`], otherHelp(o)), o.limit.el))),
    h('p', { class: 'small muted' }, `When ${client.client_name} later asks for a site you ticked, it connects without asking you again.`)
  ];
}

/**
 * An MCP client asks to act for the account with some of its API scopes. `signIn` shows the other
 * page, for a registered client that only signs the person in.
 */
export async function appConsent(signIn) {
  const client = await loadClient();
  if (!client) return;
  const rawScopes = (request.scope || '').split(' ').filter(Boolean);
  if (isOidcSignIn(client, rawScopes)) return signIn({ name: client.client_name }, await api('/api/v1/whoami'), rawScopes);
  if (onlySetup(client)) return setupConsent(client);
  const site = client.connector;
  const { known, scopes, unknown } = askedScopes(client, site);
  if (site && !unknown.length && await alreadyAllowed()) return;
  const others = otherSites(site);
  const limits = namedSites(site, scopes).map(limitField);
  const sites = await sitePicker(client, scopes);
  const websites = websitesPart(client, site, scopes);
  const out = h('div', {});
  const cost = costNote(client, site);
  const decide = decider(out, () => {
    const ticked = others.filter(o => o.box.checked);
    const chosen = [...limits, ...ticked.map(o => o.limit)];
    return { ...sites.read(), ...websites.read(), ...(others.length ? { also: ticked.map(o => o.site) } : {}), ...(chosen.length ? { budgets: Object.fromEntries(chosen.map(l => [l.site, l.read()])) } : {}) };
  });
  const ready = h('div', { id: 'readiness-box', 'aria-live': 'polite' });
  replace(root, ready,
    h('div', { class: 'panel' },
      h('h2', { id: 'client-name' }, client.client_name),
      accountCard('The app will act for this account and spend from it.', () => switchAccount()),
      appIntro(client, site),
      h('h3', {}, 'It will be able to'),
      h('ul', { id: 'app-scopes' }, scopes.map(s => h('li', {}, h('code', {}, s), ` — ${known[s] || 'unknown permission (the request will be refused)'}`))),
      unknown.length ? reportable(notice('error', `This request names permissions that do not exist, so it will be refused. If you go on, ${client.client_name} is told why.`)) : null,
      sites.el,
      websites.el,
      h('p', { class: 'small', id: 'data-destination' }, `What it reads there goes to ${client.client_name}.`),
      limits.length ? [h('h3', {}, 'It may spend'), h('div', { id: 'connector-limits', class: 'stack' }, limits.map(l => l.el))] : null,
      othersSection(client, others),
      cost,
      h('p', { class: 'small muted' }, 'You will return to ', h('span', { class: 'mono', id: 'return-origin' }, new URL(request.redirect_uri).origin), '.'),
      h('p', { id: 'approve-waiting' }, `The button to allow ${client.client_name} appears here when the step at the top of this page is done. You can cancel at any time.`),
      appButtons(client, site, decide, cost)),
    out);
  confirmFirst(ready, 'An app you allow can act on your account, so this needs proof from the last 10 minutes that it is you.');
}

/** An app's allow and cancel; the note on what connecting costs and how to revoke it is part of Allow's help. */
function appButtons(client, site, decide, cost) {
  const allow = h('button', { type: 'button', id: 'allow', hidden: true, onclick: () => decide(true) }, `Allow ${client.client_name}`);
  const buttons = choice(allow, site
    ? `Gives ${client.client_name} the actions listed above${site.gateway ? '' : ` at ${site.site}`}${site.others?.length ? ' and at any site you ticked' : ''}, and sends you back to it. It keeps them for up to a year, refreshing its access in the background, unless you revoke it sooner.`
    : `Gives ${client.client_name} the permissions listed above, the way an API key would, and sends you back to it. It keeps them until you revoke it.`,
  h('button', { type: 'button', class: 'secondary', id: 'deny', onclick: () => decide(false) }, 'Cancel'),
  `Sends you back to ${client.client_name} without giving it access; it is told you refused. Cancel if you did not just ask this app to connect.`);
  describe(allow, cost);
  return buttons;
}

const SETUP_SCOPE = 'ema_issuer:manage';
/** Is this Claude's auto-connect setup? It asks for that alone, naming whichever connector its admin set up. */
function onlySetup(client) {
  const { scopes, unknown } = askedScopes(client, null);
  return !unknown.length && scopes.every(s => s === SETUP_SCOPE);
}

/** Claude's auto-connect setup (Enterprise Managed Auth): trust the organization, and connect nothing. */
function setupConsent(client) {
  const from = client.connector && !client.connector.gateway ? `, from its ${client.connector.site} connector` : '';
  const out = h('div', {});
  const decide = decider(out);
  const ready = h('div', { id: 'readiness-box', 'aria-live': 'polite' });
  const allow = h('button', { type: 'button', id: 'allow', hidden: true, onclick: () => decide(true) }, 'Trust this Claude organization');
  const cost = h('p', { class: 'small muted', id: 'setup-cost' }, 'Trusting it is paid once from your devicebasedauth.org balance, as a trust change. You are notified when it happens. It replaces every organization and identity provider you trust now; to have several, add the others on the dashboard’s Account page afterwards.');
  const buttons = choice(allow, `Lets ${client.client_name} register your organization with this account within the next few minutes, and sends you back to it. The trust stays until you withdraw it.`,
    h('button', { type: 'button', class: 'secondary', id: 'deny', onclick: () => decide(false) }, 'Cancel'),
    `Sends you back to ${client.client_name} with nothing changed; it is told you refused. Cancel if you did not just press Connect in Claude's auto-connect setup.`);
  describe(allow, cost);
  replace(root, ready,
    h('div', { class: 'panel' },
      h('h2', { id: 'client-name' }, client.client_name),
      accountCard('Your Claude organization will be trusted by this account.', () => switchAccount()),
      h('p', { id: 'known-client' }, h('strong', {}, `${client.client_name} by ${client.known.vendor}`), ` wants to set up auto-connect for your Claude organization${from}.`),
      h('h3', {}, 'It will be able to'),
      h('ul', { id: 'app-scopes' }, h('li', {}, h('code', {}, SETUP_SCOPE), ` — ${client.scopes[SETUP_SCOPE]}`)),
      h('p', { id: 'setup-reach' }, 'This is for every site you connected to Claude, not one. It connects nothing by itself. Only someone whose Claude account has this account’s verified email address gets in, and only to what you allowed Claude before.'),
      cost,
      h('p', { class: 'small muted' }, 'You will return to ', h('span', { class: 'mono', id: 'return-origin' }, new URL(request.redirect_uri).origin), '.'),
      h('p', { id: 'approve-waiting' }, 'The button to allow this appears here when the step at the top of this page is done. You can cancel at any time.'),
      buttons),
    out);
  confirmFirst(ready, 'An organization you trust can reconnect apps to your account, so this needs proof from the last 10 minutes that it is you.');
}

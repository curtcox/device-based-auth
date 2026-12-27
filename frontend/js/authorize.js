/**
 * OpenID Connect consent page. GET /oauth/authorize redirects here with the client's query string;
 * the signed-in user allows or denies, and POST /oauth/authorize answers with the URL to return to.
 * Two kinds of client: a site signing the user in (a registered audience), or an app (MCP client,
 * client_id dbamcp_…) asking to use the account through the MCP server like an API key.
 */
import { api } from './api.js';
import { initAuth, signedInAccounts, signedInLabel, authMode } from './auth.js';
import { signedInHere } from './signed-in-here.js';
import { holdTo, renderSignIn, switchAccount } from './sign-in.js';
import { accountCard } from './account-card.js';
import { accountAsked, goBack, noteAnswer, suggestionNote } from './authorize-account.js';
import { h, $, replace, badge, notice, dl } from './html.js';
import { withHelp } from './help.js';
import { noteSiteRequest } from './consent-report.js';
import { deviceConsent } from './authorize-device.js';
import { joinAccount } from './pair-new.js';
import { appConsent } from './authorize-app.js';
import { SCOPE_TEXT, root, query, request, refused, refusedBecause, follow, decider, confirmFirst, choice } from './authorize-decide.js';
import { claimPicker } from './authorize-claims.js';

const MCP_PREFIX = 'dbamcp_';
/** Is this among what the site asks for with OpenID Connect's `prompt`? */
const asksFor = value => (query.get('prompt') || '').split(' ').includes(value);

/** "Not this account?": put this browser on the account of a device the person already has, then ask again. */
function notThisAccount() {
  const button = h('button', { type: 'button', class: 'secondary', id: 'other-account', onclick: chooseAccount }, 'Not this account? Use your other device');
  return h('div', { class: 'actions' }, withHelp(button, 'If another phone or computer is signed in to the account you want, point one at the other\'s screen to put this browser on that account. You come back here.'));
}

/** The code for another device, before the consent page; also what a site gets with prompt=select_account. */
function chooseAccount() {
  const ask = () => consent().catch(error => replace(root, refused(error)));
  const box = h('div', { class: 'stack' });
  replace(root, h('div', { class: 'panel', id: 'choose-account' }, h('h2', {}, 'Use the account on your other device'), box,
    signedInAccounts().length > 1 ? signedInHere() : null,
    h('div', { class: 'actions' }, withHelp(h('button', { type: 'button', class: 'secondary', id: 'keep-account', onclick: ask }, 'Keep the account this browser has'), `Goes on as ${signedInLabel()}.`))));
  joinAccount(box, { onSignedIn: ask });
}

async function signInConsent(client, me, scopes) {
  const shared = [['Account id', h('span', { class: 'mono', id: 'shared-account' }, me.account)]];
  if (me.kind === 'device') shared.push(['Device', [h('span', { class: 'mono', id: 'shared-device' }, me.device_id), h('span', { class: 'muted small' }, ` (credential ${me.cid})`)]]);
  const claims = await claimPicker(client.name, scopes);
  const out = h('div', {});
  const decide = decider(out, claims.read, denied => noteAnswer(client.name, me.account, denied));
  const confirms = asksFor('login');
  const ready = h('div', { id: 'readiness-box', 'aria-live': 'polite' });
  replace(root, ready,
    h('div', { class: 'panel' },
      h('h2', { id: 'client-name' }, client.name, client.first_party ? [' ', badge('active', 'first party')] : null),
      client.description ? h('p', { id: 'client-description' }, client.description) : null,
      accountCard(`${client.name} will know you as this account.`, () => [switchAccount(), notThisAccount()]),
      request.sub ? null : suggestionNote(client, me.account, query.get('login_hint')),
      h('p', {}, `${client.name} wants to sign you in with your devicebasedauth.org account.`),
      h('h3', {}, 'It will receive'),
      dl(shared),
      h('ul', { class: 'small' }, scopes.map(s => h('li', {}, h('code', {}, s), ` — ${SCOPE_TEXT[s] || 'unknown scope (the request will be refused)'}`))),
      claims.el,
      authMode() === 'device' ? h('p', { class: 'small muted' }, 'Because you are using a device credential, the site learns which device you used.') : null,
      h('p', { class: 'small muted' }, 'You will return to ', h('span', { class: 'mono' }, new URL(request.redirect_uri).origin), '.'),
      confirms ? h('p', { id: 'approve-waiting' }, `The button to sign in to ${client.name} appears here when the step at the top of this page is done. You can cancel at any time.`) : null,
      choice(h('button', { type: 'button', id: 'allow', hidden: confirms, onclick: () => decide(true) }, `Sign in to ${client.name}`),
        `Sends you back to ${client.name} signed in, giving it your account id and only the optional details you chose above. What it receives cannot be taken back from here. The site pays for the sign-in, not you. If your account requires an approval for signing in, you are asked for it first.`,
        h('button', { type: 'button', class: 'secondary', id: 'deny', onclick: () => decide(false) }, 'Cancel'),
        `Sends you back to ${client.name} without signing in or sharing anything; it is told you declined. Cancel if you did not just try to sign in there.`)),
    out);
  if (confirms) confirmFirst(ready, `${client.name} asks for proof from the last 10 minutes that it is you. It is told when you confirmed.`);
}

async function consent() {
  // MCP apps: a registered dbamcp_ client, or a Client ID Metadata Document URL (audiences are bare domain names).
  if (request.client_id.startsWith(MCP_PREFIX) || request.client_id.startsWith('https://')) return appConsent(signInConsent);
  const [client, me] = await Promise.all([
    api(`/api/v1/audiences/${encodeURIComponent(request.client_id)}`, { auth: false }).catch(error => ({ error })),
    api('/api/v1/whoami')
  ]);
  if (client.error) { refusedBecause(`Unknown site “${request.client_id}”. It has to register as an audience before it can use Sign in with devicebasedauth.org.`, client.error); return; }
  const scopes = (request.scope || 'openid').split(' ').filter(Boolean);
  noteSiteRequest(client, scopes);
  if (!client.redirect_uris?.includes(request.redirect_uri)) { refusedBecause(`The return address ${request.redirect_uri} is not registered for ${client.name}. For your safety you will not be sent there.`); return; }
  await signInConsent(client, me, scopes);
}

/** Did the site ask to let the person pick another account (OpenID Connect's prompt=select_account)? */
const choosesAccount = () => asksFor('select_account');

/** The site asking, once its return address is known to be its own; null for an app, or one consent() refuses. */
async function askingSite() {
  if (request.client_id.startsWith(MCP_PREFIX) || request.client_id.startsWith('https://')) return null;
  const client = await api(`/api/v1/audiences/${encodeURIComponent(request.client_id)}`, { auth: false }).catch(() => null);
  return client?.redirect_uris?.includes(request.redirect_uri) ? client : null;
}

async function boot() {
  if (!request.client_id || !request.redirect_uri) { replace(root, notice('error', 'This page is opened by a site that signs you in with devicebasedauth.org; the link is missing its client_id or redirect_uri.')); return; }
  try { new URL(request.redirect_uri); } catch { replace(root, notice('error', 'The redirect_uri is not a URL.')); return; }
  const site = await askingSite();
  // A site that signs devices in needs no account here: the browser itself asks.
  if (site?.sign_in_subject === 'device') return deviceConsent(site, { request, root, follow });
  await initAuth({ site: site?.name });
  const { mode, other } = await holdTo(request.sub ?? null);
  if (mode) return choosesAccount() && !request.sub ? chooseAccount() : consent();
  const leave = request.sub && site ? goBack(site, request, follow) : null;
  replace(root, h('p', {}, request.client_id.startsWith(MCP_PREFIX) ? 'An app wants to use your devicebasedauth.org account.' : `${request.client_id} wants you to sign in with devicebasedauth.org.`), accountAsked(request, query.get('login_hint')), leave);
  await renderSignIn($('#authorize-sign-in'), { title: other ? `${request.client_id} asks for one account` : 'Sign in first', other, only: 'can sign in there from here', site: site?.name, hint: query.get('login_hint'), onSignedIn: () => { replace($('#authorize-sign-in')); consent().catch(error => replace(root, refused(error))); } });
}

boot().catch(error => replace(root, refused(error)));

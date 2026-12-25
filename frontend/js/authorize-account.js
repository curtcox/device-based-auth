/**
 * The account a site asks for on the consent page (todo/right_account.md `^ra-site`): one it names
 * (`sub`, which /oauth/authorize reads from the site's request) and only that one, or one it merely
 * suggests (`login_hint`). A site's words are shown as its own, never as fact.
 */
import { h, notice } from './html.js';
import { withHelp } from './help.js';
import { otherAccountPanel, rememberUse, switchAccount } from './sign-in.js';
import { forgetSite, lastAt } from './accounts-here.js';

/** The site's address for a sign-in that was declined, with who answered (RFC 9207). */
export async function declined(request) {
  const { issuer } = await (await fetch('/.well-known/openid-configuration')).json();
  const back = new URL(request.redirect_uri);
  back.searchParams.set('error', 'access_denied');
  back.searchParams.set('iss', issuer);
  if (request.state !== undefined) back.searchParams.set('state', request.state);
  return back.href;
}

/** Leave without signing in, for a site whose return address is known to be its own. */
export function goBack(site, request, follow) {
  const button = h('button', { type: 'button', class: 'secondary', id: 'go-back', onclick: async () => follow(await declined(request)) }, 'Go back without signing in');
  return h('div', { class: 'actions' }, withHelp(button, `Sends you back to ${site.name}, which is told only that you did not sign in.`));
}

/** This browser is signed in to another account than the one the site named. */
export const otherAccountAsked = (request, other) => otherAccountPanel(other, { title: `${request.client_id} asks for one account`, only: 'can sign in there from here', site: request.client_id });

/** The account a site suggests, or null: a hint may be anything, and only an account id means something here. */
const suggested = hint => (/^[A-Za-z0-9_:-]{1,128}$/.test(hint ?? '') ? hint : null);

/** What the sign-in panel says about the account the site named or suggested. */
export function accountAsked(request, hint) {
  const id = request.sub ?? suggested(hint);
  if (!id) return null;
  return h('p', { id: 'asked-account' }, request.sub ? 'It asks for one account, and only that one can sign in there from here: ' : 'It suggests this account: ', h('strong', { class: 'mono' }, id), '.');
}

/** After the person allowed a sign-in: which account the next one at this site expects. */
export function noteAnswer(site, account, denied) {
  if (denied === 'grantor_not_accepted') forgetSite(account, site);
  else if (!denied) rememberUse(account, site);
}

/** On the consent page: the site suggested another account than this one, or this browser used another there. */
export function suggestionNote(client, account, hint) {
  const id = suggested(hint) ?? lastAt(client.name)?.account;
  if (!id || id === account) return null;
  return notice('info', h('div', { id: 'suggested-account' }, h('p', {}, suggested(hint) ? `${client.name} expected account ` : `Last time, this browser signed in to ${client.name} as account `, h('span', { class: 'mono' }, id), suggested(hint) ? ', and you are signed in as ' : '. Now you are signed in as ', h('span', { class: 'mono' }, account), '. Either can sign in, but they may be different people to that site.'), switchAccount(undefined, client.name)));
}

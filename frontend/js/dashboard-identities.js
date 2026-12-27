/**
 * Linked accounts on the Account page (task B17 VX7; B12 GH2, B15 MS3, B16 GO3): the owner's
 * accounts at other companies, which org requirements, group gates and sites' `sub_<provider>`
 * claims read. The server says how each can be linked (`link_identities` in its configuration), and
 * only those get a button (^link-buttons):
 *
 * - `vendor`: the vendor's sign-in through DBA's own app there (`POST /api/v1/identities/link`). The
 *   vendor sends the browser back to /app.html with `?code&state`, and finishVendorLink posts them to
 *   `/identities/link/finish`. The server binds the state to this account; this page also keeps it in
 *   sessionStorage so it only ever finishes a sign-in it started itself.
 * - `sign_in`: this site's own Google or GitHub sign-in (`POST /api/v1/identities/link/sign-in`): one
 *   that already opens the account needs no sign-in at all, any other is made for this alone.
 *
 * Display names come from the vendor and are rendered as text only.
 */
import { api } from './api.js';
import { authMode } from './auth.js';
import { h, date, notice, replace, table } from './html.js';
import { state, enc, flash, errorBox, confirmButton, render, reveal, flashError } from './dashboard.js';
import { hint, describe } from './help.js';
import { signInTrip } from './sign-in-trip.js';

const LINKABLE = Object.freeze({ google: 'Google', github: 'GitHub', anthropic: 'Claude', openai: 'ChatGPT', microsoft: 'Microsoft' });
const PENDING = 'dba-identity-link';
/** A sign-in made to link its account may take the page away; each remembers whose it is for. */
const TRIPS = { google: signInTrip('dba-link-google'), github: signInTrip('dba-link-github') };

const label = i => i.display?.login ?? i.display?.upn ?? i.display?.email ?? i.subject;
const where = i => i.provider === 'microsoft' ? `tenant ${i.instance}` : i.instance;

function remember(value) { try { value ? sessionStorage.setItem(PENDING, value) : sessionStorage.removeItem(PENDING); } catch { /* private mode: the server's state check still holds */ } }
function pending() { try { return sessionStorage.getItem(PENDING); } catch { return null; } }

async function startLink(provider, out) {
  try {
    const started = await api('/api/v1/identities/link', { method: 'POST', body: { provider } });
    remember(started.state);
    location.assign(started.authorize_url);
  } catch (error) { out.replaceChildren(errorBox(error)); }
}

const announce = linked => flash('success', `${linked.created ? 'Linked' : 'Refreshed'} ${LINKABLE[linked.provider] ?? linked.provider} ${label(linked)}.`);
const linkSignIn = async body => { const linked = await api('/api/v1/identities/link/sign-in', { method: 'POST', body }); await render(); announce(linked); };

/** A browser signed in with Google or GitHub itself would lose that sign-in to another one. */
const needsDevice = name => notice('info', h('strong', {}, `To link a ${name} account you are not signed in with, make this browser a device first. `),
  'Press “Use this browser as a device for the dashboard” at the top of this page, then come back here.');

/** Sign in with the account to link (`fresh`), or pick that sign-in up when the page returns from it. */
async function signInToLink(provider, out, fresh) {
  try { await TRIPS[provider].take(fresh, session_token => linkSignIn({ provider, session_token })); }
  catch (error) { TRIPS[provider].cancel(); reveal(out, errorBox(error)); }
}

/** Link the account of a sign-in that opens this one; when none can be told, ask for a sign-in. */
async function linkFromSignIn(provider, out) {
  replace(out);
  try { await linkSignIn({ provider }); }
  catch (error) {
    if (error.code !== 'sign_in_to_link') { reveal(out, errorBox(error)); return; }
    if (authMode() !== 'device') { reveal(out, needsDevice(LINKABLE[provider])); return; }
    TRIPS[provider].begin();
    await signInToLink(provider, out, true);
  }
}
const START = { vendor: startLink, sign_in: linkFromSignIn };

/**
 * On load after a vendor sign-in: finish the link this browser started, strip `code` and `state`
 * from the address, and open the Account page. Returns true when the address held such a return.
 */
export async function finishVendorLink() {
  const params = new URLSearchParams(location.search);
  const returned = params.get('state');
  if (!returned || returned !== pending() || !(params.has('code') || params.has('error'))) return false;
  remember(null);
  history.replaceState(null, '', `${location.pathname}#account`);
  const iss = params.get('iss');
  if (!params.has('code')) { flash('warn', `The vendor sign-in did not finish (${params.get('error_description') || params.get('error')}). Nothing was linked.`); return true; }
  try {
    announce(await api('/api/v1/identities/link/finish', { method: 'POST', body: { state: returned, code: params.get('code'), ...(iss ? { iss } : {}) } }));
  } catch (error) { flashError(error); }
  return true;
}

const either = names => new Intl.ListFormat('en', { type: 'disjunction' }).format(names);

/** A Link button for each vendor this server can link, and which it cannot. */
function linkButtons(out) {
  const ways = state.config.link_identities ?? {};
  const can = Object.keys(LINKABLE).filter(provider => Object.hasOwn(START, ways[provider] ?? ''));
  const help = hint(h('strong', {}, 'Link'), ': links the account you sign in with there. If a sign-in that opens this account is already with that company, its account is linked at once; otherwise you sign in with the account to link. That does not let it open this account. Free, and it needs a recent sign-in.');
  const missing = Object.keys(LINKABLE).filter(provider => !can.includes(provider)).map(provider => LINKABLE[provider]);
  return [
    h('div', { class: 'actions' }, can.map(provider =>
      describe(h('button', { type: 'button', class: 'secondary small', onclick: () => START[ways[provider]](provider, out) }, `Link ${LINKABLE[provider]}`), help))),
    can.length ? h('p', { class: 'small' }, help) : null,
    missing.length ? h('p', { class: 'muted small', id: 'cannot-link' }, `This site cannot link ${either(missing)} accounts yet.`) : null
  ];
}

/** The Linked accounts section: the list with Unlink, and a Link button per vendor. */
export async function identitiesSection() {
  let items;
  try { ({ items } = await api('/api/v1/identities')); } catch (error) { return errorBox(error); }
  const out = h('div', { role: 'status' });
  const unlinkHelp = hint(h('strong', {}, 'Unlink'), ': credentials that show sites that account, or that rely on a group or organisation membership known through it, are revoked. It needs a recent sign-in and cannot be undone, though you can link the account again.');
  for (const [provider, trip] of Object.entries(TRIPS)) if (trip.returning()) signInToLink(provider, out, false);
  return h('div', { class: 'stack', id: 'linked-accounts' },
    h('p', { class: 'muted small' }, 'Link your accounts at other companies to this one. Group gates, organisation requirements in grants, and sites that ask who you are there use them. Linking is free; DBA keeps no token from the sign-in.'),
    items.length ? table(['Account', 'Where', 'Linked', ''], items.map(i => [
      [h('strong', {}, LINKABLE[i.provider] ?? i.provider), ' ', label(i)],
      h('span', { class: 'small mono' }, where(i)),
      date(i.linked_at),
      confirmButton('Unlink', `Unlink ${LINKABLE[i.provider] ?? i.provider} ${label(i)}? Group memberships and credentials that rely on it stop working.`, async () => {
        await api(`/api/v1/identities/${enc(i.id)}`, { method: 'DELETE' });
        flash('success', `Unlinked ${label(i)}.`); await render();
      }, { describedBy: unlinkHelp })
    ])) : h('p', { class: 'muted' }, 'No linked accounts yet.'),
    items.length ? h('p', { class: 'small' }, unlinkHelp) : null,
    linkButtons(out),
    out);
}

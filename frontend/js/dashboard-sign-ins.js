/**
 * The Account page's list of Google and GitHub sign-ins that open the account: adding one, and
 * taking one away (task B9, ^md-several-signins).
 */
import { api } from './api.js';
import { authMode } from './auth.js';
import { h, replace, date, notice } from './html.js';
import { state, enc, flash, errorBox, confirmButton, render, reveal } from './dashboard.js';
import { withHelp, hint } from './help.js';
import { signInTrip } from './sign-in-trip.js';
import { linkSignIn, wayInFirst } from './link-sign-in.js';

const PROVIDERS = { google: 'Google', github: 'GitHub' };
const trip = signInTrip('dba-add-sign-in');

/** What its owner knows a sign-in by, such as "GitHub, me-hub". */
function nameOf({ id, accounts }) {
  if (!accounts?.length) return `Google or GitHub (id ending ${id.slice(-6)})`;
  return accounts.map(a => [PROVIDERS[a.provider] ?? a.provider, a.name].filter(Boolean).join(', ')).join(' and ');
}

function listed(items) {
  if (!items.length) return h('p', { class: 'muted' }, 'This account opens only with its devices. You can add a Google or GitHub sign-in as another way in, once you have confirmed it is you.');
  const why = hint(h('strong', {}, 'Unlink'), ': that sign-in no longer opens this account. It needs a recent sign-in, and is refused when nothing else (another sign-in, a dashboard device, recovery codes, a passkey or a verified email address) could get you in. You can add it again.');
  return [h('p', {}, items.length === 1 ? 'This sign-in opens the account:' : 'Each of these sign-ins opens the account:'),
    h('ul', { id: 'sign-ins' }, items.map(item => h('li', {}, h('strong', {}, nameOf(item)), item.own ? '. The account began with it, so it stays. ' : [item.linked_at ? `, added ${date(item.linked_at)}. ` : '. ',
      confirmButton('Unlink', `Stop ${nameOf(item)} opening this account?`, async () => { await api(`/api/v1/account/clerk-link/${enc(item.id)}`, { method: 'DELETE' }); await render(); flash('success', `${nameOf(item)} no longer opens this account.`); }, { describedBy: why })]))),
    items.some(item => !item.own) ? why : null];
}

/** The button that adds one; it also finishes after Google or GitHub took the page away. */
function adding(out) {
  const add = h('button', { type: 'button', id: 'clerk-link' }, 'Add a Google or GitHub sign-in');
  const run = async fresh => {
    replace(out);
    try {
      if (!await trip.take(fresh, (token, again) => linkSignIn(out, token, again))) return;
      await render(); flash('success', 'Linked: that sign-in now opens this account.');
    } catch (error) {
      trip.cancel();
      reveal(out, wayInFirst(error) ?? errorBox(error));
    }
  };
  // The button stays usable: closing the sign-in window is not reported, so it may be pressed again.
  add.addEventListener('click', () => { trip.begin(); run(true); });
  if (trip.returning()) run(false);
  return h('div', { class: 'actions' }, withHelp(add, 'Opens the sign-in window. The Google or GitHub account you choose there then opens this account too; this browser stays signed in to this account as it is, and a Google or GitHub sign-in open here for another one is ended. If it already opens another account, you are asked first. A security notice announces it.'));
}

/** On the account that a sign-in left. */
const movedAway = account => notice('info', h('span', { id: 'sign-in-moved' }, 'The Google or GitHub sign-in this account began with now opens ', h('span', { class: 'mono' }, account), '. To bring it back, unlink it on the Account page of that account.'));

/** A browser holds one Google or GitHub sign-in at a time: another would replace the one it is using. */
const needsDevice = () => notice('info', h('span', { id: 'sign-in-needs-device' }, h('strong', {}, 'To add another, make this browser a device first. '),
  'It is signed in with Google or GitHub itself, and signing in with a second one would sign it out of the first. Press “Use this browser as a device for the dashboard” at the top of this page, then come back here.'));

/** Before it is you: signing in first and being refused afterwards would waste the sign-in. */
function confirmFirst(c) {
  const starts = c.status === 'waiting' ? c.first_passkey?.active_at : null;
  return notice('info', h('strong', {}, 'Confirm it is you first. '),
    starts ? `You can do that once the passkey “${c.first_passkey.label}” starts, on ${date(starts)}. Signing in with Google or GitHub now would not count, because that sign-in does not open this account yet.`
      : 'Use “Confirming it is you” above. The button to add a sign-in appears here once that is done.');
}

/**
 * @param {{ items: object[], moved_to?: string } | null} signIns GET /api/v1/account/clerk-link; null when it could not be read
 * @returns {{ nodes: any[], update: (confirmation: any) => void }} update: told whether this browser
 *   has confirmed it is the owner (GET /api/v1/session/confirmation; null when unknown). The
 *   server checks it again; when it could not be read, the button is offered.
 */
export function signInSection(signIns) {
  if (!state.config.clerk_publishable_key) return { nodes: [h('p', { class: 'muted' }, 'This server has no Google or GitHub sign-in to add.')], update: () => {} };
  const list = signIns ? [signIns.moved_to ? movedAway(signIns.moved_to) : null, listed(signIns.items)] : notice('warn', 'The sign-ins of this account could not be read. Reload the page to try again.');
  const slot = h('div', { class: 'stack', id: 'clerk-link-step' }); const out = h('div', {});
  let offered = null;
  const update = c => {
    const offer = !c || c.status === 'confirmed';
    if (offer && offered) return;
    offered = offer;
    if (authMode() === 'clerk') replace(slot, needsDevice());
    else if (offer) replace(slot, adding(out), out);
    else replace(slot, confirmFirst(c));
  };
  return { nodes: [list, slot], update };
}

/**
 * The Account page's list of Google and GitHub sign-ins that open the account: adding one, and
 * taking one away (task B9, ^md-several-signins).
 */
import { api } from './api.js';
import { authMode } from './auth.js';
import { h, replace, date, money, notice } from './html.js';
import { state, enc, flash, errorBox, confirmButton, render, reveal } from './dashboard.js';
import { withHelp, hint } from './help.js';
import { signInTrip } from './sign-in-trip.js';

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

const many = (n, one, more = `${one}s`) => `${n} ${n === 1 ? one : more}`;

/** The other account, in the words its owner needs to decide: what stays in it and what opens it. */
function otherAccount({ account, balance_microdollars, devices, keys, sites, ways_in: ways }) {
  const opens = [ways.sign_ins ? many(ways.sign_ins, 'other Google or GitHub sign-in') : null, ways.dashboard_devices ? many(ways.dashboard_devices, 'device signed in to its dashboard', 'devices signed in to its dashboard') : null,
    ways.recovery_codes ? many(ways.recovery_codes, 'recovery code') : null, ways.recovery_gates ? many(ways.recovery_gates, 'passkey or device gate') : null, ways.verified_email ? 'its verified email address' : null].filter(Boolean);
  const more = sites.count - sites.names.length;
  return h('ul', { id: 'other-account' },
    h('li', {}, 'Its id: ', h('span', { class: 'mono' }, account)),
    h('li', {}, `It keeps: a balance of ${money(balance_microdollars)}, ${many(devices, 'device')}, ${many(keys, 'API key')}`, sites.count ? ` and ${many(sites.count, 'site')} (${sites.names.join(', ')}${more > 0 ? `, and ${more} more` : ''})` : '', '.'),
    h('li', {}, opens.length ? `Without this sign-in it opens with: ${opens.join(', ')}.` : 'Without this sign-in nothing opens it.'));
}

/** Resolves to whether the person wants the sign-in to leave the other account. */
const askToMove = (out, other) => new Promise(answer => {
  const say = yes => () => { replace(out); answer(yes); };
  const move = h('button', { type: 'button', id: 'move-sign-in', onclick: say(true) }, 'Move the sign-in here');
  const keep = h('button', { type: 'button', class: 'secondary', onclick: say(false) }, 'Leave it there');
  reveal(out, notice('warn', h('strong', {}, 'That sign-in already opens another account. '), 'It can open this one instead. Accounts are not merged: only the sign-in moves, and everything in the other account stays there.',
    otherAccount(other),
    h('div', { class: 'actions' },
      withHelp(move, 'From then on, signing in with it opens this account, in every browser. Both accounts get a security notice. Unlink it here later and it opens the other account again.'),
      withHelp(keep, 'Changes nothing: the sign-in keeps opening the other account.'))));
});

/** Moving it would lock its owner out of the other account: what to do there first. */
const wayInFirst = other => notice('error', h('span', { id: 'way-in-first' }, h('strong', {}, 'That sign-in is the only way into another account. '), 'Moving it here would lock you out of what that account holds, so nothing was changed.'),
  otherAccount(other),
  h('p', {}, 'In another browser or a private window, sign in to the dashboard with that Google or GitHub sign-in. There, make the browser a device, save recovery codes or add a passkey. Then add the sign-in here again.'));

/** Link the sign-in just made; when it has an account of its own, only once the person agrees. True when linked. */
async function link(out, session_token, again) {
  const send = body => api('/api/v1/account/clerk-link', { method: 'POST', body });
  try { await send({ session_token }); return true; }
  catch (error) {
    if (error.code !== 'clerk_user_has_account' || !error.details?.other_account) throw error;
    if (!await askToMove(out, error.details.other_account)) return false;
    await send({ session_token: await again(), leave: true });
    return true;
  }
}

/** The button that adds one; it also finishes after Google or GitHub took the page away. */
function adding(out) {
  const add = h('button', { type: 'button', id: 'clerk-link' }, 'Add a Google or GitHub sign-in');
  const run = async fresh => {
    replace(out);
    try {
      if (!await trip.take(fresh, (token, again) => link(out, token, again))) return;
      await render(); flash('success', 'Linked: that sign-in now opens this account.');
    } catch (error) {
      trip.cancel();
      reveal(out, error.code === 'other_account_needs_way_in' && error.details?.other_account ? wayInFirst(error.details.other_account) : errorBox(error));
    }
  };
  // The button stays usable: closing the sign-in window is not reported, so it may be pressed again.
  add.addEventListener('click', () => { trip.begin(); run(true); });
  if (trip.returning()) run(false);
  return h('div', { class: 'actions' }, withHelp(add, 'Opens the sign-in window. The Google or GitHub account you choose there then opens this account too; this browser stays signed in as it is. If it already opens another account, you are asked first. A security notice announces it.'));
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

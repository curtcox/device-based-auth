/**
 * A browser that moves from one account to another by pairing (spec/pairing.md §4): what it
 * leaves behind, said before the move, and its Google or GitHub sign-in, offered to the new
 * account after it. Someone whose phone opened a second account by mistake ends in one.
 */
import { api } from './api.js';
import { authMode, clerkSignInToken, endClerkSession, leftOverSignIn, signedInLabel } from './auth.js';
import { h, money, notice, replace } from './html.js';
import { withHelp } from './help.js';
import { errorNotice } from './errors.js';
import { confirmWithPasskey, passkeyHere } from './passkey.js';
import { linkSignIn, opensWith, wayInFirst } from './link-sign-in.js';

/** The account this browser is in, as its owner must know it before leaving. `only`: nothing else opens it. */
export async function accountNow() {
  const [{ account, balance_microdollars }, recovery] = await Promise.all([api('/api/v1/account'), api('/api/v1/account/recovery')]);
  const opens = opensWith(recovery.other_ways_in);
  return { account, balance: money(balance_microdollars), opens, only: authMode() === 'device' && !opens.length && !recovery.no_recovery_acknowledged_at };
}

/**
 * What moving this browser would leave, or null when it is in no account.
 * @returns {Promise<{ account?: string, opens?: string[], only?: boolean, said: HTMLElement } | null>}
 *   only: nothing else opens that account, so the browser must not leave it yet
 */
export async function leavingHere() {
  if (!authMode()) return null;
  const who = h('strong', {}, `${signedInLabel()} is signed in to an account already. `);
  let now;
  try { now = await accountNow(); }
  catch (error) {
    // A Google or GitHub sign-in that opened no account, or a sign-in that just ended.
    if (error.code === 'account_not_opened' || !authMode()) return null;
    return { said: notice('warn', h('span', { id: 'pair-moves' }, who, 'If the other device approves, this browser leaves that account, which keeps its balance and data. Make sure first that you can open it another way.')) };
  }
  const id = h('span', { class: 'mono' }, now.account);
  if (now.only) {
    return { ...now, said: notice('error', h('span', { id: 'pair-only-way' }, h('strong', {}, 'This browser is the only way into the account it is in. '), 'Moving it would lock you out of ', id, `, which has a balance of ${now.balance}. Nothing was changed.`),
      h('p', {}, 'First give that account another way in: make recovery codes or add a passkey on its ', h('a', { href: '/app.html#gates' }, 'Gates page'), '. If you do not need the account any more, choose “accept that” under recovery on its ', h('a', { href: '/app.html#account' }, 'Account page'), '. Then come back here.')) };
  }
  return { ...now, said: notice('warn', h('span', { id: 'pair-moves' }, who, 'If the other device approves, this browser leaves that account and joins the other device\'s. ', id, ` keeps its balance of ${now.balance} and its data`,
    now.opens.length ? `, and still opens with: ${now.opens.join(', ')}.` : authMode() === 'device' ? '. Nothing else opens it, which you accepted on its Account page.' : '.', ' If both devices are in the same account already, there is nothing to do.')) };
}

/** Where the rest is done when it needs more than a passkey here: that page also takes one on another device. */
const onAccountPage = name => notice('info', h('span', { id: 'sign-in-later' }, h('strong', {}, 'This needs to know it is you first. '), 'Open the ', h('a', { href: '/app.html#account' }, 'Account page'), ` in this browser and confirm it is you there. Then press “Add a Google or GitHub sign-in” and choose ${name}.`));

/** Link the sign-in still open here, with one touch of the account's passkey when the server asks who it is. */
async function bring(out) {
  const confirmation = await api('/api/v1/session/confirmation');
  if (confirmation.status !== 'confirmed') {
    if (!passkeyHere(confirmation)) return 'elsewhere';
    await confirmWithPasskey();
  }
  const token = () => clerkSignInToken({ fresh: false });
  return await linkSignIn(out, await token(), token) ? 'linked' : 'left';
}

/** Resolves once the person has answered: the sign-in's name when it opens this account now, else null. */
const ask = (box, { name }) => new Promise(answer => {
  const out = h('div', { 'aria-live': 'polite' });
  const link = h('button', { type: 'button', id: 'bring-sign-in' }, 'Let it open this account');
  const skip = h('button', { type: 'button', id: 'skip-sign-in', class: 'secondary', onclick: () => answer(null) }, 'Not now');
  const buttons = h('div', { class: 'actions' }, withHelp(link, 'From then on, signing in with it opens this account, in every browser. You may be asked for your passkey. If it has an account of its own in use, you first see what stays there.'),
    withHelp(skip, 'Goes on. This browser is signed out of that sign-in, which stays as it is. You can add it later on the Account page.'));
  /** Nothing more can be done here: say why, and go on. */
  const end = said => replace(box, said, h('div', { class: 'actions' }, withHelp(h('button', { type: 'button', id: 'sign-in-go-on', onclick: () => answer(null) }, 'Go on'), 'Goes on in the account this browser is in now.')));
  link.addEventListener('click', async () => {
    link.disabled = skip.disabled = true; replace(out);
    try {
      const done = await bring(out);
      if (done === 'elsewhere') end(onAccountPage(name)); else answer(done === 'linked' ? name : null);
    } catch (error) {
      if (error.code === 'old_sign_in') { end(onAccountPage(name)); return; }
      const first = wayInFirst(error);
      if (first) { end(first); return; }
      replace(out, errorNotice(error), error.code === 'passkey_unanswered' ? onAccountPage(name) : null); link.disabled = skip.disabled = false;
    }
  });
  replace(box, h('section', { class: 'stack', id: 'sign-in-left' }, h('h3', {}, 'This browser is on your account. Bring its sign-in too?'),
    h('p', {}, 'It was also signed in with ', h('strong', {}, name), ', which does not open this account. Signing in with it, here or in another browser, would take you to a different account.'),
    buttons, out));
});

/**
 * After the move: end the Google or GitHub sign-in left in this browser, or it would take over again
 * when this device is revoked, and offer it to the account first unless it opens that already.
 * @returns {Promise<string|null>} the sign-in that opens the account now, by name
 */
export async function settleSignIn(box) {
  const left = await leftOverSignIn().catch(() => null);
  if (!left) return null;
  try {
    const { items } = await api('/api/v1/account/clerk-link');
    if (items.some(item => item.id === left.id)) return null;
    return await ask(box, left);
  } catch (error) { console.warn('dba: the sign-in left here could not be offered', error); return null; }
  finally { await endClerkSession().catch(() => {}); }
}

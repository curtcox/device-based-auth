/**
 * What a page asks when a Google or GitHub sign-in has no account yet (^md-ask-first): the person
 * may have one already that opens another way. Until they answer, the server has stored nothing.
 */
import { api } from './api.js';
import { signedInHow } from './auth.js';
import { h, replace } from './html.js';
import { withHelp } from './help.js';
import { errorNotice } from './errors.js';
import { useAnotherDevice } from './pair-new.js';
import { waysIn } from './accounts-here.js';

/**
 * @param {{ onSignedIn: () => void, another: () => void, known?: object | null }} options
 *   onSignedIn: this browser is in an account now; another: end this sign-in and choose again;
 *   known: the account this browser used before that the person may have meant
 */
export function firstSignIn({ onSignedIn, another, known }) {
  const said = h('div', { role: 'alert' });
  const create = h('button', { type: 'button', id: 'open-account', onclick: async () => {
    create.disabled = true;
    try { await api('/api/v1/account', { method: 'POST' }); } catch (error) { create.disabled = false; replace(said, errorNotice(error)); return; }
    onSignedIn();
  } }, 'Create a new account');
  return h('section', { class: 'panel', id: 'first-sign-in' }, h('h2', {}, 'Do you already have a devicebasedauth.org account?'),
    h('p', {}, 'You signed in with ', h('strong', {}, signedInHow().provider), '. That sign-in has no account here, and none has been created.'),
    known ? h('p', { id: 'known-account' }, 'This browser has used account ', h('strong', { class: 'mono' }, known.account), waysIn(known) ? ` before (${waysIn(known)}).` : ' before.') : null,
    h('h3', {}, 'Yes, I have one'),
    useAnotherDevice({ onSignedIn }),
    h('div', { class: 'actions' }, withHelp(h('button', { type: 'button', class: 'secondary', id: 'another-sign-in', onclick: another }, 'Use a different sign-in'),
      'Signs this one out again and goes back to the sign-in choices. Use it if your account has another Google or GitHub sign-in. Nothing is created.')),
    h('p', {}, 'Lost your devices? ', h('a', { href: '/recover.html' }, 'Recover your account'), '.'),
    h('details', { class: 'more-help', id: 'link-first' }, h('summary', {}, 'Can this sign-in open the account I have?'),
      h('p', {}, 'Yes, if that account was made with only a device. On a device that is signed in to it, open ', h('strong', {}, 'Account'), ' on the dashboard, press ', h('strong', {}, 'Add a Google or GitHub sign-in'), ', and choose this one. Then sign in here again.'),
      h('p', {}, 'Do it before you create a new account here: a sign-in that has an account in use cannot be added to another.')),
    h('h3', {}, 'No, I am new here'),
    h('div', { class: 'actions' }, withHelp(create, 'Opens a new, empty account, and this sign-in opens it from now on. It shares nothing with any other account you have: not the balance, the devices or the sites. Free.')), said);
}

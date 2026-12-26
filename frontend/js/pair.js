/**
 * The page a pairing QR code opens (spec/pairing.md): #add-CODE came from a new device's screen and
 * is for a signed-in one; #join-CODE came from a signed-in device's screen and is for a new one.
 * Without a code, it starts either side; #move is for a browser that is in the wrong account.
 */
import { h, $, replace, notice } from './html.js';
import { withHelp } from './help.js';
import { errorNotice } from './errors.js';
import { actingAccount, initAuth } from './auth.js';
import { holdTo, renderSignIn } from './sign-in.js';
import { addDevice } from './pair-add.js';
import { joinAccount } from './pair-new.js';
import { readPairing } from './pair-scan.js';

const root = $('#pair-root');

const joined = ({ left, stays, signIn }) => replace(root, notice('success', h('span', { id: 'pair-joined' }, 'This browser is on your account now.', signIn ? ` ${signIn} opens this account too, in every browser.` : null)),
  left?.account ? h('p', { id: 'pair-left' }, 'It has left ', h('span', { class: 'mono' }, left.account), ', which keeps its balance and data.', left.opens.length ? ` That account opens with: ${left.opens.join(', ')}.` : null) : null,
  stays ? h('p', { id: 'pair-stays' }, 'It is still signed in to ', h('span', { class: 'mono' }, stays), ' as well. The dashboard shows both, and signs out of either.') : null,
  h('div', { class: 'actions' }, h('a', { class: 'button', href: '/app.html' }, 'Open the dashboard')));

/** A link must not put this browser on another account by being opened: a press does that. */
function askToJoin(code) {
  const box = h('div', { class: 'stack' });
  const now = actingAccount();
  replace(box, h('p', {}, 'The code came from a device that is signed in. ', h('strong', {}, 'Continue only if that device is yours and in front of you.')),
    now ? h('p', { id: 'pair-adds' }, 'This browser stays signed in to ', h('span', { class: 'mono' }, now), ' too.') : null,
    h('div', { class: 'actions' }, withHelp(h('button', { type: 'button', id: 'pair-join', onclick: () => joinAccount(box, { code, onSignedIn: joined }) }, 'Add this browser to that account'), 'Asks the other device to approve this browser. Nothing changes here until it does.')));
  replace(root, box);
}

/** This browser is the one in the wrong account: it shows its code, or reads one, to join another. */
const move = () => { const box = h('div', { class: 'stack', id: 'pair-move' }); replace(root, h('h2', {}, 'Move this browser to another account'), box); return joinAccount(box, { moving: true, onSignedIn: joined }); };
const offerMove = () => h('section', { class: 'stack' }, h('h2', {}, 'Is this browser in the wrong account?'),
  h('div', { class: 'actions' }, withHelp(h('button', { type: 'button', class: 'secondary', id: 'pair-start-move', onclick: move }, 'Move this browser instead'), 'For when the account you want is on another device: that one approves, and this browser joins its account. You first see what stays in the account it is in now.')));

async function boot() {
  const moving = location.hash === '#move';
  const pairing = readPairing(location.hash);
  // The code is spent by the first try, so a reload starts afresh.
  if (location.hash) history.replaceState(null, '', location.pathname);
  await initAuth();
  const { mode } = await holdTo(null);
  if (pairing?.kind === 'join') return askToJoin(pairing.code);
  if (mode && moving) return move();
  const box = h('div', { class: 'stack' });
  const add = code => { replace(root, box); addDevice(box, { code }); if (!code) root.append(offerMove()); };
  if (mode) { add(pairing?.code); return; }
  if (!pairing) { replace(root, box); joinAccount(box, { onSignedIn: joined }); return; }
  replace(root, notice('warn', h('span', { id: 'pair-not-signed-in' }, h('strong', {}, 'This browser is not signed in, so it cannot add the other device. '), 'Read that code with a device that is signed in. On an iPhone, an app on the Home Screen is signed in separately from Safari: open the app and scan from there. Or sign in here first.')), h('div', { id: 'pair-sign-in' }));
  await renderSignIn($('#pair-sign-in'), { title: 'Sign in here', onSignedIn: () => add(pairing.code) });
}

window.addEventListener('hashchange', () => { if (location.hash) location.reload(); });
boot().catch(error => replace(root, errorNotice(error)));

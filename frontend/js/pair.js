/**
 * The page a pairing QR code opens (spec/pairing.md): #add-CODE came from a new device's screen and
 * is for a signed-in one; #join-CODE came from a signed-in device's screen and is for a new one.
 * Without a code, it starts either side.
 */
import { h, $, replace, notice } from './html.js';
import { withHelp } from './help.js';
import { errorNotice } from './errors.js';
import { initAuth, signedInLabel } from './auth.js';
import { holdTo, renderSignIn } from './sign-in.js';
import { addDevice } from './pair-add.js';
import { joinAccount } from './pair-new.js';
import { readPairing } from './pair-scan.js';

const root = $('#pair-root');

const joined = () => replace(root, notice('success', h('span', { id: 'pair-joined' }, 'This browser is on your account now.')),
  h('div', { class: 'actions' }, h('a', { class: 'button', href: '/app.html' }, 'Open the dashboard')));

/** A link must not move this browser to another account by being opened: a press does that. */
function askToJoin(code, mode) {
  const box = h('div', { class: 'stack' });
  replace(box, h('p', {}, 'The code came from a device that is signed in. ', h('strong', {}, 'Continue only if that device is yours and in front of you.')),
    mode ? notice('warn', h('span', { id: 'pair-moves' }, h('strong', {}, `${signedInLabel()} is signed in to an account already. `), 'If the other device approves, this browser leaves that account and joins the other device\'s. The account it leaves keeps its balance and data. If both devices are in the same account already, there is nothing to do.')) : null,
    h('div', { class: 'actions' }, withHelp(h('button', { type: 'button', id: 'pair-join', onclick: () => joinAccount(box, { code, onSignedIn: joined }) }, 'Add this browser to that account'), 'Asks the other device to approve this browser. Nothing changes here until it does.')));
  replace(root, box);
}

async function boot() {
  const pairing = readPairing(location.hash);
  // The code is spent by the first try, so a reload starts afresh.
  if (location.hash) history.replaceState(null, '', location.pathname);
  await initAuth();
  const { mode } = await holdTo(null);
  if (pairing?.kind === 'join') { askToJoin(pairing.code, mode); return; }
  const box = h('div', { class: 'stack' });
  const add = code => { replace(root, box); addDevice(box, { code }); };
  if (mode) { add(pairing?.code); return; }
  if (!pairing) { replace(root, box); joinAccount(box, { onSignedIn: joined }); return; }
  replace(root, notice('warn', h('span', { id: 'pair-not-signed-in' }, h('strong', {}, 'This browser is not signed in, so it cannot add the other device. '), 'Read that code with a device that is signed in. On an iPhone, an app on the Home Screen is signed in separately from Safari: open the app and scan from there. Or sign in here first.')), h('div', { id: 'pair-sign-in' }));
  await renderSignIn($('#pair-sign-in'), { title: 'Sign in here', onSignedIn: () => add(pairing.code) });
}

window.addEventListener('hashchange', () => { if (location.hash) location.reload(); });
boot().catch(error => replace(root, errorNotice(error)));

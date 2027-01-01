/**
 * The signed-in device's side of pairing (spec/pairing.md): read the new device's screen or show it a code,
 * then approve. When the other device is signed in too, the two accounts are compared first (pair-compare.js).
 */
import { h, replace, notice, dl } from './html.js';
import { buttonHelp, describe, hint, labeled, withHelp } from './help.js';
import { errorNotice } from './errors.js';
import { codeView, look, signedIn as call } from './pair-code.js';
import { compareAccounts, devicesInUse, wasCompared } from './pair-compare.js';
import { joinedNotice } from './pair-new.js';
import { whyNot } from './pair-neither.js';
import { nearbyDevices } from './pair-nearby.js';
import { distinctName } from './device-name.js';
import { confirmWithPasskey, passkeyExpected, passkeyHere, passkeysOf } from './passkey.js';
import { askOtherDevice, passkeyStep } from './pair-passkey.js';
import { watchReadiness, confirmationStep, confirmedText } from './readiness.js';


/** What to call the new device: its own name, numbered when a device in use here has it already. */
const suggestedName = async name => distinctName(name || 'New device', await devicesInUse());

/** What the owner checks before approving. */
function review(state, name) {
  return [
    h('h3', {}, `Add “${state.device?.name || 'Unnamed device'}”?`),
    h('p', {}, 'The new device shows this number. ', h('strong', {}, 'Approve only if the device in front of you shows it too:')),
    h('p', { class: 'pair-number', id: 'pair-number' }, String(state.number)),
    labeled('Name on your account', name, 'What this device is called in your list of devices. Name it so that you can tell it from the others, for example whose it is.'),
    dl([['Goes on account', h('span', { class: 'mono' }, state.account)], ['It may', 'Do everything you can on this account, as this browser can, except changes that need you to confirm it is you'], ['Price', 'Free']]),
    state.same_network ? h('p', { class: 'small muted', id: 'pair-network' }, 'Both devices are on the same network.')
      : notice('warn', h('span', { id: 'pair-network' }, h('strong', {}, 'The two devices are on different networks. '), 'That is normal when one is on mobile data. If somebody sent you a link or a code to enter, deny this: they would get into your account.'))
  ];
}

/**
 * @param {HTMLElement} box drawn into
 * @param {{ code?: string, kind?: 'add'|'join', onAdded?: () => void, onRead?: () => void, onSignedIn?: (joined: any) => void }} options
 *   code: the other device's, already read; kind: 'join' when that device is signed in too;
 *   onRead: one device has read the other, so this page is about those two from now on;
 *   onSignedIn: this browser joined the other device's account instead (joinAccount)
 */
export function addDevice(box, { code, kind, onAdded, onRead, onSignedIn = joined => replace(box, joinedNotice(joined)) } = {}) {
  let nearby = null;
  const start = () => codeView(box, {
    open: () => call('/offer', {}),
    look: async opened => {
      const state = await look(opened.code);
      if (state.status === 'read') decide(opened.code);
      if (state.status === 'compared') wasCompared(box, { code: opened.code, other: state, ...both });
      if (state.status !== 'open' && state.status !== 'expired') onRead?.();
      nearby.show(state.nearby ?? []);
      return state.status;
    },
    reads: ['add', 'join'],
    onCode: claim,
    also: take => { nearby = nearbyDevices(number => take({ nearby_number: number })); return nearby.box; },
    how: () => h('p', {}, h('strong', {}, 'Point the new device at this screen. '), 'Its camera app will do. In an app on its Home Screen, open the sign-in page there and choose “Use a device you already have”.'),
    other: 'the new device'
  });
  /** A code as read or typed, or `{ nearby_number }` from a device on this network. A typed one may turn out to be from a device that is signed in too. */
  const claim = async (read, its = null) => {
    if (its === 'join') { await compareAccounts(box, { code: read, ...both }); onRead?.(); return; }
    try { const claimed = await call('/claim', typeof read === 'string' ? { code: read } : read); decide(claimed.code); onRead?.(); }
    catch (error) { if (error.code !== 'pair_code_wrong_side') throw error; await claim(read, 'join'); }
  };
  const again = (label = 'Show a code again') => h('div', { class: 'actions' }, withHelp(h('button', { type: 'button', class: 'secondary', onclick: start }, label), 'Shows a new code for another try. Codes last 2 minutes.'));

  function decide(read) {
    const facts = h('div', { class: 'stack' }); const steps = h('div', { 'aria-live': 'polite' }); const out = h('div', {});
    const approve = h('button', { type: 'button', id: 'pair-approve', hidden: true }, 'Approve');
    const deny = h('button', { type: 'button', id: 'pair-deny', class: 'secondary' }, 'Deny');
    const name = h('input', { name: 'device-name', maxlength: 100, autocomplete: 'off' });
    const there = h('button', { type: 'button', id: 'pair-passkey-there', class: 'secondary', hidden: true }, 'The passkey is on the other device');
    const thereHelp = hint(h('strong', {}, there.textContent), ': The other screen then asks for the passkey, and for a number shown here. After that, approve here.');
    const asked = h('div', { 'aria-live': 'polite' });
    let drawn = false; let passkey = false;
    const watch = watchReadiness(steps, {
      load: async () => {
        const state = await look(read);
        if (state.status !== 'read') { watch.stop(); replace(box, notice('warn', `This request is ${state.status === 'expired' ? 'over: nobody approved it in time' : `already ${state.status}`}.`), again('Add a device')); }
        else if (!drawn) { drawn = true; name.value = await suggestedName(state.device?.name); replace(facts, review(state, name)); }
        passkey = !state.ready && passkeyHere(state.confirmation);
        // Whether this device has the passkey shows only when it is asked: do not promise it before it has worked here.
        const expected = passkeyExpected(state.confirmation);
        approve.textContent = !passkey ? 'Approve' : expected ? 'Approve with your passkey' : 'Approve with a passkey on this device';
        there.hidden = thereHelp.hidden = state.ready || !passkeysOf(state.confirmation).length;
        return { ...state, ready: state.ready || passkey, asksPasskey: !there.hidden, expected };
      },
      draw: (state, refresh) => (state.asksPasskey ? passkeyStep(state.confirmation, { expected: state.expected, refresh, expiresAt: state.expires_at }) : state.ready ? (confirmedText(state.confirmation) ? h('p', { class: 'small muted' }, confirmedText(state.confirmation)) : null)
        : [h('p', {}, h('strong', {}, 'First, confirm it is you.')), confirmationStep(state.confirmation, { refresh, expiresAt: state.expires_at })]),
      onReady: ready => { approve.hidden = !ready; }
    });
    const settle = (path, done) => async () => {
      approve.disabled = deny.disabled = true;
      try {
        if (path === '/approve' && passkey) await confirmWithPasskey();
        await call(path, { code: read, ...(path === '/approve' && name.value.trim() ? { device_name: name.value.trim() } : {}) }); watch.stop(); done();
      }
      catch (error) { replace(out, errorNotice(error)); approve.disabled = deny.disabled = false; watch.refresh(); }
    };
    there.addEventListener('click', async () => {
      there.disabled = true; replace(out);
      try { await askOtherDevice(asked, { code: read, onConfirmed: () => watch.refresh() }); } catch (error) { replace(out, errorNotice(error)); }
      there.disabled = false;
    });
    approve.addEventListener('click', settle('/approve', () => { replace(box, notice('success', h('span', { id: 'pair-added' }, 'Added. The new device signs in by itself in a moment.')), again('Add another device')); onAdded?.(); }));
    deny.addEventListener('click', settle('/deny', () => replace(box, notice('info', 'Denied. The device was not added.'), again('Add a device'))));
    replace(box, facts, steps, asked, h('div', { class: 'actions' }, approve, describe(there, thereHelp), deny), thereHelp, buttonHelp([
      [approve, 'Signs the new device in to this account. You can revoke it at any time on the Devices page.'],
      [deny, 'Refuses it, and tells the device. Deny anything you did not start yourself just now.']]), out);
    watch.refresh();
  }

  const both = { approve: decide, again, onSignedIn };
  if (code) claim(code, kind).catch(error => replace(box, errorNotice(error), whyNot(error), again('Show a code here instead')));
  else start();
}

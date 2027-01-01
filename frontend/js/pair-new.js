/**
 * The new device's side of pairing (spec/pairing.md): get onto the account of a device you already
 * have, without its id, an email address or a Google or GitHub sign-in. The new key waits in a slot
 * of its own, and is then one more account this browser is signed in to: it leaves the one it is in only
 * when it was asked to move (pair.html#move).
 */
import { api } from './api.js';
import { h, replace, notice } from './html.js';
import { withHelp } from './help.js';
import { errorNotice } from './errors.js';
import { actingAccount, deviceSlot, adoptDevice, expectedAccount, leaveAccount } from './auth.js';
import { codeView, LOOK_TIMEOUT_MS, repeat } from './pair-code.js';
import { deviceName } from './device-name.js';
import { answerHere } from './pair-passkey.js';
import { whyNot } from './pair-neither.js';
import { leavingHere, settleSignIn } from './move-account.js';

const call = (path, body, options) => api(`/api/v1/pairings${path}`, { method: 'POST', body, auth: false, ...options });
const look = ticket => call('/wait', { ticket }, { timeoutMs: LOOK_TIMEOUT_MS });

/** A fresh key, and its signed request. It names the account when the page is for one, so no other device can add it. */
async function newKey() {
  const slot = await deviceSlot('pairing');
  await slot.forget();
  const account = expectedAccount();
  return { slot, request: await slot.enrollmentRequest({ device: { name: deviceName() }, ...(account ? { account } : {}) }) };
}

/**
 * @param {HTMLElement} outer drawn into
 * @param {{ onSignedIn: (joined: { left?: any, stays?: string|null, signIn?: string|null }) => void, code?: string, comparison?: string, moving?: boolean, bring?: boolean }} options
 *   code: a signed-in device's, already read; comparison: of the account there with the one here
 *   (pair-compare.js), when that came first; moving: this browser leaves the account this tab acts
 *   as; bring: it has a Google or GitHub sign-in without an account, to offer the new one; onSignedIn
 *   hears the account it left, or the one that stays beside the new one, and the sign-in it brought along
 */
export async function joinAccount(outer, { onSignedIn, code, comparison, moving = false, bring = moving }) {
  const box = h('div', { class: 'stack' });
  let key = null;
  const left = moving ? await leavingHere() : null;
  const before = actingAccount();
  if (left?.only) { replace(outer, left.said); return; }
  const start = () => codeView(box, {
    open: async () => { key = await newKey(); return call('', { request: key.request }); },
    look: async opened => {
      const state = await look(opened.ticket);
      if (!['open', 'expired'].includes(state.status)) waiting(opened.ticket, state);
      return state.status;
    },
    reads: ['join'],
    onCode: join,
    how: () => h('p', {}, h('strong', {}, 'Point your signed-in device at this screen. '), 'Its camera app will do. Or open devicebasedauth.org there and choose Devices, then Add a device. Then approve this device there.'),
    other: 'your signed-in device'
  });
  async function join(read) {
    key = await newKey();
    const joined = await call('/join', { code: read, request: key.request, ...(read === code && comparison ? { comparison } : {}) });
    waiting(joined.ticket, joined);
  }
  const over = text => replace(box, notice('warn', text), h('div', { class: 'actions' }, withHelp(h('button', { type: 'button', onclick: start }, 'Start again'), 'Shows a new code. This browser has not been added to anything.')));

  async function joined(credential) {
    await adoptDevice(key.slot, credential);
    replace(outer, box);
    // It was in the other device's account already: there is nothing to leave.
    const same = actingAccount() === before;
    const signIn = bring && !same ? await settleSignIn(box) : null;
    if (moving && before && !same) await leaveAccount(before);
    onSignedIn({ left: same ? null : left, stays: moving || same ? null : before, signIn });
  }

  function waiting(ticket, first) {
    const status = h('div', { class: 'stack', id: 'pair-waiting', role: 'status' },
      h('p', {}, h('strong', {}, 'Now approve it on the other device. '), 'It should show this number:'),
      h('p', { class: 'pair-number', id: 'pair-number' }, String(first.number)),
      h('p', { class: 'muted small' }, first.by ? `“${first.by}” is adding this device` : 'A signed-in browser is adding this device', ` to the account whose id ends in ${first.account_ending}. If your other device shows no such number, someone else read the code: close this page and start again.`));
    const passkey = h('div', { 'aria-live': 'polite' }); let asked = null;
    replace(box, status, passkey);
    const settle = async state => {
      if (state.confirm_url && state.confirm_url !== asked) { asked = state.confirm_url; answerHere(passkey, asked); }
      if (state.status === 'approved') { await joined(state.credential); return true; }
      if (state.status === 'denied') { over('The other device refused. This browser was not added.'); return true; }
      if (state.status === 'expired') { over('Nobody approved it within 10 minutes. This browser was not added.'); return true; }
      return false;
    };
    repeat(box, 2000, async () => settle(await look(ticket).catch(error => { if (error.status === 410) return { status: 'expired' }; throw error; })));
  }

  replace(outer, left?.said, box);
  if (code) join(code).catch(error => { replace(box, errorNotice(error), whyNot(error)); box.append(h('div', { class: 'actions' }, withHelp(h('button', { type: 'button', onclick: start }, 'Show a code here instead'), 'Shows a code on this screen for your signed-in device to read.'))); });
  else start();
}

/** What happened, for onSignedIn to show: the account this browser left, or the one it is in as well. */
export const joinedNotice = ({ left, stays, signIn }) => [notice('success', h('span', { id: 'pair-joined' }, 'This browser is on your account now.', signIn ? ` ${signIn} opens this account too, in every browser.` : null)),
  left?.account ? h('p', { id: 'pair-left' }, 'It has left ', h('span', { class: 'mono' }, left.account), ', which keeps its balance and data.', left.opens.length ? ` That account opens with: ${left.opens.join(', ')}.` : null) : null,
  stays ? h('p', { id: 'pair-stays' }, 'It is still signed in to ', h('span', { class: 'mono' }, stays), ' as well. The dashboard shows both, and signs out of either.') : null,
  h('div', { class: 'actions' }, h('a', { class: 'button', href: '/app.html' }, 'Open the dashboard'))];

/** The first choice on a sign-in panel: a button, and the code once it is pressed. `bring`: see joinAccount. */
export function useAnotherDevice({ onSignedIn, bring }) {
  const box = h('div', { class: 'stack' });
  replace(box, h('div', { class: 'actions' }, withHelp(h('button', { type: 'button', id: 'use-another-device', onclick: () => joinAccount(box, { onSignedIn, bring }) }, 'Use a device you already have'),
    'For a phone or computer you want on the same account as one that is signed in. Point one at the other\'s screen, approve, and you are in. Free; no password or email.')));
  return h('div', { id: 'pair-new', class: 'stack' }, box);
}

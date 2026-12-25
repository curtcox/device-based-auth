/**
 * The new device's side of pairing (spec/pairing.md): get onto the account of a device you already
 * have, without its id, an email address or a Google or GitHub sign-in. The new key waits in a slot
 * of its own, so this browser stays in its present account until the other device approves.
 */
import { api } from './api.js';
import { h, replace, notice } from './html.js';
import { withHelp } from './help.js';
import { errorNotice } from './errors.js';
import { dashboardDevice, adoptDevice, expectedAccount } from './auth.js';
import { codeView, repeat } from './pair-code.js';

const call = (path, body) => api(`/api/v1/pairings${path}`, { method: 'POST', body, auth: false });

/** "iPhone (Safari)", from what the browser says about itself. */
function deviceName() {
  const ua = navigator.userAgent;
  const kind = /iPhone/.test(ua) ? 'iPhone' : /iPad/.test(ua) || (/Macintosh/.test(ua) && navigator.maxTouchPoints > 1) ? 'iPad' : /Android/.test(ua) ? 'Android' : /Macintosh/.test(ua) ? 'Mac' : /Windows/.test(ua) ? 'Windows' : /Linux/.test(ua) ? 'Linux' : 'Device';
  const browser = matchMedia('(display-mode: standalone)').matches ? 'installed app' : /Edg/.test(ua) ? 'Edge' : /Firefox|FxiOS/.test(ua) ? 'Firefox' : /Chrome|CriOS/.test(ua) ? 'Chrome' : /Safari/.test(ua) ? 'Safari' : 'browser';
  return `${kind} (${browser})`;
}

/** A fresh key, and its signed request. It names the account when the page is for one, so no other device can add it. */
async function newKey() {
  const slot = await dashboardDevice('pairing');
  await slot.forget();
  const account = expectedAccount();
  return { slot, request: await slot.enrollmentRequest({ device: { name: deviceName() }, ...(account ? { account } : {}) }) };
}

/**
 * @param {HTMLElement} box drawn into
 * @param {{ onSignedIn: () => void, code?: string }} options code: a signed-in device's, already read
 */
export function joinAccount(box, { onSignedIn, code }) {
  let key = null;
  const start = () => codeView(box, {
    open: async () => { key = await newKey(); return call('', { request: key.request }); },
    look: async opened => {
      const state = await call('/wait', { ticket: opened.ticket });
      if (!['open', 'expired'].includes(state.status)) waiting(opened.ticket, state);
      return state.status;
    },
    reads: 'join',
    onCode: join,
    how: h('p', {}, h('strong', {}, 'Point your signed-in device at this screen. '), 'Its camera app will do. Or open devicebasedauth.org there and choose Devices, then Add a device. Then approve this device there.'),
    other: 'your signed-in device'
  });
  async function join(read) {
    key = await newKey();
    const joined = await call('/join', { code: read, request: key.request });
    waiting(joined.ticket, joined);
  }
  const over = text => replace(box, notice('warn', text), h('div', { class: 'actions' }, withHelp(h('button', { type: 'button', onclick: start }, 'Start again'), 'Shows a new code. This browser has not been added to anything.')));

  function waiting(ticket, first) {
    const status = h('div', { class: 'stack', id: 'pair-waiting', role: 'status' },
      h('p', {}, h('strong', {}, 'Now approve it on the other device. '), 'It should show this number:'),
      h('p', { class: 'pair-number', id: 'pair-number' }, String(first.number)),
      h('p', { class: 'muted small' }, first.by ? `“${first.by}” is adding this device` : 'A signed-in browser is adding this device', ` to the account whose id ends in ${first.account_ending}. If your other device shows no such number, someone else read the code: close this page and start again.`));
    replace(box, status);
    const settle = async state => {
      if (state.status === 'approved') { await adoptDevice(key.slot, state.credential); onSignedIn(); return true; }
      if (state.status === 'denied') { over('The other device refused. This browser was not added.'); return true; }
      if (state.status === 'expired') { over('Nobody approved it within 10 minutes. This browser was not added.'); return true; }
      return false;
    };
    repeat(box, 2000, async () => settle(await call('/wait', { ticket }).catch(error => { if (error.status === 410) return { status: 'expired' }; throw error; })));
  }

  if (code) join(code).catch(error => { replace(box, errorNotice(error)); box.append(h('div', { class: 'actions' }, withHelp(h('button', { type: 'button', onclick: start }, 'Show a code here instead'), 'Shows a code on this screen for your signed-in device to read.'))); });
  else start();
}

/** The first choice on a sign-in panel: a button, and the code once it is pressed. */
export function useAnotherDevice({ onSignedIn }) {
  const box = h('div', { class: 'stack' });
  replace(box, h('div', { class: 'actions' }, withHelp(h('button', { type: 'button', id: 'use-another-device', onclick: () => joinAccount(box, { onSignedIn }) }, 'Use a device you already have'),
    'For a phone or computer you want on the same account as one that is signed in. Point one at the other\'s screen, approve, and you are in. Free; no password or email.')));
  return h('div', { id: 'pair-new', class: 'stack' }, box);
}

/** The signed-in device's side of pairing (spec/pairing.md): read the new device's screen or show it a code, then approve. */
import { api } from './api.js';
import { h, replace, notice, dl } from './html.js';
import { buttonHelp, labeled, withHelp } from './help.js';
import { errorNotice } from './errors.js';
import { codeView } from './pair-code.js';
import { distinctName } from './device-name.js';
import { signAnswer } from './passkey.js';
import { watchReadiness, confirmationStep, confirmedText } from './readiness.js';

const call = (path, body) => api(`/api/v1/pairings${path}`, { method: 'POST', body });

/** Can this browser ask for the account's passkey right here, as part of approving? */
const passkeyHere = state => !state.ready && state.confirmation?.status === 'ask_gate' && !!window.PublicKeyCredential && state.confirmation.gates.some(gate => gate.kind === 'webauthn');

/** Confirm it is you with the passkey, without leaving the page: the device was shown first, so one touch is enough. */
async function confirmWithPasskey() {
  const asked = await api('/api/v1/session/reverify', { method: 'POST', body: {} });
  if (asked.status === 'reverified') return;
  const gates = (asked.gate_request?.factors?.entries?.[0]?.gates || []).filter(gate => gate.kind === 'webauthn');
  if (!gates.length) throw new Error('No passkey answered. Confirm another way below, then approve.');
  await api('/api/v1/session/reverify', { method: 'POST', body: await signAnswer(asked.gate_request, { gates }) });
}

/** What to call the new device: its own name, numbered when a device in use here has it already. */
async function suggestedName(name) {
  const { items } = await api('/api/v1/devices').catch(() => ({ items: [] }));
  return distinctName(name || 'New device', items.filter(device => device.credentials.some(c => c.state === 'active')).map(device => device.name));
}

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
 * @param {{ code?: string, onAdded?: () => void }} options code: the new device's, already read
 */
export function addDevice(box, { code, onAdded } = {}) {
  const start = () => codeView(box, {
    open: () => call('/offer', {}),
    look: async opened => { const state = await call('/status', { code: opened.code }); if (state.status === 'read') decide(opened.code); return state.status; },
    reads: 'add',
    onCode: claim,
    how: h('p', {}, h('strong', {}, 'Point the new device at this screen. '), 'Its camera app will do. In an app on its Home Screen, open the sign-in page there and choose “Use a device you already have”.'),
    other: 'the new device'
  });
  const claim = async read => { await call('/claim', { code: read }); decide(read); };
  const again = label => h('div', { class: 'actions' }, withHelp(h('button', { type: 'button', class: 'secondary', onclick: start }, label), 'Shows a new code for another try. Codes last 2 minutes.'));

  function decide(read) {
    const facts = h('div', { class: 'stack' }); const steps = h('div', { 'aria-live': 'polite' }); const out = h('div', {});
    const approve = h('button', { type: 'button', id: 'pair-approve', hidden: true }, 'Approve');
    const deny = h('button', { type: 'button', id: 'pair-deny', class: 'secondary' }, 'Deny');
    const name = h('input', { name: 'device-name', maxlength: 100, autocomplete: 'off' });
    let drawn = false; let passkey = false;
    const watch = watchReadiness(steps, {
      load: async () => {
        const state = await call('/status', { code: read });
        if (state.status !== 'read') { watch.stop(); replace(box, notice('warn', `This request is ${state.status === 'expired' ? 'over: nobody approved it in time' : `already ${state.status}`}.`), again('Add a device')); }
        else if (!drawn) { drawn = true; name.value = await suggestedName(state.device?.name); replace(facts, review(state, name)); }
        passkey = passkeyHere(state);
        approve.textContent = passkey ? 'Approve with your passkey' : 'Approve';
        return { ...state, ready: state.ready || passkey, passkey };
      },
      draw: (state, refresh) => (state.passkey ? h('details', {}, h('summary', {}, 'Confirm it is you another way'), confirmationStep(state.confirmation, { refresh, expiresAt: state.expires_at })) : state.ready ? (confirmedText(state.confirmation) ? h('p', { class: 'small muted' }, confirmedText(state.confirmation)) : null)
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
    approve.addEventListener('click', settle('/approve', () => { replace(box, notice('success', h('span', { id: 'pair-added' }, 'Added. The new device signs in by itself in a moment.')), again('Add another device')); onAdded?.(); }));
    deny.addEventListener('click', settle('/deny', () => replace(box, notice('info', 'Denied. The device was not added.'), again('Add a device'))));
    replace(box, facts, steps, h('div', { class: 'actions' }, approve, deny), buttonHelp([
      [approve, 'Signs the new device in to this account. You can revoke it at any time on the Devices page.'],
      [deny, 'Refuses it, and tells the device. Deny anything you did not start yourself just now.']]), out);
    watch.refresh();
  }

  if (code) claim(code).catch(error => replace(box, errorNotice(error), again('Show a code here instead')));
  else start();
}

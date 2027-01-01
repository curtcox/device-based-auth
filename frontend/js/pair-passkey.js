/**
 * Confirming a pairing with a passkey that is not on the signed-in device (spec/pairing.md §2.1). The
 * other device is at hand and may have it, so it is asked to answer; if neither has it, the page says
 * what else this account can use.
 */
import { api } from './api.js';
import { h, notice, replace } from './html.js';
import { labeled, withHelp } from './help.js';
import { errorNotice } from './errors.js';
import { passkeysOf, signAnswer } from './passkey.js';
import { repeat, signedIn as call } from './pair-code.js';
import { confirmationStep } from './readiness.js';

const ON_THAT_ONE = 'Confirm with a passkey on this device';
const named = gates => gates.map((gate, i) => [i ? ' or ' : '', h('strong', {}, `“${gate.label}”`)]);

/** A page of this site to open on the other device: as an address, since a link would open it on this one. */
const at = path => h('span', { class: 'mono' }, location.host + path);

/** Other ways to let the new device in, which need nothing from this one. */
function itsOwnWays({ recovery_codes_left: codes, google_or_github: signIn }) {
  const ways = [
    signIn ? ['open ', at('/app.html'), ' there and sign in with the Google or GitHub account that opens this account'] : null,
    codes ? ['open ', at('/recover.html'), ` there and use one of your ${codes} unused recovery code${codes === 1 ? '' : 's'}`] : null
  ].filter(Boolean);
  return ways.length ? h('p', { id: 'pair-own-ways' }, 'Or let the new device in without this one: ', ways.map((way, i) => [i ? ', or ' : '', way]), '.')
    : h('p', { id: 'pair-own-ways' }, 'This account has no Google or GitHub sign-in and no unused recovery codes, which would let the new device in without it. ',
      h('a', { href: '/docs/accounts.html#passkey-elsewhere', target: '_blank', rel: 'noopener' }, 'What to do if the passkey is lost'), '.');
}

/** What the signed-in device says while a passkey must confirm it. `expected`: one has answered here before. */
export const passkeyStep = (confirmation, { expected, refresh, expiresAt }) => [
  h('p', { id: 'pair-passkey' }, expected ? 'Confirm it is you with your passkey ' : 'This account asks for its passkey first: ', named(passkeysOf(confirmation)), expected ? '.' : '. It may be on only one of your devices, so choose where it is.'),
  h('details', { id: 'pair-other-ways' }, h('summary', {}, 'It is on neither device, or you want another way'), confirmationStep(confirmation, { refresh, expiresAt }), itsOwnWays(confirmation.ways))
];

/**
 * The signed-in device lets the new one answer: it shows the number to type there, until that is done.
 * @param {HTMLElement} box drawn into
 * @param {{ code: string, onConfirmed: () => void }} options
 */
export async function askOtherDevice(box, { code, onConfirmed }) {
  const asked = await call('/ask', { code });
  const settle = ({ status }) => {
    if (status === 'pending') return false;
    if (status === 'reverified') { replace(box); onConfirmed(); } else replace(box, notice('warn', 'The passkey did not confirm it in time, or it was refused. Nothing was added. Choose again where the passkey is.'));
    return true;
  };
  if (settle(asked)) return;
  const { number, retry_after } = asked.gate_request;
  replace(box, h('div', { class: 'stack', id: 'pair-ask-there', role: 'status' }, h('p', {}, h('strong', {}, 'Go on with the other device. '), `In a moment it offers “${ON_THAT_ONE}”. It asks for this number:`),
    h('p', { class: 'pair-number', id: 'pair-confirm-number' }, number), h('p', { class: 'small muted' }, 'Then come back here and approve.')));
  repeat(box.firstChild, retry_after * 1000, async () => settle(await api('/api/v1/session/reverify', { method: 'POST', body: {} })));
}

/**
 * The new device offers its passkey for the signed-in one, which could not find it on itself.
 * @param {HTMLElement} box drawn into
 * @param {string} url the approval page with its signed link, from the pairing
 */
export function answerHere(box, url) {
  const link = `/api/v1/gate-links/${encodeURIComponent(new URL(url).hash.slice(1))}`;
  const out = h('div', {});
  const number = h('input', { name: 'confirm-number', inputmode: 'numeric', autocomplete: 'off', required: true, maxlength: 2, pattern: '[0-9]{2}' });
  const go = h('button', { type: 'submit', id: 'pair-answer-here' }, ON_THAT_ONE);
  const form = h('form', { class: 'stack', id: 'pair-answer' }, h('p', {}, h('strong', {}, 'Is the passkey on this device? '), 'Your signed-in device asks for one that it may not have itself.'),
    labeled('Number on your signed-in device', number, 'The two digits it shows now, under “Go on with the other device”. They are not the number above.'),
    h('div', { class: 'actions' }, withHelp(go, 'Your browser asks for the passkey. It confirms that the person at your signed-in device is you. You still approve this device there.')), out);
  form.addEventListener('submit', async event => {
    event.preventDefault(); go.disabled = true; replace(out);
    try {
      const request = await api(link, { auth: false });
      const gates = request.factors.entries[0].gates.filter(gate => gate.kind === 'webauthn');
      await api(`${link}/answer`, { method: 'POST', auth: false, body: { entry: 0, decision: 'allow', number: number.value.trim(), ...await signAnswer(request, { gates }) } });
      replace(box, notice('success', h('span', { id: 'pair-answered' }, h('strong', {}, 'Confirmed. '), 'Now approve this device on the other one.')));
    } catch (error) {
      go.disabled = false;
      replace(out, error.code === 'passkey_unanswered' ? notice('warn', h('span', { id: 'pair-not-here' }, h('strong', {}, 'No passkey answered here. '), 'If this device offered only a QR code or a security key, it does not have the passkey either. Then open “It is on neither device” on your signed-in device: it lists the other ways.')) : errorNotice(error));
    }
  });
  replace(box, form);
}

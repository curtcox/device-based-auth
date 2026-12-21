/**
 * The Gates page's "Add a gate" forms (task B7): a device, an authenticator app, a security key,
 * an approval service (webhook), Duo Push and Okta Verify. Split from dashboard-gates.js, which
 * adds the group gate form (dashboard-group-gates.js) beside these.
 */
import { api } from './api.js';
import { h, replace, usd, copyButton, notice, field } from './html.js';
import { registerPasskey } from './register-passkey.js';
import { qrSvg } from './qr.js';
import { enc, flash, flashError, errorBox, busy, render, state, reveal } from './dashboard.js';
import { labeled, checkLabel, withHelp } from './help.js';

const LABEL_HELP = 'Your name for this gate, shown in the gate list, on approval pages and in notices. Pick one that says whose it is or where it lives.';
const label = value => labeled('Label', h('input', { name: 'label', required: true, maxlength: 80, value }), LABEL_HELP);

/** What one use of a gate of this price costs, for the add buttons' hints. */
const perRequest = micro => `Adding it is free; each request that asks it costs your balance ${usd(micro)}.`;

/** POST a new gate; on success say so and render the page again, else offer to retry the form. */
async function submitGate(form, body) {
  try { const g = await api('/api/v1/gates', { method: 'POST', body }); flash('success', `Added gate ${g.id}.`); await render(); }
  catch (error) { flashError(error, () => form.requestSubmit()); }
}

/** Call `submit` when the form is submitted, with the form busy meanwhile; returns the form. */
function onSubmit(form, submit) {
  form.addEventListener('submit', event => { event.preventDefault(); busy(form, submit); });
  return form;
}

/**
 * The add-gate forms, each a <form class="stack">.
 * @param {{ items: Array<object> }} devices the account's devices
 * @param {HTMLElement} setup where a new authenticator app's secret is shown
 * @returns {HTMLElement[]}
 */
export function addGateForms(devices, setup) {
  const prices = state.config?.prices || {};
  return [deviceGateForm(devices, prices), totpGateForm(setup, prices), keyGateForm(setup, prices), webhookGateForm(prices), ...vendorGateForms(prices)];
}

function deviceGateForm(devices, prices) {
  const form = h('form', { class: 'stack', id: 'gate-device-form' },
    h('h3', {}, 'A device'),
    h('p', { class: 'muted small' }, 'One of your devices answers in its own app (the CLI, the SDK, the mobile sample). Its credential needs dba:approvals:answer.'),
    label('My phone'),
    labeled('Device', h('select', { name: 'device_id', required: true }, devices.items.filter(d => !d.revoked_at).map(d => h('option', { value: d.id }, `${d.name || 'Unnamed device'} (${d.id})`))),
      'The device that will approve or deny. It sees and answers only the requests that name this gate. A device never approves its own requests.'),
    h('div', { class: 'actions' }, withHelp(h('button', { type: 'submit' }, 'Add device gate'), `Makes this device a gate, active at once. ${perRequest(prices.gate)} Needs a recent sign-in.`)));
  return onSubmit(form, () => submitGate(form, { kind: 'dba-device', label: field(form, 'label'), device_id: field(form, 'device_id') }));
}

function totpGateForm(setup, prices) {
  const form = h('form', { class: 'stack', id: 'gate-totp-form' },
    h('h3', {}, 'An authenticator app'),
    h('p', { class: 'muted small' }, 'Google Authenticator, Authy, 1Password, Microsoft Authenticator… Whoever holds it answers with its 6-digit code.'),
    label('Authenticator app'),
    h('div', { class: 'actions' }, withHelp(h('button', { type: 'submit' }, 'Add authenticator app'), `Shows a QR code and secret, once, to add to your app; the gate works after you type its first code. ${perRequest(prices.gate)}`)));
  return onSubmit(form, async () => {
    let g;
    try { g = await api('/api/v1/gates', { method: 'POST', body: { kind: 'totp', label: field(form, 'label') } }); } catch (error) { flashError(error, () => form.requestSubmit()); return; }
    reveal(setup, notice('info',
      h('p', {}, h('strong', {}, 'Add this to your authenticator app now. '), 'It is shown only once. Scan the code with the app, or type the secret.'),
      h('div', { id: 'totp-qr' }, qrSvg(g.setup.otpauth_uri, { label: 'QR code for your authenticator app' })),
      h('p', {}, 'Secret: ', h('code', { id: 'totp-secret' }, g.setup.secret), ' ', withHelp(copyButton('Copy', () => g.setup.secret), 'Copies the secret, for an app that cannot scan the code. Anyone with it can make codes for this gate: do not keep it elsewhere.')),
      h('p', {}, 'On a phone: ', h('a', { href: g.setup.otpauth_uri }, 'open in authenticator app')),
      totpConfirmForm(g)));
  });
}

/** The form that checks a new authenticator app's first code, which turns its gate on. */
function totpConfirmForm(g) {
  const code = h('input', { name: 'code', inputmode: 'numeric', autocomplete: 'one-time-code', maxlength: 6, required: true });
  const confirm = h('form', { class: 'row', id: 'gate-totp-confirm' },
    labeled('Code from the app', code, 'The 6-digit code your app shows for this account now.'),
    h('div', { class: 'actions' }, withHelp(h('button', { type: 'submit' }, 'Finish'), 'Checks the code and turns the gate on. Until then it cannot approve anything.')));
  confirm.addEventListener('submit', async e => {
    e.preventDefault();
    try { await api(`/api/v1/gates/${enc(g.id)}/activate`, { method: 'POST', body: { code: code.value.trim() } }); flash('success', `“${g.label}” is set up.`); await render(); }
    catch (error) { flashError(error, () => confirm.requestSubmit()); }
  });
  return confirm;
}

function keyGateForm(setup, prices) {
  const form = h('form', { class: 'stack', id: 'gate-key-form' },
    h('h3', {}, 'A security key or passkey'),
    h('p', { class: 'muted small' }, 'YubiKey, Titan, or a passkey on this device. Whoever holds it answers by touching it.'),
    label('Security key'),
    checkLabel(h('input', { type: 'checkbox', name: 'uv' }), 'Also require its PIN or biometric',
      'Each approval then also needs the key\'s PIN, fingerprint or face, so a key that is found or stolen cannot approve alone.'),
    h('div', { class: 'actions' }, withHelp(h('button', { type: 'submit' }, 'Register security key'), `Your browser asks you to touch the key (or use this device's passkey); the gate is active once it answers. ${perRequest(prices.gate)}`)));
  return onSubmit(form, async () => {
    replace(setup);
    try {
      const g = await registerPasskey(api, { label: field(form, 'label'), user_verification: form.elements.uv.checked ? 'required' : 'preferred' });
      flash('success', `“${g.label}” is registered.`); await render();
    } catch (error) {
      reveal(setup, error.name === 'NotAllowedError' ? notice('error', 'The security key did not answer (cancelled or timed out).') : errorBox(error, { retry: () => form.requestSubmit() }));
    }
  });
}

function webhookGateForm(prices) {
  const form = h('form', { class: 'stack', id: 'gate-webhook-form' },
    h('h3', {}, 'Your approval service'),
    h('p', { class: 'muted small' }, 'An https endpoint you run. It receives each request signed by devicebasedauth.org and answers allow or deny (spec/events.md §6).'),
    label('Approval service'),
    labeled('URL', h('input', { name: 'url', type: 'url', required: true, placeholder: 'https://approvals.example.com/dba' }),
      'Where each request is POSTed. It must answer within 10 seconds without redirecting; a service that does not answer counts as silence, so the request waits for its timeout.'),
    labeled('Public key (JWK) for late answers', h('textarea', { name: 'public_jwk', rows: 3, required: true, spellcheck: 'false', placeholder: '{ "kty": "EC", "crv": "P-256", "x": "…", "y": "…" }' }),
      'Your service\'s P-256 public key, as JSON. A service that answers later (202, then a callback) signs its answer with the matching private key, so only it can answer.'),
    h('div', { class: 'actions' }, withHelp(h('button', { type: 'submit' }, 'Add approval service'), `Adds the service as a gate, active at once; use Test in the list to check it answers. ${perRequest(prices.gate_webhook)}`)));
  return onSubmit(form, async () => {
    let jwk; try { jwk = JSON.parse(field(form, 'public_jwk')); } catch { flash('error', 'The public key must be a JSON JWK.'); return; }
    await submitGate(form, { kind: 'webhook', label: field(form, 'label'), url: field(form, 'url'), public_jwk: jwk });
  });
}

/** One labeled vendor setting, sent in the body under `key`. */
const vendorInput = (text, key, help, attrs = {}) => labeled(text, h('input', { dataset: { key }, required: true, autocomplete: 'off', spellcheck: 'false', ...attrs }), help);

/** A form that adds a vendor push gate of `kind` with the settings in `fields`. */
function vendorForm({ id, title, intro, fields, kind, button, help }) {
  const form = h('form', { class: 'stack', id }, h('h3', {}, title), h('p', { class: 'muted small' }, intro), label(title), fields,
    h('div', { class: 'actions' }, withHelp(h('button', { type: 'submit' }, button), help)));
  return onSubmit(form, async () => {
    const body = { kind, label: field(form, 'label') };
    for (const el of form.querySelectorAll('input[data-key]')) body[el.dataset.key] = el.value.trim();
    await submitGate(form, body);
  });
}

/** Duo Push and Okta Verify (task B7 G8): the secret is sealed on the server and never shown again. */
function vendorGateForms(prices) {
  const help = `Adds the gate, active at once. The secret is sealed on the server and never shown again; to change it, delete the gate and add it again. Adding it is free; each request that asks it costs your balance ${usd(prices.gate_vendor)}.`;
  return [
    vendorForm({ id: 'gate-duo-form', title: 'Duo Push', intro: 'A push to a Duo Mobile user, through a Duo Auth API application you create in the Duo Admin Panel.', kind: 'duo', button: 'Add Duo Push', help, fields: [
      vendorInput('API hostname', 'api_host', 'From your Auth API application in the Duo Admin Panel.', { placeholder: 'api-XXXXXXXX.duosecurity.com' }),
      vendorInput('Integration key', 'integration_key', 'The same application\'s integration key.', { placeholder: 'DI…' }),
      vendorInput('Secret key', 'secret_key', 'The application\'s secret key, sealed here and never shown again.', { type: 'password' }),
      vendorInput('Duo username', 'username', 'The Duo user whose phone gets the push and approves.')
    ] }),
    vendorForm({ id: 'gate-okta-form', title: 'Okta Verify', intro: 'A push to an Okta user\'s Okta Verify app, through an API token from your Okta org.', kind: 'okta-verify', button: 'Add Okta Verify', help, fields: [
      vendorInput('Org URL', 'org_url', 'Your Okta org\'s address.', { type: 'url', placeholder: 'https://example.okta.com' }),
      vendorInput('API token', 'api_token', 'An API token from your Okta admin console, used to send the push and read its answer. It is sealed here and never shown again.', { type: 'password' }),
      vendorInput('User id', 'user_id', 'The Okta user whose Okta Verify app gets the push (an id starting 00u).', { placeholder: '00u…' }),
      vendorInput('Okta Verify push factor id', 'factor_id', 'That user\'s Okta Verify push factor (an id starting opf), from Okta\'s factors API.', { placeholder: 'opf…' })
    ] })
  ];
}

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

/**
 * The add-gate forms, each a <form class="stack">.
 * @param {{ items: Array<object> }} devices the account's devices
 * @param {HTMLElement} setup where a new authenticator app's secret is shown
 * @returns {HTMLElement[]}
 */
export function addGateForms(devices, setup) {
  const prices = state.config?.prices || {};
  const deviceForm = h('form', { class: 'stack', id: 'gate-device-form' },
    h('h3', {}, 'A device'),
    h('p', { class: 'muted small' }, 'One of your devices answers in its own app (the CLI, the SDK, the mobile sample). Its credential needs dba:approvals:answer.'),
    label('My phone'),
    labeled('Device', h('select', { name: 'device_id', required: true }, devices.items.filter(d => !d.revoked_at).map(d => h('option', { value: d.id }, `${d.name || 'Unnamed device'} (${d.id})`))),
      'The device that will approve or deny. It sees and answers only the requests that name this gate. A device never approves its own requests.'),
    h('div', { class: 'actions' }, withHelp(h('button', { type: 'submit' }, 'Add device gate'), `Makes this device a gate, active at once. ${perRequest(prices.gate)} Needs a recent sign-in.`)));
  deviceForm.addEventListener('submit', event => {
    event.preventDefault();
    busy(deviceForm, async () => {
      try { const g = await api('/api/v1/gates', { method: 'POST', body: { kind: 'dba-device', label: field(deviceForm, 'label'), device_id: field(deviceForm, 'device_id') } }); flash('success', `Added gate ${g.id}.`); await render(); }
      catch (error) { flashError(error, () => deviceForm.requestSubmit()); }
    });
  });

  const totpForm = h('form', { class: 'stack', id: 'gate-totp-form' },
    h('h3', {}, 'An authenticator app'),
    h('p', { class: 'muted small' }, 'Google Authenticator, Authy, 1Password, Microsoft Authenticator… Whoever holds it answers with its 6-digit code.'),
    label('Authenticator app'),
    h('div', { class: 'actions' }, withHelp(h('button', { type: 'submit' }, 'Add authenticator app'), `Shows a QR code and secret, once, to add to your app; the gate works after you type its first code. ${perRequest(prices.gate)}`)));
  totpForm.addEventListener('submit', event => {
    event.preventDefault();
    busy(totpForm, async () => {
      let g;
      try { g = await api('/api/v1/gates', { method: 'POST', body: { kind: 'totp', label: field(totpForm, 'label') } }); } catch (error) { flashError(error, () => totpForm.requestSubmit()); return; }
      const code = h('input', { name: 'code', inputmode: 'numeric', autocomplete: 'one-time-code', maxlength: 6, required: true });
      const confirm = h('form', { class: 'row', id: 'gate-totp-confirm' },
        labeled('Code from the app', code, 'The 6-digit code your app shows for this account now.'),
        h('div', { class: 'actions' }, withHelp(h('button', { type: 'submit' }, 'Finish'), 'Checks the code and turns the gate on. Until then it cannot approve anything.')));
      confirm.addEventListener('submit', async e => {
        e.preventDefault();
        try { await api(`/api/v1/gates/${enc(g.id)}/activate`, { method: 'POST', body: { code: code.value.trim() } }); flash('success', `“${g.label}” is set up.`); await render(); }
        catch (error) { flashError(error, () => confirm.requestSubmit()); }
      });
      reveal(setup, notice('info',
        h('p', {}, h('strong', {}, 'Add this to your authenticator app now. '), 'It is shown only once. Scan the code with the app, or type the secret.'),
        h('div', { id: 'totp-qr' }, qrSvg(g.setup.otpauth_uri, { label: 'QR code for your authenticator app' })),
        h('p', {}, 'Secret: ', h('code', { id: 'totp-secret' }, g.setup.secret), ' ', withHelp(copyButton('Copy', () => g.setup.secret), 'Copies the secret, for an app that cannot scan the code. Anyone with it can make codes for this gate: do not keep it elsewhere.')),
        h('p', {}, 'On a phone: ', h('a', { href: g.setup.otpauth_uri }, 'open in authenticator app')),
        confirm));
    });
  });

  const keyForm = h('form', { class: 'stack', id: 'gate-key-form' },
    h('h3', {}, 'A security key or passkey'),
    h('p', { class: 'muted small' }, 'YubiKey, Titan, or a passkey on this device. Whoever holds it answers by touching it.'),
    label('Security key'),
    checkLabel(h('input', { type: 'checkbox', name: 'uv' }), 'Also require its PIN or biometric',
      'Each approval then also needs the key\'s PIN, fingerprint or face, so a key that is found or stolen cannot approve alone.'),
    h('div', { class: 'actions' }, withHelp(h('button', { type: 'submit' }, 'Register security key'), `Your browser asks you to touch the key (or use this device's passkey); the gate is active once it answers. ${perRequest(prices.gate)}`)));
  keyForm.addEventListener('submit', event => {
    event.preventDefault();
    busy(keyForm, async () => {
      replace(setup);
      try {
        const g = await registerPasskey(api, { label: field(keyForm, 'label'), user_verification: keyForm.elements.uv.checked ? 'required' : 'preferred' });
        flash('success', `“${g.label}” is registered.`); await render();
      } catch (error) {
        reveal(setup, error.name === 'NotAllowedError' ? notice('error', 'The security key did not answer (cancelled or timed out).') : errorBox(error, { retry: () => keyForm.requestSubmit() }));
      }
    });
  });

  const hookForm = h('form', { class: 'stack', id: 'gate-webhook-form' },
    h('h3', {}, 'Your approval service'),
    h('p', { class: 'muted small' }, 'An https endpoint you run. It receives each request signed by devicebasedauth.org and answers allow or deny (spec/events.md §6).'),
    label('Approval service'),
    labeled('URL', h('input', { name: 'url', type: 'url', required: true, placeholder: 'https://approvals.example.com/dba' }),
      'Where each request is POSTed. It must answer within 10 seconds without redirecting; a service that does not answer counts as silence, so the request waits for its timeout.'),
    labeled('Public key (JWK) for late answers', h('textarea', { name: 'public_jwk', rows: 3, required: true, spellcheck: 'false', placeholder: '{ "kty": "EC", "crv": "P-256", "x": "…", "y": "…" }' }),
      'Your service\'s P-256 public key, as JSON. A service that answers later (202, then a callback) signs its answer with the matching private key, so only it can answer.'),
    h('div', { class: 'actions' }, withHelp(h('button', { type: 'submit' }, 'Add approval service'), `Adds the service as a gate, active at once; use Test in the list to check it answers. ${perRequest(prices.gate_webhook)}`)));
  hookForm.addEventListener('submit', event => {
    event.preventDefault();
    busy(hookForm, async () => {
      let jwk; try { jwk = JSON.parse(field(hookForm, 'public_jwk')); } catch { flash('error', 'The public key must be a JSON JWK.'); return; }
      try { const g = await api('/api/v1/gates', { method: 'POST', body: { kind: 'webhook', label: field(hookForm, 'label'), url: field(hookForm, 'url'), public_jwk: jwk } }); flash('success', `Added gate ${g.id}.`); await render(); }
      catch (error) { flashError(error, () => hookForm.requestSubmit()); }
    });
  });

  // Duo Push and Okta Verify (task B7 G8): the secret is sealed on the server and never shown again.
  const vendorForm = (id, title, intro, fields, kind, button, buttonHelp) => {
    const form = h('form', { class: 'stack', id }, h('h3', {}, title), h('p', { class: 'muted small' }, intro), label(title), fields,
      h('div', { class: 'actions' }, withHelp(h('button', { type: 'submit' }, button), buttonHelp)));
    form.addEventListener('submit', event => {
      event.preventDefault();
      busy(form, async () => {
        const body = { kind, label: field(form, 'label') };
        for (const el of form.querySelectorAll('input[data-key]')) body[el.dataset.key] = el.value.trim();
        try { const g = await api('/api/v1/gates', { method: 'POST', body }); flash('success', `Added gate ${g.id}.`); await render(); }
        catch (error) { flashError(error, () => form.requestSubmit()); }
      });
    });
    return form;
  };
  const input = (text, key, help, attrs = {}) => labeled(text, h('input', { dataset: { key }, required: true, autocomplete: 'off', spellcheck: 'false', ...attrs }), help);
  const vendorHelp = `Adds the gate, active at once. The secret is sealed on the server and never shown again; to change it, delete the gate and add it again. Adding it is free; each request that asks it costs your balance ${usd(prices.gate_vendor)}.`;
  const duoForm = vendorForm('gate-duo-form', 'Duo Push', 'A push to a Duo Mobile user, through a Duo Auth API application you create in the Duo Admin Panel.', [
    input('API hostname', 'api_host', 'From your Auth API application in the Duo Admin Panel.', { placeholder: 'api-XXXXXXXX.duosecurity.com' }),
    input('Integration key', 'integration_key', 'The same application\'s integration key.', { placeholder: 'DI…' }),
    input('Secret key', 'secret_key', 'The application\'s secret key, sealed here and never shown again.', { type: 'password' }),
    input('Duo username', 'username', 'The Duo user whose phone gets the push and approves.')
  ], 'duo', 'Add Duo Push', vendorHelp);
  const oktaForm = vendorForm('gate-okta-form', 'Okta Verify', 'A push to an Okta user\'s Okta Verify app, through an API token from your Okta org.', [
    input('Org URL', 'org_url', 'Your Okta org\'s address.', { type: 'url', placeholder: 'https://example.okta.com' }),
    input('API token', 'api_token', 'An API token from your Okta admin console, used to send the push and read its answer. It is sealed here and never shown again.', { type: 'password' }),
    input('User id', 'user_id', 'The Okta user whose Okta Verify app gets the push (an id starting 00u).', { placeholder: '00u…' }),
    input('Okta Verify push factor id', 'factor_id', 'That user\'s Okta Verify push factor (an id starting opf), from Okta\'s factors API.', { placeholder: 'opf…' })
  ], 'okta-verify', 'Add Okta Verify', vendorHelp);
  return [deviceForm, totpForm, keyForm, hookForm, duoForm, oktaForm];
}

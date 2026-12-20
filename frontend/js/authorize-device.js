/**
 * Signing in to a site that signs devices in (spec/device-sign-in.md): the browser itself is the
 * user. It keeps a device key and credential of its own for each such site on this origin; with none
 * yet, it asks to be let in, and whoever may issue credentials for the site approves that once.
 */
import { DBA } from '/sdk/dba.js';
import { h, replace, notice, dl } from './html.js';
import { labeled, withHelp, buttonHelp } from './help.js';
import { errorNotice } from './errors.js';

/** A name people can recognize on the approval page. */
function browserName() {
  const ua = navigator.userAgent;
  const browser = /Edg\//.test(ua) ? 'Edge' : /Firefox\//.test(ua) ? 'Firefox' : /Chrome\//.test(ua) ? 'Chrome' : /Safari\//.test(ua) ? 'Safari' : 'Browser';
  const system = /iPhone/.test(ua) ? 'iPhone' : /iPad/.test(ua) ? 'iPad' : /Android/.test(ua) ? 'Android' : /Mac/.test(ua) ? 'Mac' : /Windows/.test(ua) ? 'Windows' : /Linux/.test(ua) ? 'Linux' : 'this computer';
  return `${browser} on ${system}`;
}

/** The page for `client` (its audience record). `follow` leaves for a web address. */
export async function deviceConsent(client, { request, root, follow }) {
  const dba = new DBA({ origin: location.origin, name: `site:${client.name}` });
  const out = h('div', { id: 'device-status', 'aria-live': 'polite' });
  const refuse = () => {
    const back = new URL(request.redirect_uri);
    back.searchParams.set('error', 'access_denied');
    if (request.state !== undefined) back.searchParams.set('state', request.state);
    follow(back.href);
  };
  const cancel = h('button', { type: 'button', class: 'secondary', id: 'deny', onclick: refuse }, 'Cancel');
  const cancelHelp = `Sends you back to ${client.name} without signing in; it is told you declined.`;
  const returning = h('p', { class: 'small muted' }, 'You will return to ', h('span', { class: 'mono' }, new URL(request.redirect_uri).origin), '.');
  const panel = (...children) => replace(root, h('div', { class: 'panel' },
    h('h2', { id: 'client-name' }, client.name), client.description ? h('p', { id: 'client-description' }, client.description) : null, ...children), out);

  async function signIn(button) {
    button.disabled = true;
    try {
      const { client_id, redirect_uri, response_type, scope, state, nonce, code_challenge, code_challenge_method, acr_values } = request;
      const result = await dba.api('/api/v1/device-sign-in', { method: 'POST', auth: true, body: { client_id, redirect_uri, response_type, scope, state, nonce, code_challenge, code_challenge_method, acr_values } });
      if (result.redirect) {
        replace(out, notice('info', result.denied ? 'Not allowed; returning to the site…' : 'Returning to the site…'));
        return follow(result.redirect);
      }
      const { approve_url, retry_after = 2 } = result.gate_request;
      const link = approve_url && /^https?:/.test(approve_url) ? h('a', { href: approve_url, target: '_blank', rel: 'noopener' }, 'this approval link') : null;
      replace(out, h('div', { class: 'panel', id: 'sign-in-gate' }, h('h3', {}, 'Waiting for approval'),
        h('p', {}, 'Whoever let this device in asked to approve each sign-in. They have been told', link ? [', and can also use ', link] : null, '. This page goes on by itself.')));
      setTimeout(() => signIn(button), Math.max(1, retry_after) * 1000);
    } catch (error) {
      button.disabled = false;
      if (error.code === 'revoked' || error.code === 'wrong_audience') { replace(out, notice('warn', 'This browser’s permission was withdrawn. You can ask to be let in again.')); ask(); }
      else replace(out, errorNotice(error));
    }
  }

  function ready() {
    const allow = h('button', { type: 'button', id: 'allow' }, `Sign in to ${client.name}`);
    allow.addEventListener('click', () => signIn(allow));
    panel(
      h('p', {}, `${client.name} signs devices in: to it, this browser is the user, not you or your devicebasedauth.org account.`),
      h('h3', {}, 'It will receive'),
      dl([['This browser', [h('span', { id: 'shared-device' }, dba.payload.device?.name || 'unnamed device'), h('span', { class: 'muted small' }, ' under an id only this site sees')]],
        ['Let in by', h('span', { class: 'mono', id: 'shared-account' }, dba.payload.acct)], ['Credential', h('span', { class: 'mono' }, dba.payload.cid)]]),
      returning, h('div', { class: 'actions' }, allow, cancel),
      buttonHelp([[allow, `Sends you back to ${client.name} with this browser signed in. The site pays for the sign-in, not you. What it receives cannot be taken back from here.`], [cancel, cancelHelp]]));
  }

  function ask() {
    const name = h('input', { name: 'device-name', maxlength: 64, required: true, value: browserName(), autocomplete: 'off' });
    const send = h('button', { type: 'submit', id: 'ask' }, 'Ask to be let in');
    const form = h('form', { class: 'stack' },
      labeled('Name for this browser', name, 'What the person who approves will see, and what the site is told. Make it one they will recognize, such as “Ann’s laptop”.'),
      h('div', { class: 'actions' }, send, cancel),
      buttonHelp([[send, `Makes a key that stays in this browser and gives you a link. Whoever may let devices into ${client.name}, perhaps you, opens it and approves. You are asked once; after that this browser signs in by itself.`], [cancel, cancelHelp]]));
    form.addEventListener('submit', async event => {
      event.preventDefault(); send.disabled = true;
      try {
        await dba.enroll({ aud: [client.name], grants: [{ actions: [`${client.namespace}:sign-in`] }], device: { name: name.value.trim() || browserName(), kind: 'browser' } }, {
          popup: false,
          onApprovalUrl: url => {
            const copy = h('button', { type: 'button', class: 'secondary', onclick: () => navigator.clipboard.writeText(url).then(() => { copy.textContent = 'Copied'; }) }, 'Copy the link');
            replace(out, h('div', { class: 'panel', id: 'approval' }, h('h3', {}, 'Waiting to be let in'),
              h('p', {}, 'Send this link to someone who may let devices in, or ', h('a', { href: url, target: '_blank', rel: 'noopener', id: 'approval-link' }, 'open it yourself'), ' if that is you. Leave this page open: it goes on when they approve.'),
              h('p', { class: 'mono small' }, url), h('div', { class: 'actions' }, withHelp(copy, 'Puts the link on the clipboard, so you can send it. It works for 15 minutes.'))));
          }
        });
        replace(out, notice('success', 'This browser was let in.')); ready();
      } catch (error) { send.disabled = false; replace(out, error.code === 'denied' ? notice('error', 'The request was not approved.') : errorNotice(error)); }
    });
    panel(h('p', {}, `${client.name} signs devices in, and this browser has not been let in yet.`), returning, form);
  }

  if (await dba.ready().catch(() => false)) ready(); else ask();
}

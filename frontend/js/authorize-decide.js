/**
 * What every consent page shares (authorize.js): the request it was opened with, and the decision:
 * confirm it is you, allow or deny, wait for gates or a timed connection, then return to the asker.
 */
import { api } from './api.js';
import { h, $, replace, badge, notice } from './html.js';
import { b64u, unb64u } from '/lib/verify/index.js';
import { labeled, withHelp, buttonHelp } from './help.js';
import { reverifyNotice } from './dashboard-reverify.js';
import { errorNotice } from './errors.js';
import { reportable } from './report-offer.js';
import { watchReadiness, confirmationStep, confirmedText, stepsPanel } from './readiness.js';
import { wordsNote } from './word-code.js';

const PARAMS = ['client_id', 'redirect_uri', 'response_type', 'scope', 'state', 'nonce', 'code_challenge', 'code_challenge_method', 'resource', 'acr_values', 'sub', 'claims', 'id_token_hint', 'prompt'];

export const SCOPE_TEXT = {
  openid: 'Your devicebasedauth.org account id',
  profile: 'A name, if you give one below',
  email: 'Your verified email address, if you allow it below',
  github: 'Your GitHub login, if you allow it below',
  device: 'Which device you signed in with (device id, credential id and device name), when you use one'
};

export const root = $('#authorize-root');

export const query = new URLSearchParams(location.search);

export const request = Object.fromEntries(PARAMS.filter(p => query.has(p)).map(p => [p, query.get(p)]));

const seconds = n => n % 60 === 0 ? `${n / 60} minute${n === 60 ? '' : 's'}` : `${n} seconds`;

/** A refusal, with the offer to report it beside it when this server takes reports. */
export const refused = error => reportable(errorNotice(error), error);

export const refusedBecause = (why, error) => replace(root, reportable(notice('error', why), error));

let waiting = null;

/**
 * The sign-in waits for its gates (task B7): show the request's number (the approver types it),
 * offer this page's own answers (an authenticator code or a security key) for entries that deny
 * on timeout, and ask again until the server returns where to go.
 */
function showWaiting(gateRequest, out, decide) {
  const factors = gateRequest.factors?.entries || [];
  const inline = gateRequest.entries.map((entry, index) => {
    if (entry.outcome || entry.on_timeout === 'allow') return null;
    return (factors[index]?.gates || []).filter(g => g.kind === 'totp' || g.kind === 'webauthn').map(g => inlineFactor(gateRequest, index, g));
  });
  replace(out, h('div', { class: 'panel', id: 'sign-in-gate' },
    h('h3', {}, 'Waiting for approval'),
    h('p', {}, 'Your sign-in needs approval. Request number ', h('strong', { class: 'mono', id: 'gate-number' }, gateRequest.number), ' — check that the approver sees the same number.'), wordsNote(gateRequest),
    h('ul', {}, gateRequest.entries.map(entry => h('li', {},
      entry.outcome ? badge(entry.outcome === 'allow' ? 'approved' : 'denied', entry.outcome === 'allow' ? 'approved' : 'denied') : badge('pending', 'waiting'), ' ',
      entry.on_timeout === 'allow' ? `allowed if nobody answers within ${seconds(entry.timeout_s)}` : `denied if nobody answers within ${seconds(entry.timeout_s)}`))),
    inline.flat().filter(Boolean).length ? [h('h4', {}, 'Or answer here'), inline] : null,
    gateRequest.approve_url ? h('p', { class: 'small muted' }, 'Approvers with an authenticator app or security key can also use the link sent to your browsers.') : null));
  clearTimeout(waiting);
  waiting = setTimeout(() => decide(true, true), Math.max(1, gateRequest.retry_after || 2) * 1000);
}

function inlineFactor(gateRequest, entry, gate) {
  const status = h('div', {});
  const send = async proof => {
    try { await api(`/api/v1/gate-requests/${encodeURIComponent(gateRequest.id)}/answer`, { method: 'POST', body: { entry, gate: gate.id, decision: 'allow', number: gateRequest.number, ...proof } }); replace(status, notice('success', 'Approved; signing you in…')); }
    catch (error) { replace(status, errorNotice(error)); }
  };
  if (gate.kind === 'totp') {
    const input = h('input', { name: 'code', inputmode: 'numeric', autocomplete: 'one-time-code', maxlength: 6, 'aria-label': `Code from ${gate.label || 'the authenticator app'}` });
    const form = h('form', { class: 'row' },
      labeled(`Code from “${gate.label || 'authenticator app'}”`, input, 'The 6-digit code this authenticator app shows now. Each code works once.'),
      h('div', { class: 'actions' }, withHelp(h('button', { type: 'submit' }, 'Approve with code'), 'Approves this sign-in yourself, with the code, instead of waiting for someone else to answer.')));
    form.addEventListener('submit', event => { event.preventDefault(); send({ totp: { code: input.value.trim() } }); });
    return h('div', {}, form, status);
  }
  const key = async () => {
    try {
      const text = `dba-gate-answer\n${gateRequest.id}\n${entry}\nallow\n${gateRequest.factors.salt}`;
      const challenge = new Uint8Array(await crypto.subtle.digest('SHA-256', new TextEncoder().encode(text)));
      const a = await navigator.credentials.get({ publicKey: { challenge, rpId: gateRequest.factors.rp_id, allowCredentials: [{ type: 'public-key', id: unb64u(gate.credential_id) }], userVerification: gate.user_verification === 'required' ? 'required' : 'preferred' } });
      await send({ webauthn: { credential_id: b64u(new Uint8Array(a.rawId)), clientDataJSON: b64u(new Uint8Array(a.response.clientDataJSON)), authenticatorData: b64u(new Uint8Array(a.response.authenticatorData)), signature: b64u(new Uint8Array(a.response.signature)) } });
    } catch (error) { replace(status, (error.name === 'NotAllowedError' ? notice('error', 'The security key did not answer.') : errorNotice(error))); }
  };
  return h('div', {}, withHelp(h('button', { type: 'button', onclick: key }, `Approve with “${gate.label || 'security key'}”`),
    'Asks this security key, which must be with you now, to approve this sign-in, instead of waiting for someone else to answer.'), status);
}

/** Never follow anything but a web address, whatever the server says (a javascript: URL would run on this origin). */
export function follow(redirect) {
  const next = new URL(redirect);
  if (next.protocol !== 'https:' && next.protocol !== 'http:') throw Object.assign(new Error('The app\'s return address is not a web address'), { code: 'invalid_redirect_uri' });
  location.assign(next.href);
}

/** Binds this page's round-trip nonces to it (a sign-in latency rule, done/signin_latency.md). */
const rttKey = Array.from(crypto.getRandomValues(new Uint8Array(16)), b => b.toString(16).padStart(2, '0')).join('');

/**
 * A sign-in the account's latency rule times (401 use_rtt_nonce): take the samples it still
 * wants at once, each a round trip to /api/v1/rtt, and give back the nonce /oauth/authorize
 * reads the best time from. Nothing renders between them, so each is one network round trip.
 */
async function timeRoundTrips(challenge, out) {
  replace(out, notice('info', 'Checking your connection to devicebasedauth.org…'));
  let nonce = challenge.rtt_nonce;
  for (let left = challenge.rtt?.samples_left ?? 1; left > 1; left--) {
    nonce = (await api('/api/v1/rtt', { method: 'POST', body: { key: rttKey, nonce }, auth: false })).nonce;
  }
  return { rtt_key: rttKey, rtt_nonce: nonce };
}

/** Allow or deny, then follow the redirect the server returns. */
export function decider(out, extra = () => ({}), answered = () => {}) {
  const decide = async (approve, again = false) => {
    if (!again) for (const b of root.querySelectorAll('button')) b.disabled = true;
    try {
      const post = timing => api('/oauth/authorize', { method: 'POST', body: { ...request, ...(approve ? extra() : {}), approve, rtt_key: rttKey, ...timing } });
      let result;
      try { result = await post({}); }
      catch (error) {
        // Timed once: a second challenge means the samples came too late (a stale nonce).
        if (error.code !== 'use_rtt_nonce') throw error;
        result = await post(await timeRoundTrips(error.details, out));
      }
      if (result.pending) { showWaiting(result.gate_request, out, decide); return; }
      clearTimeout(waiting);
      if (approve) answered(result.denied);
      replace(out, notice('info', approve ? (result.denied ? 'Not approved; returning to the app…' : 'Returning to the app…') : 'Returning without access…'));
      follow(result.redirect);
    } catch (error) {
      replace(out, error.code === 'reverification_required'
        ? reverifyNotice({ what: 'Allowing this needs a sign-in or confirmation from the last 10 minutes.', retry: () => decide(approve) })
        : refused(error));
      for (const b of root.querySelectorAll('button')) b.disabled = false;
    }
  };
  return decide;
}

/** An app, or a site with prompt=login, needs a recent confirmation: ask for it before the decision (^approve-readiness). */
export function confirmFirst(box, why) {
  const allow = $('#allow'); const waitingText = $('#approve-waiting');
  watchReadiness(box, {
    load: async () => { const confirmation = await api('/api/v1/session/confirmation'); return { ready: confirmation.status === 'confirmed', confirmation }; },
    draw: ({ ready, confirmation }, refresh) => {
      if (!ready) return stepsPanel('Before you can allow this', [['Confirm it is you', h('p', {}, why), confirmationStep(confirmation, { refresh, link: true })]]);
      const until = confirmedText(confirmation);
      return until ? notice('success', h('span', { id: 'readiness-done' }, `Ready to decide. ${until}`)) : null;
    },
    onReady: now => { allow.hidden = !now; waitingText.hidden = now; }
  }).refresh();
}

/** The allow and cancel buttons, each with what pressing it does. */
export function choice(allow, allowHelp, cancel, cancelHelp) {
  return [h('div', { class: 'actions' }, allow, cancel), buttonHelp([[allow, allowHelp], [cancel, cancelHelp]])];
}

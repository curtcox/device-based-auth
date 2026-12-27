/**
 * The dashboard's sign-in gate (task B7): a new sign-in waits on this page until a gate confirms
 * it, or a recovery code opens it.
 */
import { api } from './api.js';
import { h, replace, notice } from './html.js';
import { state, flash, errorBox, refreshStrip, render, flashError } from './dashboard.js';
import { pageIntro, labeled, withHelp } from './help.js';
import { wordsNote } from './word-code.js';

/** Page shown while the sign-in gate holds this session: polls it, takes TOTP codes and recovery codes. */
export async function lockView(current) {
  const out = h('div', { id: 'lock-status' });
  const seconds = n => n % 60 === 0 ? `${n / 60} minute${n === 60 ? '' : 's'}` : `${n} seconds`;
  const confirm = async answer => {
    let result;
    try { result = await api('/api/v1/session/confirm', { method: 'POST', body: answer || {} }); } catch (error) { if (answer) flashError(error); else replace(out, errorBox(error)); return; }
    if (!current()) return;
    if (result.status === 'confirmed') { clearInterval(state.pollTimer); state.pollTimer = null; flash('success', 'Sign-in confirmed.'); await refreshStrip(); await render(); return; }
    if (result.status === 'denied') { clearInterval(state.pollTimer); replace(out, notice('error', 'This sign-in was refused. Sign out, or use a recovery code.')); return; }
    const req = result.gate_request; const factors = req.factors?.entries || [];
    // Polls change nothing on the page while the request still waits (a half-typed code stays).
    const shape = JSON.stringify([req.id, req.entries.map(e => e.outcome)]);
    if (shape === shown && !answer) return;
    shown = shape;
    replace(out,
      h('p', {}, 'Request number ', h('strong', { class: 'mono', id: 'lock-number' }, req.number), ' — the approver types this number.'), wordsNote(req),
      h('ul', {}, req.entries.map(e => h('li', {}, e.on_timeout === 'allow' ? `allowed if nobody answers within ${seconds(e.timeout_s)}` : `denied if nobody answers within ${seconds(e.timeout_s)}`))),
      req.entries.map((e, i) => e.outcome || e.on_timeout === 'allow' ? null : (factors[i]?.gates || []).filter(g => g.kind === 'totp').map(g => {
        const input = h('input', { inputmode: 'numeric', maxlength: 6, autocomplete: 'one-time-code', 'aria-label': `Code from ${g.label}` });
        const form = h('form', { class: 'row' }, labeled(`Code from “${g.label}”`, input, `The 6-digit code the authenticator app “${g.label}” shows now.`),
          h('div', { class: 'actions' }, withHelp(h('button', { type: 'submit' }, 'Confirm with code'), 'Checks the code; if it is right, this sign-in opens.')));
        form.addEventListener('submit', event => { event.preventDefault(); confirm({ entry: i, gate: g.id, totp: { code: input.value.trim() } }); });
        return form;
      })));
    if (!state.pollTimer) state.pollTimer = setInterval(() => { if (current()) confirm(); else clearInterval(state.pollTimer); }, Math.max(2, req.retry_after || 2) * 1000);
  };
  let shown = null;
  const code = h('input', { name: 'recovery', autocomplete: 'off', 'aria-label': 'Recovery code', placeholder: 'XXXX-XXXX-XXXX' });
  const recover = h('form', { class: 'row', id: 'recovery-form' },
    labeled('Recovery code', code, 'One of the recovery codes you saved when you made them. Each code works only once.'),
    h('div', { class: 'actions' }, withHelp(h('button', { type: 'submit', class: 'secondary' }, 'Use recovery code'), 'Opens this sign-in without the gate and uses up that code. Make new codes soon afterwards.')));
  recover.addEventListener('submit', async event => {
    event.preventDefault();
    try { const r = await api('/api/v1/session/recover', { method: 'POST', body: { code: code.value.trim() } }); flash('warn', `Opened with a recovery code; ${r.recovery_codes_left} left. Make new ones soon.`); await refreshStrip(); await render(); }
    catch (error) { flashError(error); }
  });
  await confirm();
  return [
    h('h1', {}, 'Confirm this sign-in'),
    pageIntro({
      what: 'Confirm this new dashboard sign-in: approve it on one of your gates, type a code from your authenticator app, or use a recovery code.',
      why: 'Your account asks a gate to confirm every dashboard sign-in, so a stolen Google or GitHub sign-in alone cannot open it. Until a gate does, you can only revoke credentials (the panic button always works).',
      more: [
        'This page checks for an answer every few seconds. Where you approve elsewhere, the approver types the request number shown below, so you know it is this sign-in. Each line below says what happens if nobody answers in time.',
        h('p', {}, 'Read more in ', h('a', { href: '/docs/concepts/gate.html' }, 'Gate'), '.')
      ]
    }),
    out,
    state.config.circles ? h('p', {}, h('a', { href: '#circle' }, 'Stop circle sharing or start an announced 24-hour exit')) : null,
    h('h2', {}, 'Lost your gate?'),
    recover,
    h('p', {}, h('a', { href: '#panic', class: 'danger-link' }, 'Revoke everything'))
  ];
}

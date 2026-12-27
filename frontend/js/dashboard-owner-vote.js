/** The owner's own vote on a request that waits for a circle counting it (^mp-owner-vote): signed here by a passkey or security key. */
import { api } from './api.js';
import { h } from './html.js';
import { enc, flash, flashError } from './dashboard.js';
import { describe } from './help.js';
import { signAnswer } from './passkey.js';

export const VOTE_HELP = ['Vote for, Vote against', 'your own vote as one of your circle\'s approvers. Your browser asks for a passkey or security key of your account, with its PIN, fingerprint or face check: being signed in is not enough. Not from the device that asks, which may only vote against. A vote against counts like anyone else\'s refusal.'];

async function vote(request, entry, gate, decision) {
  try {
    const { webauthn } = await signAnswer(request, { entry, gates: request.factors.passkeys, decision });
    const answered = await api(`/api/v1/gate-requests/${enc(request.id)}/answer`, { method: 'POST', body: { entry, gate, decision, webauthn } });
    flash('success', answered.status === 'denied' ? 'Denied.' : answered.status === 'allowed' ? 'Approved: yours was the last approval needed.' : 'Your vote is recorded; the others and any mandatory wait still decide.');
  } catch (error) { flashError(error); }
}

/** The buttons for the owner's vote on one entry, or null where it does not count or was given. `done` runs after a vote. */
export function ownerVote(request, entry, index, help, done) {
  const slot = entry.gates.find(g => g.owner_votes);
  if (!slot || !request.factors) return null;
  const mine = (list = []) => list.some(m => m.owner);
  if (mine(slot.refusals)) return h('div', { class: 'muted' }, 'You voted against.');
  if (!request.factors.passkeys.length) return h('div', { class: 'muted' }, 'Your own vote counts here, but needs a passkey or security key: add one under ', h('a', { href: '#gates' }, 'Gates'), '.');
  const button = (decision, text, kind) => describe(h('button', { type: 'button', class: kind, onclick: async () => { await vote(request, index, slot.id, decision); await done(); } }, text), help);
  return h('div', {}, mine(slot.approvals) ? h('div', { class: 'muted' }, 'You voted for.') : null,
    h('div', { class: 'actions' }, mine(slot.approvals) ? null : button('allow', 'Vote for', 'small'), button('deny', 'Vote against', 'secondary small')));
}

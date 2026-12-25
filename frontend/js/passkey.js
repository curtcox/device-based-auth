/** Answering a gate request with a passkey or security key: the approval page (gate.js), and adding or moving a device (pair-add.js, move-account.js). */
import { api } from './api.js';
import { b64u, unb64u } from '/lib/verify/index.js';

/** The challenge a security key signs for one answer (mirrors src/services/webauthn.js). */
async function challengeFor({ id, factors }, entry, decision) {
  const text = `dba-gate-answer\n${id}\n${entry}\n${decision}\n${factors.salt}`;
  return new Uint8Array(await crypto.subtle.digest('SHA-256', new TextEncoder().encode(text)));
}

/**
 * Ask for one of the keys in `gates` and sign the answer. Rejects with a plain message when the
 * person cancels or the key does not answer.
 * @param {{ id: string, factors: any }} request the gate request
 * @returns {Promise<{ gate: string, webauthn: object }>} which gate answered, and its proof
 */
export async function signAnswer(request, { entry = 0, gates, decision = 'allow' }) {
  if (!window.PublicKeyCredential) throw new Error('This browser cannot use passkeys or security keys.');
  let assertion;
  try {
    assertion = await navigator.credentials.get({ publicKey: {
      challenge: await challengeFor(request, entry, decision), rpId: request.factors.rp_id, timeout: 120000,
      allowCredentials: gates.map(gate => ({ type: 'public-key', id: unb64u(gate.credential_id) })), userVerification: gates.some(gate => gate.user_verification === 'required') ? 'required' : 'preferred'
    } });
  } catch (error) {
    if (error.name === 'NotAllowedError') throw new Error('The security key did not answer (cancelled or timed out).', { cause: error });
    throw error;
  }
  const r = assertion.response; const text = buffer => b64u(new Uint8Array(buffer));
  const credential_id = text(assertion.rawId);
  return { gate: gates.find(gate => gate.credential_id === credential_id).id, webauthn: { credential_id, clientDataJSON: text(r.clientDataJSON), authenticatorData: text(r.authenticatorData), signature: text(r.signature) } };
}

/** Can this browser ask for the account's passkey right here? `confirmation` is GET /api/v1/session/confirmation's answer. */
export const passkeyHere = confirmation => confirmation?.status === 'ask_gate' && !!window.PublicKeyCredential && confirmation.gates.some(gate => gate.kind === 'webauthn');

/** Confirm it is you with the passkey, without leaving the page: what it is for was shown first, so one touch is enough. */
export async function confirmWithPasskey() {
  const asked = await api('/api/v1/session/reverify', { method: 'POST', body: {} });
  if (asked.status === 'reverified') return;
  const gates = (asked.gate_request?.factors?.entries?.[0]?.gates || []).filter(gate => gate.kind === 'webauthn');
  if (!gates.length) throw new Error('No passkey answered. Confirm another way, then try again.');
  await api('/api/v1/session/reverify', { method: 'POST', body: await signAnswer(asked.gate_request, { gates }) });
}

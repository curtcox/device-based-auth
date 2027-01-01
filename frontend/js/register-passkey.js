import { b64u, unb64u } from '/lib/verify/index.js';
import { rememberPasskey } from './accounts-here.js';

/**
 * Register a WebAuthn gate using the caller's signed-in API transport.
 * @param {Function} call send an authenticated JSON request
 * @param {{label: string, user_verification: 'preferred'|'required', delayed?: boolean}} options
 *   delayed: a first passkey that waits 72 hours, for a browser nothing else can confirm
 * @returns {Promise<object>} the gate as it is once registered (state `active`, or `waiting`)
 */
export async function registerPasskey(call, options) {
  assertPasskeys();
  return finishPasskey(call, await call('/api/v1/gates', { method: 'POST', body: { kind: 'webauthn', ...options } }));
}

/** Throw when this browser has no passkeys: better before anything is made than after. */
export function assertPasskeys() {
  if (!window.PublicKeyCredential) throw new Error('This browser cannot use passkeys or security keys.');
}

/** Register the key for a pending WebAuthn gate this browser was given the `setup` of. */
export async function finishPasskey(call, gate) {
  const publicKey = gate.setup.public_key;
  const credential = await navigator.credentials.create({
    publicKey: {
      ...publicKey,
      challenge: unb64u(publicKey.challenge),
      user: { ...publicKey.user, id: unb64u(publicKey.user.id) },
      excludeCredentials: publicKey.excludeCredentials.map(c => ({ ...c, id: unb64u(c.id) }))
    }
  });
  const { clientDataJSON, attestationObject } = credential.response;
  const registered = await call(`/api/v1/gates/${encodeURIComponent(gate.id)}/activate`, {
    method: 'POST',
    body: { registration: {
      clientDataJSON: b64u(new Uint8Array(clientDataJSON)),
      attestationObject: b64u(new Uint8Array(attestationObject))
    } }
  });
  rememberPasskey(gate.id);
  return { ...gate, ...registered };
}

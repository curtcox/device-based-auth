/**
 * The owner's own vote (^mp-owner-vote): in a circle with `owner_votes`, the account that asks is
 * one of the `n`, by one of its own passkeys or security keys with user verification. A signed-in
 * browser alone, an authenticator code or a device key is not enough: whoever holds the phone that
 * asks may have all of those.
 */
import { assert } from '../utils/errors.js';
import { rpIdFor } from '../services/webauthn.js';
import { gateActive } from './gates.js';

// What the owner may vote on. Not a sign-in, a recovery or a change of the account's own settings
// and gates: there it is in doubt who the owner is, so only the others count.
const VOTED_ON = new Set(['authorize', 'confirm']);

/** Whether the owner's vote counts for a request with this purpose in this gate. */
export const ownerMayVote = (gate, purpose) => gate.kind === 'circle' && gate.owner_votes === true && VOTED_ON.has(purpose);

const isPasskey = gate => gate.kind === 'webauthn' && gateActive(gate) && !!gate.credential;

/** The account's own passkey that signed this vote; refuses one that does not say which. */
export async function votingPasskey(tx, proof) {
  const id = proof?.webauthn?.credential_id;
  const passkey = id && [...(await tx.list({ prefix: 'gate:' })).values()].find(g => isPasskey(g) && g.credential.credential_id === id);
  assert(passkey, 'owner_vote_needs_passkey', 'Your own vote needs one of your account\'s passkeys or security keys, with its PIN, fingerprint or face check', 403);
  return passkey;
}

/** What the owner's dashboard needs to sign a vote on this request, or null where none is wanted. */
export async function ownerVoteView(storage, req, env) {
  if (req.outcome || !req.entries.some(e => e.gates.some(g => g.owner_votes))) return null;
  const passkeys = [...(await storage.list({ prefix: 'gate:' })).values()].filter(isPasskey);
  return { rp_id: rpIdFor(env.APP_ORIGIN), salt: req.salt, passkeys: passkeys.map(g => ({ id: g.id, label: g.label, credential_id: g.credential.credential_id, user_verification: 'required' })) };
}

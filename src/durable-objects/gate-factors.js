/**
 * Factor gates: checking a code, a security key or a digital credential given on the approval page
 * (gates of FACTOR_KINDS), and what that page needs to ask for one. Who may answer which gate of a
 * request, and what an answer does, is gate-requests.js.
 */
import { assert, ApiError } from '../utils/errors.js';
import { unseal } from '../services/sealing.js';
import { matchStep } from '../services/totp.js';
import { verifyAssertion, answerChallenge, rpIdFor, WebAuthnError } from '../services/webauthn.js';
import { verifyDigitalCredential, digitalCredentialRequest, DigitalCredentialError } from '../services/digital-credentials.js';
import { gateKey, loadGates } from './gates.js';
import { MINUTE } from '../utils/time.js';

/** Wrong codes or assertions per gate per 15 minutes before it refuses for a while (guessing). */
const FACTOR_FAILURES = 5;

/** Check a TOTP code, security-key assertion, or digital-credential presentation for one answer. */
export async function checkFactor(tx, gate, { req, index, decision, proof, requireUV = gate.user_verification === 'required' }, now, { env, account, failures }) {
  const key = `${gate.id}`;
  const recent = (failures?.get(key) || []).filter(at => at > now - 15 * MINUTE);
  assert(recent.length < FACTOR_FAILURES, 'too_many_attempts', 'Too many wrong answers for this gate; wait 15 minutes', 429);
  const wrong = (code, message) => { failures?.set(key, [...recent, now]); throw new ApiError(403, code, message); };
  if (gate.kind === 'totp') {
    // Each step is accepted once per gate: a code seen once (by a shoulder, a proxy) is spent.
    const step = await matchStep(await unseal(env, { account, gateId: gate.id }, gate.secret), String(proof?.totp?.code ?? ''), now, gate.last_step ?? -1);
    if (step === null) wrong('invalid_code', 'That code is not right, or was already used');
    gate.last_step = step;
    await tx.put(gateKey(gate.id), gate);
    return null;
  }
  if (gate.kind === 'digital_credential') {
    try {
      return await verifyDigitalCredential(proof?.digital_credential, { gate, requestId: req.id, entry: index, decision, salt: req.salt, origin: env.APP_ORIGIN, env, now });
    } catch (error) { if (error instanceof DigitalCredentialError) wrong('invalid_digital_credential', error.message); throw error; }
  }
  const challenge = await answerChallenge({ requestId: req.id, entry: index, decision, salt: req.salt });
  try {
    const result = await verifyAssertion(proof?.webauthn, { challenge, origin: env.APP_ORIGIN, rpId: rpIdFor(env.APP_ORIGIN), credential: gate.credential, requireUV });
    gate.credential.sign_count = result.sign_count;
  } catch (error) { if (error instanceof WebAuthnError) wrong('invalid_webauthn', error.message); throw error; }
  await tx.put(gateKey(gate.id), gate);
  return null;
}

/** What the approval page needs to offer factors: per entry, its security keys, digital-credential requests and challenge salt. */
export async function factorView(tx, req, env) {
  const gates = await loadGates(tx, req.entries.flatMap(e => e.gates.map(g => g.id)));
  const entries = await Promise.all(req.entries.map(async (e, entryIndex) => ({
    gates: await Promise.all(e.gates.filter(g => g.state !== 'deleted').map(async g => {
      const gate = gates.get(g.id);
      if (gate?.kind === 'digital_credential') {
        const allow = await digitalCredentialRequest({ gate, requestId: req.id, entry: entryIndex, decision: 'allow', salt: req.salt, origin: env.APP_ORIGIN });
        const deny = await digitalCredentialRequest({ gate, requestId: req.id, entry: entryIndex, decision: 'deny', salt: req.salt, origin: env.APP_ORIGIN });
        return { id: g.id, kind: g.kind, label: gate.label, doctype: gate.doctype, namespace: gate.namespace, claims: gate.claims, requests: { allow, deny } };
      }
      return { id: g.id, kind: g.kind, label: gate?.label ?? (g.id === 'owner' ? 'Account owner' : null), ...(gate?.kind === 'webauthn' && gate.credential ? { credential_id: gate.credential.credential_id, user_verification: gate.user_verification } : {}) };
    }))
  })));
  return { rp_id: rpIdFor(env.APP_ORIGIN), salt: req.salt, entries };
}

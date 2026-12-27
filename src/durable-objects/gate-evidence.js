/** Evidence a webhook gate attaches to its answer (^mp-gate-evidence, spec/events.md §6): checked for form, never judged. */
import { ApiError, assert } from '../utils/errors.js';
import { sha256b64u } from '../../packages/verify/src/jose.js';
import { GATE_EVIDENCE_LIMITS, verifyGateEvidence } from '../../packages/verify/src/gate-evidence.js';

/**
 * Refuse an answer with evidence that is not about `request` or not signed by the gate's own key.
 * @param {unknown} evidence the answer's `evidence`, or undefined when it has none
 * @param {{ publicJwk: object, request: string, now: number }} expected
 * @returns {Promise<string[] | undefined>} the evidence, or undefined when there is none
 */
export async function checkEvidence(evidence, { publicJwk, request, now }) {
  if (evidence === undefined) return undefined;
  assert(Array.isArray(evidence) && evidence.length >= 1 && evidence.length <= GATE_EVIDENCE_LIMITS.pieces && evidence.every(jws => typeof jws === 'string'), 'invalid_evidence', `evidence must list 1–${GATE_EVIDENCE_LIMITS.pieces} compact JWS`);
  for (const [i, jws] of evidence.entries()) {
    try { await verifyGateEvidence(jws, { publicJwk, request, now: Math.floor(now / 1000) }); }
    catch (error) { throw new ApiError(400, 'invalid_evidence', `evidence[${i}]: ${error.message}`); }
  }
  return evidence;
}

/** What the audit log keeps of it: the request, and the evidence with it, is deleted later. */
export const evidenceDigests = async evidence => evidence ? { evidence_sha256: await Promise.all(evidence.map(jws => sha256b64u(jws))) } : {};

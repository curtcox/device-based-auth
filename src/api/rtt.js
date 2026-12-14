import { assert, readJson } from '../utils/errors.js';
import { networkLocation } from '../../packages/verify/src/verifier.js';
import { checkSignInRtt, issueSignInRtt, RTT_KEY } from '../auth/dba-net.js';
import { SIGN_IN_RTT_SAMPLES } from './sign-in-gates.js';

/**
 * POST /api/v1/rtt { key, nonce } (done/signin_latency.md): one more round-trip sample for a
 * timed sign-in, without the account's object. The nonce (from 401 use_rtt_nonce or the last
 * call here) is checked against the page's key and this request's address, and the next one
 * carries the samples taken and the best time. It only ever measures; /oauth/authorize decides.
 */
export async function rttSample(request, env) {
  const body = await readJson(request, 1024);
  assert(RTT_KEY.test(body.key ?? '') && typeof body.nonce === 'string' && body.nonce.length <= 128, 'invalid_request', 'Send { key, nonce }: the key your page chose and the nonce it was given', 400);
  const peer = networkLocation(request)?.ip;
  const measured = await checkSignInRtt(env, { nonce: body.nonce, key: body.key, peer });
  assert(measured, 'rtt_nonce_invalid', 'That nonce is not one this server gave this page at this address in the last 10 seconds', 400);
  assert(measured.samples < SIGN_IN_RTT_SAMPLES, 'rtt_samples_taken', `A sign-in takes at most ${SIGN_IN_RTT_SAMPLES} samples: send this nonce to /oauth/authorize`, 400);
  return { nonce: await issueSignInRtt(env, { key: body.key, peer, samples: measured.samples, best_ms: measured.rtt_ms }), samples: measured.samples, rtt_ms: measured.rtt_ms };
}

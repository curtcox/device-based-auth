import { rpc } from '../utils/rpc.js';
import { randomId } from '../utils/ids.js';
import { activeSigner, issuerName } from './issuer.js';
import { signJws, decodeJws, verifyJws } from '../../packages/verify/src/jose.js';
import { parseIp } from '../../packages/verify/src/ip.js';

/** The check DBA posts to an address webhook, and the answer it must get back (spec/events.md §6a). */
export const ADDRESS_CHECK_TYP = 'dba-addrcheck+jwt';
export const ADDRESS_ANSWER_TYP = 'dba-addrcheck-answer+jwt';
/** No late answers: a webhook that has not answered within this denies (todo/network_constraints.md §5). */
export const ADDRESS_CHECK_TIMEOUT_MS = 3000;
/** An answer may be reused for at most this long. */
export const ADDRESS_CACHE_MAX_S = 300;
/** Webhooks asked per decision; any further one a grant names allows nothing. */
export const ADDRESS_CHECKS_PER_DECISION = 2;

// A grant the webhook could still pass fails on the address alone; the list and DNS reasons that
// follow address_not_allowed only say why the other sources did not match.
const ADDRESS_ONLY = /^(address_not_allowed|address_list_unavailable:|dns_unresolved:|dns_unvalidated:)/;

/** Does this per-grant result (evaluateGrants' `results[i]`) fail only on the address? */
export function failsOnAddressAlone(result) {
  const reasons = result?.reasons;
  return Array.isArray(reasons) && reasons.length > 0 && reasons.every(r => typeof r === 'string' && ADDRESS_ONLY.test(r));
}

/**
 * The address webhooks whose answer could change this decision: named by
 * `net.client.addresses.webhook` (peer address; `of: "origin"` needs a relay route, which
 * /authorize does not take) in a grant that, evaluated without them, fails on the address alone.
 * `results` are evaluateGrants' per-grant results.
 */
export function addressWebhooks(grants, results) {
  const ids = new Set();
  (Array.isArray(grants) ? grants : []).forEach((g, i) => {
    const a = g?.net?.client?.addresses;
    if (typeof a?.webhook === 'string' && a.of !== 'origin' && failsOnAddressAlone(results?.[i])) ids.add(a.webhook);
  });
  return [...ids].slice(0, ADDRESS_CHECKS_PER_DECISION);
}

/**
 * Ask the credential's account's address webhooks whether `addr` may act (B10 N6). Returns the
 * evaluator's `address_webhook` map, `{ gate_id: true }` for each one that allowed. Fails closed:
 * no answer in 3 s, an error, a bad signature, or an account that cannot pay for the check leaves
 * that gate out (not allowed). The account that owns the webhook pays `address_check` for each
 * question actually sent; answers are cached in its object for up to `cache_s` seconds.
 */
export async function resolveAddressWebhooks(env, payload, { results, action, audience, addr }) {
  const gates = addressWebhooks(payload.grants, results);
  if (!gates.length || typeof addr !== 'string' || addr.length > 64 || !parseIp(addr)) return {};
  const { answers, ask } = await rpc(env.ACCOUNTS, payload.acct, 'address-check-prepare', { gates, addr, audience });
  const out = Object.fromEntries(Object.entries(answers).filter(([, allow]) => allow === true).map(([id]) => [id, true]));
  if (!ask.length) return out;
  const asked = await Promise.all(ask.map(gate => askWebhook(env, gate, { payload, action, audience, addr })));
  const store = asked.filter(r => r.answered);
  for (const r of store) if (r.allow) out[r.id] = true;
  if (store.some(r => r.cache_s > 0)) await rpc(env.ACCOUNTS, payload.acct, 'address-check-store', { addr, results: store.filter(r => r.cache_s > 0).map(({ id, allow, cache_s }) => ({ id, allow, cache_s })) });
  return out;
}

/** Post one signed check and read its signed answer; { id, answered, allow, cache_s }. */
export async function askWebhook(env, gate, { payload, action, audience, addr }) {
  const signer = await activeSigner(env);
  const iat = Math.floor(Date.now() / 1000); const jti = randomId('adc', 16);
  const check = await signJws({ typ: ADDRESS_CHECK_TYP, kid: signer.kid }, {
    iss: issuerName(env), aud: gate.url, iat, exp: iat + 60, jti, type: 'address.check', gate: gate.id,
    addr, of: 'peer', account: payload.acct, cid: payload.cid, sub: payload.sub, audience, action
  }, signer.key);
  const none = { id: gate.id, answered: false, allow: false, cache_s: 0 };
  const fetcher = env.WEBHOOK_FETCH || fetch;
  let text;
  try {
    const response = await fetcher(gate.url, { method: 'POST', redirect: 'manual', headers: { 'Content-Type': 'application/jwt', Accept: 'application/jwt', 'User-Agent': 'devicebasedauth.org-address-check/1' }, body: check, signal: AbortSignal.timeout(ADDRESS_CHECK_TIMEOUT_MS) });
    if (response.status !== 200) { try { await response.body?.cancel(); } catch { /* ignore */ } return none; }
    text = (await response.text()).slice(0, 4097).trim();
  } catch { return none; }
  if (text.length > 4096) return none;
  try {
    const { header, payload: answer } = decodeJws(text, 4096);
    if (header.typ !== ADDRESS_ANSWER_TYP || header.alg !== 'ES256' || answer.jti !== jti || typeof answer.allow !== 'boolean') return none;
    if (!await verifyJws(text, gate.public_jwk, 4096)) return none;
    const cache_s = Number.isSafeInteger(answer.cache_s) && answer.cache_s > 0 ? Math.min(answer.cache_s, ADDRESS_CACHE_MAX_S) : 0;
    return { id: gate.id, answered: true, allow: answer.allow, cache_s };
  } catch { return none; }
}

/**
 * The model broker's operator payer (task B17 VX10 `balance`; todo/vendor_integrations.md VX10,
 * todo/anthropic_integration.md §11.2): a call the account pays from its µ$ balance while the
 * vendor bills devicebasedauth.org's own organization. No vendor key is stored: the operator's
 * organization trusts DBA's workload issuer for the subject `dba:operator:<vendor>`, exactly as a
 * user's link does (D24, D27, D33), configured by DBA_OPERATOR_PAYERS (JSON, per vendor, the link
 * target its adapter expects, e.g. {"anthropic":{"organization_id":"…","federation_rule_id":"fdrl_…"}}). Off unless the
 * `operator_payers` flag is on (it waits on the operator registrations D26, D29, D35).
 *
 * Money: before the call the account's object holds the most the call can cost (input bounded by
 * the request's bytes, or by the vendor's own token count when it carries inline images or
 * documents (operator-media.js, which adds operator_media to the fee), output by its max tokens)
 * besides broker_fee; afterwards the vendor's
 * reported usage is charged at ceil(1.64 × list cost) + operator_tokens and the rest released. A
 * call whose usage cannot be read (a stream cut short, a body without usage) is charged the hold.
 *
 * Claude (Anthropic API), OpenAI (Responses API, WIF at auth.openai.com) and Gemini (Vertex AI in
 * the operator's Google project) are served with text, tool, reasoning and inline media content;
 * what each family may send is services/operator-families.js, list prices OPERATOR_MODELS.
 */
import { assert } from '../utils/errors.js';
import { OPERATOR_MODELS } from '../utils/cost-policy.js';
import { operatorPrice } from '../utils/pricing.js';
import { flagEnabled } from '../providers/registry.js';
import { linkAdapter, linkOffered } from '../providers/links/index.js';
import { mintWorkloadJwt, operatorSubject } from './workload-issuer.js';
import { vendorFetch } from '../utils/vendor-fetch.js';
import { OPERATOR_FAMILIES } from './operator-families.js';
import { TOKEN_COUNTS } from './operator-media.js';
import { MINUTE } from '../utils/time.js';

/** Prompt tokens a call may add beyond its bytes (a tool-use system prompt and message framing). */
export const OPERATOR_OVERHEAD_TOKENS = 4096;

/** The payers this deployment offers for a family right now. */
export function operatorOffered(env, family) {
  const spec = OPERATOR_FAMILIES[family];
  if (!spec || !flagEnabled(env, 'operator_payers')) return false;
  const adapter = linkAdapter(spec.provider);
  return linkOffered(env, adapter) && Boolean(operatorTarget(env, spec.provider)) && spec.ready(operatorTarget(env, spec.provider));
}

function operatorTarget(env, provider) {
  try { const all = JSON.parse(env.DBA_OPERATOR_PAYERS || '{}'); return all && typeof all[provider] === 'object' ? all[provider] : null; } catch { return null; }
}

/**
 * Check an operator-paid request before anything is exchanged or charged; the number of inline
 * media items it carries (each call with one needs `operatorPromptTokens` for its hold).
 */
export function operatorCheck(env, family, model, body) {
  assert(operatorOffered(env, family), 'payer_not_available', 'Operator-paid calls are not offered for this model family yet; pay through your own provider link', 409, { payer: 'balance' });
  assert(Object.hasOwn(OPERATOR_MODELS[family] ?? {}, model), 'model_not_offered', `${model} is not offered operator-paid; use one of ${Object.keys(OPERATOR_MODELS[family] ?? {}).join(', ')}, or your own link`, 400, { models: Object.keys(OPERATOR_MODELS[family] ?? {}) });
  return OPERATOR_FAMILIES[family].check(body);
}

/**
 * The hold of a checked operator-paid request: the most it can cost (input at the dearer
 * cache-write rate, bounded by the bytes sent, or by `counted`, the vendor's token count, for a
 * call carrying media, plus overhead; output by its max tokens).
 */
export function operatorHold(env, family, model, body, maxTokens, counted) {
  const media = operatorCheck(env, family, model, body);
  assert(!media || (Number.isSafeInteger(counted) && counted >= 0), 'token_count_unavailable', 'A call carrying media needs the vendor\'s token count', 503);
  const prompt = (media ? counted : new TextEncoder().encode(JSON.stringify(body)).length) + OPERATOR_OVERHEAD_TOKENS;
  return operatorPrice(family, model, { input: 0, cache_write: prompt, cache_read: 0, output: maxTokens });
}

/**
 * The vendor's own count of a request's prompt tokens, from its free counting endpoint in the
 * operator's organization (`headers` are the call's own). Throws 503 token_count_unavailable,
 * before anything is charged, when the vendor cannot count it.
 */
export async function operatorPromptTokens(env, family, model, body, operator, headers) {
  const counting = TOKEN_COUNTS[family];
  let answer; let status = 0;
  try {
    const response = await vendorFetch(env)(counting.url(operator.target, model), { method: 'POST', redirect: 'manual', signal: AbortSignal.timeout(10_000), headers: { ...headers, 'Content-Type': 'application/json' }, body: JSON.stringify(counting.body(body)) });
    status = response.status;
    answer = response.ok ? await response.json() : undefined;
  } catch {
    answer = undefined;
  }
  // The vendor found the request itself invalid (a bad image, a PDF it cannot read): the caller's.
  assert(status !== 400 && status !== 413 && status !== 422, 'media_refused', `${operator.provider} refused to read this call's content, so it was not sent; nothing was charged`, 400, { vendor_status: status });
  const counted = counting.read(answer);
  assert(counted !== undefined, 'token_count_unavailable', `${operator.provider} could not count this call's tokens, so it was not sent; nothing was charged`, 503);
  return counted;
}

// Vendor tokens for the operator's own organization live only in this isolate's memory.
const tokens = new Map();

/** A vendor access token for the operator's organization, exchanged with DBA's workload issuer. */
export async function operatorToken(env, family, now = Date.now()) {
  const { provider, operation } = OPERATOR_FAMILIES[family];
  const cached = tokens.get(provider);
  const adapter = linkAdapter(provider);
  const target = adapter.cleanTarget({ target: operatorTarget(env, provider) });
  if (cached && cached.until - MINUTE > now) return { provider, target, access_token: cached.access_token };
  const link = { provider, kinds: [adapter.operations[operation].kind], operations: [operation], target };
  const jwt = await mintWorkloadJwt(env, { sub: operatorSubject(provider), aud: adapter.audience(link, env), alg: adapter.alg, now });
  let token;
  try { token = await adapter.exchange(jwt, link, { fetcher: vendorFetch(env), scope: adapter.operations[operation].scope, now }); }
  catch { assert(false, 'operator_unavailable', `devicebasedauth.org's own ${provider} organization refused or could not be reached; nothing was charged for tokens`, 503); }
  tokens.set(provider, { access_token: token.access_token, until: now + token.expires_in * 1000 });
  return { provider, target, access_token: token.access_token };
}

/** Forget cached operator tokens (tests). */
export function forgetOperatorTokens() { tokens.clear(); }

const whole = n => Number.isSafeInteger(n) && n >= 0;

/** The price of a reported usage, or null when the usage is missing or malformed. */
export function operatorCharge(family, model, rawUsage) {
  const usage = OPERATOR_FAMILIES[family].usage(rawUsage);
  if (!usage || !Object.values(usage).every(whole)) return null;
  return { amount: operatorPrice(family, model, usage), usage };
}

/** The usage of a complete JSON answer's text. */
export function usageOfJson(family, text) {
  try { return OPERATOR_FAMILIES[family].jsonUsage(JSON.parse(text)); } catch { return undefined; }
}

/** The body the vendor gets: the request plus the stable per-account id the vendor may see. */
export const operatorBody = (family, body, uid) => OPERATOR_FAMILIES[family].identify(body, uid);

/**
 * Pass a server-sent event stream through unchanged while reading its usage; `settle(rawUsage)` is
 * called once the stream ends (with undefined when no usage was seen).
 */
export function meterStream(family, body, settle) {
  const spec = OPERATOR_FAMILIES[family];
  const decoder = new TextDecoder();
  let buffer = ''; let usage;
  const read = line => {
    if (!line.startsWith('data:')) return;
    let event;
    try { event = JSON.parse(line.slice(5)); } catch { return; }
    const u = spec.eventUsage(event);
    if (u && typeof u === 'object') usage = { ...usage, ...Object.fromEntries(Object.entries(u).filter(([, v]) => v !== null && v !== undefined)) };
  };
  return body.pipeThrough(new TransformStream({
    transform(chunk, controller) {
      controller.enqueue(chunk);
      buffer += decoder.decode(chunk, { stream: true });
      const lines = buffer.split('\n');
      buffer = lines.pop() ?? '';
      if (buffer.length > 1_000_000) buffer = '';
      lines.forEach(l => read(l.trim()));
    },
    async flush() { read(buffer.trim()); await settle(usage); }
  }));
}

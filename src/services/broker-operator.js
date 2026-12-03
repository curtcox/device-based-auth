/**
 * The model broker's operator payer (STATUS B17 VX10 `balance`; todo/vendor_integrations.md VX10,
 * todo/anthropic_integration.md §11.2): a call the account pays from its µ$ balance while the
 * vendor bills devicebasedauth.org's own organization. No vendor key is stored: the operator's
 * organization trusts DBA's workload issuer for the subject `dba:operator:<vendor>`, exactly as a
 * user's link does (D24, D27, D33), configured by DBA_OPERATOR_PAYERS (JSON, per vendor, the link
 * target its adapter expects, e.g. {"anthropic":{"organization_id":"…"}}). Off unless the
 * `operator_payers` flag is on (it waits on the operator registrations D26, D29, D35).
 *
 * Money: before the call the account's object holds the most the call can cost (input bounded by
 * the request's bytes, output by its max tokens) besides broker_fee; afterwards the vendor's
 * reported usage is charged at ceil(1.64 × list cost) + operator_tokens and the rest released. A
 * call whose usage cannot be read (a stream cut short, a body without usage) is charged the hold.
 *
 * Wave 2a serves Claude through the Anthropic API with text, tool and thinking content only:
 * images, documents, server tools, fast mode, fallbacks and anything else whose price the byte
 * bound cannot cap are refused. OpenAI (WIF at auth.openai.com) and Gemini (Vertex) are added with
 * their list prices in OPERATOR_MODELS and a check here.
 */
import { assert } from '../utils/errors.js';
import { OPERATOR_MODELS } from '../utils/cost-policy.js';
import { operatorPrice } from '../utils/pricing.js';
import { flagEnabled } from '../providers/registry.js';
import { linkAdapter } from '../providers/links/index.js';
import { mintWorkloadJwt, operatorSubject } from './workload-issuer.js';
import { vendorFetch } from '../utils/vendor-fetch.js';

/** Prompt tokens a call may add beyond its bytes (a tool-use system prompt and message framing). */
export const OPERATOR_OVERHEAD_TOKENS = 4096;

const CLAUDE_KEYS = new Set(['model', 'max_tokens', 'messages', 'system', 'stream', 'stop_sequences', 'tools', 'tool_choice', 'thinking', 'output_config', 'cache_control', 'temperature', 'top_p', 'top_k']);
const CLAUDE_BLOCKS = new Set(['text', 'tool_use', 'tool_result', 'thinking', 'redacted_thinking']);

/**
 * Per family: the vendor route that pays for it and the check that the request's price is bounded
 * by its bytes and max tokens.
 */
const OPERATOR_FAMILIES = Object.freeze({
  claude: {
    provider: 'anthropic', operation: 'messages',
    check(body) {
      const extra = Object.keys(body).filter(k => !CLAUDE_KEYS.has(k));
      assert(!extra.length, 'operator_not_allowed', `Operator-paid calls do not forward ${extra.join(', ')}; pay through your own link for them`, 400, { members: extra });
      const blocks = [...(Array.isArray(body.system) ? body.system : []), ...(Array.isArray(body.messages) ? body.messages.flatMap(m => Array.isArray(m?.content) ? m.content : []) : [])];
      for (const block of blocks) {
        assert(CLAUDE_BLOCKS.has(block?.type), 'content_not_supported', `Operator-paid calls take text, tool and thinking content only (not ${String(block?.type).slice(0, 40)})`, 400);
        if (block.type === 'tool_result' && Array.isArray(block.content)) {
          assert(block.content.every(c => c?.type === 'text'), 'content_not_supported', 'Operator-paid tool results must be text', 400);
        }
      }
      assert(!Array.isArray(body.tools) || body.tools.every(t => t && (t.type === undefined || t.type === 'custom')), 'tools_not_allowed', 'Operator-paid calls take only your own tool definitions, no server tools', 400);
    },
    usage(u) {
      return u && typeof u === 'object' ? { input: u.input_tokens, cache_write: u.cache_creation_input_tokens ?? 0, cache_read: u.cache_read_input_tokens ?? 0, output: u.output_tokens } : null;
    },
    /** One server-sent event's usage (message_start carries the prompt, message_delta the output so far). */
    eventUsage(event) {
      if (event?.type === 'message_start') return event.message?.usage;
      if (event?.type === 'message_delta') return event.usage;
      return undefined;
    }
  }
});

/** The payers this deployment offers for a family right now. */
export function operatorOffered(env, family) {
  const spec = OPERATOR_FAMILIES[family];
  if (!spec || !flagEnabled(env, 'operator_payers')) return false;
  const adapter = linkAdapter(spec.provider);
  return (!adapter.flag || flagEnabled(env, adapter.flag)) && Boolean(operatorTarget(env, spec.provider));
}

function operatorTarget(env, provider) {
  try { const all = JSON.parse(env.DBA_OPERATOR_PAYERS || '{}'); return all && typeof all[provider] === 'object' ? all[provider] : null; } catch { return null; }
}

/**
 * Check an operator-paid request and its hold: the most it can cost (input at the dearer
 * cache-write rate, bounded by the bytes sent plus overhead; output by its max tokens).
 */
export function operatorHold(env, family, model, body, maxTokens) {
  assert(operatorOffered(env, family), 'payer_not_available', 'Operator-paid calls are not offered for this model family yet; pay through your own provider link', 409, { payer: 'balance' });
  assert(Object.hasOwn(OPERATOR_MODELS[family] ?? {}, model), 'model_not_offered', `${model} is not offered operator-paid; use one of ${Object.keys(OPERATOR_MODELS[family] ?? {}).join(', ')}, or your own link`, 400, { models: Object.keys(OPERATOR_MODELS[family] ?? {}) });
  OPERATOR_FAMILIES[family].check(body);
  const prompt = new TextEncoder().encode(JSON.stringify(body)).length + OPERATOR_OVERHEAD_TOKENS;
  return operatorPrice(family, model, { input: 0, cache_write: prompt, cache_read: 0, output: maxTokens });
}

// Vendor tokens for the operator's own organization live only in this isolate's memory.
const tokens = new Map();

/** A vendor access token for the operator's organization, exchanged with DBA's workload issuer. */
export async function operatorToken(env, family, now = Date.now()) {
  const { provider, operation } = OPERATOR_FAMILIES[family];
  const cached = tokens.get(provider);
  if (cached && cached.until - 60_000 > now) return { provider, access_token: cached.access_token };
  const adapter = linkAdapter(provider);
  const link = { provider, operations: [operation], target: adapter.cleanTarget({ target: operatorTarget(env, provider) }) };
  const jwt = await mintWorkloadJwt(env, { sub: operatorSubject(provider), aud: adapter.audience(link, env), alg: adapter.alg, now });
  let token;
  try { token = await adapter.exchange(jwt, link, { fetcher: vendorFetch(env), scope: adapter.operations[operation].scope, now }); }
  catch { assert(false, 'operator_unavailable', `devicebasedauth.org's own ${provider} organization refused or could not be reached; nothing was charged for tokens`, 503); }
  tokens.set(provider, { access_token: token.access_token, until: now + token.expires_in * 1000 });
  return { provider, access_token: token.access_token };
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
export function usageOfJson(text) {
  try { return JSON.parse(text)?.usage; } catch { return undefined; }
}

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

/**
 * Per model family, what an operator-paid call (STATUS B17 VX10 `balance`; broker-operator.js) may
 * send and how its vendor reports usage. The hold before the call is bounded by the request's
 * bytes and its output limit (or, for a call carrying inline images or documents, by the vendor's
 * own token count: operator-media.js), so every family refuses what neither can bound: media by
 * URL or file id, server-side tools billed per use, extra candidates, explicit or long-lived caches
 * and dearer service tiers.
 *
 * Each family: `provider`/`operation` (the link adapter that reaches the operator's organization),
 * `ready(target)` (the operator target has what the URL needs), `check(body)` (→ the number of
 * media items, which then need a token count), `identify(body, uid)`
 * (the per-account id the vendor sees), `usage(raw)` → { input, cache_write, cache_read, output }
 * or null, `jsonUsage(answer)` and `eventUsage(event)` (a stream event's usage, if any).
 */
import { assert } from '../utils/errors.js';
import { checkClaudeMedia, checkGeminiInline, checkOpenAIImage, mediaWithin, OPENAI_IMAGE_LIMIT } from './operator-media.js';

const whole = n => Number.isSafeInteger(n) && n >= 0;
const isObject = v => v !== null && typeof v === 'object' && !Array.isArray(v);

function onlyKeys(object, allowed, what) {
  const extra = Object.keys(object).filter(k => !allowed.has(k));
  assert(!extra.length, 'operator_not_allowed', `Operator-paid calls do not forward ${what}${extra.join(', ')}; pay through your own link for them`, 400, { members: extra });
}
const contentRefused = what => assert(false, 'content_not_supported', `Operator-paid calls take text, tool, reasoning and inline image or document content only (not ${String(what).slice(0, 40)})`, 400);

const CLAUDE_KEYS = new Set(['model', 'max_tokens', 'messages', 'system', 'stream', 'stop_sequences', 'tools', 'tool_choice', 'thinking', 'output_config', 'cache_control', 'temperature', 'top_p', 'top_k']);
const CLAUDE_BLOCKS = new Set(['text', 'tool_use', 'tool_result', 'thinking', 'redacted_thinking', 'image', 'document']);

const OPENAI_KEYS = new Set(['model', 'input', 'instructions', 'max_output_tokens', 'stream', 'stream_options', 'tools', 'tool_choice', 'parallel_tool_calls', 'max_tool_calls', 'reasoning', 'text', 'temperature', 'top_p', 'truncation']);
const OPENAI_PARTS = new Set(['input_text', 'output_text', 'refusal', 'input_image']);
const OPENAI_ITEMS = new Set(['message', 'function_call', 'function_call_output', 'custom_tool_call', 'custom_tool_call_output', 'reasoning']);

const GEMINI_KEYS = new Set(['model', 'stream', 'contents', 'systemInstruction', 'tools', 'toolConfig', 'generationConfig', 'safetySettings']);
const GEMINI_PART_KEYS = new Set(['text', 'thought', 'thoughtSignature', 'functionCall', 'functionResponse', 'inlineData']);
const GEMINI_CONFIG = new Set(['temperature', 'topP', 'topK', 'maxOutputTokens', 'stopSequences', 'responseMimeType', 'responseSchema', 'responseJsonSchema', 'thinkingConfig', 'seed', 'presencePenalty', 'frequencyPenalty', 'candidateCount', 'responseModalities']);

/** Check a Gemini content's parts; the number of inline media parts. */
function checkGeminiParts(parts) {
  assert(Array.isArray(parts), 'invalid_request', 'Each content needs a parts array');
  let media = 0;
  for (const part of parts) {
    assert(isObject(part), 'invalid_request', 'Each part must be an object');
    const extra = Object.keys(part).filter(k => !GEMINI_PART_KEYS.has(k));
    if (extra.length) contentRefused(extra[0]);
    if (part.inlineData !== undefined) { checkGeminiInline(part); media++; }
    // A function response may carry media parts of its own.
    if (part.functionResponse !== undefined) assert(isObject(part.functionResponse) && part.functionResponse.parts === undefined, 'content_not_supported', 'Operator-paid function responses must not carry parts', 400);
  }
  return media;
}

export const OPERATOR_FAMILIES = Object.freeze({
  claude: {
    provider: 'anthropic', operation: 'messages',
    ready: () => true,
    check(body) {
      onlyKeys(body, CLAUDE_KEYS, '');
      const blocks = [...(Array.isArray(body.system) ? body.system : []), ...(Array.isArray(body.messages) ? body.messages.flatMap(m => Array.isArray(m?.content) ? m.content : []) : [])];
      let media = 0;
      for (const block of blocks) {
        if (!CLAUDE_BLOCKS.has(block?.type)) contentRefused(block?.type);
        if (block.type === 'image' || block.type === 'document') { checkClaudeMedia(block); media++; }
        if (block.type === 'tool_result' && Array.isArray(block.content)) {
          assert(block.content.every(c => c?.type === 'text' || c?.type === 'image'), 'content_not_supported', 'Operator-paid tool results must be text or inline images', 400);
          for (const c of block.content) if (c.type === 'image') { checkClaudeMedia(c); media++; }
        }
      }
      assert(!Array.isArray(body.tools) || body.tools.every(t => t && (t.type === undefined || t.type === 'custom')), 'tools_not_allowed', 'Operator-paid calls take only your own tool definitions, no server tools', 400);
      return mediaWithin(media);
    },
    identify: (body, uid) => ({ ...body, metadata: { user_id: uid } }),
    usage: u => isObject(u) ? { input: u.input_tokens, cache_write: u.cache_creation_input_tokens ?? 0, cache_read: u.cache_read_input_tokens ?? 0, output: u.output_tokens } : null,
    jsonUsage: answer => answer?.usage,
    /** message_start carries the prompt, message_delta the output so far. */
    eventUsage(event) {
      if (event?.type === 'message_start') return event.message?.usage;
      if (event?.type === 'message_delta') return event.usage;
      return undefined;
    }
  },

  // OpenAI Responses API. Caching stays at OpenAI's default (implicit, 30 minutes): the request may
  // not set prompt_cache_options, prompt_cache_retention or breakpoints anywhere.
  openai: {
    provider: 'openai', operation: 'responses',
    ready: () => true,
    check(body) {
      onlyKeys(body, OPENAI_KEYS, '');
      assert(!JSON.stringify(body).includes('"prompt_cache'), 'operator_not_allowed', 'Operator-paid calls use OpenAI\'s default prompt caching; remove prompt_cache options and breakpoints', 400);
      const items = typeof body.input === 'string' ? [] : body.input;
      assert(Array.isArray(items), 'invalid_request', 'input must be a string or an array of items');
      let media = 0;
      for (const item of items) {
        assert(isObject(item), 'invalid_request', 'Each input item must be an object');
        const type = item.type ?? (item.role ? 'message' : undefined);
        if (!OPENAI_ITEMS.has(type)) contentRefused(type);
        const parts = type === 'message' ? item.content : /_output$/.test(type) ? item.output : undefined;
        if (Array.isArray(parts)) {
          for (const p of parts) {
            if (!OPENAI_PARTS.has(p?.type)) contentRefused(p?.type);
            if (p.type === 'input_image') { checkOpenAIImage(p); media++; }
          }
        }
      }
      assert(body.tools === undefined || (Array.isArray(body.tools) && body.tools.every(t => t?.type === 'function' || t?.type === 'custom')), 'tools_not_allowed', 'Operator-paid calls take only your own function and custom tools, no built-in tools', 400);
      return mediaWithin(media, OPENAI_IMAGE_LIMIT);
    },
    identify: (body, uid) => ({ ...body, store: false, safety_identifier: uid }),
    // input_tokens includes cached reads and cache writes; a 12-hour write costs exactly twice the
    // 30-minute rate (OPERATOR_MODELS.openai), so its tokens count twice as cache_write.
    usage(u) {
      if (!isObject(u)) return null;
      const d = isObject(u.input_tokens_details) ? u.input_tokens_details : {};
      const cached = d.cached_tokens ?? 0; const writes = d.cache_write_tokens ?? 0;
      const long = d.cache_write_tokens_details?.ttl_12h_tokens ?? 0;
      if (![u.input_tokens, cached, writes, long].every(whole)) return { input: -1 };
      return { input: Math.max(0, u.input_tokens - cached - writes), cache_write: writes + long, cache_read: cached, output: u.output_tokens };
    },
    jsonUsage: answer => answer?.usage,
    eventUsage: event => /^response\.(completed|incomplete|failed)$/.test(event?.type ?? '') ? event.response?.usage : undefined
  },

  // Gemini on Vertex AI in the operator's Google project (target project_id and region). Vertex has
  // no per-user field, so nothing identifying the account is sent.
  gemini: {
    provider: 'google', operation: 'vertex',
    ready: target => Boolean(target?.project_id && target?.region),
    check(body) {
      onlyKeys(body, GEMINI_KEYS, '');
      assert(Array.isArray(body.contents), 'invalid_request', 'contents must be an array');
      let media = 0;
      for (const content of [...body.contents, ...(body.systemInstruction ? [body.systemInstruction] : [])]) {
        assert(isObject(content), 'invalid_request', 'Each content must be an object');
        media += checkGeminiParts(content.parts);
      }
      const config = body.generationConfig ?? {};
      assert(isObject(config), 'invalid_request', 'generationConfig must be an object');
      onlyKeys(config, GEMINI_CONFIG, 'generationConfig.');
      assert(config.candidateCount === undefined || config.candidateCount === 1, 'operator_not_allowed', 'Operator-paid calls generate one candidate', 400);
      assert(config.responseModalities === undefined || (Array.isArray(config.responseModalities) && config.responseModalities.every(x => x === 'TEXT')), 'operator_not_allowed', 'Operator-paid calls answer in text only', 400);
      assert(body.tools === undefined || (Array.isArray(body.tools) && body.tools.every(t => isObject(t) && Object.keys(t).every(k => k === 'functionDeclarations'))), 'tools_not_allowed', 'Operator-paid calls take only your own function declarations, no grounding or built-in tools', 400);
      return mediaWithin(media);
    },
    identify: body => body,
    // promptTokenCount includes cached tokens; output counts the answer and the thinking.
    usage(u) {
      if (!isObject(u)) return null;
      const prompt = u.promptTokenCount; const tool = u.toolUsePromptTokenCount ?? 0; const cached = u.cachedContentTokenCount ?? 0;
      const said = (u.candidatesTokenCount ?? 0) + (u.thoughtsTokenCount ?? 0);
      if (![prompt, tool, cached, said].every(whole)) return { input: -1 };
      const total = whole(u.totalTokenCount) ? u.totalTokenCount : 0;
      return { input: Math.max(0, prompt + tool - cached), cache_write: 0, cache_read: cached, output: Math.max(said, total - prompt - tool) };
    },
    jsonUsage: answer => answer?.usageMetadata,
    eventUsage: event => event?.usageMetadata
  }
});

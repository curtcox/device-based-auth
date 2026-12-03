/**
 * Images and documents in operator-paid calls (STATUS B17 VX10 `balance`; todo/vendor_integrations.md
 * VX10: "a max-cost estimator per adapter (token counting endpoint, else a byte bound)"). A media
 * item's bytes do not bound its tokens (a small, very compressible image or a short PDF of many
 * pages costs more tokens than it has bytes), so a call that carries one is held by the vendor's
 * own free token count instead of its bytes (broker-operator.js `operatorPromptTokens`).
 *
 * Only inline media is taken: base64 images and PDFs (and Claude's plain-text documents). A URL or
 * a vendor file id would have the vendor fetch something DBA never saw, so the count and the call
 * could see different bytes; those stay refused. OpenAI files are refused too: OpenAI's moderation
 * (operator-moderation.js), which screens every operator-paid OpenAI call, cannot read them.
 */
import { assert } from '../utils/errors.js';

/** At most this many media items in one operator-paid call. */
export const MEDIA_LIMIT = 20;
/** OpenAI images are each screened by a moderation request of their own, so fewer. */
export const OPENAI_IMAGE_LIMIT = 4;

const BASE64 = /^[A-Za-z0-9+/]+={0,2}$/;
const CLAUDE_IMAGES = new Set(['image/jpeg', 'image/png', 'image/gif', 'image/webp']);
const OPENAI_IMAGE = /^data:image\/(?:png|jpeg|gif|webp);base64,([A-Za-z0-9+/]+={0,2})$/;
const GEMINI_TYPES = new Set(['image/png', 'image/jpeg', 'image/webp', 'image/heic', 'image/heif', 'application/pdf', 'text/plain']);

const isObject = v => v !== null && typeof v === 'object' && !Array.isArray(v);
const refused = why => assert(false, 'content_not_supported', `Operator-paid calls take inline media only: ${why}`, 400);
const base64 = data => typeof data === 'string' && data.length > 0 && data.length % 4 === 0 && BASE64.test(data);

function onlyKeys(object, allowed, what) {
  if (!Object.keys(object).every(k => allowed.includes(k))) refused(`${what} may carry only ${allowed.join(', ')}`);
}

/** A Claude `image` or `document` block, checked; throws content_not_supported otherwise. */
export function checkClaudeMedia(block) {
  const source = block.source;
  if (!isObject(source)) refused(`a Claude ${block.type} needs a source`);
  if (block.type === 'image') {
    onlyKeys(block, ['type', 'source', 'cache_control'], 'an image block');
    if (source.type !== 'base64' || !CLAUDE_IMAGES.has(source.media_type)) refused('Claude images must be base64 JPEG, PNG, GIF or WebP (not a URL or file)');
  } else {
    onlyKeys(block, ['type', 'source', 'title', 'context', 'citations', 'cache_control'], 'a document block');
    const pdf = source.type === 'base64' && source.media_type === 'application/pdf';
    const text = source.type === 'text' && source.media_type === 'text/plain' && typeof source.data === 'string';
    if (!pdf && !text) refused('Claude documents must be a base64 PDF or plain text (not a URL or file)');
    if (text) return;
  }
  onlyKeys(source, ['type', 'media_type', 'data'], 'a source');
  if (!base64(source.data)) refused('media data must be base64');
}

/** An OpenAI `input_image` part, checked: a base64 data URL; throws otherwise. */
export function checkOpenAIImage(part) {
  onlyKeys(part, ['type', 'image_url', 'detail'], 'an input_image');
  if (typeof part.image_url !== 'string' || !OPENAI_IMAGE.test(part.image_url)) refused('OpenAI images must be a data: URL of base64 PNG, JPEG, GIF or WebP (not a URL or file_id)');
  if (part.detail !== undefined && !['low', 'high', 'auto'].includes(part.detail)) refused('detail must be low, high or auto');
}

/** A Gemini `inlineData` part, checked; throws otherwise. */
export function checkGeminiInline(part) {
  onlyKeys(part, ['inlineData'], 'an inlineData part');
  const inline = part.inlineData;
  if (!isObject(inline)) refused('inlineData must be an object');
  onlyKeys(inline, ['mimeType', 'data'], 'inlineData');
  if (!GEMINI_TYPES.has(inline.mimeType)) refused('Gemini inline data must be a PNG, JPEG, WebP or HEIC/HEIF image, a PDF or plain text');
  if (!base64(inline.data)) refused('media data must be base64');
}

/** Refuse a call carrying more media than `limit`. */
export function mediaWithin(count, limit = MEDIA_LIMIT) {
  assert(count <= limit, 'too_much_media', `Operator-paid calls take at most ${limit} media items; pay through your own link for more`, 400, { limit });
  return count;
}

/** The image data URLs of an OpenAI Responses request, in order (for moderation). */
export function openaiImages(body) {
  const out = [];
  const scan = parts => { if (Array.isArray(parts)) for (const p of parts) if (p?.type === 'input_image') out.push(p.image_url); };
  if (Array.isArray(body.input)) for (const item of body.input) if (isObject(item)) { scan(item.content); scan(item.output); }
  return out;
}

const pick = (body, keys) => Object.fromEntries(keys.filter(k => body[k] !== undefined).map(k => [k, body[k]]));
const vertexHost = region => region === 'global' ? 'aiplatform.googleapis.com' : `${region}-aiplatform.googleapis.com`;
const whole = n => Number.isSafeInteger(n) && n >= 0;

/**
 * Per family, the vendor's free token count for a request's prompt: the URL (for the operator's
 * target), the members it takes, and the count it answers (a whole number, or undefined).
 */
export const TOKEN_COUNTS = Object.freeze({
  claude: {
    url: () => 'https://api.anthropic.com/v1/messages/count_tokens',
    body: body => pick(body, ['model', 'messages', 'system', 'tools', 'tool_choice', 'thinking']),
    read: answer => whole(answer?.input_tokens) ? answer.input_tokens : undefined
  },
  openai: {
    url: () => 'https://api.openai.com/v1/responses/input_tokens',
    body: body => pick(body, ['model', 'input', 'instructions', 'tools', 'tool_choice', 'parallel_tool_calls', 'reasoning', 'text', 'truncation']),
    read: answer => whole(answer?.input_tokens) ? answer.input_tokens : undefined
  },
  gemini: {
    url: (target, model) => `https://${vertexHost(target.region)}/v1/projects/${target.project_id}/locations/${target.region}/publishers/google/models/${encodeURIComponent(model)}:countTokens`,
    body: body => pick(body, ['contents', 'systemInstruction', 'tools']),
    read: answer => whole(answer?.totalTokens) ? answer.totalTokens : undefined
  }
});

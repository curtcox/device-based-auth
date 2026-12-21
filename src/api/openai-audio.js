/**
 * OpenAI Audio Transcriptions on the shared VX10 broker (task B14 OA8 §11.4):
 * `POST /api/v1/openai/audio/transcriptions` (multipart/form-data) through a live OpenAI link
 * allowing `audio` (or an Azure OpenAI Foundry link), injecting per-account
 * `OpenAI-Safety-Identifier`. Neither audio bytes nor transcripts are logged or stored.
 */
import { assert } from '../utils/errors.js';
import { vendorUserId } from '../services/broker.js';
import { checkLink } from '../services/broker-input.js';
import { requireModelGrant } from './broker.js';
import { linkAnswer, linkExchange, payThroughLink } from './broker-link.js';

const MODEL_RE = /^(?:gpt-4o(?:-mini)?-transcribe|gpt-transcribe|whisper-1)$/;
const LANG_RE = /^[a-z]{2,3}$/;
const FORMATS = new Set(['json', 'text', 'verbose_json', 'srt', 'vtt']);
const AUDIO_TYPES = new Set([
  'audio/mpeg', 'audio/mp3', 'audio/mp4', 'audio/m4a', 'audio/x-m4a',
  'audio/wav', 'audio/x-wav', 'audio/webm', 'audio/ogg', 'audio/flac', 'application/octet-stream'
]);
const MAX_AUDIO_BYTES = 10 * 1024 * 1024;
const ALLOWED_FIELDS = new Set(['file', 'model', 'language', 'prompt', 'response_format', 'link']);

const PLAIN_TEXT_FORMATS = new Set(['text', 'srt', 'vtt']);

/** A form field's text, trimmed unless `raw`; undefined when absent or empty. */
function field(form, name, { raw = false } = {}) {
  const value = form.get(name);
  if (value === null) return undefined;
  const text = raw ? String(value) : String(value).trim();
  return text === '' ? undefined : text;
}

/** The uploaded clip as { blob, name }, checked for size and type. */
async function cleanAudioFile(file) {
  assert(file && typeof file === 'object' && typeof file.arrayBuffer === 'function', 'invalid_request', 'file is required');
  const bytes = new Uint8Array(await file.arrayBuffer());
  assert(bytes.byteLength > 0 && bytes.byteLength <= MAX_AUDIO_BYTES, 'payload_too_large', `Audio file must be 1 byte to ${MAX_AUDIO_BYTES} bytes`, bytes.byteLength > MAX_AUDIO_BYTES ? 413 : 400);
  const type = String(file.type || 'application/octet-stream').split(';')[0].trim().toLowerCase();
  assert(AUDIO_TYPES.has(type), 'invalid_request', `Unsupported audio content type "${type}"`);
  const name = String(file.name || 'audio.mp3').replace(/[^A-Za-z0-9._-]/g, '_').slice(0, 80) || 'audio.mp3';
  return { blob: new Blob([bytes], { type }), name };
}

/** Check the form: { link, model, format, outbound }, `outbound` being the form OpenAI is sent. */
async function cleanTranscription(form) {
  for (const key of form.keys()) assert(ALLOWED_FIELDS.has(key), 'invalid_request', `Unknown form field "${key}"`);
  const file = await cleanAudioFile(form.get('file'));
  const model = String(form.get('model') ?? 'gpt-4o-transcribe').trim();
  assert(MODEL_RE.test(model), 'invalid_model', 'model must be gpt-4o-transcribe, gpt-4o-mini-transcribe, gpt-transcribe, or whisper-1');
  const link = checkLink(field(form, 'link'));
  const language = field(form, 'language')?.toLowerCase();
  assert(language === undefined || LANG_RE.test(language), 'invalid_request', 'language must be an ISO-639-1 code (e.g. en)');
  const prompt = field(form, 'prompt', { raw: true });
  assert(prompt === undefined || prompt.length <= 2000, 'invalid_request', 'prompt must be at most 2,000 characters');
  const format = field(form, 'response_format');
  assert(format === undefined || FORMATS.has(format), 'invalid_request', `response_format must be one of ${[...FORMATS].join(', ')}`);

  const outbound = new FormData();
  outbound.set('file', file.blob, file.name);
  for (const [name, value] of Object.entries({ model, language, prompt, response_format: format })) if (value) outbound.set(name, value);
  return { link, model, format, outbound };
}

/**
 * POST /api/v1/openai/audio/transcriptions (task B14 OA8 §11.4): transcribe an audio clip
 * (≤ 10 MiB) using `gpt-4o-transcribe`, `gpt-4o-mini-transcribe`, `gpt-transcribe` or `whisper-1`.
 */
export async function openaiAudioTranscriptions(_route, request, env, auth) {
  const ct = (request.headers.get('Content-Type') || '').toLowerCase();
  assert(ct.includes('multipart/form-data'), 'invalid_request', 'Send multipart/form-data with file and model');
  let form;
  try { form = await request.formData(); } catch { assert(false, 'invalid_request', 'Body is not valid multipart/form-data'); }
  const { link, model, format, outbound } = await cleanTranscription(form);

  const cap = requireModelGrant(auth, 'openai-audio', model, undefined, link);
  const { paid, spec } = await payThroughLink(env, auth, { family: 'openai-audio', link, cap });
  const safetyId = await vendorUserId(env.TOKEN_SIGNING_KEY, 'openai', auth.account);
  const exchange = await linkExchange(env, auth, paid, spec.url(paid), { method: 'POST', headers: spec.headers(paid.access_token, request, safetyId), body: outbound });
  const type = exchange.response.headers.get('Content-Type') || (PLAIN_TEXT_FORMATS.has(format) ? 'text/plain; charset=utf-8' : 'application/json');
  return linkAnswer(exchange, { 'Content-Type': type });
}

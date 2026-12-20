/**
 * OpenAI Audio Transcriptions on the shared VX10 broker (task B14 OA8 §11.4):
 * `POST /api/v1/openai/audio/transcriptions` (multipart/form-data) through a live OpenAI link
 * allowing `audio` (or an Azure OpenAI Foundry link), injecting per-account
 * `OpenAI-Safety-Identifier`. Neither audio bytes nor transcripts are logged or stored.
 */
import { assert } from '../utils/errors.js';
import { rpc } from '../utils/rpc.js';
import { price } from '../utils/pricing.js';
import { vendorFetch } from '../utils/vendor-fetch.js';
import { FAMILIES, vendorError, vendorUserId } from '../services/broker.js';
import { recordLinkResult, requireModelGrant } from './broker.js';
import { MINUTE } from '../utils/time.js';

const LINK_ID = /^lnk_[0-9A-Z]{16}$/;
const MODEL_RE = /^(?:gpt-4o(?:-mini)?-transcribe|gpt-transcribe|whisper-1)$/;
const LANG_RE = /^[a-z]{2,3}$/;
const FORMATS = new Set(['json', 'text', 'verbose_json', 'srt', 'vtt']);
const AUDIO_TYPES = new Set([
  'audio/mpeg', 'audio/mp3', 'audio/mp4', 'audio/m4a', 'audio/x-m4a',
  'audio/wav', 'audio/x-wav', 'audio/webm', 'audio/ogg', 'audio/flac', 'application/octet-stream'
]);
export const MAX_AUDIO_BYTES = 10 * 1024 * 1024;
const ALLOWED_FIELDS = new Set(['file', 'model', 'language', 'prompt', 'response_format', 'link']);

/**
 * POST /api/v1/openai/audio/transcriptions (task B14 OA8 §11.4): transcribe an audio clip
 * (≤ 10 MiB) using `gpt-4o-transcribe`, `gpt-4o-mini-transcribe`, `gpt-transcribe` or `whisper-1`.
 */
export async function openaiAudioTranscriptions(_route, request, env, auth) {
  const ct = (request.headers.get('Content-Type') || '').toLowerCase();
  assert(ct.includes('multipart/form-data'), 'invalid_request', 'Send multipart/form-data with file and model');
  let form;
  try { form = await request.formData(); } catch { assert(false, 'invalid_request', 'Body is not valid multipart/form-data'); }

  for (const key of form.keys()) {
    assert(ALLOWED_FIELDS.has(key), 'invalid_request', `Unknown form field "${key}"`);
  }

  const file = form.get('file');
  assert(file && typeof file === 'object' && typeof file.arrayBuffer === 'function', 'invalid_request', 'file is required');
  const bytes = new Uint8Array(await file.arrayBuffer());
  assert(bytes.byteLength > 0 && bytes.byteLength <= MAX_AUDIO_BYTES, 'payload_too_large', `Audio file must be 1 byte to ${MAX_AUDIO_BYTES} bytes`, bytes.byteLength > MAX_AUDIO_BYTES ? 413 : 400);
  const mime = String(file.type || 'application/octet-stream').split(';')[0].trim().toLowerCase();
  assert(AUDIO_TYPES.has(mime), 'invalid_request', `Unsupported audio content type "${mime}"`);

  const model = String(form.get('model') ?? 'gpt-4o-transcribe').trim();
  assert(MODEL_RE.test(model), 'invalid_model', 'model must be gpt-4o-transcribe, gpt-4o-mini-transcribe, gpt-transcribe, or whisper-1');

  const linkRaw = form.get('link');
  const link = linkRaw !== null && String(linkRaw).trim() !== '' ? String(linkRaw).trim() : undefined;
  assert(link === undefined || LINK_ID.test(link), 'invalid_link', 'link must be a link id (lnk_…)');

  const languageRaw = form.get('language');
  const language = languageRaw !== null && String(languageRaw).trim() !== '' ? String(languageRaw).trim().toLowerCase() : undefined;
  assert(language === undefined || LANG_RE.test(language), 'invalid_request', 'language must be an ISO-639-1 code (e.g. en)');

  const promptRaw = form.get('prompt');
  const prompt = promptRaw !== null && String(promptRaw) !== '' ? String(promptRaw) : undefined;
  assert(prompt === undefined || prompt.length <= 2000, 'invalid_request', 'prompt must be at most 2,000 characters');

  const formatRaw = form.get('response_format');
  const responseFormat = formatRaw !== null && String(formatRaw).trim() !== '' ? String(formatRaw).trim() : undefined;
  assert(responseFormat === undefined || FORMATS.has(responseFormat), 'invalid_request', `response_format must be one of ${[...FORMATS].join(', ')}`);

  const cap = requireModelGrant(auth, 'openai-audio', model, undefined, link);
  let paid = await rpc(env.ACCOUNTS, auth.account, 'broker-token', {
    family: 'openai-audio', link, price: price('broker_fee'), ...(cap ? { credential_cap: cap } : {})
  });
  const spec = FAMILIES['openai-audio'].routes[paid.provider];
  const safetyId = await vendorUserId(env.TOKEN_SIGNING_KEY, 'openai', auth.account);

  const outbound = new FormData();
  const safeName = String(file.name || 'audio.mp3').replace(/[^A-Za-z0-9._-]/g, '_').slice(0, 80) || 'audio.mp3';
  outbound.set('file', new Blob([bytes], { type: mime }), safeName);
  outbound.set('model', model);
  if (language) outbound.set('language', language);
  if (prompt) outbound.set('prompt', prompt);
  if (responseFormat) outbound.set('response_format', responseFormat);

  let response;
  try {
    response = await vendorFetch(env)(spec.url(paid), {
      method: 'POST', redirect: 'manual', signal: AbortSignal.timeout(MINUTE),
      headers: spec.headers(paid.access_token, request, safetyId),
      body: outbound
    });
  } catch {
    assert(false, `${paid.provider}_unreachable`, `${paid.provider} could not be reached`, 502);
  }
  paid = await recordLinkResult(env, auth, paid, response);
  const dba = {
    'DBA-Payer': 'link', 'DBA-Link': paid.link, 'DBA-Cost-Microdollars': String(paid.cost_microdollars),
    'Cache-Control': 'no-store'
  };
  if (paid.event_cost_microdollars) dba['DBA-Event-Cost-Microdollars'] = String(paid.event_cost_microdollars);
  if (response.status === 429 && response.headers.has('Retry-After')) dba['Retry-After'] = response.headers.get('Retry-After');
  const text = await response.text();
  if (!response.ok) {
    const err = vendorError(paid.provider, response.status, text.slice(0, 8192));
    return new Response(JSON.stringify(err.body), { status: err.status, headers: { ...dba, 'Content-Type': 'application/json' } });
  }
  const respCt = response.headers.get('Content-Type') || (responseFormat === 'text' || responseFormat === 'srt' || responseFormat === 'vtt' ? 'text/plain; charset=utf-8' : 'application/json');
  return new Response(text, { status: response.status, headers: { ...dba, 'Content-Type': respCt } });
}

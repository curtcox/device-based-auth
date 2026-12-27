/**
 * ElevenLabs links (task B19 C5, todo/p2pmfa_circle.md "C5 design"): the owner's own API key,
 * sealed by the account's object, for text-to-speech that devicebasedauth.org calls itself
 * (POST /api/v1/links/:id/call, operation tts). ElevenLabs bills its usage to the owner.
 */
import { assert } from '../../utils/errors.js';
import { vendorJson, VendorError, USER_AGENT } from './http.js';

const API = 'https://api.elevenlabs.io/v1';
const VOICE = /^[A-Za-z0-9]{10,40}$/;
/** The largest audio answer passed through. */
const MAX_AUDIO_BYTES = 2 * 1024 * 1024;

export default {
  provider: 'elevenlabs', alg: null, kinds: ['speech'], flag: 'elevenlabs_links', secret: true,
  operations: { tts: { kind: 'speech', internal: true } },
  probePolicy: { weekly: false },

  cleanTarget(body) {
    const t = body.target ?? {};
    assert(t.voice_id === undefined || VOICE.test(String(t.voice_id)), 'invalid_link', 'target.voice_id, if given, must be an ElevenLabs voice id');
    return t.voice_id ? { voice_id: t.voice_id } : {};
  },

  cleanSecret(secret) {
    assert(typeof secret === 'string' && /^[A-Za-z0-9_-]{20,128}$/.test(secret), 'invalid_link', 'secret must be your ElevenLabs API key');
    return secret;
  },

  audience() { return null; },

  async verifyCall(token, _link, { fetcher }) {
    try { await vendorJson(fetcher, `${API}/user`, { headers: { 'xi-api-key': token.access_token } }); }
    catch (error) {
      // A key limited to text to speech, which the setup recommends, may not read the user. ElevenLabs
      // says so only of a key it knows, so that refusal proves the key; a wrong one is invalid_api_key.
      if (!(error instanceof VendorError && error.vendorCode === 'missing_permissions')) throw error;
    }
  },

  cleanInput(_operation, input = {}, link) {
    const text = String(input.text ?? '').replace(/[\p{Cc}\p{Cf}]/gu, ' ').trim();
    assert(text && text.length <= 1000, 'invalid_input', 'text is required, at most 1000 characters');
    const voice = input.voice_id ?? link?.target?.voice_id;
    assert(VOICE.test(String(voice ?? '')), 'invalid_input', 'voice_id is required (or set target.voice_id on the link)');
    return { text, voice_id: voice };
  },

  async call(token, _link, _operation, input, { fetcher }) {
    let response;
    try {
      response = await fetcher(`${API}/text-to-speech/${input.voice_id}`, { method: 'POST', redirect: 'manual', signal: AbortSignal.timeout(20000),
        headers: { 'xi-api-key': token.access_token, 'Content-Type': 'application/json', Accept: 'audio/mpeg', 'User-Agent': USER_AGENT }, body: JSON.stringify({ text: input.text }) });
    } catch { throw new VendorError(0, 'network', 'ElevenLabs could not be reached'); }
    if (!response.ok) { await response.body?.cancel(); throw new VendorError(response.status, String(response.status), 'ElevenLabs refused the request'); }
    const audio = new Uint8Array(await response.arrayBuffer());
    if (audio.length > MAX_AUDIO_BYTES) throw new VendorError(502, 'too_large', 'The audio was larger than 2 MB');
    return { body: audio, contentType: 'audio/mpeg' };
  },

  setupSnippets() {
    return { dashboard: ['In ElevenLabs → Developers → API keys, create a key limited to text to speech, and give it as the link\'s secret.', 'Speech is billed to your ElevenLabs account.'] };
  }
};

import { describe, it, expect, beforeEach } from 'vitest';
import { testEnv, call, newDevice, enroll, ORIGIN } from '../test-utils/env.js';
import { fakeSts } from '../test-utils/fakes/sts.js';
import { combineFetchers } from '../test-utils/fakes/oidc-issuer.js';
import { price } from './utils/pricing.js';
import worker from './index.js';

// STATUS B14 OA8 §11.4, B17 VX10: OpenAI Audio Transcriptions on the broker.

let env; let sts; let calls;

beforeEach(async () => {
  env = await testEnv();
  env.PROVIDER_FLAGS = '{"openai_wif":true}';
  sts = fakeSts({ issuer: `${ORIGIN}/workload`, jwks: async () => (await call(env, 'GET', '/workload/jwks.json')).body });
  calls = [];
  const fakeOpenai = async (url, init = {}) => {
    if (String(url) !== 'https://api.openai.com/v1/audio/transcriptions') return null;
    const form = init.body;
    const file = form.get('file');
    calls.push({
      headers: init.headers,
      model: form.get('model'),
      language: form.get('language'),
      response_format: form.get('response_format'),
      size: file ? (await file.arrayBuffer()).byteLength : 0
    });
    if (form.get('response_format') === 'text') {
      return new Response('hello world\n', { status: 200, headers: { 'Content-Type': 'text/plain; charset=utf-8' } });
    }
    return Response.json({ text: 'hello world' });
  };
  env.PROVIDER_FETCH = combineFetchers(fakeOpenai, sts.fetcher);
  await call(env, 'POST', '/api/v1/dev/deposit', { auth: 'alice', body: { amount_microdollars: 1_000_000 } });
});

async function liveAudioLink() {
  const link = (await call(env, 'POST', '/api/v1/links', {
    auth: 'alice',
    body: { provider: 'openai', name: 'OpenAI Audio', operations: ['responses', 'audio'], target: { identity_provider_id: 'idp_aud', service_account_id: 'svc_aud' } }
  })).body;
  sts.rules.push({ provider: 'openai', exact: link.setup.subject });
  expect((await call(env, 'POST', `/api/v1/links/${link.id}/verify`, { auth: 'alice' })).body.status).toBe('live');
  return link.id;
}

async function postMultipart(form, headers = { Authorization: 'LocalDev alice' }) {
  const req = new Request(`${ORIGIN}/api/v1/openai/audio/transcriptions`, { method: 'POST', headers, body: form });
  return worker.fetch(req, env, { waitUntil: () => {} });
}

describe('OpenAI Audio Transcriptions broker (OA8 §11.4)', () => {
  it('transcribes audio through an OpenAI link with safety identifier and enforces device grants', async () => {
    const linkId = await liveAudioLink();

    const form = new FormData();
    form.set('file', new Blob([new Uint8Array([1, 2, 3, 4])], { type: 'audio/mpeg' }), 'note.mp3');
    form.set('model', 'gpt-4o-transcribe');
    form.set('language', 'en');
    form.set('link', linkId);

    const res = await postMultipart(form);
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ text: 'hello world' });
    expect(res.headers.get('DBA-Payer')).toBe('link');
    expect(res.headers.get('DBA-Link')).toBe(linkId);
    expect(res.headers.get('DBA-Cost-Microdollars')).toBe(String(price('broker_fee')));
    expect(calls[0].headers['OpenAI-Safety-Identifier']).toMatch(/^dba_[0-9a-f]{32}$/);
    expect(calls[0]).toMatchObject({ model: 'gpt-4o-transcribe', language: 'en', size: 4 });

    // Unsupported model & unsupported MIME refused before charging.
    const badModel = new FormData();
    badModel.set('file', new Blob([new Uint8Array([1])], { type: 'audio/wav' }), 'a.wav');
    badModel.set('model', 'gpt-5');
    expect((await postMultipart(badModel)).status).toBe(400);

    const badMime = new FormData();
    badMime.set('file', new Blob(['not audio'], { type: 'text/html' }), 'a.html');
    badMime.set('model', 'gpt-transcribe');
    expect((await postMultipart(badMime)).status).toBe(400);

    // Device credential scoped to openai-audio/gpt-4o-mini-transcribe cannot call gpt-4o-transcribe.
    const device = await newDevice();
    const cred = (await enroll(env, 'alice', device, {
      aud: ['devicebasedauth.org'],
      grants: [{ actions: ['dba:models:invoke'], resources: ['openai-audio/gpt-4o-mini-transcribe'] }]
    })).approve.body.credential;

    const deniedForm = new FormData();
    deniedForm.set('file', new Blob([new Uint8Array([9])], { type: 'audio/ogg' }), 'v.ogg');
    deniedForm.set('model', 'gpt-4o-transcribe');
    const devHeaders1 = await device.headers('POST', '/api/v1/openai/audio/transcriptions', cred);
    const deniedRes = await postMultipart(deniedForm, devHeaders1);
    expect(deniedRes.status).toBe(403);
    expect((await deniedRes.json()).code).toBe('model_not_granted');

    const okForm = new FormData();
    okForm.set('file', new Blob([new Uint8Array([9, 8])], { type: 'audio/ogg' }), 'v.ogg');
    okForm.set('model', 'gpt-4o-mini-transcribe');
    okForm.set('response_format', 'text');
    const devHeaders2 = await device.headers('POST', '/api/v1/openai/audio/transcriptions', cred);
    const okRes = await postMultipart(okForm, devHeaders2);
    expect(okRes.status).toBe(200);
    expect(await okRes.text()).toBe('hello world\n');
  });
});

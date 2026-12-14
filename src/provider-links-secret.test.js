import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import { testEnv, call, meter, settleTally } from '../test-utils/env.js';
import { price, passesFloor } from './utils/pricing.js';
import { OPERATIONS } from './utils/cost-policy.js';

// task B19 C5 (todo/p2pmfa_circle.md "C5 design"): Twilio and ElevenLabs links hold the owner's
// sealed API secret, and devicebasedauth.org makes the calls itself; against fake vendors.

const SID = `AC${'a'.repeat(32)}`;
const TOKEN = 'b'.repeat(32);
const KEY = 'sk_' + 'c'.repeat(40);
const VOICE = 'Voice1234567';
let env; let calls; let refuse; const realNow = Date.now; let t;

function fakeVendors() {
  return async (url, init = {}) => {
    const u = new URL(url);
    const headers = new Headers(init.headers);
    calls.push({ url: u.href, method: init.method ?? 'GET', headers, body: init.body });
    if (refuse) return Response.json({ code: 20003, message: 'Authenticate' }, { status: 401 });
    if (u.host === 'api.twilio.com') {
      if (headers.get('Authorization') !== `Basic ${btoa(`${SID}:${TOKEN}`)}`) return Response.json({ message: 'Authenticate' }, { status: 401 });
      if (u.pathname.endsWith('/Messages.json')) return Response.json({ sid: 'SM1', status: 'queued' }, { status: 201 });
      if (u.pathname.endsWith('/Calls.json')) return Response.json({ sid: 'CA1', status: 'queued' }, { status: 201 });
      return Response.json({ sid: SID, status: 'active' });
    }
    if (u.host === 'api.elevenlabs.io') {
      if (headers.get('xi-api-key') !== KEY) return Response.json({ detail: 'invalid key' }, { status: 401 });
      if (u.pathname === '/v1/user') return Response.json({ subscription: {} });
      return new Response(new Uint8Array([0xff, 0xfb, 1, 2, 3]), { headers: { 'Content-Type': 'audio/mpeg' } });
    }
    return new Response('not found', { status: 404 });
  };
}

beforeEach(async () => {
  t = Date.UTC(2026, 0, 15, 12); Date.now = () => t;
  env = await testEnv(); calls = []; refuse = false;
  env.PROVIDER_FETCH = fakeVendors();
  await call(env, 'POST', '/api/v1/dev/deposit', { auth: 'alice', body: { amount_microdollars: 1_000_000 } });
});
afterEach(() => { Date.now = realNow; });

const twilio = { provider: 'twilio', name: 'Guarded line', target: { account_sid: SID, from: '+15550001111' }, secret: TOKEN };
const eleven = { provider: 'elevenlabs', name: 'Voice', target: { voice_id: VOICE }, secret: KEY };
const balance = async () => (await call(env, 'GET', '/api/v1/account', { auth: 'alice' })).body.balance_microdollars;
const linkCall = (id, operation, input) => call(env, 'POST', `/api/v1/links/${id}/call`, { auth: 'alice', body: { operation, input } });

async function live(body) {
  const made = await call(env, 'POST', '/api/v1/links', { auth: 'alice', body });
  expect(made.status).toBe(200);
  expect((await call(env, 'POST', `/api/v1/links/${made.body.id}/verify`, { auth: 'alice' })).body).toMatchObject({ verified: true, status: 'live' });
  return made.body;
}

describe('secret provider links', () => {
  it('seal the secret, never show it, and send an SMS and a spoken call', async () => {
    const link = await live(twilio);
    expect(JSON.stringify(link)).not.toContain(TOKEN);
    const listed = await call(env, 'GET', '/api/v1/links', { auth: 'alice' });
    expect(JSON.stringify(listed.body)).not.toContain(TOKEN);
    const stored = await env.ACCOUNTS.get('alice').storage.get(`lnk:${link.id}`);
    expect(stored.sealed_secret).toMatchObject({ kid: 'test-sealing-1' });
    expect(JSON.stringify([...(await env.ACCOUNTS.get('alice').storage.list()).values()])).not.toContain(TOKEN);

    const before = await balance();
    const sms = await linkCall(link.id, 'sms', { to: '+15552223333', body: 'Your circle approved the publish.' });
    expect(sms.status).toBe(200);
    expect(sms.body).toMatchObject({ sid: 'SM1', status: 'queued', provider: 'twilio', operation: 'sms', cost_microdollars: price('link_call') });
    expect(before - await balance()).toBe(price('link_call'));
    const sent = calls.at(-1);
    expect(new URLSearchParams(sent.body).get('From')).toBe('+15550001111');

    const spoken = await linkCall(link.id, 'call', { to: '+15552223333', say: 'Approve <now> & "later"' });
    expect(spoken.body).toMatchObject({ sid: 'CA1', operation: 'call' });
    expect(new URLSearchParams(calls.at(-1).body).get('Twiml')).toBe('<Response><Say>Approve &lt;now&gt; &amp; &quot;later&quot;</Say></Response>');

    const got = await call(env, 'GET', `/api/v1/links/${link.id}`, { auth: 'alice' });
    expect(got.body.spend_month).toMatchObject({ calls: 2, link_call: 2, microdollars: 2 * price('link_call') });
  });

  it('returns ElevenLabs speech as audio, with the cost in headers', async () => {
    const link = await live(eleven);
    const spoken = await linkCall(link.id, 'tts', { text: 'Hello there' });
    expect(spoken.status).toBe(200);
    expect(spoken.headers.get('Content-Type')).toBe('audio/mpeg');
    expect(spoken.headers.get('X-Cost-Microdollars')).toBe(String(price('link_call')));
    expect(calls.at(-1).url).toBe(`https://api.elevenlabs.io/v1/text-to-speech/${VOICE}`);
  });

  it('checks input before charging, refuses token handout, and keeps the charge on a vendor refusal', async () => {
    const link = await live(twilio);
    const before = await balance();
    expect((await linkCall(link.id, 'sms', { to: '5552223333', body: 'x' })).body.code).toBe('invalid_input');
    expect((await linkCall(link.id, 'sms', { to: '+15552223333', body: 'x'.repeat(321) })).body.code).toBe('invalid_input');
    expect((await linkCall(link.id, 'fax', { to: '+15552223333' })).body.code).toBe('operation_not_allowed');
    expect(await balance()).toBe(before);
    const handed = await call(env, 'POST', `/api/v1/links/${link.id}/token`, { auth: 'alice', body: { operation: 'sms' } });
    expect(handed.body.code).toBe('operation_not_handed_out');

    refuse = true;
    const refused = await linkCall(link.id, 'sms', { to: '+15552223333', body: 'hi' });
    expect(refused.status).toBe(502);
    expect(refused.body).toMatchObject({ code: 'vendor_refused', vendor_status: 401, cost_microdollars: price('link_call') });
    expect(JSON.stringify(refused.body)).not.toContain(TOKEN);
  });

  it('refuses a bad secret at create and at verify, and secrets on workload links', async () => {
    expect((await call(env, 'POST', '/api/v1/links', { auth: 'alice', body: { ...twilio, secret: 'short' } })).body.code).toBe('invalid_link');
    expect((await call(env, 'POST', '/api/v1/links', { auth: 'alice', body: { ...twilio, target: { ...twilio.target, from: '555' } } })).body.code).toBe('invalid_link');
    const wrong = await call(env, 'POST', '/api/v1/links', { auth: 'alice', body: { ...twilio, secret: 'd'.repeat(32) } });
    const verified = await call(env, 'POST', `/api/v1/links/${wrong.body.id}/verify`, { auth: 'alice' });
    expect(verified.body).toMatchObject({ verified: false });
    expect((await linkCall(wrong.body.id, 'sms', { to: '+15552223333', body: 'hi' })).body.code).toBe('link_not_live');
    const google = { provider: 'google', name: 'Vertex', kinds: ['vertex'], secret: TOKEN, target: { project_number: '123456789012', pool_id: 'dba-pool', provider_id: 'dba-provider', project_id: 'my-project', region: 'us-central1' } };
    expect((await call(env, 'POST', '/api/v1/links', { auth: 'alice', body: google })).body.code).toBe('invalid_link');
  });

  it('stays off where its flag is off (off by default outside local mode)', async () => {
    env.PROVIDER_FLAGS = JSON.stringify({ twilio_links: false });
    expect((await call(env, 'POST', '/api/v1/links', { auth: 'alice', body: twilio })).body.code).toBe('provider_disabled');
  });

  it('fits link_call counts and passes the price floor', async () => {
    expect(passesFloor('link_call')).toBe(true);
    const link = await live(twilio);
    const m = meter(env);
    await linkCall(link.id, 'sms', { to: '+15552223333', body: 'one' });
    t += 86400000; await settleTally(env); m.reset();
    expect((await linkCall(link.id, 'sms', { to: '+15552223333', body: 'two' })).status).toBe(200);
    const got = m.read();
    expect(got.doRequests, got.ops.join(' ')).toBeLessThanOrEqual(OPERATIONS.link_call.doRequests);
    expect(got.rowWrites).toBeLessThanOrEqual(OPERATIONS.link_call.rowWrites);
  });
});

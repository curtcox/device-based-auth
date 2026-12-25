import { describe, it, expect, beforeEach, vi } from 'vitest';
import { call, newDevice, enroll, ORIGIN, runAlarms } from '../test-utils/env.js';
import { costHarness, later, within, withinSum } from '../test-utils/cost-harness.js';
import { inspectCredential, createProof } from '../packages/verify/src/index.js';
import { hotp } from './services/totp.js';

// Signing up, re-verifying and getting back into an account (B9), measured as in cost-counts.test.js.
const h = costHarness();
const { measured } = h;

describe.each([15, 31])('sign-up and recovery cost what the policy counts (starting January %i)', day => {
  beforeEach(() => { h.t = Date.UTC(2026, 0, day, 12); });

  it('issue by completing a paid sign-up (B9)', async () => {
    const { env, m } = h;
    const device = await newDevice();
    const { ticket } = (await call(env, 'POST', '/api/v1/signup', { body: { request: await device.enrollRequest({ device: { name: 'a' } }), credit_cents: 500, accept_terms: true } })).body;
    await call(env, 'POST', '/api/v1/dev/signup-paid', { body: { ticket } });
    // The audience registry seeds itself once per deployment, not per sign-up.
    await enroll(env, 'alice', await newDevice());
    m.reset();
    const proof = await createProof({ privateKey: device.privateKey, publicJwk: device.publicJwk, method: 'POST', url: `${ORIGIN}/api/v1/signup/complete`, credential: ticket });
    expect((await call(env, 'POST', '/api/v1/signup/complete', { body: { ticket }, headers: { DPoP: proof } })).body.status).toBe('complete');
    within('issue', m.read(), later(11, 16));
  });

  it('re-verifying a dashboard device through a gate is one gate (B9)', async () => {
    const { env, m } = h;
    const device = await newDevice();
    const credential = (await enroll(env, 'alice', device, { aud: ['devicebasedauth.org'], grants: [{ actions: ['dba:session'] }] })).approve.body.credential;
    const created = (await call(env, 'POST', '/api/v1/gates', { auth: 'alice', body: { kind: 'totp', label: 'App' } })).body;
    const A = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ234567'; let bits = 0; let value = 0; const secret = [];
    for (const c of created.setup.secret) { value = (value << 5) | A.indexOf(c); bits += 5; if (bits >= 8) { secret.push((value >>> (bits - 8)) & 255); bits -= 8; } }
    const code = () => hotp(new Uint8Array(secret), Math.floor(h.t / 30000));
    await call(env, 'POST', `/api/v1/gates/${created.id}/activate`, { auth: 'alice', body: { code: await code() } });
    h.t += 60000;
    const path = '/api/v1/session/reverify';
    const reverify = async body => call(env, 'POST', path, { headers: await device.headers('POST', path, credential), body });
    // Asking is a free dashboard request (like confirming the dashboard sign-in gate); what it
    // writes (the charge and the request row) and the answer are the gate's.
    m.reset();
    expect((await reverify({})).body.status).toBe('pending');
    const opened = m.read(); m.reset();
    expect((await reverify({ gate: created.id, totp: { code: await code() } })).body.status).toBe('reverified');
    const answered = m.read();
    within('gate', { doRequests: answered.doRequests, rowWrites: opened.rowWrites + answered.rowWrites, ops: [...opened.ops, ...answered.ops] }, later(0, 1));
  });

  it('recovery onto a new device: an issue, given free and bounded by the codes (B9)', async () => {
    const { env } = h;
    const shard = vi.spyOn(Math, 'random').mockReturnValue(0);
    const { codes } = (await call(env, 'POST', '/api/v1/settings/recovery-codes', { auth: 'alice' })).body;
    await enroll(env, 'alice', await newDevice()); // the registry seeds itself once per deployment
    // The measured recovery also initializes a cold shard. Random allocation otherwise makes
    // this extra row appear only sometimes, hiding the month-boundary worst case.
    shard.mockReturnValueOnce(0).mockReturnValueOnce(0.5);
    const recover = async code => { const d = await newDevice(); return call(env, 'POST', '/api/v1/recover', { body: { account: 'alice', code, request: await d.enrollRequest({ device: { name: 'p' } }) } }); };
    within('issue', await measured(async () => { const r = await recover(codes.shift()); expect(r.body.status).toBe('recovered'); return r; }), later(11, 16));
  });

  it('recovery by gate: one gate request and an issue given free (B9)', async () => {
    const { env } = h;
    const phone = await newDevice();
    const phoneCred = (await enroll(env, 'alice', phone, { aud: ['devicebasedauth.org'], grants: [{ actions: ['dba:approvals:answer'] }] })).approve.body.credential;
    const gate = (await call(env, 'POST', '/api/v1/gates', { auth: 'alice', body: { kind: 'dba-device', label: 'Phone', device_id: inspectCredential(phoneCred).payload.sub } })).body.id;
    const recoverOnce = async () => {
      const d = await newDevice();
      const asked = (await call(env, 'POST', '/api/v1/recover', { body: { account: 'alice', via: 'gate', request: await d.enrollRequest({ device: { name: 'p' } }) } })).body;
      const id = (await call(env, 'GET', '/api/v1/gate-requests', { headers: await phone.headers('GET', '/api/v1/gate-requests', phoneCred) })).body.items.find(r => r.purpose === 'recover' && r.status === 'pending').id;
      const answer = `/api/v1/gate-requests/${id}/answer`;
      await call(env, 'POST', answer, { headers: await phone.headers('POST', answer, phoneCred), body: { gate, decision: 'allow', number: asked.number } });
      const path = '/api/v1/recover/complete';
      const done = await call(env, 'POST', path, { body: { ticket: asked.ticket }, headers: { DPoP: await createProof({ privateKey: d.privateKey, publicJwk: d.publicJwk, method: 'POST', url: `${ORIGIN}${path}`, credential: asked.ticket }) } });
      expect(done.body.status).toBe('recovered');
      return done;
    };
    // Listing the phone's requests is a read; the rest is the gate and the issue.
    withinSum(['gate', 'issue', 'read'], await measured(recoverOnce), later(11 + 1, 16 + 1));
  });

  it('verifying an address and starting a recovery by email are one email each (B9)', async () => {
    const { env, m } = h;
    Object.assign(env, { EMAIL_PROVIDER: 'ses', SES_REGION: 'us-east-1', SES_ACCESS_KEY_ID: 'AKIDTEST', SES_SECRET_ACCESS_KEY: 'secret', EMAIL_FROM: 'dba <security@devicebasedauth.org>' });
    const sent = []; env.EMAIL_FETCH = async (url, init) => { sent.push(JSON.parse(init.body).Content.Simple.Body.Text.Data); return new Response('{}', { status: 200 }); };
    const tokenIn = (text, prefix) => text.match(new RegExp(`#(${prefix}[A-Za-z0-9_.-]+)`))[1];
    await enroll(env, 'alice', await newDevice()); // the registry seeds itself once per deployment
    // Asking, sending (the account's alarm) and using the link: one email, plus a read's worth for
    // the link (its check, the registry's index row, the profile row and its audit row); each link
    // exists only because an email was paid for.
    m.reset();
    await call(env, 'POST', '/api/v1/account/email', { auth: 'alice', body: { email: 'alice@example.com' } });
    await runAlarms(env);
    await call(env, 'POST', '/api/v1/account/email/verify', { body: { token: tokenIn(sent.at(-1), 'emv_') } });
    withinSum(['notice', 'read'], m.read(), later(0, 2 + 1));
    // A recovery by email: the registry lookup, the request row (pruned by the alarm later) and one
    // email (free when the balance cannot pay; at most three an hour per account).
    const d = await newDevice();
    m.reset();
    await call(env, 'POST', '/api/v1/recover', { body: { via: 'email', email: 'alice@example.com', request: await d.enrollRequest({ device: { name: 'p' } }) } });
    await runAlarms(env);
    withinSum(['notice', 'read'], m.read(), later(0, 2 + 1));
  });
});

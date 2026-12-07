// Frame 1.4 durable gate requests (spec/frame.md §5.5, STATUS B20 FK1) end to end in Node: the real
// browser SDK slot and Worker, and a fake https://cronly.org that asks DBA's /authorize about every
// request, so gate requests, answers and withdrawals are DBA's own.
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import { FrameSession } from './session.js';
import { FrameDBA } from './store.js';
import { LIMITS } from './policy.js';
import { missingText } from './durable.js';
import { isSharedOrigin } from './origins.js';
import { testEnv, call, worker, ORIGIN } from '../../../test-utils/env.js';

let env; let key; let counter = 0; let seen;
const GRANTS = [{ audience: 'cronly.org', actions: ['cronly:read', 'cronly:run'], limits: { spend_usd_per_month: 2 } }];
const GATED = [{ actions: ['cronly:read', 'cronly:run'], limits: { spend_usd_per_month: 2 }, require: { gates: [{ any: ['owner'], timeout_s: 3600 }] } }];
const JOB = 'https://cronly.org/api/jobs/pages--1/run';

beforeEach(async () => {
  env = await testEnv();
  for (const who of ['alice', 'operator']) await call(env, 'POST', '/api/v1/dev/deposit', { auth: who, body: { amount_microdollars: 5_000_000 } });
  key = (await call(env, 'POST', '/api/v1/keys', { auth: 'operator', body: { name: 'cronly', scopes: ['authorize'] } })).body.secret;
  seen = [];
  vi.stubGlobal('location', { origin: ORIGIN, href: `${ORIGIN}/frame/v1.4/` });
  vi.stubGlobal('window', { addEventListener() {}, removeEventListener() {} });
  vi.stubGlobal('fetch', async (input, init) => {
    const request = new Request(input, init);
    const url = new URL(request.url);
    if (url.origin === ORIGIN) {
      const response = await worker.fetch(request, env);
      if (url.pathname === '/api/v1/enrollments' && response.ok) return Response.json({ ...await response.json(), interval: 0.01 });
      return response;
    }
    if (url.origin === 'https://cronly.org') return cronly(request);
    throw new TypeError('fetch failed');
  });
});
afterEach(() => { vi.unstubAllGlobals(); });

/** A site that asks DBA about each request, as @devicebasedauth/verify's site helpers do. */
async function cronly(request) {
  const body = await request.text();
  seen.push({ method: request.method, body, idempotency: request.headers.get('Idempotency-Key') });
  const result = await call(env, 'POST', '/api/v1/authorize', { auth: `ApiKey ${key}`, body: { credential: request.headers.get('Authorization').slice(4), proof: request.headers.get('DPoP'), request: { method: request.method, url: request.url }, audience: 'cronly.org', action: 'cronly:run' } });
  if (result.body.code === 'use_dpop_nonce') return Response.json(result.body, { status: 401, headers: { 'DPoP-Nonce': result.body.dpop_nonce } });
  if (result.body.allow) return Response.json({ ran: true, body });
  return Response.json(result.body, { status: 403 });
}

const waitFor = async (check, what = 'condition') => {
  for (let i = 0; i < 500; i++) { const value = check(); if (value) return value; await new Promise(resolve => setTimeout(resolve, 10)); }
  throw new Error(`timed out waiting for ${what}`);
};

function frame({ origin = `https://app-${++counter}.example` } = {}) {
  const messages = []; const shows = []; const popups = [];
  const session = new FrameSession({
    port: { postMessage: message => messages.push(message) }, embedder: { origin, development: false, shared: isSharedOrigin(origin) },
    panel: { show: (reason, view) => { shows.push({ reason, view }); return 320; }, hide: () => shows.push({ reason: 'hidden' }) },
    release: '1.4', storage: 'session', selfOrigin: ORIGIN, label: `${origin} (Test)`,
    slot: name => new FrameDBA({ origin: ORIGIN, name: name ? `${origin}#${name}` : origin, storage: 'session', requestedBy: origin }),
    openPopup: (url, name) => { const popup = { url, name, close() {} }; popups.push(popup); return popup; },
    listen: () => () => {}
  });
  const of = type => messages.filter(m => m.type === type);
  const last = type => of(type).at(-1);
  return { origin, session, messages, shows, popups, of, last, send: data => session.handle(data) };
}

/** Connect, with the owner adding an owner gate on approval. */
async function connected(f = frame()) {
  const done = f.send({ type: 'connect', grants: GRANTS });
  const consent = await waitFor(() => f.shows.find(s => s.reason === 'consent'), 'consent panel');
  consent.view.review();
  const ticket = new URL(f.popups.at(-1).url).hash.slice(1);
  expect((await call(env, 'POST', '/api/v1/enrollments/approve', { auth: 'alice', body: { request: ticket, grants: GATED } })).status).toBe(200);
  await done;
  await waitFor(() => f.last('connected'), 'connected');
  return f;
}

const run = (id, body = '{"job":1}', extra = {}) => ({ type: 'request', id, method: 'POST', url: JOB, headers: { 'Content-Type': 'application/json', 'Idempotency-Key': 'idem-1' }, body, durable: true, ...extra });
const answer = (gate, decision = 'allow') => call(env, 'POST', `/api/v1/gate-requests/${gate}/answer`, { auth: 'alice', body: { gate: 'owner', decision } });

describe('durable gate requests (frame 1.4, §5.5)', () => {
  it('answers pending at once, reports status, and resumes the same request once allowed', async () => {
    const f = await connected();
    await f.send(run('r1'));
    const pending = f.last('pending');
    expect(pending).toMatchObject({ id: 'r1', gate_request: expect.stringMatching(/^gtr_/), not_before: expect.any(Number), expires_at: expect.any(Number) });
    expect(f.of('error')).toEqual([]);
    expect(f.shows.some(s => s.reason === 'gate')).toBe(false); // no five-minute wait, no gate panel
    const gate = pending.gate_request;

    await f.send({ type: 'gate_status', id: 's1', gate_request: gate });
    expect(f.last('gate_status')).toMatchObject({ id: 's1', gate_request: gate, status: 'pending', missing: expect.stringMatching(/^1 of 1 gate entry waiting; decided by \d{4}-\d\d-\d\d \d\d:\d\d UTC$/) });

    await answer(gate);
    vi.spyOn(Date, 'now').mockReturnValue(Date.now() + 3000); // past the status read interval
    await f.send({ type: 'gate_status', gate_request: gate });
    expect(f.last('gate_status')).toMatchObject({ gate_request: gate, status: 'allowed', missing: '' });
    vi.restoreAllMocks();

    // A different body is not what the gate approved.
    await f.send({ type: 'resume', id: 'r2', gate_request: gate, request: run('x', '{"job":2}') });
    expect(f.last('error')).toMatchObject({ id: 'r2', code: 'gate_mismatch' });

    // The same request, without its Idempotency-Key: the frame sends the original one.
    const same = run('x'); delete same.headers['Idempotency-Key'];
    await f.send({ type: 'resume', id: 'r3', gate_request: gate, request: same });
    expect(f.last('head')).toMatchObject({ id: 'r3', status: 200 });
    expect(seen.at(-1)).toMatchObject({ body: '{"job":1}', idempotency: 'idem-1' });
    expect(f.last('end')).toEqual({ type: 'end', id: 'r3' });

    // Used: it cannot be resumed again.
    await f.send({ type: 'resume', id: 'r4', gate_request: gate, request: run('x') });
    expect(f.last('error')).toMatchObject({ id: 'r4', code: 'gate_not_found' });
  });

  it('keeps the record across a reload of the frame, and not for another origin', async () => {
    const f = await connected();
    await f.send(run('r1'));
    const gate = f.last('pending').gate_request;
    // A reloaded frame for the same embedder (the same slot) still knows it.
    const again = frame({ origin: f.origin });
    await again.session.start();
    await again.send({ type: 'gate_status', id: 's', gate_request: gate });
    expect(again.last('gate_status')).toMatchObject({ status: 'pending' });
    // Another embedder's frame does not.
    const other = await connected();
    await other.send({ type: 'gate_status', id: 's', gate_request: gate });
    expect(other.last('error')).toMatchObject({ id: 's', code: 'gate_not_found' });
    await other.send({ type: 'cancel_gate', id: 'c', gate_request: gate });
    expect(other.last('error')).toMatchObject({ id: 'c', code: 'gate_not_found' });
  });

  it('resuming before the gate decides answers pending again with the same gate request', async () => {
    const f = await connected();
    await f.send(run('r1'));
    const gate = f.last('pending').gate_request;
    await f.send({ type: 'resume', id: 'r2', gate_request: gate, request: run('x') });
    expect(f.last('pending')).toMatchObject({ id: 'r2', gate_request: gate });
    expect(seen.map(s => s.idempotency)).toEqual(['idem-1', 'idem-1']);
  });

  it('a denial ends it: status denied, and a resume is refused', async () => {
    const f = await connected();
    await f.send(run('r1'));
    const gate = f.last('pending').gate_request;
    await answer(gate, 'deny');
    await f.send({ type: 'gate_status', gate_request: gate });
    expect(f.last('gate_status')).toMatchObject({ status: 'denied' });
    await f.send({ type: 'resume', id: 'r2', gate_request: gate, request: run('x') });
    expect(f.last('error')).toMatchObject({ id: 'r2', code: 'gate_not_found' });
  });

  it('cancel_gate withdraws the request at DBA for its requester', async () => {
    const f = await connected();
    await f.send(run('r1'));
    const gate = f.last('pending').gate_request;
    await f.send({ type: 'cancel_gate', id: 'c1', gate_request: gate });
    expect(f.last('gate_cancelled')).toEqual({ type: 'gate_cancelled', id: 'c1', gate_request: gate, withdrawn: true });
    expect((await answer(gate)).status).toBe(404);
    await f.send({ type: 'gate_status', gate_request: gate });
    expect(f.last('error')).toMatchObject({ code: 'gate_not_found' });
  });

  it('bounds the open gate requests per embedder', async () => {
    const f = await connected();
    const dba = f.session.dba;
    dba.state.gates = Array.from({ length: LIMITS.gateRequests }, (_, i) => ({ gate_request: `gtr_${String(i).padStart(16, '0')}`, cid: dba.payload.cid, method: 'POST', url: JOB, body_sha256: '', idempotency_key: null, created_at: 0, expires_at: Math.floor(Date.now() / 1000) + 600 }));
    await f.send(run('r1'));
    expect(f.last('error')).toMatchObject({ id: 'r1', code: 'limit_exceeded' });
    expect(seen).toEqual([]);
  });

  it('without durable, a request still waits as in 1.2 and 1.3', async () => {
    const f = await connected();
    const sent = f.send({ ...run('r1'), durable: undefined });
    await waitFor(() => f.shows.some(s => s.reason === 'gate'), 'gate panel');
    expect(f.of('pending')).toEqual([]);
    const gate = (await call(env, 'GET', '/api/v1/gate-requests', { auth: 'alice' })).body.items[0].id;
    await answer(gate);
    await sent;
    expect(f.last('head')).toMatchObject({ id: 'r1', status: 200 });
  });
});

describe('missingText', () => {
  it('is bounded plain text, empty once settled', () => {
    expect(missingText({ status: 'pending', entries: [{ outcome: 'allow', deadline: 0 }, { outcome: null, deadline: Date.UTC(2026, 11, 8, 9) }] })).toBe('1 of 2 gate entries waiting; decided by 2026-12-08 09:00 UTC');
    expect(missingText({ status: 'allowed', entries: [] })).toBe('');
    expect(missingText(null)).toBe('');
  });
});

// The frame protocol (spec/frame.md §11) end to end in Node: the real browser SDK slot and the real
// Worker (in-memory Durable Objects) for enrollment, approval and revocation, with a fake audience
// at https://cronly.org and fake port, panel and popups.
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import { FrameSession, pump, readLimited } from './session.js';
import { FrameDBA } from './store.js';
import { LIMITS } from './policy.js';
import { isSharedOrigin } from './origins.js';
import { testEnv, call, worker, ORIGIN } from '../../../test-utils/env.js';

let env; let audience; let counter = 0;
const GRANTS = [{ audience: 'cronly.org', actions: ['cronly:read', 'cronly:run'], resources: ['job:pages--*'], limits: { spend_usd_per_month: 2 } }];

beforeEach(async () => {
  env = await testEnv();
  await call(env, 'POST', '/api/v1/dev/deposit', { auth: 'alice', body: { amount_microdollars: 5_000_000 } });
  audience = vi.fn(async () => new Response('{"ok":true}', { headers: { 'Content-Type': 'application/json', 'DPoP-Nonce': 'nonce-1', 'x-cost-micros': '40' } }));
  vi.stubGlobal('location', { origin: ORIGIN, href: `${ORIGIN}/frame/v1/` });
  vi.stubGlobal('window', { addEventListener() {}, removeEventListener() {} });
  vi.stubGlobal('fetch', async (input, init) => {
    const request = new Request(input, init);
    const url = new URL(request.url);
    if (url.origin === ORIGIN) {
      const response = await worker.fetch(request, env);
      // Poll quickly instead of every 3 s.
      if (url.pathname === '/api/v1/enrollments' && response.ok) return Response.json({ ...await response.json(), interval: 0.01 });
      return response;
    }
    if (url.origin === 'https://cronly.org') return audience(request);
    throw new TypeError('fetch failed');
  });
});
afterEach(() => { vi.unstubAllGlobals(); });

const waitFor = async (check, what = 'condition') => {
  for (let i = 0; i < 500; i++) { const value = check(); if (value) return value; await new Promise(resolve => setTimeout(resolve, 10)); }
  throw new Error(`timed out waiting for ${what}`);
};

function frame({ origin = `https://app-${++counter}.example`, development = false } = {}) {
  const messages = []; const shows = []; const popups = []; const listeners = new Set();
  const port = { postMessage: (message, transfer) => { messages.push(message); if (transfer?.length) expect(transfer[0]).toBe(message.bytes.buffer); } };
  const panel = { show: (reason, view) => { shows.push({ reason, view }); return 320; }, hide: () => shows.push({ reason: 'hidden' }) };
  const session = new FrameSession({
    port, embedder: { origin, development, shared: isSharedOrigin(origin) }, panel, release: '1.0', storage: 'session', selfOrigin: ORIGIN, label: `${origin} (Test)`,
    slot: name => new FrameDBA({ origin: ORIGIN, name: name ? `${origin}#${name}` : origin, storage: 'session', requestedBy: origin }),
    openPopup: (url, name) => { const popup = { url, name, closed: false, close() { this.closed = true; } }; popups.push(popup); return popup; },
    listen: handler => { listeners.add(handler); return () => listeners.delete(handler); }
  });
  const of = type => messages.filter(m => m.type === type);
  const last = type => of(type).at(-1);
  const send = data => session.handle(data);
  return { origin, session, messages, shows, popups, listeners, of, last, send };
}

/** connect, open the approval popup from the panel, approve as alice; resolves with the ticket. */
async function connectAndApprove(f, grants = GRANTS, owner = 'alice') {
  const before = f.of('connected').length; const shown = f.shows.length;
  const done = f.send({ type: 'connect', grants });
  const consent = await waitFor(() => f.shows.slice(shown).find(s => s.reason === 'consent'), 'consent panel');
  consent.view.review();
  const popup = f.popups.at(-1);
  expect(popup.name).toBe('devicebasedauth-approve');
  const ticket = new URL(popup.url).hash.slice(1);
  const approved = await call(env, 'POST', '/api/v1/enrollments/approve', { auth: owner, body: { request: ticket } });
  expect(approved.status).toBe(200);
  await done;
  await waitFor(() => f.of('connected').length > before, 'connected');
  return { ticket, cid: approved.body.cid };
}

const secrets = f => {
  const text = JSON.stringify(f.messages, (key, value) => value instanceof Uint8Array ? new TextDecoder().decode(value) : value);
  return { text, jws: /eyJ[\w-]+\.eyJ[\w-]+\.[\w-]+/.test(text) };
};

it('reads only aggregate circle policy through a real SDK credential without leaking secrets', async () => {
  const made = await call(env, 'POST', '/api/v1/gates', { auth: 'alice', body: { kind: 'circle', label: 'Private family', n: 1, min_wait_s: 30 } });
  const gate = made.body.id, f = frame();
  await connectAndApprove(f, [{ audience: 'devicebasedauth.org', actions: ['dba:circles:read'], resources: [gate], limits: { spend_usd_per_month: 0.01 } }]);
  await f.send({ type: 'request', id: 'policy', method: 'GET', url: `${ORIGIN}/api/v1/circles/${gate}/policy` });
  expect(f.last('head')).toMatchObject({ status: 200, headers: { 'cache-control': 'no-store' } });
  const body = JSON.parse(new TextDecoder().decode(f.last('chunk').bytes));
  expect(body).toMatchObject({ account: 'alice', gate: { id: gate, n: 1, min_wait_s: 30 } });
  expect(JSON.stringify(body)).not.toContain('Private family');
  expect(secrets(f).jws).toBe(false);
  await f.send({ type: 'request', id: 'roster', method: 'GET', url: `${ORIGIN}/api/v1/circles/${gate}` });
  expect(f.last('error')).toMatchObject({ id: 'roster', code: 'forbidden_destination' });
  f.session.close();
});

describe('manifest connect (frame v1.1, B11 J5)', () => {
  it('binds one manifest to the actual embedder and retains its app budget in the frame', async () => {
    const f = frame();
    await call(env, 'POST', '/api/v1/joined', { auth: 'alice', body: { sites: ['cronly.org'] } });
    const manifest = { dba_app: 1, name: 'Nightly app', origins: [f.origin], purpose: 'Run the app job each night.', grants: [{ aud: 'cronly.org', actions: ['cronly:run'], resources: ['job:nightly--*'], budget_usd_per_month: 1 }], budget_usd_per_month: 0.5 };
    const done = f.send({ type: 'connect', manifest });
    const consent = await waitFor(() => f.shows.find(s => s.reason === 'consent'));
    consent.view.review();
    const request = new URL(f.popups.at(-1).url).hash.slice(1);
    const described = await call(env, 'POST', '/api/v1/enrollments/describe', { body: { request } });
    expect(described.body).toMatchObject({ manifest, requested_by: f.origin });
    expect((await call(env, 'POST', '/api/v1/enrollments/approve', { auth: 'alice', body: { request } })).status).toBe(200);
    await done;
    expect(f.session.dba.payload.app).toMatchObject({ name: 'Nightly app', origin: f.origin, budget_usd_per_month: 0.5 });
    expect(secrets(f).jws).toBe(false);
    const before = f.shows.length;
    await f.send({ type: 'connect', manifest }); expect(f.shows).toHaveLength(before);
    await f.send({ type: 'connect', manifest: { ...manifest, origins: ['https://other.example'] } });
    expect(f.last('error').code).toBe('invalid_manifest');
  });

  it('signs a proposed periodic confirmation into enrollment, and refuses a malformed one', async () => {
    const f = await frame();
    const connect = { type: 'connect', grants: [{ audience: 'hashbin.org', actions: ['hashbin:content:write'], limits: { spend_usd_per_month: 1 } }] };
    await f.send({ ...connect, confirm: { every_s: 60 } });
    expect(f.last('error').code).toBe('invalid_confirm');
    const confirm = { every_s: 86400, gates: ['webauthn'] };
    const done = f.send({ ...connect, confirm });
    (await waitFor(() => f.shows.find(s => s.reason === 'consent'))).view.review();
    const request = new URL(f.popups.at(-1).url).hash.slice(1);
    expect((await call(env, 'POST', '/api/v1/enrollments/describe', { body: { request } })).body).toMatchObject({ confirm, requested_by: f.origin });
    expect((await call(env, 'POST', '/api/v1/enrollments/approve', { auth: 'alice', body: { request } })).status).toBe(200);
    await done;
    expect(f.last('connected')).toBeTruthy();
  });
});

describe('frame session (spec/frame.md)', () => {
  it('answers hello and status, refuses unknown types and oversized messages', async () => {
    const f = frame();
    await f.session.start();
    await f.send({ type: 'hello' });
    expect(f.last('ready')).toEqual({ type: 'ready', v: 1, release: '1.0', embedder: f.origin, storage: 'session' });
    await f.send({ type: 'status' });
    expect(f.last('status')).toEqual({ type: 'status', state: 'none', audiences: [], grants: [], expires_at: null, shared_origin: false });
    await f.send({ type: 'nope' }); await f.send('text');
    expect(f.of('error').map(e => e.code)).toEqual(['unknown_type', 'unknown_type']);
    await f.send({ type: 'request', id: 'big', body: 'x'.repeat(LIMITS.message) });
    expect(f.last('error')).toMatchObject({ id: 'big', code: 'limit_exceeded' });
    await f.send({ type: 'request', id: 'r1', method: 'GET', url: 'https://cronly.org/api/jobs' });
    expect(f.last('error')).toMatchObject({ id: 'r1', code: 'not_connected' });
  });

  it('enrolls through a popup opened from the panel, names the embedder as requested_by, and signs requests without leaking secrets', async () => {
    const f = frame();
    await f.session.start();
    const { ticket } = await connectAndApprove(f);
    expect(f.shows.find(s => s.reason === 'consent').view).toMatchObject({ origin: f.origin, aud: ['cronly.org'], storage: 'session', shared: false });
    expect(f.messages.find(m => m.type === 'show')).toEqual({ type: 'show', reason: 'consent', height: 320 });
    expect(f.of('status').map(s => s.state)).toEqual(['pending', 'active']);
    expect(f.last('connected')).toMatchObject({ audiences: ['cronly.org'], grants: [{ actions: ['cronly:read', 'cronly:run'], resources: ['job:pages--*'], limits: { spend_usd_per_month: 2 } }] });
    expect(f.last('hide')).toEqual({ type: 'hide' });
    const described = await call(env, 'POST', '/api/v1/enrollments/describe', { body: { request: ticket } });
    expect(described.body).toMatchObject({ requested_by: f.origin, return_origin: ORIGIN, device: { name: `${f.origin} (Test)`, kind: 'browser' } });

    await f.send({ type: 'request', id: 'r1', method: 'POST', url: 'https://cronly.org/api/jobs/pages--a/run', headers: { 'Content-Type': 'application/json', 'Idempotency-Key': 'k1' }, body: '{"x":1}' });
    expect(f.messages.slice(-3).map(m => m.type)).toEqual(['head', 'chunk', 'end']);
    expect(f.last('head')).toEqual({ type: 'head', id: 'r1', status: 200, headers: { 'content-type': 'application/json', 'x-cost-micros': '40' } });
    expect(new TextDecoder().decode(f.last('chunk').bytes)).toBe('{"ok":true}');
    const sent = audience.mock.calls[0][0];
    expect(sent.headers.get('Authorization')).toMatch(/^DBA eyJ/);
    expect(sent.headers.get('DPoP')).toMatch(/^eyJ/);
    expect(sent.headers.get('Idempotency-Key')).toBe('k1');
    expect(sent.credentials).toBe('omit');
    expect(sent.redirect).toBe('error');
    expect(await sent.text()).toBe('{"x":1}');
    const { text, jws } = secrets(f);
    expect(jws).toBe(false);
    expect(text).not.toContain(sent.headers.get('Authorization').slice(4));
    expect(text).not.toContain('nonce-1');
  });

  it('issues the kit\'s subetha.us grant: publish, subscribe and notify on @me/<ns>_* topics', async () => {
    const f = frame();
    const subetha = [{ audience: 'subetha.us', actions: ['subetha:publish', 'subetha:subscribe', 'subetha:notify'], resources: ['@me/pages_*'], limits: { spend_usd_per_month: 1 } }];
    await connectAndApprove(f, subetha);
    expect(f.last('connected')).toMatchObject({ audiences: ['subetha.us'], grants: [{ actions: ['subetha:publish', 'subetha:subscribe', 'subetha:notify'], resources: ['@me/pages_*'], limits: { spend_usd_per_month: 1 } }] });
  });

  it('answers a nonce challenge by sending again with a fresh proof', async () => {
    const f = frame();
    await connectAndApprove(f);
    audience.mockImplementationOnce(async () => Response.json({ error: 'use_dpop_nonce', code: 'use_dpop_nonce' }, { status: 401, headers: { 'DPoP-Nonce': 'fresh' } }));
    await f.send({ type: 'request', id: 'n1', method: 'GET', url: 'https://cronly.org/api/jobs' });
    expect(f.last('head')).toMatchObject({ id: 'n1', status: 200 });
    expect(audience).toHaveBeenCalledTimes(2);
  });

  it('refuses session and secret-writing actions', async () => {
    const f = frame();
    for (const actions of [['cronly:session'], ['subetha:session'], ['cronly:secrets:write']]) await f.send({ type: 'connect', grants: [{ ...GRANTS[0], actions }] });
    expect(f.of('error').map(e => e.code)).toEqual(['forbidden_action', 'forbidden_action', 'forbidden_action']);
    expect(f.shows).toEqual([]);
  });

  it('reuses a credential that covers the request, and replaces it (revoking the old one) for a wider one', async () => {
    const f = frame();
    const { cid: first } = await connectAndApprove(f);
    const shown = f.shows.length;
    await f.send({ type: 'connect', grants: [{ ...GRANTS[0], actions: ['cronly:read'], limits: { spend_usd_per_month: 1 } }] });
    expect(f.shows.length).toBe(shown);
    expect(f.of('connected')).toHaveLength(2);
    // A new frame for the same embedder (a reload) finds the stored credential.
    const again = frame({ origin: f.origin });
    await again.session.start();
    await again.send({ type: 'status' });
    expect(again.last('status')).toMatchObject({ state: 'active', audiences: ['cronly.org'] });
    const { cid: second } = await connectAndApprove(f, [{ ...GRANTS[0], actions: ['cronly:read', 'cronly:run', 'cronly:change'] }]);
    expect(second).not.toBe(first);
    expect((await call(env, 'GET', `/api/v1/credentials/${first}`, { auth: 'alice' })).body.state).toBe('revoked');
    expect((await call(env, 'GET', `/api/v1/credentials/${second}`, { auth: 'alice' })).body.state).toBe('active');
    expect(f.last('connected').grants[0].actions).toContain('cronly:change');
  });

  it('asks for a new approval when the person revoked the stored credential in DBA', async () => {
    const f = frame();
    const { cid: first } = await connectAndApprove(f);
    expect((await call(env, 'DELETE', `/api/v1/credentials/${first}`, { auth: 'alice' })).status).toBe(200);
    // The same open frame, then a reload: both ask again instead of offering the revoked credential.
    const { cid: second } = await connectAndApprove(f);
    expect(second).not.toBe(first);
    expect((await call(env, 'DELETE', `/api/v1/credentials/${second}`, { auth: 'alice' })).status).toBe(200);
    const again = frame({ origin: f.origin });
    await again.session.start();
    const { cid: third } = await connectAndApprove(again);
    await again.send({ type: 'request', id: 'after', method: 'GET', url: 'https://cronly.org/x' });
    expect(again.last('head')).toMatchObject({ id: 'after', status: 200 });
    expect((await call(env, 'GET', `/api/v1/credentials/${third}`, { auth: 'alice' })).body.state).toBe('active');
    expect(secrets(again).jws).toBe(false);
  });

  it('deletes a revoked credential even when the new approval is declined', async () => {
    const f = frame();
    const { cid } = await connectAndApprove(f);
    await call(env, 'DELETE', `/api/v1/credentials/${cid}`, { auth: 'alice' });
    const shown = f.shows.length;
    const done = f.send({ type: 'connect', grants: GRANTS });
    (await waitFor(() => f.shows.slice(shown).find(s => s.reason === 'consent'))).view.cancel();
    await done;
    expect(f.last('error')).toMatchObject({ code: 'consent_declined' });
    expect(f.last('status')).toMatchObject({ state: 'revoked', grants: [] });
    const reload = frame({ origin: f.origin });
    await reload.session.start();
    await reload.send({ type: 'status' });
    expect(reload.last('status').state).toBe('none');
  });

  it('keeps the stored credential when DBA cannot be asked or another tab replaced it', async () => {
    const f = frame(); const old = frame({ origin: f.origin });
    await connectAndApprove(f);
    await old.session.start();
    // f replaces the credential, which revokes the one `old` still holds in memory.
    const { cid: wider } = await connectAndApprove(f, [{ ...GRANTS[0], actions: ['cronly:read', 'cronly:run', 'cronly:change'] }]);
    const shown = old.shows.length;
    await old.send({ type: 'connect', grants: GRANTS });
    expect(old.shows.length).toBe(shown);
    expect(old.session.dba.payload.cid).toBe(wider);
    const api = vi.spyOn(old.session.dba, 'api').mockRejectedValue(new TypeError('offline'));
    await old.send({ type: 'connect', grants: GRANTS });
    expect(api).toHaveBeenCalled();
    expect(old.shows.length).toBe(shown);
    expect(old.of('connected')).toHaveLength(2);
    // Any other refusal says nothing about revocation.
    api.mockRejectedValue(Object.assign(new Error('busy'), { status: 429, code: 'rate_limited' }));
    await old.send({ type: 'connect', grants: GRANTS });
    expect(old.of('connected')).toHaveLength(3);
  });

  it('reports a declined consent and keeps the session unconnected', async () => {
    const f = frame();
    const done = f.send({ type: 'connect', grants: GRANTS });
    const consent = await waitFor(() => f.shows.find(s => s.reason === 'consent'));
    // Shown at its real width, the panel's new height is sent again; an unchanged one is not.
    f.session.resized(410); f.session.resized(410);
    expect(f.of('show').map(m => [m.reason, m.height])).toEqual([['consent', 320], ['consent', 410]]);
    consent.view.cancel();
    await done;
    expect(f.last('error')).toMatchObject({ code: 'consent_declined' });
    expect(f.last('status').state).toBe('none');
    expect(f.last('hide')).toBeTruthy();
    f.session.resized(500);
    expect(f.of('show')).toHaveLength(2);
  });

  it('enforces request ids and the open-request and stream limits', async () => {
    const f = frame();
    await connectAndApprove(f);
    const signals = [];
    audience.mockImplementation(request => new Promise((_, reject) => { signals.push(request.signal); request.signal.addEventListener('abort', () => reject(new DOMException('aborted', 'AbortError'))); }));
    await f.send({ type: 'request', id: 'bad id!', method: 'GET', url: 'https://cronly.org/x' });
    expect(f.last('error')).toEqual({ type: 'error', code: 'limit_exceeded', message: expect.any(String) });
    for (let i = 0; i < 4; i++) f.send({ type: 'request', id: `s${i}`, method: 'GET', url: 'https://cronly.org/stream', stream: true });
    await f.send({ type: 'request', id: 's4', method: 'GET', url: 'https://cronly.org/stream', stream: true });
    expect(f.last('error')).toMatchObject({ id: 's4', code: 'limit_exceeded' });
    for (let i = 0; i < 12; i++) f.send({ type: 'request', id: `r${i}`, method: 'GET', url: 'https://cronly.org/x' });
    await f.send({ type: 'request', id: 'r0', method: 'GET', url: 'https://cronly.org/x' });
    expect(f.last('error')).toMatchObject({ id: 'r0', code: 'limit_exceeded' });
    await f.send({ type: 'request', id: 'r16', method: 'GET', url: 'https://cronly.org/x' });
    expect(f.last('error')).toMatchObject({ id: 'r16', code: 'limit_exceeded' });
    await waitFor(() => signals.length === 16, 'sixteen open fetches');
    // abort { id } tells the embedder; closing the port aborts the rest silently.
    await f.send({ type: 'abort', id: 'r3' });
    await waitFor(() => f.of('error').some(e => e.id === 'r3'));
    expect(f.of('error').find(e => e.id === 'r3').code).toBe('aborted');
    const before = f.messages.length;
    f.session.close();
    await waitFor(() => signals.every(s => s.aborted), 'every fetch aborted');
    await new Promise(resolve => setTimeout(resolve, 20));
    expect(f.messages.length).toBe(before);
  });

  it('refuses a non-streaming response over 4 MiB and streams large bodies in 64 KiB chunks', async () => {
    const f = frame();
    await connectAndApprove(f);
    audience.mockImplementation(async () => new Response(new Uint8Array(LIMITS.responseBody + 1)));
    await f.send({ type: 'request', id: 'big', method: 'GET', url: 'https://cronly.org/big' });
    expect(f.last('error')).toMatchObject({ id: 'big', code: 'response_too_large' });
    expect(f.of('head')).toHaveLength(0);
    await f.send({ type: 'request', id: 'stream', method: 'GET', url: 'https://cronly.org/big', stream: true });
    const chunks = f.of('chunk').filter(c => c.id === 'stream');
    expect(chunks.every(c => c.bytes.byteLength <= LIMITS.chunk)).toBe(true);
    expect(chunks.reduce((n, c) => n + c.bytes.byteLength, 0)).toBe(LIMITS.responseBody + 1);
    expect(f.last('end')).toEqual({ type: 'end', id: 'stream' });
  });

  it('shows the gate panel while a gate decides, then passes the answer', async () => {
    const f = frame();
    await connectAndApprove(f);
    audience.mockImplementationOnce(async () => Response.json({ code: 'gate_pending', gate_request: { id: 'gr_1', retry_after: 1 } }, { status: 403 }));
    await f.send({ type: 'request', id: 'g1', method: 'POST', url: 'https://cronly.org/api/jobs/pages--a/run' });
    expect(f.shows.some(s => s.reason === 'gate')).toBe(true);
    expect(f.of('status').map(s => s.state)).toContain('gate_pending');
    expect(f.last('status').state).toBe('active');
    expect(f.last('head')).toMatchObject({ id: 'g1', status: 200 });
    audience.mockImplementationOnce(async () => Response.json({ code: 'gate_pending', gate_request: { id: 'gr_2', retry_after: 1 } }, { status: 403 }))
      .mockImplementationOnce(async () => Response.json({ code: 'gate_denied' }, { status: 403 }));
    await f.send({ type: 'request', id: 'g2', method: 'POST', url: 'https://cronly.org/api/jobs/pages--a/run' });
    expect(f.last('error')).toMatchObject({ id: 'g2', code: 'gate_denied' });
  }, 15000);

  it('forgets only after the person confirms in the popup: revokes the credential and deletes the key', async () => {
    const f = frame();
    const { cid } = await connectAndApprove(f);
    // Declining first changes nothing.
    const declined = f.send({ type: 'forget' });
    (await waitFor(() => f.shows.findLast(s => s.reason === 'confirm_forget'))).view.cancel();
    await declined;
    expect(f.last('error')).toMatchObject({ code: 'consent_declined' });
    expect((await call(env, 'GET', `/api/v1/credentials/${cid}`, { auth: 'alice' })).body.state).toBe('active');
    const done = f.send({ type: 'forget' });
    const shown = await waitFor(() => f.shows.findLast(s => s.reason === 'confirm_forget'));
    expect(f.messages.findLast(m => m.type === 'show')).toMatchObject({ reason: 'confirm_forget' });
    shown.view.review();
    const popup = f.popups.at(-1);
    expect(popup.url.startsWith(`${ORIGIN}/frame/v1/forget.html#`)).toBe(true);
    const { nonce, origin } = JSON.parse(decodeURIComponent(new URL(popup.url).hash.slice(1)));
    expect(origin).toBe(f.origin);
    const answer = (event) => { for (const listener of [...f.listeners]) listener(event); };
    // Messages from anything but that popup, at this origin, with this nonce, are ignored.
    answer({ origin: 'https://evil.example', source: popup, data: { source: 'devicebasedauth-frame', nonce, confirmed: true } });
    answer({ origin: ORIGIN, source: {}, data: { source: 'devicebasedauth-frame', nonce, confirmed: true } });
    answer({ origin: ORIGIN, source: popup, data: { source: 'devicebasedauth-frame', nonce: 'other', confirmed: true } });
    expect(f.last('status').state).toBe('active');
    answer({ origin: ORIGIN, source: popup, data: { source: 'devicebasedauth-frame', nonce, confirmed: true } });
    await done;
    expect(f.last('status').state).toBe('revoked');
    expect((await call(env, 'GET', `/api/v1/credentials/${cid}`, { auth: 'alice' })).body.state).toBe('revoked');
    await f.send({ type: 'request', id: 'after', method: 'GET', url: 'https://cronly.org/x' });
    expect(f.last('error')).toMatchObject({ id: 'after', code: 'revoked' });
    const reload = frame({ origin: f.origin });
    await reload.session.start();
    await reload.send({ type: 'status' });
    expect(reload.last('status').state).toBe('none');
  });

  it('disconnect aborts requests and drops the credential from memory but keeps it stored', async () => {
    const f = frame();
    await connectAndApprove(f);
    audience.mockImplementation(request => new Promise((_, reject) => request.signal.addEventListener('abort', () => reject(new DOMException('aborted', 'AbortError')))));
    f.send({ type: 'request', id: 'open', method: 'GET', url: 'https://cronly.org/x' });
    await waitFor(() => audience.mock.calls.length > 0);
    await f.send({ type: 'disconnect' });
    await waitFor(() => f.of('error').some(e => e.id === 'open'));
    expect(f.of('error').find(e => e.id === 'open').code).toBe('aborted');
    expect(f.last('status').state).toBe('none');
    expect(f.session.dba.state).toBe(null);
    const shown = f.shows.length;
    await f.send({ type: 'connect', grants: GRANTS });
    expect(f.shows.length).toBe(shown);
    expect(f.last('status').state).toBe('active');
  });
});

describe('streaming backpressure (§5.3)', () => {
  it('reads the next network chunk only after the embedder side has taken the last one', async () => {
    const reads = []; let posted = 0; let release;
    const reader = { read: async () => { reads.push(posted); return reads.length > 3 ? { done: true } : { done: false, value: new Uint8Array(LIMITS.chunk * 2) }; } };
    const pumping = pump(reader, () => new Promise(resolve => { release = () => { posted++; resolve(); }; }));
    await new Promise(resolve => setTimeout(resolve, 5));
    expect(reads).toEqual([0]);
    for (let i = 0; i < 6; i++) { await waitFor(() => release); const r = release; release = null; r(); await new Promise(resolve => setTimeout(resolve, 1)); }
    await pumping;
    // One read per two posted 64 KiB chunks: never ahead of the embedder.
    expect(reads).toEqual([0, 2, 4, 6]);
  });

  it('buffers at most the limit', async () => {
    const parts = [new Uint8Array(3), new Uint8Array(3)];
    const reader = () => { let i = 0; return { read: async () => i < parts.length ? { done: false, value: parts[i++] } : { done: true }, cancel: vi.fn(async () => {}) }; };
    expect((await readLimited(reader(), 6)).byteLength).toBe(6);
    const tooBig = reader();
    expect(await readLimited(tooBig, 5)).toBe(null);
    expect(tooBig.cancel).toHaveBeenCalled();
  });
});

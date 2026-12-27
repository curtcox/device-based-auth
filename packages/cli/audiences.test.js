import { it, expect, vi, afterEach } from 'vitest';
import { mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { parseDesired, covers, audienceChanges, proofState, planSteps, formatSteps } from './audiences-plan.js';
import { audiencesCommand } from './commands/audiences.js';
import { createClient } from './client.js';
import { assessAudience, applyAudienceOnce } from './audiences-run.js';
import { ApiError } from './errors.js';
import { testEnv, call, enroll, newDevice, ORIGIN } from '../../test-utils/env.js';
import worker from '../../src/index.js';

const NAME = 'staging.example.com';
const desired = (extra = {}) => ({ name: NAME, namespace: 'acme-staging', description: 'Acme (staging)', catalog: [{ action: 'acme-staging:report:submit', description: 'Submit a report' }], ...extra });

afterEach(() => { vi.restoreAllMocks(); delete process.env.DBA_API_KEY; });

it('reads a desired-state file and refuses what it cannot be', () => {
  expect(parseDesired(JSON.stringify(desired({ name: 'Staging.Example.com' })))).toMatchObject({ name: NAME, needs_gates: [] });
  expect(() => parseDesired('nope')).toThrow('JSON');
  expect(() => parseDesired('{"name":"x y","namespace":"a"}')).toThrow('host name');
  expect(() => parseDesired(`{"name":"${NAME}"}`)).toThrow('namespace');
  expect(() => parseDesired(JSON.stringify(desired({ owner: 'me' })))).toThrow('unknown members: owner');
  expect(() => parseDesired(JSON.stringify(desired({ needs_gates: ['passkey'] })))).toThrow('needs_gates');
});

it('compares a gate policy as the server keeps it, and sees one that asks for less', () => {
  const all = [{ kinds: ['webauthn'] }, { kinds: ['circle'], approvals: 3 }];
  const same = (want, have) => covers({ gates: want }, { gates: have });
  expect(same({ all }, { require: true, kinds: [], all })).toBe(true);
  expect(same({ require: false, fail_open: true }, undefined)).toBe(true);
  expect(same({ require: true }, { require: true, kinds: [], all })).toBe(false);
  expect(same({ require: true }, { require: true, kinds: ['totp'] })).toBe(false);
  expect(same({ all: [all[0]] }, { require: true, kinds: [], all })).toBe(false);
  expect(same({ all }, { require: true, kinds: [], all, fail_open: false })).toBe(false);
  expect(audienceChanges({ sign_in_gates: { all } }, { sign_in_gates: { require: true, kinds: [], all } }).changes).toEqual({});
});

it('compares desired values with what the server holds, which may add its own', () => {
  expect(covers({ a: 1, b: [{ c: 2 }] }, { a: 1, b: [{ c: 2, d: 3 }], e: 4 })).toBe(true);
  expect(covers([1, 2], [1, 2, 3])).toBe(false);
  expect(covers({ a: 1 }, null)).toBe(false);
  const current = { description: 'Acme (staging)', catalog: [{ action: 'acme-staging:report:submit', description: 'Submit a report', gates: null }] };
  expect(audienceChanges(desired(), current)).toEqual({ changes: {}, unknown: [] });
  expect(audienceChanges(desired({ description: 'New', revocation_webhook: 'https://staging.example.com/hook' }), current, { hidden: ['revocation_webhook'] }))
    .toEqual({ changes: { description: 'New' }, unknown: ['revocation_webhook'] });
});

it('tells which proof is published', () => {
  const at = { account: 'alice', hostname: NAME, now: 100 };
  expect(proofState(null, at)).toBe('missing');
  expect(proofState({ account: 'alice' }, at)).toBe('published');
  expect(proofState({ account: 'bob' }, at)).toBe('other_account');
  expect(proofState({ format: 'dba-domain-proof/1', account: 'alice', hostname: NAME, expires_at: 200 }, at)).toBe('published');
  expect(proofState({ format: 'dba-domain-proof/1', account: 'alice', hostname: NAME, expires_at: 50 }, at)).toBe('expired');
  expect(proofState({ format: 'dba-domain-proof/1', account: 'alice', hostname: 'example.com', expires_at: 200 }, at)).toBe('wrong_host');
  const blocked = planSteps(parseDesired(JSON.stringify(desired())), { account: 'alice', current: { owner: 'bob' }, proof: {} });
  expect(blocked).toEqual([{ step: 'audience', state: 'blocked', detail: expect.stringContaining('another account (bob)') }]);
  expect(formatSteps({ name: NAME }, [{ step: 'create', state: 'done', detail: 'x' }]).at(-1)).toBe('Nothing left to do.');
});

/** Run `dba audiences …` in-process against the Worker, as the owner's API key; returns { code, lines }. */
async function run(env, file, ...args) {
  const lines = [];
  vi.spyOn(process.stdout, 'write').mockImplementation(text => { lines.push(...String(text).trimEnd().split('\n')); return true; });
  const client = createClient({ origin: ORIGIN, fetch: (url, init) => worker.fetch(new Request(url, init), env) });
  try {
    const code = await audiencesCommand({ client }, { options: Object.fromEntries(args.filter(a => a.startsWith('--')).map(a => [a.slice(2), true])), positionals: [args[0], file] },
      { fetcher: async () => env.published ? Response.json(env.published) : new Response('', { status: 404 }), sleep: async () => {} });
    return { code, lines };
  } finally { vi.mocked(process.stdout.write).mockRestore(); }
}

it('plans, publishes the proof, applies, and resumes from what the server holds', async () => {
  const env = await testEnv({ DOMAIN_FETCH: async () => env.published ? Response.json(env.published) : new Response('', { status: 404 }) });
  await call(env, 'POST', '/api/v1/dev/deposit', { auth: 'alice', body: { amount_microdollars: 5_000_000 } });
  process.env.DBA_API_KEY = (await call(env, 'POST', '/api/v1/keys', { auth: 'alice', body: { scopes: ['audiences:read', 'audiences:write', 'gates:read'] } })).body.secret;
  const dir = mkdtempSync(join(tmpdir(), 'dba-audiences-'));
  const file = join(dir, 'audience.json');
  writeFileSync(file, JSON.stringify(desired({ needs_gates: [{ kind: 'passkey' }] })));

  const plan = await run(env, file, 'plan');
  expect(plan.code).toBe(3);
  expect(plan.lines.join('\n')).toMatch(/→ domain proof: https:\/\/staging\.example\.com\/\.well-known\/devicebasedauth\.json has no proof yet/);
  expect(plan.lines.join('\n')).toMatch(/→ create: register staging\.example\.com/);
  expect(plan.lines.join('\n')).toMatch(/! passkey gate: the owner adds a passkey gate/);
  expect(plan.lines.join('\n')).toMatch(/Each audience change costs \d+ µ\$/);
  const document = JSON.parse(plan.lines.find(l => l.startsWith('{"format"')));
  expect(document).toMatchObject({ format: 'dba-domain-proof/1', hostname: NAME, account: 'alice' });

  // Nothing published: apply stops at the proof and shows it again.
  expect((await run(env, file, 'apply')).code).toBe(3);
  expect((await call(env, 'GET', `/api/v1/audiences/${NAME}`)).status).toBe(404);

  env.published = document;
  const applied = await run(env, file, 'apply');
  expect(applied.lines.join('\n')).toMatch(/Registered staging\.example\.com for \d+ µ\$/);
  expect(applied.code).toBe(3); // the passkey gate is the owner's
  expect((await call(env, 'GET', `/api/v1/audiences/${NAME}`)).body).toMatchObject({ owner: 'alice', description: 'Acme (staging)' });

  // Without the gate requirement, and a changed description: one PATCH, then nothing left.
  writeFileSync(file, JSON.stringify(desired({ description: 'Acme staging' })));
  expect((await run(env, file, 'status')).lines.join('\n')).toContain('→ update: change description');
  const changed = await run(env, file, 'apply');
  expect(changed.lines[0]).toMatch(/^Changed description for \d+ µ\$\.$/);
  expect(changed.code).toBe(0);
  const done = await run(env, file, 'status');
  expect(done).toMatchObject({ code: 0 });
  expect(done.lines.at(-1)).toBe('Nothing left to do.');
});

it('refuses an audience registered to another account', async () => {
  const env = await testEnv({ DOMAIN_FETCH: async () => Response.json({ account: 'bob' }) });
  await call(env, 'POST', '/api/v1/dev/deposit', { auth: 'bob', body: { amount_microdollars: 5_000_000 } });
  expect((await call(env, 'POST', '/api/v1/audiences', { auth: 'bob', body: desired() })).status).toBe(200);
  await call(env, 'POST', '/api/v1/dev/deposit', { auth: 'alice', body: { amount_microdollars: 5_000_000 } });
  process.env.DBA_API_KEY = (await call(env, 'POST', '/api/v1/keys', { auth: 'alice', body: { scopes: ['audiences:write'] } })).body.secret;
  const file = join(mkdtempSync(join(tmpdir(), 'dba-audiences-')), 'audience.json');
  writeFileSync(file, JSON.stringify(desired()));
  const result = await run(env, file, 'apply');
  expect(result.code).toBe(2);
  expect(result.lines.join('\n')).toContain('registered to another account (bob)');
});

/** An env with `NAME` ready to register for alice, and a file describing it. */
async function eventsSetup() {
  const env = await testEnv({ DOMAIN_FETCH: async () => Response.json({ account: 'alice' }), WEBHOOK_FETCH: async () => new Response('', { status: 200 }) });
  env.published = { account: 'alice' };
  await call(env, 'POST', '/api/v1/dev/deposit', { auth: 'alice', body: { amount_microdollars: 5_000_000 } });
  const file = value => ({ ...desired({ revocation_webhook: `https://${NAME}/dba-events` }), account_events: value });
  return { env, file, requests: async () => (await call(env, 'GET', '/api/v1/change-requests', { auth: 'alice' })).body.items };
}

it('turns account_events on and off with an API key', async () => {
  const { env, file, requests } = await eventsSetup();
  process.env.DBA_API_KEY = (await call(env, 'POST', '/api/v1/keys', { auth: 'alice', body: { scopes: ['audiences:read', 'audiences:write'] } })).body.secret;
  const path = join(mkdtempSync(join(tmpdir(), 'dba-audiences-')), 'audience.json');
  writeFileSync(path, JSON.stringify(file(true)));
  expect((await run(env, path, 'plan')).lines.join('\n')).toContain('! account events: once it is registered');
  const on = await run(env, path, 'apply');
  expect(on.code).toBe(0);
  expect(on.lines.join('\n')).toContain('Turned account events on');
  expect(await requests()).toEqual([]);
  writeFileSync(path, JSON.stringify(file(false)));
  expect((await run(env, path, 'apply')).lines.join('\n')).toContain('Turned account events off');
});

it('asks the owner once from a device, stops at a refusal, and resumes when they approve', async () => {
  const { env, file, requests } = await eventsSetup();
  const device = await newDevice();
  const { credential } = (await enroll(env, 'alice', device, { aud: ['devicebasedauth.org'], grants: [{ actions: ['dba:audiences:read', 'dba:audiences:write'], resources: [NAME] }], name: 'CI job' })).approve.body;
  const request = async (method, path, { body, auth = true } = {}) => {
    const answer = await call(env, method, path, { headers: auth ? await device.headers(method, path.split('?')[0], credential) : {}, body });
    if (answer.status >= 400) throw new ApiError(answer.body.error, answer.body.code, answer.status, answer.body);
    return answer.body;
  };
  const wanted = parseDesired(JSON.stringify(file(true)));
  const apply = async () => {
    const lines = []; let code = null;
    for (let pass = 0; pass < 5 && code === null; pass++) code = await applyAudienceOnce(request, wanted, await assessAudience(request, wanted, { fetchProof: async () => env.published, origin: ORIGIN }), { say: l => lines.push(l), again: 'again' });
    return { code, said: lines.join('\n') };
  };
  const decide = async (verb, { id, digest }) => expect((await call(env, 'POST', `/api/v1/change-requests/${id}/${verb}`, { auth: 'alice', body: { digest } })).status).toBe(200);

  const first = await apply();
  expect(first.code).toBe(3);
  expect(first.said).toMatch(/Asked the account owner for 72 µ\$: Send your account's security changes to staging\.example\.com/);
  expect((await apply()).said).toContain('waiting for the owner to approve chg_');
  expect(await requests()).toHaveLength(1);
  await decide('deny', (await requests())[0]);
  const denied = await apply();
  expect(denied.code).toBe(2);
  expect(denied.said).toContain('the owner denied it');
  expect(await requests()).toHaveLength(1);
  // Asking again is deliberate; once approved, nothing is left.
  await request('POST', '/api/v1/change-requests', { body: { kind: 'account_events_on', params: { audience: NAME } } });
  await decide('approve', (await requests()).find(c => c.status === 'pending'));
  expect((await apply()).code).toBe(0);
});

it('refuses account_events without the webhook it is sent to', () => {
  expect(() => parseDesired(JSON.stringify(desired({ account_events: true })))).toThrow('revocation_webhook');
  expect(() => parseDesired(JSON.stringify(desired({ account_events: 'yes' })))).toThrow('true or false');
});

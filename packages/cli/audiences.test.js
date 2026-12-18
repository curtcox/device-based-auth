import { it, expect, vi, afterEach } from 'vitest';
import { mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { parseDesired, covers, audienceChanges, proofState, planSteps, formatSteps } from './audiences-plan.js';
import { audiencesCommand } from './commands/audiences.js';
import { createClient } from './client.js';
import { testEnv, call, ORIGIN } from '../../test-utils/env.js';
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

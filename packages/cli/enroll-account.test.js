// `dba enroll --account` and `--site` (^request-account): only the account named can approve.
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { existsSync, mkdtempSync, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { enroll } from './commands/enroll.js';
import { configPaths } from './args.js';
import { createClient } from './client.js';
import { ApiError } from './errors.js';
import { testEnv, call, setFunds, worker, ORIGIN } from '../../test-utils/env.js';

let env; let printed; let profile; let interrupted;
beforeEach(async () => {
  printed = []; interrupted = true;
  for (const stream of [process.stdout, process.stderr]) vi.spyOn(stream, 'write').mockImplementation(text => { printed.push(String(text)); return true; });
  env = await testEnv();
  for (const who of ['alice', 'bob', 'operator']) await setFunds(env, who, 1_000_000);
  const client = createClient({ origin: ORIGIN, fetch: (url, init) => worker.fetch(new Request(url, init), env) });
  profile = { paths: configPaths({ env: { DBA_HOME: mkdtempSync(join(tmpdir(), 'dba-enroll-account-')) }, profile: 'x' }), origin: ORIGIN, config: {}, secrets: null, client: { request: async (method, path, options) => {
    if (interrupted && method === 'GET' && !path.includes('/audiences/')) throw new ApiError('Simulated process interruption', 'test_interruption');
    const result = await client.request(method, path, options);
    if (method === 'POST') result.interval = 0.001;
    return result;
  } } };
});
afterEach(() => vi.restoreAllMocks());

const run = options => enroll(profile, { options: { aud: ['hashbin.org'], action: ['hashbin:content:write'], 'key-store': 'file', ...options } });
const pending = () => JSON.parse(readFileSync(profile.paths.pending, 'utf8')).start;
const approve = auth => call(env, 'POST', '/api/v1/enrollments/approve', { auth, body: { request: pending().request } });

it.each([[{ account: 'alice' }, 'alice', 'bob'], [{ site: 'Hashbin.org' }, 'operator', 'alice']])('with %o only %s can approve', async (named, owner, other) => {
  await expect(run(named)).rejects.toMatchObject({ code: 'test_interruption' });
  expect(printed.join('')).toContain(`Only account ${owner} can approve this.`);
  const refused = await approve(other);
  expect(refused).toMatchObject({ status: 409, body: { code: 'account_mismatch', error: `This request can only be approved by account ${owner}, and you are signed in to ${other}` } });
  expect((await approve(owner)).status).toBe(200);
  // A resumed wait still says whose approval it is.
  printed.length = 0; interrupted = false;
  await enroll(profile, { options: { resume: true } });
  expect(printed.join('')).toContain(`Only account ${owner} can approve this.`);
  expect(existsSync(profile.paths.credential)).toBe(true);
});

it('refuses what it cannot hold to one account, before making a key', async () => {
  const offer = { aud: undefined, action: undefined };
  for (const [options, why] of [
    [{ account: 'alice', site: 'hashbin.org' }, 'not both'], [{ account: 'not an id' }, 'takes an account id'], [{ account: '' }, 'takes an account id'], [{ site: '' }, 'takes the hostname'],
    [{ account: 'alice', token: 'dbae_x' }, 'nobody approves'], [{ site: 'hashbin.org', invitation: 'inv_x', ...offer }, 'made an invitation'], [{ site: 'not-registered.example' }, 'not-registered.example']
  ]) await expect(run(options), JSON.stringify(options)).rejects.toThrow(why);
  expect(existsSync(profile.paths.key)).toBe(false);
  await expect(enroll(profile, { options: { resume: true, account: 'alice' } })).rejects.toThrow('only --wait may be changed');
});

it('leaves a request without either open to any account', async () => {
  await expect(run({})).rejects.toMatchObject({ code: 'test_interruption' });
  expect(printed.join('')).toContain('Ask the account owner to open this link');
  expect((await approve('bob')).status).toBe(200);
});

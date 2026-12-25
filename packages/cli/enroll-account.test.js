// `dba enroll --account` and `--site` (^request-account): only the account named can approve.
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { existsSync, mkdtempSync, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { enroll, importCredential, revoke } from './commands/enroll.js';
import { configPaths } from './args.js';
import { createClient } from './client.js';
import { ApiError } from './errors.js';
import { inspectCredential } from '../verify/src/index.js';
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
    [{ account: 'alice', site: 'hashbin.org' }, 'with one of'], [{ account: 'alice', 'any-account': true }, 'with one of'], [{ 'any-account': true, token: 'dbae_x' }, 'nobody approves'], [{ account: 'not an id' }, 'takes an account id'], [{ account: '' }, 'takes an account id'], [{ site: '' }, 'takes the hostname'],
    [{ account: 'alice', token: 'dbae_x' }, 'nobody approves'], [{ site: 'hashbin.org', invitation: 'inv_x', ...offer }, 'made an invitation'], [{ site: 'not-registered.example' }, 'not-registered.example']
  ]) await expect(run(options), JSON.stringify(options)).rejects.toThrow(why);
  expect(existsSync(profile.paths.key)).toBe(false);
  await expect(enroll(profile, { options: { resume: true, account: 'alice' } })).rejects.toThrow('only --wait may be changed');
});

it('leaves a request without either open to any account', async () => {
  await expect(run({})).rejects.toMatchObject({ code: 'test_interruption' });
  expect(printed.join('')).toContain('Any devicebasedauth.org account can approve this.');
  expect(printed.join('')).toContain('Ask the account owner to open this link');
  expect((await approve('bob')).status).toBe(200);
});

/** Enroll and have `owner` approve; what the profile's credential then says. */
async function enrolled(options, owner) {
  interrupted = true;
  await expect(run(options)).rejects.toMatchObject({ code: 'test_interruption' });
  const approved = await approve(owner);
  expect(approved.status, JSON.stringify(approved.body)).toBe(200);
  interrupted = false;
  await enroll(profile, { options: { resume: true } });
  return inspectCredential(readFileSync(profile.paths.credential, 'utf8').trim()).payload;
}
const config = () => JSON.parse(readFileSync(profile.paths.config, 'utf8'));
/** A later command: what is on disk, read afresh. */
const nextCommand = () => { profile = { ...profile, config: config() }; printed.length = 0; };

describe('a profile remembers its account (^ra-cli)', () => {
  it.each(['revoke', 'force'])('asks for the same one after %s, and no other can approve', async how => {
    expect((await enrolled({}, 'alice')).acct).toBe('alice');
    nextCommand();
    if (how === 'revoke') { await revoke(profile); expect(config()).toEqual({ accounts: { [ORIGIN]: 'alice' } }); nextCommand(); }
    interrupted = true;
    await expect(run({ force: how === 'force' })).rejects.toMatchObject({ code: 'test_interruption' });
    expect(printed.join('')).toContain('Only account alice can approve this (the account this profile used before');
    expect(await approve('bob')).toMatchObject({ status: 409, body: { code: 'account_mismatch' } });
    expect((await approve('alice')).status).toBe(200);
  });

  it.each([[{ 'any-account': true }], [{ account: 'bob' }]])('lets another in when asked to with %o, and then remembers that one', async options => {
    await enrolled({}, 'alice'); nextCommand();
    expect((await enrolled({ force: true, ...options }, 'bob')).acct).toBe('bob');
    expect(printed.join('')).toContain("This profile now belongs to account bob; before, it was alice's.");
    expect(config().accounts).toEqual({ [ORIGIN]: 'bob' });
  });

  it('knows the account of a profile enrolled before accounts were kept', async () => {
    await enrolled({}, 'alice');
    profile = { ...profile, config: { origin: ORIGIN } }; interrupted = true;
    await expect(run({ force: true })).rejects.toMatchObject({ code: 'test_interruption' });
    expect(pending().account).toBe('alice');
  });

  it('keeps an account for each server', async () => {
    await enrolled({}, 'alice');
    profile = { ...profile, config: config(), origin: 'https://other.example' }; interrupted = true;
    await expect(run({ force: true })).rejects.toMatchObject({ code: 'test_interruption' });
    expect(pending().account).toBeUndefined();
    expect(config().accounts).toEqual({ [ORIGIN]: 'alice' });
  });

  it('refuses a credential of any other account, and stores nothing', async () => {
    // A server that does not hold the request to its account: the approval is swapped for bob's.
    const swapped = { ...profile, client: { request: async (method, path, options) => {
      const body = path === '/api/v1/enrollments' ? { ...options.body, request: await open() } : options?.body;
      return profile.client.request(method, path, options && { ...options, body });
    } } };
    const open = async () => {
      const { signEnrollmentRequest, enrollmentPayload } = await import('./enrollment.js');
      const { loadDeviceKey } = await import('./device-key.js');
      const key = await loadDeviceKey(JSON.parse(readFileSync(profile.paths.key, 'utf8')), {});
      return signEnrollmentRequest(key, enrollmentPayload({ aud: ['hashbin.org'], grants: [{ actions: ['hashbin:content:write'] }], name: 'x' }));
    };
    await expect(enroll(swapped, { options: { aud: ['hashbin.org'], action: ['hashbin:content:write'], 'key-store': 'file', account: 'alice' } })).rejects.toMatchObject({ code: 'test_interruption' });
    const approved = await approve('bob');
    expect(approved.status).toBe(200);
    interrupted = false;
    await expect(enroll(profile, { options: { resume: true } })).rejects.toMatchObject({ code: 'account_mismatch', message: expect.stringContaining('from account bob, not alice') });
    expect(existsSync(profile.paths.credential)).toBe(false);
    profile = { ...profile, config: config() };
    await expect(importCredential(profile, { positionals: [approved.body.credential] })).rejects.toMatchObject({ code: 'account_mismatch' });
    expect(existsSync(profile.paths.credential)).toBe(false);
    expect(config().accounts).toEqual({});
  });
});

import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { enroll, revoke } from './commands/enroll.js';
import { releaseKey } from './commands/profile.js';
import { configPaths } from './args.js';
import { createClient } from './client.js';
import { inspectCredential } from '../verify/src/index.js';
import { testEnv, call, worker, ORIGIN } from '../../test-utils/env.js';

// `dba enroll --link-home PROFILE` (^dp-link-clients, spec/home-links.md): one device, two profiles.
let dir; let env; let client;
beforeEach(async () => {
  dir = await mkdtemp(join(tmpdir(), 'dba-link-home-'));
  vi.stubEnv('DBA_HOME', dir);
  vi.spyOn(process.stdout, 'write').mockReturnValue(true); vi.spyOn(process.stderr, 'write').mockReturnValue(true);
  env = await testEnv();
  for (const who of ['alice', 'bob']) await call(env, 'POST', '/api/v1/dev/deposit', { auth: who, body: { amount_microdollars: 1_000_000 } });
  client = createClient({ origin: ORIGIN, fetch: (url, init) => worker.fetch(new Request(url, init), env) });
});
afterEach(async () => { vi.restoreAllMocks(); vi.unstubAllEnvs(); await rm(dir, { recursive: true, force: true }); });

/** A profile whose enrollment `owner` approves as soon as it is asked for. */
const profileOf = (name, owner) => ({ paths: configPaths({ env: { DBA_HOME: dir }, profile: name }), origin: ORIGIN, config: {}, secrets: null, tpm: null, autoRenew: false,
  client: { request: async (method, path, options) => {
    const result = await client.request(method, path, options);
    if (path === '/api/v1/enrollments') { await call(env, 'POST', '/api/v1/enrollments/approve', { auth: owner, body: { request: result.request } }); result.interval = 0.001; }
    return result;
  } } });
const payloadOf = async profile => inspectCredential((await readFile(profile.paths.credential, 'utf8')).trim()).payload;
const ask = { aud: ['hashbin.org'], action: ['hashbin:content:write'] };

it('uses the home profile\'s key, names its account, and leaves that profile working when it is revoked', async () => {
  const home = profileOf('home', 'bob'); const site = profileOf('site', 'alice');
  await enroll(home, { options: { ...ask, name: 'Laptop', 'key-store': 'file' } });
  await enroll(site, { options: { ...ask, name: 'Their device', 'link-home': 'home' } });
  const [a, b] = [await payloadOf(home), await payloadOf(site)];
  expect(b).toMatchObject({ acct: 'alice', dk: a.dk, home: { acct: 'bob', name: 'Laptop' } });
  expect(b.cnf.jkt).toBe(a.cnf.jkt);
  expect(a.home).toBeUndefined();
  await revoke(site, {});
  const device = { key: await (await import('./device-key.js')).loadDeviceKey(JSON.parse(await readFile(home.paths.key, 'utf8'))), credential: (await readFile(home.paths.credential, 'utf8')).trim() };
  expect((await client.request('GET', '/api/v1/whoami', { device })).account).toBe('bob');
});

it('refuses itself, a profile with no credential, and a second key store', async () => {
  const site = profileOf('site', 'alice');
  await expect(enroll(site, { options: { ...ask, 'link-home': 'site' } })).rejects.toThrow(/another profile/);
  await expect(enroll(site, { options: { ...ask, 'link-home': 'nobody' } })).rejects.toThrow(/No credential/);
  await expect(enroll(site, { options: { ...ask, 'link-home': 'home', 'key-store': 'file' } })).rejects.toThrow(/key-store/);
});

it('keeps a shared key in the OS store until its last profile lets go', async () => {
  const { mkdir, writeFile } = await import('node:fs/promises');
  const removed = [];
  const at = name => ({ ...profileOf(name, 'bob'), secrets: { backend: 'macos-keychain', remove: async account => { removed.push(account); } } });
  const [one, two] = [at('one'), at('two')];
  const file = { public_jwk: { kty: 'EC', crv: 'P-256', x: 'x', y: 'y' }, key_store: 'macos-keychain', key_store_account: 'thumb' };
  for (const p of [one, two]) { await mkdir(p.paths.dir, { recursive: true }); await writeFile(p.paths.key, JSON.stringify(file)); }
  await releaseKey(one, file);
  expect(removed).toEqual([]);
  await rm(one.paths.dir, { recursive: true });
  await releaseKey(two, file);
  expect(removed).toEqual(['thumb']);
});

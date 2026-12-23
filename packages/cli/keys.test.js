import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { mkdtempSync, readFileSync, readdirSync, statSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

// `dba keys` against the real API, with this device's credential standing in for a saved profile.
const held = vi.hoisted(() => ({ device: null }));
vi.mock('./commands/profile.js', async original => ({ ...await original(), usableDevice: async () => held.device, accountAuth: async () => ({ device: held.device }) }));
const { keysCommand } = await import('./commands/keys.js');
const { ApiError } = await import('./errors.js');
const { osSecretStore } = await import('./device-key.js');
const { testEnv, call, enroll, newDevice, setFunds } = await import('../../test-utils/env.js');

let env; let printed; let profile; let kept; let dir;
beforeEach(async () => {
  printed = []; kept = new Map(); dir = mkdtempSync(join(tmpdir(), 'dba-keys-'));
  vi.spyOn(process.stdout, 'write').mockImplementation(text => { printed.push(String(text)); return true; });
  vi.spyOn(process.stderr, 'write').mockImplementation(text => { printed.push(String(text)); return true; });
  env = await testEnv(); await setFunds(env, 'alice', 2_000_000);
  const device = await newDevice();
  const { credential } = (await enroll(env, 'alice', device, { aud: ['devicebasedauth.org'], grants: [{ actions: ['dba:keys:read', 'dba:keys:write', 'dba:account:read'] }], name: 'Laptop' })).approve.body;
  held.device = {};
  const secrets = { name: 'a test store', backend: 'test', save: async (k, v) => { kept.set(k, v); return true; }, load: async k => kept.get(k) ?? null, remove: async k => { kept.delete(k); } };
  profile = { paths: { dir }, secrets, client: { request: async (method, path, { body } = {}) => {
    const answer = await call(env, method, path, { headers: await device.headers(method, path, credential), body });
    if (answer.status >= 400) throw new ApiError(answer.body.error, answer.body.code, answer.status, answer.body);
    return answer.body;
  } } };
});
afterEach(() => vi.restoreAllMocks());

const run = (positionals, options = {}) => keysCommand(profile, { positionals, options });
const create = options => run(['create'], { name: 'CI', scopes: 'account:read', wait: '30', ...options });
const changes = async () => (await call(env, 'GET', '/api/v1/change-requests', { auth: 'alice' })).body.items;
async function decide(verb) {
  await vi.waitFor(async () => expect((await changes())[0]?.status).toBe('pending'));
  const [{ id, digest }] = await changes();
  await call(env, 'POST', `/api/v1/change-requests/${id}/${verb}`, { auth: 'alice', body: { digest } });
  return id;
}
const works = async secret => (await call(env, 'GET', '/api/v1/account', { headers: { Authorization: `ApiKey ${secret}` } })).status;

it('creates a key, keeps its whole secret in the OS store, and never prints it', async () => {
  const creating = create(); await decide('approve');
  expect(await creating).toBe(0);
  const [[id, secret]] = [...kept];
  expect(await works(secret)).toBe(200);
  expect(printed.join('')).toContain(`Created API key ${id}`);
  expect(printed.join('')).not.toContain('dbak_');
  expect(readdirSync(dir)).toEqual([]);
  expect(await run(['list'])).toBe(0);
  expect(await run(['revoke', id])).toBe(0);
  expect(await works(secret)).toBe(401);
  expect(kept.size).toBe(0);
}, 15000);

it('writes a private file, and keeps the secret when the store cuts it short', async () => {
  const path = join(dir, 'ci.key');
  const first = create({ out: path }); await decide('approve');
  expect(await first).toBe(0);
  expect(await works(readFileSync(path, 'utf8').trim())).toBe(200);
  expect(statSync(path).mode & 0o777).toBe(0o600);
  await expect(create({ out: path })).rejects.toThrow('exists');

  profile.secrets.save = async (k, v) => { kept.set(k, v.slice(0, 64)); return true; };
  const second = create(); await decide('approve');
  expect(await second).toBe(0);
  const fallback = readdirSync(dir).find(f => f.endsWith('.secret'));
  expect(await works(readFileSync(join(dir, fallback), 'utf8').trim())).toBe(200);
  expect(printed.join('')).toContain('did not keep the whole secret');
}, 15000);

it('resumes with collect after it stopped waiting, and forgets a refused request', async () => {
  expect(await create({ wait: '1' })).toBe(3);
  expect(printed.join('')).toContain('dba keys collect chg_');
  const id = await decide('approve');
  expect(await run(['collect', id])).toBe(0);
  expect(await works([...kept.values()][0])).toBe(200);
  await expect(run(['collect', id])).rejects.toThrow('already collected');
  const refused = create(); await decide('deny');
  expect(await refused).toBe(1);
  expect(readdirSync(dir)).toEqual([]);
}, 15000);

it('says what is missing, and stores an API key whole in the macOS Keychain without a command line', async () => {
  await expect(run(['create'], { name: 'x' })).rejects.toThrow('Usage');
  await expect(run(['revoke', 'nope'])).rejects.toThrow('Usage');
  await expect(run(['nope'])).rejects.toThrow('Unknown keys command');
  profile.secrets = null;
  await expect(create()).rejects.toThrow('--out FILE');
  const ran = [];
  const store = osSecretStore({ platform: 'darwin', run: async (command, args, input) => { ran.push({ args, input }); return { code: 0, stdout: '' }; } });
  const secret = `dbak_${'a'.repeat(100)}.${'b'.repeat(43)}`;
  expect(await store.save('key_ABC123', secret)).toBe(true);
  expect(ran[0].args).toEqual(['-i']);
  expect(ran[0].input).toContain(secret);
  expect(await store.save('etk_ABC123', 'dbae_abc')).toBe(true);
  await expect(store.save('key_ABC123', 'two words')).rejects.toThrow();
});

import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { changesCommand } from './commands/changes.js';
import { gatesCommand } from './commands/gates.js';
import { gateInputFromOptions } from './gates.js';
import { createClient } from './client.js';
import { ApiError } from './errors.js';
import { testEnv, call, worker, setFunds, enroll, newDevice, ORIGIN } from '../../test-utils/env.js';

// `dba changes` (^owner-approved-changes), against the real API with an API key.
let env; let printed; let profile;
beforeEach(async () => {
  printed = [];
  vi.spyOn(process.stdout, 'write').mockImplementation(text => { printed.push(String(text)); return true; });
  vi.spyOn(process.stderr, 'write').mockReturnValue(true);
  env = await testEnv(); await setFunds(env, 'alice', 2_000_000);
  const made = (await call(env, 'POST', '/api/v1/keys', { auth: 'alice', body: { name: 'CI', scopes: ['gates:read', 'gates:write'] } })).body;
  vi.stubEnv('DBA_API_KEY', made.key ?? made.secret);
  profile = { client: createClient({ origin: ORIGIN, fetch: (url, init) => worker.fetch(new Request(url, init), env) }) };
});
afterEach(() => { vi.restoreAllMocks(); vi.unstubAllEnvs(); });

const gate = async () => (await call(env, 'POST', '/api/v1/gates', { auth: 'alice', body: { kind: 'totp', label: 'Phone' } })).body.id;
const waiting = async () => (await call(env, 'GET', '/api/v1/change-requests', { auth: 'alice' })).body.items;
const decide = async (verb, { id, digest }) => call(env, 'POST', `/api/v1/change-requests/${id}/${verb}`, { auth: 'alice', body: { digest } });
const request = (id, wait) => changesCommand(profile, { options: { params: JSON.stringify({ gate: id }), wait }, positionals: ['request', 'gate_remove'] });

it('asks, waits for the owner, and exits by what became of it', async () => {
  const id = await gate();
  const asking = request(id, '30');
  await vi.waitFor(async () => expect(await waiting()).toHaveLength(1));
  await decide('approve', (await waiting())[0]);
  expect(await asking).toBe(0);
  expect(printed.join('')).toContain('applied');
}, 15000);

it('stops waiting with 3, and show resumes it', async () => {
  const id = await gate();
  expect(await request(id, '1')).toBe(3);
  const [change] = await waiting();
  await decide('deny', change);
  expect(await changesCommand(profile, { options: {}, positionals: ['show', change.id] })).toBe(1);
  expect(await changesCommand(profile, { options: {}, positionals: [] })).toBe(0);
  expect(printed.join('')).toContain(`${change.id}  denied`);
});

it('explains a missing kind, bad JSON and an unknown command', async () => {
  await expect(changesCommand(profile, { options: {}, positionals: ['request'] })).rejects.toThrow(/Usage/);
  await expect(changesCommand(profile, { options: { params: '{' }, positionals: ['request', 'gate_remove'] })).rejects.toThrow(/must be JSON/);
  await expect(changesCommand(profile, { options: {}, positionals: ['nope'] })).rejects.toThrow(/Unknown changes command/);
});

it('dba gates remove asks the owner from a device, and goes straight through with an API key', async () => {
  const first = await gate();
  expect(await gatesCommand(profile, { options: {}, positionals: ['show', first] })).toBeUndefined();
  expect(printed.join('')).toContain('Nothing names it');
  expect(await gatesCommand(profile, { options: {}, positionals: ['remove', first] })).toBeUndefined();
  expect(await waiting()).toHaveLength(0);
  await expect(gatesCommand(profile, { options: {}, positionals: ['show', first] })).rejects.toMatchObject({ code: 'not_found' });

  const id = await gate();
  const device = await newDevice();
  const { credential } = (await enroll(env, 'alice', device, { aud: ['devicebasedauth.org'], grants: [{ actions: ['dba:gates:write'] }], name: 'Agent' })).approve.body;
  const asDevice = { client: { request: async (method, path, { body } = {}) => {
    const answer = await call(env, method, path, { headers: await device.headers(method, path, credential), body });
    if (answer.status >= 400) throw new ApiError(answer.body.error, answer.body.code, answer.status, answer.body);
    return answer.body;
  } } };
  const removing = gatesCommand(asDevice, { options: { wait: '30' }, positionals: ['remove', id] });
  await vi.waitFor(async () => expect(await waiting()).toHaveLength(1));
  expect((await waiting())[0].summary).toContain('no live credential names it');
  await decide('approve', (await waiting())[0]);
  expect(await removing).toBe(0);
}, 15000);

it('dba gates add --kind passkey asks even with an API key: the key is made in the owner\'s browser', async () => {
  expect(await gatesCommand(profile, { options: { kind: 'passkey', label: 'Yubikey', wait: '1' }, positionals: ['add'] })).toBe(3);
  expect((await waiting())[0]).toMatchObject({ kind: 'gate_add', params: { kind: 'webauthn', label: 'Yubikey' } });
});

it('dba gates add takes an address-check webhook and a passkey, and never a private key', () => {
  const jwk = { kty: 'EC', crv: 'P-256', x: 'x', y: 'y' };
  const webhook = extra => gateInputFromOptions({ kind: 'webhook', label: 'Checks', url: 'https://example.com/address-check', purpose: 'address', 'public-jwk': JSON.stringify({ ...jwk, ...extra }) });
  expect(webhook()).toEqual({ kind: 'webhook', label: 'Checks', url: 'https://example.com/address-check', purpose: 'address', public_jwk: jwk });
  expect(() => webhook({ d: 'secret' })).toThrow(/private key/);
  expect(gateInputFromOptions({ kind: 'passkey', label: 'Key' })).toEqual({ kind: 'webauthn', label: 'Key' });
});

import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { mkdtempSync, readdirSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

// `dba enrollment-tokens` against the real API, with this device's credential standing in for a saved profile.
const held = vi.hoisted(() => ({ device: null }));
vi.mock('./commands/profile.js', async original => ({ ...await original(), usableDevice: async () => held.device }));
const { enrollmentTokensCommand } = await import('./commands/enrollment-tokens.js');
const { ApiError, UsageError } = await import('./errors.js');
const { testEnv, call, enroll, newDevice, setFunds } = await import('../../test-utils/env.js');

let env; let printed; let profile; let kept; let dir;
beforeEach(async () => {
  printed = []; kept = new Map(); dir = mkdtempSync(join(tmpdir(), 'dba-etk-'));
  vi.spyOn(process.stdout, 'write').mockImplementation(text => { printed.push(String(text)); return true; });
  vi.spyOn(process.stderr, 'write').mockImplementation(text => { printed.push(String(text)); return true; });
  env = await testEnv(); await setFunds(env, 'alice', 2_000_000);
  const device = await newDevice();
  const { credential } = (await enroll(env, 'alice', device, { aud: ['devicebasedauth.org', 'hashbin.org'], grants: [{ actions: ['dba:credentials:issue'] }, { actions: ['hashbin:content:write'] }], name: 'Laptop' })).approve.body;
  held.device = {};
  const secrets = { name: 'a test store', backend: 'test', save: async (k, v) => { kept.set(k, v); return true; }, load: async k => kept.get(k) ?? null, remove: async k => { kept.delete(k); } };
  profile = { paths: { dir }, secrets, client: { request: async (method, path, { body } = {}) => {
    const answer = await call(env, method, path, { headers: await device.headers(method, path, credential), body });
    if (answer.status >= 400) throw new ApiError(answer.body.error, answer.body.code, answer.status, answer.body);
    return answer.body;
  } } };
});
afterEach(() => vi.restoreAllMocks());

const run = (positionals, options = {}) => enrollmentTokensCommand(profile, { positionals, options });
const changes = async () => (await call(env, 'GET', '/api/v1/change-requests', { auth: 'alice' })).body.items;
async function approve() {
  await vi.waitFor(async () => expect((await changes())[0]?.status).toBe('pending'));
  const [{ id, digest, summary }] = await changes();
  await call(env, 'POST', `/api/v1/change-requests/${id}/approve`, { auth: 'alice', body: { digest } });
  return summary;
}

it('asks for a token, keeps its secret unprinted, and a machine enrolls with it', async () => {
  const creating = run(['create'], { aud: ['hashbin.org'], action: ['hashbin:content:write'], name: 'Build servers', 'max-uses': '2', days: '3', wait: '30' });
  expect(await approve()).toContain('up to 2 devices that hold it may enroll for hashbin.org');
  expect(await creating).toBe(0);
  const [[id, secret]] = [...kept];
  expect(id).toMatch(/^etk_/);
  expect(printed.join('')).toContain(`Created enrollment token ${id}`);
  expect(printed.join('')).not.toContain('dbae_');
  expect(readdirSync(dir)).toEqual([]);

  printed.length = 0;
  expect(await run(['secret', id])).toBe(0);
  expect(printed.join('').trim()).toBe(secret);
  const machine = await newDevice();
  const redeemed = await call(env, 'POST', '/api/v1/enrollments/redeem', { body: { enrollment_token: printed.join('').trim(), request: await machine.enrollRequest({ device: { name: 'build-1', kind: 'server' } }) } });
  expect(redeemed.status).toBe(200);

  printed.length = 0;
  expect(await run(['list'])).toBe(0);
  expect(printed.join('')).toContain(`${id}  active  1/2 used`);
  expect(await run(['revoke', id])).toBe(0);
  expect(kept.size).toBe(0);
  expect((await call(env, 'POST', '/api/v1/enrollments/redeem', { body: { enrollment_token: secret, request: await (await newDevice()).enrollRequest({ device: { name: 'build-2', kind: 'server' } }) } })).body.code).toBe('enrollment_token_inactive');
}, 15000);

it('checks its options before asking anyone', async () => {
  await expect(run(['create'], {})).rejects.toThrow(UsageError);
  await expect(run(['create'], { aud: ['hashbin.org'] })).rejects.toThrow(/--action/);
  await expect(run(['create'], { aud: ['hashbin.org'], action: ['hashbin:content:write'], 'max-uses': '0' })).rejects.toThrow(/--max-uses/);
  await expect(run(['create'], { aud: ['hashbin.org'], action: ['hashbin:content:write'], days: '91' })).rejects.toThrow(/--days/);
  await expect(run(['revoke', 'key_x'])).rejects.toThrow(UsageError);
  await expect(run(['secret', 'etk_none'])).rejects.toThrow(/no secret/);
  expect(await changes()).toEqual([]);
});

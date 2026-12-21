import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

// `dba location receive` against the real API; the test's pause plays the phone, sealing to the link's key.
const held = vi.hoisted(() => ({ device: null }));
vi.mock('./commands/profile.js', async original => ({ ...await original(), usableDevice: async () => held.device }));
const { receiveSamples, newSamples } = await import('./commands/location-receive.js');
const { ApiError, UsageError } = await import('./errors.js');
const { sealTo } = await import('@devicebasedauth/verify');
const { testEnv, call, enroll, newDevice, setFunds } = await import('../../test-utils/env.js');

let env; let printed; let profile; let file;
beforeEach(async () => {
  printed = []; file = join(mkdtempSync(join(tmpdir(), 'dba-loc-')), 'samples.jsonl');
  vi.spyOn(process.stdout, 'write').mockImplementation(text => { printed.push(String(text)); return true; });
  vi.spyOn(process.stderr, 'write').mockImplementation(text => { printed.push(String(text)); return true; });
  env = await testEnv(); await setFunds(env, 'alice', 1_000_000);
  const device = await newDevice();
  const { credential } = (await enroll(env, 'alice', device, { aud: ['devicebasedauth.org'], grants: [{ actions: ['dba:session'] }], name: 'Laptop' })).approve.body;
  held.device = {};
  profile = { paths: { dir: mkdtempSync(join(tmpdir(), 'dba-loc-profile-')) }, client: { request: async (method, path, { body } = {}) => {
    const answer = await call(env, method, path, { headers: await device.headers(method, path, credential), body });
    if (answer.status >= 400) throw new ApiError(answer.body.error, answer.body.code, answer.status, answer.body);
    return answer.body;
  } } };
});
afterEach(() => vi.restoreAllMocks());

const sample = (at, device, inside = ['office']) => ({ at, device, inside, location: {} });
/** The phone: read the link, seal `text` to its key and send it once. */
function phone(text) {
  let sent = false;
  return async () => {
    if (sent) return; sent = true;
    const link = printed.join('').match(/https?:\/\/\S+#receive=\S+/)[0];
    const [token, x, y] = link.split('#receive=')[1].split('~');
    const answer = await call(env, 'POST', '/api/v1/location-handoffs/upload', { body: { token, sealed: await sealTo({ kty: 'EC', crv: 'P-256', x, y }, text) } });
    expect(answer.status).toBe(200);
  };
}

it('adds the samples the phone sealed to this run, skipping ones it holds, and counts them by device', async () => {
  writeFileSync(file, `${JSON.stringify(sample(1, 'dev_a'))}\n`);
  const sent = [sample(1, 'dev_a'), sample(2, 'dev_a'), sample(3, 'dev_b', []), { at: 'x', inside: [] }, sample(4, 'dev_b', ['bad name'])].map(s => JSON.stringify(s)).join('\n');
  expect(await receiveSamples(profile, { wait: '60' }, file, { pause: phone(sent) })).toBe(0);
  expect(readFileSync(file, 'utf8').trim().split('\n').map(line => JSON.parse(line).at)).toEqual([1, 2, 3]);
  expect(printed.join('')).toContain('Added 2 samples (1 from dev_a, 1 from dev_b)');
  expect(printed.join('')).toContain('▀');
});

it('gives up when nothing arrives, and refuses what was sealed to another key', async () => {
  let t = 0;
  await expect(receiveSamples(profile, { wait: '6' }, file, { pause: async ms => { t += ms; }, now: () => t })).rejects.toThrow(UsageError);
  const forged = async () => {
    const link = printed.join('').match(/https?:\/\/\S+#receive=\S+/g).at(-1);
    const token = link.split('#receive=')[1].split('~')[0];
    const other = { kty: 'EC', crv: 'P-256', x: 'f83OJ3D2xF1Bg8vub9tLe1gHMzV76e8Tus9uPHvRVEU', y: 'x_FEzRu9m36HLN_tue659LNpXW6pCyStikYjKIWI5a0' };
    await call(env, 'POST', '/api/v1/location-handoffs/upload', { body: { token, sealed: await sealTo(other, 'x') } });
  };
  await expect(receiveSamples(profile, { wait: '60' }, file, { pause: forged })).rejects.toThrow('not sealed to this run');
});

it('counts new samples without trusting device names', () => {
  const { added, byDevice } = newSamples(`${JSON.stringify(sample(5, 'dev\u001b[31m'))}\n${JSON.stringify(sample(5, 'dev\u001b[31m'))}\n${JSON.stringify({ at: 6, inside: [] })}`, '');
  expect(added).toHaveLength(2);
  expect(byDevice).toEqual({ 'dev[31m': 1, 'no device': 1 });
});

import { readFileSync } from 'node:fs';
import { afterEach, beforeEach, expect, test, vi } from 'vitest';
import worker, * as entry from '../index.js';
import { OBJECT_BINDINGS } from './own-callers.js';
import { rpc } from '../utils/rpc.js';
import { namespace } from '../../test-utils/storage.js';
import { call, enroll, newDevice, runAlarms, settle, testEnv } from '../../test-utils/env.js';

const configured = file => [...readFileSync(new URL(`../../${file}`, import.meta.url), 'utf8').matchAll(/\[\[durable_objects\.bindings\]\]\nname = "(\w+)"\nclass_name = "(\w+)"/g)].map(([, name, type]) => [name, type]);
const BINDINGS = configured('wrangler.toml');

/** The environment as Cloudflare runs it: the classes the Worker exports, behind its bindings. */
async function deployed(overrides) {
  const env = await testEnv(overrides);
  for (const [name, type] of BINDINGS) env[name] = namespace(entry[type], env);
  return env;
}
const ask = (env, name, headers = {}) => env[name].get('x').fetch(new Request('https://internal/', { method: 'POST', headers, body: JSON.stringify({ op: 'no-such-operation' }) }));
let logged;
beforeEach(() => { logged = vi.spyOn(console, 'error').mockImplementation(() => {}); });
afterEach(() => { vi.restoreAllMocks(); });

test('covers every Durable Object binding, in production and locally', () => {
  for (const file of ['wrangler.toml', 'wrangler.local.toml']) expect(configured(file).map(([name]) => name).sort()).toEqual([...OBJECT_BINDINGS].sort());
});

test.each(BINDINGS)('%s (%s) refuses a call without the key, or with another', async name => {
  const env = await deployed();
  for (const headers of [{}, { 'DBA-Caller-Key': 'x'.repeat(43) }, { 'DBA-Caller-Key': 'é'.repeat(43) }, { 'DBA-Caller-Key': env.TOKEN_SIGNING_KEY }]) {
    const response = await ask(env, name, headers);
    expect([response.status, (await response.json()).code]).toEqual([503, 'caller_not_recognized']);
  }
  expect(logged.mock.calls.flat().join()).not.toContain(env.TOKEN_SIGNING_KEY);
});

test('the Worker, its cron and its objects reach each other', async () => {
  const env = await deployed(); const device = await newDevice();
  expect((await call(env, 'POST', '/api/v1/dev/deposit', { auth: 'alice', body: { amount_microdollars: 5_000_000 } })).status).toBe(200);
  const { approve } = await enroll(env, 'alice', device);
  expect(approve.status).toBe(200);
  expect((await call(env, 'GET', '/api/v1/credentials', { auth: 'alice' })).status).toBe(200);
  await runAlarms(env); await settle(env);
  const waited = [];
  await worker.scheduled({ scheduledTime: Date.now() }, env, { waitUntil: work => waited.push(work) });
  await Promise.all(waited);
  expect(logged.mock.calls.flat().filter(line => String(line).includes('refused a call'))).toEqual([]);
});

test('an object that starts on its own, for an alarm, can call the others', async () => {
  const env = await deployed();
  env.ACCOUNTS.get('alice');
  await expect(rpc(env.REGISTRY, 'global', 'list', { owner: 'alice' })).resolves.toMatchObject({ items: [] });
});

test('without TOKEN_SIGNING_KEY every call is refused', async () => {
  const env = await deployed({ TOKEN_SIGNING_KEY: undefined });
  await call(env, 'GET', '/api/v1/credentials', { auth: 'alice' });
  await expect(rpc(env.REGISTRY, 'global', 'list', { owner: 'alice' })).rejects.toMatchObject({ status: 503, code: 'caller_not_recognized' });
});

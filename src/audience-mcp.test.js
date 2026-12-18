// MCP tools for staging an audience (done/staged_provisioning.md SP4, ^staging-mcp-tools):
// get_audience, plan_audience and apply_audience run the CLI's steps through the API with the
// caller's own credential, so a staging device reaches its own audience only.
import { expect, it } from 'vitest';
import { testEnv, call, enroll, newDevice } from '../test-utils/env.js';
import { mcp } from './api/mcp.js';
import { price } from './utils/pricing.js';

const STAGING = 'staging.example.com';
const desired = (extra = {}) => ({ name: STAGING, namespace: 'acme-staging', description: 'Acme (staging)', catalog: [{ action: 'acme-staging:report:submit', description: 'Submit a report' }], ...extra });

async function setup(grants = [{ actions: ['dba:audiences:read', 'dba:audiences:write'], resources: [STAGING] }, { actions: ['dba:gates:read'] }]) {
  const env = await testEnv({ DOMAIN_FETCH: async () => env.published ? Response.json(env.published) : new Response('', { status: 404 }) });
  await call(env, 'POST', '/api/v1/dev/deposit', { auth: 'alice', body: { amount_microdollars: 5_000_000 } });
  const device = await newDevice();
  const { approve } = await enroll(env, 'alice', device, { aud: ['devicebasedauth.org'], grants });
  let id = 0;
  const tool = async (name, args) => {
    const response = await call(env, 'POST', '/mcp', { headers: await device.headers('POST', '/mcp', approve.body.credential), body: { jsonrpc: '2.0', id: ++id, method: 'tools/call', params: { name, arguments: args } } });
    expect(response.status).toBe(200);
    const { content, isError } = response.body.result;
    return { isError, data: JSON.parse(content[0].text) };
  };
  return { env, tool };
}

it('plans, stops at the domain proof, registers once it is published, then changes and reports done', async () => {
  const { env, tool } = await setup();
  const plan = await tool('plan_audience', { desired: desired({ needs_gates: [{ kind: 'passkey' }] }) });
  expect(plan.isError).toBe(false);
  expect(plan.data).toMatchObject({ name: STAGING, account: 'alice', outcome: 'needs_action', price_microdollars: price('audience'), proof: { url: `https://${STAGING}/.well-known/devicebasedauth.json`, document: { account: 'alice', hostname: STAGING } } });
  expect(plan.data.steps.map(s => [s.step, s.state])).toEqual([['domain proof', 'todo'], ['create', 'todo'], ['passkey gate', 'owner']]);
  expect(plan.data.summary).toContain('registering checks it');

  // Not published yet: registration refuses, and apply hands the proof back. No audience is charged (reads are).
  const before = (await call(env, 'GET', '/api/v1/account', { auth: 'alice' })).body.balance_microdollars;
  const early = await tool('apply_audience', { desired: desired() });
  expect(early.data).toMatchObject({ outcome: 'needs_action', proof: { document: { account: 'alice' } } });
  expect(early.data.log).toMatch(/→ domain proof: /);
  expect(before - (await call(env, 'GET', '/api/v1/account', { auth: 'alice' })).body.balance_microdollars).toBeLessThan(price('audience'));

  env.published = plan.data.proof.document;
  const applied = await tool('apply_audience', { desired: desired() });
  expect(applied.data.log).toMatch(/^Registered staging\.example\.com for \d+ µ\$\.$/m);
  expect(applied.data).toMatchObject({ outcome: 'done' });
  expect(applied.data.steps.every(s => s.state === 'done')).toBe(true);

  const read = await tool('get_audience', { name: STAGING });
  expect(read.data).toMatchObject({ name: STAGING, owner: 'alice', description: 'Acme (staging)' });

  const changed = await tool('apply_audience', { desired: desired({ description: 'Acme staging' }) });
  expect(changed.data.log).toMatch(/^Changed description for \d+ µ\$\.$/m);
  expect(changed.data.outcome).toBe('done');
  expect((await tool('plan_audience', { desired: desired({ description: 'Acme staging' }) })).data.outcome).toBe('done');
});

it('keeps a staging device to its own audience', async () => {
  const { tool } = await setup();
  const other = await tool('apply_audience', { desired: desired({ name: 'example.com', namespace: 'acme' }) });
  expect(other).toMatchObject({ isError: true, data: { code: 'insufficient_scope' } });
  expect((await tool('plan_audience', { desired: { name: STAGING } })).data).toMatchObject({ code: 'invalid_arguments' });
  expect((await tool('apply_audience', {})).data.error).toMatch(/Missing desired/);
});

it('hands a change beyond the credential\'s spend limit to the owner', async () => {
  const limit = (price('audience') * 1.5) / 1e6; // one change a month
  const { env, tool } = await setup([{ actions: ['dba:audiences:read', 'dba:audiences:write'], resources: [STAGING], limits: { spend_usd_per_month: limit } }]);
  env.published = { account: 'alice' };
  expect((await tool('apply_audience', { desired: desired() })).data.outcome).toBe('done');
  const over = await tool('apply_audience', { desired: desired({ description: 'Acme staging' }) });
  expect(over.data.outcome).toBe('needs_action');
  expect(over.data.log).toMatch(/beyond this credential's monthly limit/);
});

it('does not offer apply_audience to OAuth sessions, and refuses it if called', async () => {
  const env = await testEnv();
  const rpc = async (method, params) => (await mcp(new Request('https://x/mcp', { method: 'POST', body: JSON.stringify({ jsonrpc: '2.0', id: 1, method, params }) }), env, { account: 'alice', oauth: true, scopes: ['audiences:write'] }, () => { throw new Error('no API call expected'); })).json();
  const names = (await rpc('tools/list')).result.tools.map(t => t.name);
  expect(names).toEqual(expect.arrayContaining(['get_audience', 'plan_audience']));
  expect(names).not.toContain('apply_audience');
  const refused = await rpc('tools/call', { name: 'apply_audience', arguments: { desired: desired() } });
  expect(refused.result.isError).toBe(true);
  expect(JSON.parse(refused.result.content[0].text).code).toBe('device_credential_required');
});

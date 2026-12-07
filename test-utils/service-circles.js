/** Real enrollment, consent and operator calls shared by service-binding regressions. */
import { expect } from 'vitest';
import { call, enroll, newDevice, settle } from './env.js';
import { createProof } from '../packages/verify/src/index.js';
import { serviceCircleResource } from '../src/durable-objects/service-circles.js';

export async function serviceCircle(env) {
  const made = await call(env, 'POST', '/api/v1/gates', { auth: 'alice', body: { kind: 'circle', label: 'My circle', n: 2, min_wait_s: 60 } });
  expect(made.status).toBe(200);
  const gate = made.body.id;
  for (const account of ['bob', 'carol']) {
    const invited = await call(env, 'POST', `/api/v1/circles/${gate}/invitations`, { auth: 'alice', headers: { 'Idempotency-Key': account }, body: { account, label: account } });
    const token = decodeURIComponent(new URL(invited.body.join_url).hash.slice('#circle-join/'.length));
    expect((await call(env, 'POST', '/api/v1/circle-invitations/accept', { auth: account, body: { token } })).status).toBe(200);
  }
  expect((await call(env, 'POST', `/api/v1/gates/${gate}/activate`, { auth: 'alice', body: {} })).status).toBe(200);
  const binding = { binding: crypto.randomUUID(), gate, service_account: 'hashbin_alice', mode: 'bind' };
  const resource = serviceCircleResource(binding);
  const key = (await call(env, 'POST', '/api/v1/keys', { auth: 'operator', body: { name: 'HashBin verifier', scopes: ['authorize'] } })).body.secret;
  const operator = (path, body, auth = `ApiKey ${key}`) => call(env, 'POST', path, { auth, body });
  async function credential(grants = [{ actions: ['hashbin:circle:manage'], resources: [resource] }, { actions: ['hashbin:content:write'] }]) {
    const device = await newDevice(), issued = (await enroll(env, 'alice', device, { grants })).approve;
    expect(issued.status, JSON.stringify(issued.body)).toBe(200);
    return { device, token: issued.body.credential };
  }
  const initial = await credential();
  async function ask({ service_circle = binding, action = 'hashbin:circle:manage', resource: target = resource, identity = initial, ...rest } = {}) {
    const url = 'https://hashbin.org/api/content';
    return operator(service_circle.mode === 'bind' ? '/api/v1/service-circles/bind' : '/api/v1/authorize', { credential: identity.token, proof: await createProof({ privateKey: identity.device.privateKey, publicJwk: identity.device.publicJwk, method: 'POST', url, credential: identity.token }),
      request: { method: 'POST', url }, audience: 'hashbin.org', action, resource: target, service_circle, ...rest });
  }
  const status = (extra = {}, auth) => operator('/api/v1/service-circles/status', { audience: 'hashbin.org', account: 'alice', binding: binding.binding, ...extra }, auth);
  async function propose(change, operation = crypto.randomUUID()) {
    const q = (await call(env, 'GET', `/api/v1/circles/${gate}/change-quote`, { auth: 'alice' })).body;
    const r = await call(env, 'POST', `/api/v1/circles/${gate}/changes`, { auth: 'alice', headers: { 'Idempotency-Key': operation }, body: { version: q.version, max_cost_microdollars: q.price_microdollars, ...change } });
    await settle(env); return r;
  }
  return { gate, binding, resource, ask, credential, status, propose, initial, operator };
}

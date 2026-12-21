// Enrollment tokens by the owner's approval (todo/owner_requests.md, ^enrollment-token-requests).
import { beforeEach, describe, expect, it } from 'vitest';
import { testEnv, call, newDevice, setFunds, funds } from '../test-utils/env.js';
import { deviceOf, ownerOf } from '../test-utils/change-requests.js';
import { sealingKey, openSealed } from '../packages/verify/src/sealed.js';
import { inspectCredential } from '../packages/verify/src/index.js';
import { price } from './utils/pricing.js';

const PATH = '/api/v1/change-requests';
const template = { name: 'Build servers', aud: ['hashbin.org'], grants: [{ actions: ['hashbin:content:write'], require: { attestation: 'hardware' } }], lifetime_seconds: 86400, max_uses: 3, expires_in_days: 2 };
let env; let owner; let approve; let as; let tool; let seal;
beforeEach(async () => {
  env = await testEnv();
  await setFunds(env, 'alice', 5_000_000);
  ({ owner, approve } = ownerOf(env));
  ({ as, tool } = await deviceOf(env, [{ actions: ['dba:credentials:issue', 'dba:credentials:read'] }, { actions: ['hashbin:content:write'] }], { aud: ['devicebasedauth.org', 'hashbin.org'] }));
  seal = await sealingKey();
});
const ask = (params = { ...template, seal_to: seal.publicJwk }) => as('POST', PATH, { kind: 'enrollment_token_create', params });
const tokens = async () => (await owner('GET', '/api/v1/enrollment-tokens')).body.items;

describe('enrollment_token_create', () => {
  it('makes the token the owner approved, whose secret only the asker collects, once', async () => {
    expect((await as('POST', '/api/v1/enrollment-tokens', template)).body).toMatchObject({ code: 'forbidden', change_request: { kind: 'enrollment_token_create' } });
    const asked = (await ask()).body;
    expect(asked.summary).toBe(`Create an enrollment token “Build servers”: for 2 days after you approve, up to 3 devices that hold it may enroll for hashbin.org without asking you, each getting a credential lasting up to 1 day that may "hashbin:content:write", on any resource, only with a key attested to be in secure hardware. Each enrollment costs ${price('issue')} µ$ from your balance (${3 * price('issue')} µ$ if all are used). Only the asker can read its secret`);
    expect(await tokens()).toHaveLength(0);

    const approved = (await approve(asked)).body;
    expect(approved).toMatchObject({ status: 'applied', result: { name: 'Build servers', max_uses: 3 } });
    for (const text of [approved, (await as('GET', `${PATH}/${asked.id}`)).body, (await owner('GET', PATH)).body].map(v => JSON.stringify(v))) { expect(text).not.toContain('dbae_'); expect(text).not.toContain('sealed'); }
    const other = await deviceOf(env, [{ actions: ['dba:credentials:issue'] }]);
    expect((await other.as('POST', `${PATH}/${asked.id}/collect`)).status).toBe(404);
    const collected = (await as('POST', `${PATH}/${asked.id}/collect`)).body;
    expect(collected.token_id).toBe(approved.result.id);
    expect(collected.key_id).toBeUndefined();
    const secret = await openSealed(seal.privateJwk, collected.sealed_secret);
    expect(secret).toMatch(/^dbae_/);
    expect((await as('POST', `${PATH}/${asked.id}/collect`)).body.code).toBe('already_collected');
    expect(await tokens()).toEqual([expect.objectContaining({ id: collected.token_id, name: 'Build servers', max_uses: 3 })]);

    // A headless machine enrolls with it, and nobody opens a browser.
    const before = await funds(env, 'alice');
    const machine = await newDevice();
    const redeemed = await call(env, 'POST', '/api/v1/enrollments/redeem', { body: { enrollment_token: secret, request: await machine.enrollRequest({ device: { name: 'build-1', kind: 'server' } }) } });
    expect(redeemed.status, JSON.stringify(redeemed.body)).toBe(200);
    expect(inspectCredential(redeemed.body.credential).payload.grants).toEqual(template.grants);
    expect(await funds(env, 'alice')).toBe(before - price('issue'));
  });

  it('tells the owner when the token reaches past what the asker holds', async () => {
    const summary = async params => (await ask({ ...template, seal_to: seal.publicJwk, ...params })).body.summary;
    expect(await summary({ grants: [{ actions: ['hashbin:content:write'] }] })).not.toContain('WIDER');
    expect(await summary({ aud: ['cronly.org'], grants: [{ actions: ['cronly:read'] }] })).toContain('WIDER than the asker, which may not do all of this itself');
    expect(await summary({ grants: [{ actions: ['hashbin:content:write', 'hashbin:content:delete'] }] })).toContain('WIDER');
  });

  it('refuses a template that could not be made before anyone is asked', async () => {
    const code = async params => (await ask({ ...template, seal_to: seal.publicJwk, ...params })).body.code;
    expect(await code({ max_uses: 0 })).toBe('invalid_max_uses');
    expect(await code({ expires_in_days: 91 })).toBe('invalid_expiry');
    expect(await code({ aud: [] })).toBe('invalid_audience');
    expect(await code({ grants: [{ actions: ['hashbin:not-an-action'] }] })).toBeTruthy();
    expect(await code({ seal_to: { kty: 'EC', crv: 'P-256', x: 'x', y: 'y', d: 'secret' } })).toBe('invalid_change');
    expect(await code({ extra: true })).toBe('invalid_change');
    const reader = await deviceOf(env, [{ actions: ['dba:credentials:read'] }]);
    expect((await reader.as('POST', PATH, { kind: 'enrollment_token_create', params: { ...template, seal_to: seal.publicJwk } })).body.code).toBe('insufficient_scope');
  });

  it('lists and revokes tokens without approval', async () => {
    const asked = (await ask()).body;
    const { result: { id } } = (await approve(asked)).body;
    expect((await as('GET', '/api/v1/enrollment-tokens')).body.items).toHaveLength(1);
    expect((await as('DELETE', `/api/v1/enrollment-tokens/${id}`)).body).toMatchObject({ id, state: 'revoked' });
  });

  it('is asked for, listed and revoked from MCP', async () => {
    const asked = await tool('create_enrollment_token', { ...template, seal_to: seal.publicJwk });
    expect(asked).toMatchObject({ status: 'pending', summary: expect.stringContaining('“Build servers”') });
    const { result: { id } } = (await approve(asked)).body;
    expect((await tool('list_enrollment_tokens', {})).items).toEqual([expect.objectContaining({ id, state: 'active' })]);
    expect(await tool('revoke_enrollment_token', { id })).toMatchObject({ id, state: 'revoked' });
  });
});

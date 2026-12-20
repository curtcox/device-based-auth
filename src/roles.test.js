// Roles (spec/roles.md, ^dp-roles): named sets of devices, published signed, refused when full.
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { testEnv, call, enroll, newDevice, runAlarms, setFunds, ORIGIN } from '../test-utils/env.js';
import { decodeJws, deviceKeyId, jwkThumbprint, ROLE_TYP } from '../packages/verify/src/index.js';
import { price } from './utils/pricing.js';
import { requestWith, verifierFor } from '../test-utils/integration.js';

const realNow = Date.now; let t; let env;
beforeEach(async () => { t = Date.UTC(2026, 11, 20, 12); Date.now = () => t; env = await testEnv(); for (const who of ['alice', 'bob']) await setFunds(env, who, 5_000_000); });
afterEach(() => { Date.now = realNow; });

const owner = (method, path, body) => call(env, method, path, { auth: 'alice', body });
const keyId = async device => deviceKeyId(await jwkThumbprint(device.publicJwk));
const published = id => env.STATUS_BUCKET.objects.get(`v1/roles/${id}`)?.value;
const makeRole = async (body = {}) => (await owner('POST', '/api/v1/roles', { name: 'Portal monitors', ...body })).body;
const balance = async () => (await owner('GET', '/api/v1/account')).body.balance_microdollars;

describe('roles', () => {
  it('starts empty and exclusive, and is published signed', async () => {
    const role = await makeRole();
    expect(role.id).toMatch(/^role_[A-Z0-9]{26}$/);
    expect(role).toMatchObject({ kind: 'role', name: 'Portal monitors', ver: 1, uri: `${ORIGIN}/status/v1/roles/${role.id}`, cost_microdollars: price('address_list') + 395 * price('address_list_day') });
    expect(decodeJws(published(role.id)).header.typ).toBe(ROLE_TYP);
    expect(decodeJws(published(role.id)).payload).toMatchObject({ id: role.id, sub: role.uri, max_members: 1, members: [] });
    expect((await call(env, 'GET', `/status/v1/roles/${role.id}`)).status).toBe(200);
    expect((await call(env, 'GET', `/api/v1/roles/${role.id}`, { auth: 'bob' })).status).toBe(404);
  });

  it('refuses another device when full, until one is removed', async () => {
    const role = await makeRole(); const [a, b] = [await keyId(await newDevice()), await keyId(await newDevice())];
    const path = dk => `/api/v1/roles/${role.id}/members/${dk}`;
    expect((await owner('PUT', path(a))).body).toMatchObject({ ver: 2, cost_microdollars: expect.any(Number) });
    const before = await balance();
    expect((await owner('PUT', path(a))).body).toMatchObject({ ver: 2, cost_microdollars: 0 });
    expect(await owner('PUT', path(b))).toMatchObject({ status: 409, body: { code: 'role_full', max_members: 1, members: [a] } });
    expect(await balance()).toBe(before);
    expect((await owner('DELETE', path(a))).status).toBe(200);
    expect((await owner('PUT', path(b))).status).toBe(200);
    t += 61000; await runAlarms(env);
    expect(decodeJws(published(role.id)).payload).toMatchObject({ ver: 4, members: [b] });
    expect((await owner('PUT', path('dk_nope'))).body.code).toBe('invalid_role');
  });

  it('refuses a body that does not fit, and a wider one without a recent sign-in', async () => {
    const [a, b] = [await keyId(await newDevice()), await keyId(await newDevice())];
    for (const body of [{ members: [a, b] }, { members: ['laptop'] }, { members: [a, a], max_members: 3 }, { max_members: 0 }, { max_members: 1001 }, { extra: 1 }])
      expect((await owner('POST', '/api/v1/roles', { name: 'x', ...body })).body.code).toBe('invalid_role');
    const role = await makeRole({ max_members: 2, members: [a, b] });
    const device = await newDevice();
    const credential = (await enroll(env, 'alice', device, { aud: ['devicebasedauth.org'], grants: [{ actions: ['dba:roles:write', 'dba:roles:read'] }] })).approve.body.credential;
    const as = async (method, path, body) => call(env, method, path, { headers: await device.headers(method, path, credential), body });
    const path = `/api/v1/roles/${role.id}`;
    t += 20 * 60000; // past the recent sign-in of the approval
    expect((await as('PUT', path, { max_members: 3, members: [a, b] })).body.code).toBe('reverification_required');
    expect((await as('PUT', path, { max_members: 2, members: [a, await keyId(device)] })).body.code).toBe('reverification_required');
    expect((await as('PUT', path, { max_members: 2, members: [a] })).status).toBe(200);
    expect((await as('DELETE', `${path}/members/${a}`)).status).toBe(200);

    // Adding is the owner's to approve: exactly this device, in exactly this role.
    const dk = await keyId(device);
    expect((await as('PUT', `${path}/members/${dk}`)).body).toMatchObject({ code: 'reverification_required', change_request: { kind: 'role_member_add' } });
    const asked = await as('POST', '/api/v1/change-requests', { kind: 'role_member_add', params: { role: role.id, device: dk } });
    expect(asked.status).toBe(200);
    expect(asked.body.summary).toContain(dk);
    expect((await owner('GET', path)).body.members).toEqual([]);
    expect((await owner('POST', `/api/v1/change-requests/${asked.body.id}/approve`, { digest: asked.body.digest })).status).toBe(200);
    expect((await owner('GET', path)).body.members).toEqual([dk]);
  });

  it('lets a grant on a role cover its members, offline and online, and stops when one leaves', async () => {
    const laptop = await keyId(await newDevice()); const phone = await newDevice();
    const role = await makeRole({ members: [laptop] });
    const issued = await owner('POST', '/api/v1/credentials', { public_jwk: phone.publicJwk, aud: ['hashbin.org'], grants: [{ actions: ['hashbin:content:write'], resources: [`role:${role.id}`] }] });
    expect(issued.status).toBe(200);
    expect((await owner('GET', `/api/v1/roles/${role.id}`)).body.used_by).toHaveLength(1);
    const verifier = verifierFor(env, 'hashbin.org');
    const check = async dk => verifier.verifyRequest(await requestWith(phone, issued.body.credential), { action: 'hashbin:content:write', resource: `device:${dk}` });
    expect((await check(laptop)).allow).toBe(true);
    expect(await check(await keyId(phone))).toMatchObject({ allow: false, reasons: [['resource_not_granted']] });
    expect(await verifier.readRole(role.id, decodeJws(issued.body.credential).payload)).toMatchObject({ max_members: 1, members: [laptop], ver: 1 });

    await owner('DELETE', `/api/v1/roles/${role.id}/members/${laptop}`);
    t += 61000; await runAlarms(env); t += 1000;
    expect((await check(laptop)).allow).toBe(false);
    await owner('DELETE', `/api/v1/roles/${role.id}`);
    t += 61000; await runAlarms(env); t += 1000;
    expect((await check(laptop)).reasons).toEqual([['resource_not_granted', `role_unavailable:${role.id}`]]);
  });

  it('shows who can do what', async () => {
    const device = await newDevice(); const dk = await keyId(device);
    const role = await makeRole({ members: [dk] });
    const issued = await owner('POST', '/api/v1/credentials', { public_jwk: device.publicJwk, device: { name: 'Laptop' }, aud: ['hashbin.org'], grants: [{ actions: ['hashbin:content:write'], resources: ['a/*'], when: { not_after: 2_000_000_000 } }] });
    const all = (await owner('GET', '/api/v1/authorizations')).body;
    expect(all.items).toEqual([{ action: 'hashbin:content:write', devices: [expect.objectContaining({ device: dk, name: 'Laptop', cid: issued.body.cid, aud: ['hashbin.org'], resources: ['a/*'], conditions: ['when'] })] }]);
    expect(all.roles).toEqual([{ id: role.id, name: 'Portal monitors', max_members: 1, members: [{ device: dk, name: 'Laptop' }] }]);
    expect((await owner('GET', '/api/v1/authorizations?action=hashbin:other')).body.items).toEqual([]);
    expect((await owner('GET', `/api/v1/authorizations?device=${await keyId(await newDevice())}`)).body).toMatchObject({ items: [], roles: [] });
    await owner('DELETE', `/api/v1/credentials/${issued.body.cid}`);
    expect((await owner('GET', '/api/v1/authorizations')).body.items).toEqual([]);
  });

  it('quotes a member change without making it', async () => {
    const role = await makeRole(); const path = `/api/v1/roles/${role.id}/members/${await keyId(await newDevice())}?dry_run=1`;
    for (const method of ['PUT', 'DELETE']) expect((await owner(method, path)).body).toMatchObject({ dry_run: true, price_microdollars: price('address_list') });
    expect((await owner('GET', `/api/v1/roles/${role.id}`)).body).toMatchObject({ ver: 1, members: [] });
  });

  it('answers AI clients: who can do what, asking to add a device, and removing one', async () => {
    const role = await makeRole(); const device = await newDevice(); const dk = await keyId(device);
    const credential = (await enroll(env, 'alice', device, { aud: ['devicebasedauth.org'], grants: [{ actions: ['dba:roles:write', 'dba:credentials:read'] }] })).approve.body.credential;
    const tool = async (name, args) => {
      const { body } = await call(env, 'POST', '/mcp', { headers: await device.headers('POST', '/mcp', credential), body: { jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name, arguments: args } } });
      return JSON.parse(body.result.content[0].text);
    };
    const asked = await tool('add_role_member', { role: role.id, device: dk });
    expect(asked).toMatchObject({ status: 'pending', kind: 'role_member_add', params: { role: role.id, device: dk } });
    await owner('POST', `/api/v1/change-requests/${asked.id}/approve`, { digest: asked.digest });
    expect((await tool('who_can', { device: dk })).roles).toMatchObject([{ id: role.id, members: [{ device: dk }] }]);
    expect(await tool('remove_role_member', { id: role.id, device: dk })).toMatchObject({ ver: 3 });
    expect((await owner('GET', `/api/v1/roles/${role.id}`)).body.members).toEqual([]);
  });
});

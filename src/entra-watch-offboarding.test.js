import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import { testEnv, call, runAlarms, newDevice, ORIGIN } from '../test-utils/env.js';
import { createFakeGraph } from '../test-utils/fakes/graph.js';
import { verifySiteEvent, inspectCredential } from '../packages/verify/src/index.js';
import { gateHelpers } from '../test-utils/gates.js';

// STATUS B15 MS3 §12.2–§12.3, B17 VX7: operator-app Graph change-notification membership & offboarding.

const SEALING_KEY = JSON.stringify([{ kid: 'p1', key: btoa('0123456789abcdef0123456789abcdef') }]);
const TENANT_ID = '11111111-2222-3333-4444-555555555555';
const GROUP_ID = 'aaaaaaaa-bbbb-cccc-dddd-eeeeeeeeeeee';
const BOB_OID = '22222222-3333-4444-5555-666666666666';

let env; let graph; let t; const realNow = Date.now;
const deliveries = [];

const pathOf = url => { const u = new URL(url); return `${u.pathname}${u.search}`; };
const settle = async () => { t += 1000; await runAlarms(env); };

async function deliveredEvents() {
  const jwks = (await call(env, 'GET', '/.well-known/jwks.json')).body;
  return Promise.all(deliveries.map(async d => (await verifySiteEvent(d.body, { jwks, issuer: ORIGIN, account: 'alice', now: Math.floor(t / 1000) })).payload.data));
}

beforeEach(async () => {
  t = Date.UTC(2026, 0, 15, 12);
  Date.now = () => t;
  deliveries.length = 0;
  graph = createFakeGraph({
    now: () => t,
    validate: async (url, token) => (await call(env, 'POST', `${pathOf(url)}?validationToken=${encodeURIComponent(token)}`)).body
  });
  graph.addCode('ms_admin', {
    tid: TENANT_ID,
    user: { id: '99999999-8888-7777-6666-555555555555', userPrincipalName: 'admin@contoso.example', displayName: 'Admin' },
    scopes: ['GroupMember.Read.All', 'User.Read.All']
  });
  env = await testEnv({
    PROVIDER_FLAGS: JSON.stringify({ microsoft_operator_app: true }),
    MS_OPERATOR_CLIENT_ID: graph.clientId,
    MS_OPERATOR_CLIENT_SECRET: graph.clientSecret,
    PROVIDER_SEALING_KEYS: SEALING_KEY,
    PROVIDER_FETCH: async (url, init) => {
      if (String(url).startsWith('https://hooks.example/')) { deliveries.push({ body: init.body }); return new Response('ok'); }
      return graph.fetcher(url, init);
    }
  });
  await call(env, 'POST', '/api/v1/dev/deposit', { auth: 'alice', body: { amount_microdollars: 1_000_000 } });
  await call(env, 'POST', '/api/v1/dev/deposit', { auth: 'bob', body: { amount_microdollars: 1_000_000 } });
  expect((await call(env, 'POST', '/api/v1/microsoft/installations', { auth: 'alice', body: { code: 'ms_admin' } })).status).toBe(200);
  // Link Bob's DBA account to Entra identity (TENANT_ID, BOB_OID).
  expect((await call(env, 'POST', '/api/v1/dev/identities', {
    auth: 'bob',
    body: { provider: 'microsoft', instance: TENANT_ID, subject: BOB_OID, display: { upn: 'bob@contoso.example' } }
  })).status).toBe(200);
});

afterEach(() => { Date.now = realNow; });

const { phoneGate } = gateHelpers(() => env);

async function enrollBobWithEntraGrant(requireEntra) {
  const { gate, as } = await phoneGate('bob');
  const dev = await newDevice();
  const start = await call(env, 'POST', '/api/v1/enrollments', {
    body: {
      request: await dev.enrollRequest({
        aud: ['hashbin.org'],
        grants: [{ actions: ['hashbin:content:write'], resources: ['*'], require: { entra: requireEntra } }],
        device: { name: 'Bob CLI', kind: 'cli' }
      })
    }
  });
  const approve = await call(env, 'POST', '/api/v1/enrollments/approve', {
    auth: 'bob',
    body: { request: start.body.request, confirm: { gates: [{ any: [gate], timeout_s: 120 }], every_s: 600 } }
  });
  expect(approve.status, JSON.stringify(approve.body)).toBe(200);
  const credential = approve.body.credential;
  const { cid } = inspectCredential(credential).payload;
  // Obtain an offline `orgs: true` confirmation so offboarding must revoke the credential.
  const pending = (await call(env, 'POST', `/api/v1/credentials/${cid}/confirm`, {
    headers: await dev.headers('POST', `/api/v1/credentials/${cid}/confirm`, credential),
    body: {}
  })).body;
  await as('POST', `/api/v1/gate-requests/${pending.gate_request.id}/answer`, { gate, decision: 'allow' });
  const confirmed = (await call(env, 'POST', `/api/v1/credentials/${cid}/confirm`, {
    headers: await dev.headers('POST', `/api/v1/credentials/${cid}/confirm`, credential),
    body: {}
  })).body;
  expect(confirmed.confirmation).toBeTruthy();
  return { dev, credential, cid };
}

describe('MS3 §12.2–§12.3 Graph change-notification membership & offboarding', () => {
  it('syncs group membership from members@delta notifications and immediately revokes credentials on removal', async () => {
    const created = await call(env, 'POST', '/api/v1/microsoft/routes', {
      auth: 'alice',
      body: {
        events: ['updated'],
        source: { resource: `groups/${GROUP_ID}/members` },
        destination: { kind: 'webhook', url: 'https://hooks.example/entra-group' }
      }
    });
    expect(created.status, JSON.stringify(created.body)).toBe(200);
    const sub = graph.subscriptions.get('sub-1');
    expect(sub.resource).toBe(`groups/${GROUP_ID}/members`);

    // 1. Bob is added to the Entra group via Graph members@delta notification.
    await call(env, 'POST', pathOf(sub.notificationUrl), {
      body: {
        value: [{
          subscriptionId: 'sub-1',
          clientState: sub.clientState,
          changeType: 'updated',
          tenantId: TENANT_ID,
          resource: `groups/${GROUP_ID}`,
          resourceData: { id: GROUP_ID, 'members@delta': [{ id: BOB_OID }] }
        }]
      }
    });
    await settle();

    const memberships = (await call(env, 'GET', '/api/v1/memberships', { auth: 'bob' })).body;
    expect(memberships.items.some(m => m.provider === 'entra' && m.org === TENANT_ID && m.group === GROUP_ID && m.member === true)).toBe(true);

    // Enroll Bob with a require.entra grant on that group.
    const { cid } = await enrollBobWithEntraGrant({ tenant_id: TENANT_ID, group_id: GROUP_ID });

    // 2. Bob is removed from the Entra group -> immediate offboarding revokes Bob's credential!
    await call(env, 'POST', pathOf(sub.notificationUrl), {
      body: {
        value: [{
          subscriptionId: 'sub-1',
          clientState: sub.clientState,
          changeType: 'updated',
          tenantId: TENANT_ID,
          resource: `groups/${GROUP_ID}`,
          resourceData: { id: GROUP_ID, 'members@delta': [{ id: BOB_OID, '@removed': { reason: 'deleted' } }] }
        }]
      }
    });
    await settle();

    const bobCreds = (await call(env, 'GET', '/api/v1/credentials', { auth: 'bob' })).body.items;
    const target = bobCreds.find(c => c.cid === cid);
    expect(target.revoked_at).toBeTruthy();

    const evs = await deliveredEvents();
    expect(evs[evs.length - 1].roster).toEqual({
      tenant_id: TENANT_ID,
      group_id: GROUP_ID,
      updated: 1,
      revoked_count: 1
    });
  });

  it('reconciles group members on thin notifications and offboards immediately when a watched user is disabled', async () => {
    // Seed Bob in the group via a thin notification + transitiveMembers read.
    let groupUsers = [{ id: BOB_OID, accountEnabled: true, userType: 'Member' }];
    graph.on('GET', new RegExp(`^/v1\\.0/groups/${GROUP_ID}/transitiveMembers/microsoft\\.graph\\.user`), () => ({ value: groupUsers }));

    const grpRoute = await call(env, 'POST', '/api/v1/microsoft/routes', {
      auth: 'alice',
      body: {
        events: ['updated'],
        source: { resource: `groups/${GROUP_ID}/members` },
        destination: { kind: 'webhook', url: 'https://hooks.example/entra-group' }
      }
    });
    expect(grpRoute.status).toBe(200);
    const grpSub = graph.subscriptions.get('sub-1');

    await call(env, 'POST', pathOf(grpSub.notificationUrl), {
      body: {
        value: [{
          subscriptionId: 'sub-1',
          clientState: grpSub.clientState,
          changeType: 'updated',
          tenantId: TENANT_ID,
          resource: `groups/${GROUP_ID}`,
          resourceData: { id: GROUP_ID }
        }]
      }
    });
    await settle();

    const { cid } = await enrollBobWithEntraGrant({ tenant_id: TENANT_ID, group_id: GROUP_ID });

    // Create a user watch on Bob; Graph later notifies that Bob's accountEnabled became false.
    graph.on('GET', new RegExp(`^/v1\\.0/users/${BOB_OID}\\?\\$select=`), () => ({
      id: BOB_OID, accountEnabled: false, userType: 'Member', userPrincipalName: 'bob@contoso.example'
    }));
    const userRoute = await call(env, 'POST', '/api/v1/microsoft/routes', {
      auth: 'alice',
      body: {
        events: ['updated', 'deleted'],
        source: { resource: `users/${BOB_OID}` },
        destination: { kind: 'webhook', url: 'https://hooks.example/entra-user' }
      }
    });
    expect(userRoute.status, JSON.stringify(userRoute.body)).toBe(200);
    const userSub = graph.subscriptions.get('sub-2');

    await call(env, 'POST', pathOf(userSub.notificationUrl), {
      body: {
        value: [{
          subscriptionId: 'sub-2',
          clientState: userSub.clientState,
          changeType: 'updated',
          tenantId: TENANT_ID,
          resource: `users/${BOB_OID}`,
          resourceData: { id: BOB_OID }
        }]
      }
    });
    await settle();

    const bobCreds = (await call(env, 'GET', '/api/v1/credentials', { auth: 'bob' })).body.items;
    expect(bobCreds.find(c => c.cid === cid).revoked_at).toBeTruthy();

    const evs = await deliveredEvents();
    expect(evs[evs.length - 1].roster).toEqual({
      tenant_id: TENANT_ID,
      user_id: BOB_OID,
      offboarded: true,
      updated: 2,
      revoked_count: 1
    });
  });
});

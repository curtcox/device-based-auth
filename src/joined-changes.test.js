// Sharing linked balances by the owner's approval (todo/owner_requests.md, ^joined-share-requests).
import { beforeEach, describe, expect, it } from 'vitest';
import { testEnv, setFunds, funds } from '../test-utils/env.js';
import { deviceOf, ownerOf } from '../test-utils/change-requests.js';
import { joinedSummary } from '../test-utils/joined.js';
import { enableJoined } from './api/joined.js';
import { price } from './utils/pricing.js';

const PATH = '/api/v1/joined';
let env; let owner; let approve; let as; let tool;
beforeEach(async () => {
  env = await testEnv({ JOINED_FETCH: async url => Response.json(joinedSummary(new URL(url).hostname)) });
  await setFunds(env, 'alice', 5_000_000);
  ({ owner, approve } = ownerOf(env));
  ({ as, tool } = await deviceOf(env, [{ actions: ['dba:joined:read', 'dba:joined:write'] }]));
});
const ask = params => as('POST', '/api/v1/change-requests', { kind: 'joined_enable', params });
const shared = async () => (await owner('GET', PATH)).body.sites.filter(s => s.joined).map(s => s.site).slice(1);
const share = async sites => (await approve((await ask({ sites })).body)).body;

describe('joined_enable', () => {
  it('shares nothing until the owner approves the exact sites', async () => {
    expect((await as('POST', PATH, { sites: ['hashbin.org'] })).body).toMatchObject({ code: 'reverification_required', change_request: { kind: 'joined_enable' } });
    const asked = await ask({ sites: ['hashbin.org', 'cronly.org'] });
    expect(asked.status, JSON.stringify(asked.body)).toBe(200);
    expect(asked.body.summary).toContain('Share your balances on hashbin.org, cronly.org');
    expect(await shared()).toEqual([]);
    expect((await approve(asked.body)).body).toMatchObject({ status: 'applied', result: { sites: ['hashbin.org', 'cronly.org'], cost_microdollars: price('issue') } });
    expect(await shared()).toEqual(['hashbin.org', 'cronly.org']);
  });

  it('says which sites a new list stops sharing, and refuses the list already shared', async () => {
    await share(['hashbin.org', 'cronly.org']);
    const asked = (await ask({ sites: ['subetha.us', 'cronly.org'] })).body;
    expect(asked.summary).toContain('Shared now: hashbin.org, cronly.org; this stops hashbin.org');
    await approve(asked);
    expect(await shared()).toEqual(['cronly.org', 'subetha.us']);
    expect((await ask({ sites: ['cronly.org', 'subetha.us'] })).body.code).toBe('already_done');
  });

  it('refuses sites that cannot be shared before anyone is asked', async () => {
    const code = async params => (await ask(params)).body.code;
    expect(await code({ sites: ['evil.example'] })).toBe('invalid_sites');
    expect(await code({ sites: [] })).toBe('invalid_sites');
    expect(await code({ sites: ['hashbin.org'], grants: [] })).toBe('invalid_change');
    Object.assign(env, { JOINED_FETCH: undefined, JOINED_STUBS: undefined }); env.JOINED_DISCOVERY_FETCH = async () => Response.json({ name: 'hashbin.org' });
    expect(await code({ sites: ['hashbin.org'] })).toBe('service_not_enabled');
  });

  it('charges and consents once when an approved change is tried again', async () => {
    const { id, result } = await share(['hashbin.org']);
    const before = await funds(env, 'alice');
    expect(await enableJoined(env, 'alice', ['hashbin.org'], id)).toMatchObject({ cid: result.cid });
    expect(await funds(env, 'alice')).toEqual(before);
  });
});

describe('without approval', () => {
  it('sets alerts and stops sharing with joined:write, never with joined:read', async () => {
    await share(['hashbin.org']);
    expect((await as('PATCH', PATH, { thresholds: { 'hashbin.org': 500000 } })).body.thresholds).toEqual({ 'hashbin.org': 500000 });
    const reader = await deviceOf(env, [{ actions: ['dba:joined:read'] }]);
    for (const [method, body] of [['POST', { sites: ['cronly.org'] }], ['PATCH', { thresholds: {} }], ['DELETE']]) expect((await reader.as(method, PATH, body)).status).toBe(403);
    expect(await shared()).toEqual(['hashbin.org']);
    expect((await as('DELETE', PATH)).body).toMatchObject({ state: 'off' });
    expect(await shared()).toEqual([]);
  });

  it('works through MCP', async () => {
    const asked = await tool('share_balances', { sites: ['cronly.org'] });
    expect(asked).toMatchObject({ kind: 'joined_enable', status: 'pending' });
    await approve(asked);
    expect(await tool('set_balance_alerts', { thresholds: { 'cronly.org': 1000 } })).toMatchObject({ thresholds: { 'cronly.org': 1000 } });
    expect(await tool('stop_sharing_balances', {})).toMatchObject({ state: 'off' });
  });
});

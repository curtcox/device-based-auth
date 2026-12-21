// Turning site events on by the owner's approval (todo/owner_requests.md, ^site-events-requests).
import { beforeEach, describe, expect, it } from 'vitest';
import { testEnv, setFunds, funds } from '../test-utils/env.js';
import { deviceOf, ownerOf } from '../test-utils/change-requests.js';
import { joinedSummary } from '../test-utils/joined.js';
import { enableEvents } from './api/joined-events.js';
import { price } from './utils/pricing.js';

const PATH = '/api/v1/joined/events';
const consent = { topic: '@me/alerts', sources: { 'cronly.org': ['run.failed'], 'hashbin.org': ['content.expiring'] }, budget_microdollars_per_month: 500_000 };
let env; let owner; let approve; let as; let tool;
beforeEach(async () => {
  env = await testEnv({ JOINED_FETCH: async url => Response.json(joinedSummary(new URL(url).hostname)) });
  await setFunds(env, 'alice', 5_000_000);
  ({ owner, approve } = ownerOf(env));
  ({ as, tool } = await deviceOf(env, [{ actions: ['dba:joined:read', 'dba:joined:write'] }]));
  // The sources and subetha are linked and shown, as the dashboard leaves them.
  await owner('POST', '/api/v1/joined', { sites: ['hashbin.org', 'cronly.org', 'subetha.us'] });
  await owner('GET', '/api/v1/joined');
});
const ask = (params = consent) => as('POST', '/api/v1/change-requests', { kind: 'joined_events_enable', params });
const turnOn = async params => (await approve((await ask(params)).body)).body;

describe('joined_events_enable', () => {
  it('turns nothing on until the owner approves the exact topic, sites, types and budget', async () => {
    expect((await as('POST', PATH, consent)).body).toMatchObject({ code: 'reverification_required', change_request: { kind: 'joined_events_enable' } });
    const asked = await ask();
    expect(asked.status, JSON.stringify(asked.body)).toBe(200);
    // Canonical order: the sites as DBA lists them, whatever order they were asked in.
    expect(asked.body.summary).toBe('Let hashbin.org (content.expiring), cronly.org (run.failed) publish events to the subetha topic @me/alerts, paid from your subetha balance up to $0.50 a month');
    expect((await as('GET', PATH)).body.state).toBe('off');
    expect((await approve(asked.body)).body).toMatchObject({ status: 'applied', result: { state: 'active', topic: '@alice/alerts', budget_microdollars_per_month: 500_000, cost_microdollars: price('issue') } });
    expect((await as('GET', PATH)).body).toMatchObject({ state: 'active', topic: '@alice/alerts', sources: { 'hashbin.org': ['content.expiring'], 'cronly.org': ['run.failed'] } });
  });

  it('says what a new consent replaces, and refuses the one already on', async () => {
    await turnOn({ ...consent, topic: '@alice/alerts' });
    const asked = (await ask({ ...consent, topic: '@alice/other', budget_microdollars_per_month: 1_000_000 })).body;
    expect(asked.summary).toContain('. On now: hashbin.org (content.expiring), cronly.org (run.failed) to @alice/alerts, up to $0.50 a month; this replaces it');
    await approve(asked);
    expect((await as('GET', PATH)).body).toMatchObject({ topic: '@alice/other', budget_microdollars_per_month: 1_000_000 });
    expect((await ask({ ...consent, topic: '@alice/other', budget_microdollars_per_month: 1_000_000 })).body.code).toBe('already_done');
  });

  it('refuses a consent that cannot be given before anyone is asked', async () => {
    const code = async params => (await ask(params)).body.code;
    expect(await code({ ...consent, topic: '@me/*' })).toBe('invalid_topic');
    expect(await code({ ...consent, sources: { 'evil.example': ['balance.low'] } })).toBe('invalid_sources');
    expect(await code({ ...consent, budget_microdollars_per_month: 1234 })).toBe('invalid_budget');
    expect(await code({ ...consent, grants: [] })).toBe('invalid_change');
  });

  it('fails the approved change, charging nothing, when a source is not linked', async () => {
    await owner('POST', '/api/v1/joined', { sites: ['cronly.org', 'subetha.us'] });
    const asked = (await ask()).body;
    const before = await funds(env, 'alice');
    expect((await approve(asked)).body, 'hashbin.org no longer shares its balance, so DBA cannot see it is linked').toMatchObject({ status: 'failed' });
    expect(await funds(env, 'alice')).toBe(before);
    expect(JSON.stringify((await as('GET', `/api/v1/change-requests/${asked.id}`)).body)).toContain('source_not_linked');
    expect((await as('GET', PATH)).body.state).toBe('off');
  });

  it('charges and consents once when an approved change is tried again', async () => {
    const { id, result } = await turnOn();
    const before = await funds(env, 'alice');
    const again = await enableEvents(env, 'alice', { topic: consent.topic, sources: { 'hashbin.org': ['content.expiring'], 'cronly.org': ['run.failed'] }, budget: 500_000 }, id);
    expect(again).toMatchObject({ cid: result.cid, repeated: true });
    expect(await funds(env, 'alice')).toEqual(before);
  });
});

describe('without approval', () => {
  it('reads and stops site events with joined:write, never with joined:read', async () => {
    await turnOn();
    const reader = await deviceOf(env, [{ actions: ['dba:joined:read'] }]);
    for (const method of ['GET', 'POST', 'DELETE']) expect((await reader.as(method, PATH, method === 'POST' ? consent : undefined)).status).toBe(403);
    expect((await as('GET', PATH)).body.state).toBe('active');
    expect((await as('DELETE', PATH)).body).toMatchObject({ state: 'off' });
    expect((await as('GET', PATH)).body.state).toBe('off');
  });

  it('works through MCP', async () => {
    expect(await tool('site_events', {})).toMatchObject({ state: 'off' });
    const asked = await tool('share_site_events', consent);
    expect(asked).toMatchObject({ kind: 'joined_events_enable', status: 'pending' });
    await approve(asked);
    expect(await tool('site_events', {})).toMatchObject({ state: 'active', topic: '@alice/alerts' });
    expect(await tool('stop_site_events', {})).toMatchObject({ state: 'off' });
  });
});

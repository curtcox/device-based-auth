import { describe, it, expect } from 'vitest';
import { testEnv, call } from '../test-utils/env.js';
import { firstParty, BUILT_IN_SIBLINGS } from './services/first-party.js';
import { joinedSites } from './services/joined.js';
import { connectorSite, connectorSites, CONNECTOR_SITES } from './services/connectors.js';

// ^first-party-config (PRINCIPLES.md §3.2.3): FIRST_PARTY_SITES picks which built-in sibling sites
// an instance treats as first-party; devicebasedauth.org itself and the ledger always are.

const names = list => list.map(s => s.name);
const cronlyMcp = CONNECTOR_SITES.find(s => s.site.name === 'cronly.org').resources[0];

describe('FIRST_PARTY_SITES', () => {
  it('defaults to every built-in site and can name some or none', () => {
    expect(names(firstParty({}))).toEqual(['devicebasedauth.org', ...BUILT_IN_SIBLINGS]);
    expect(names(firstParty({ FIRST_PARTY_SITES: ' hashbin.org ' }))).toEqual(['devicebasedauth.org', 'hashbin.org']);
    expect(names(firstParty({ FIRST_PARTY_SITES: '' }))).toEqual(['devicebasedauth.org']);
    expect(names(firstParty({ FIRST_PARTY_SITES: 'none' }))).toEqual(['devicebasedauth.org']);
    expect(() => firstParty({ FIRST_PARTY_SITES: 'hashbin.org,cronly.com' })).toThrow(/cronly\.com/);
    expect(names(joinedSites({ FIRST_PARTY_SITES: 'subetha.us' }))).toEqual(['subetha.us', 'tally.devicebasedauth.org']);
    expect(connectorSites({ FIRST_PARTY_SITES: 'none' })).toEqual([]);
    expect(connectorSite(cronlyMcp, {})?.name).toBe('cronly.org');
    expect(connectorSite(cronlyMcp, { FIRST_PARTY_SITES: 'hashbin.org' })).toBeNull();
  });

  it('seeds, lists, joins and offers only the configured sites', async () => {
    const env = await testEnv({ FIRST_PARTY_SITES: 'hashbin.org' });
    await call(env, 'POST', '/api/v1/dev/deposit', { auth: 'alice', body: { amount_microdollars: 1_000_000 } });
    const discovery = await call(env, 'GET', '/.well-known/dba-sites.json');
    expect(discovery.body.sites).toHaveLength(3);
    expect(JSON.stringify(discovery.body)).not.toContain('cronly.org');
    expect((await call(env, 'GET', '/api/v1/audiences/hashbin.org')).status).toBe(200);
    expect((await call(env, 'GET', '/api/v1/audiences/cronly.org')).status).toBe(404);
    expect((await call(env, 'GET', '/api/v1/audiences/tally.devicebasedauth.org')).status).toBe(200);
    const joined = await call(env, 'POST', '/api/v1/joined', { auth: 'alice', body: { sites: ['cronly.org'] } });
    expect(joined.body).toMatchObject({ code: 'invalid_sites' });
    expect(joined.body.error).toContain('Only hashbin.org, tally.devicebasedauth.org may be joined');

    // Naming another site later seeds it (no version bump needed).
    env.FIRST_PARTY_SITES = 'hashbin.org,cronly.org';
    expect((await call(env, 'GET', '/api/v1/audiences/cronly.org')).status).toBe(200);
  });

  it('leaves an instance with no siblings its own audience and the ledger', async () => {
    const env = await testEnv({ FIRST_PARTY_SITES: 'none' });
    const discovery = await call(env, 'GET', '/.well-known/dba-sites.json');
    expect(discovery.body.sites).toHaveLength(2);
    for (const name of BUILT_IN_SIBLINGS) expect((await call(env, 'GET', `/api/v1/audiences/${name}`)).status).toBe(404);
    expect((await call(env, 'GET', '/api/v1/audiences/devicebasedauth.org')).status).toBe(200);
  });
});

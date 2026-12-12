import { describe, it, expect } from 'vitest';
import { sitesDiscovery } from './site-discovery.js';
import worker from '../index.js';
import { testEnv } from '../../test-utils/env.js';

describe('cross-site discovery (B11 J8)', () => {
  it('names the service namespaces and ledger and explicitly marks missing interfaces', () => {
    const result = sitesDiscovery();
    expect(result.sites.map(s => s.namespace)).toEqual(['dba', 'hashbin', 'cronly', 'subetha', 'tally']);
    expect(result.sites.find(s => s.namespace === 'tally')).toMatchObject({ mcp_url: null, openapi_url: null, llms_url: null, summary_url: 'https://tally.devicebasedauth.org/v1/dba/summary', service_tokens: ['joined-view'] });
    expect(result.sites.find(s => s.namespace === 'hashbin').mcp_url).toBe('https://hashbin.org/mcp');
    expect(result.sites.find(s => s.namespace === 'hashbin').events_jwks_url).toBeNull();
    for (const site of result.sites) expect(new URL(site.summary_url).hostname).toBe(site.name);
  });
  it('serves public discovery through the route table', async () => {
    const env = await testEnv();
    for (const path of ['dba-site.json', 'dba-sites.json']) {
      const response = await worker.fetch(new Request(`https://devicebasedauth.org/.well-known/${path}`), env);
      expect(response.status).toBe(200);
      const body = await response.json();
      expect(path === 'dba-site.json' ? body.namespace : body.sites.length).toBe(path === 'dba-site.json' ? 'dba' : 5);
    }
  });
  it('tells GitHub users which App to install and which OIDC audience to request (GH9)', async () => {
    const env = await testEnv({ GITHUB_APP_SLUG: 'device-based-auth' });
    const body = await (await worker.fetch(new Request('https://devicebasedauth.org/.well-known/dba-site.json'), env)).json();
    expect(body.github).toEqual({ app_slug: 'device-based-auth', install_url: 'https://github.com/apps/device-based-auth/installations/new', oidc_audience: env.ISSUER || 'https://devicebasedauth.org', actions_repo: 'curtcox/dba-actions' });
    const sites = sitesDiscovery({});
    expect(sites.sites[0].github).toMatchObject({ app_slug: null, install_url: null });
    expect(sites.sites.slice(1).every(s => !('github' in s))).toBe(true);
  });
});

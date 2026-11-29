import { describe, it, expect } from 'vitest';
import { sitesDiscovery } from './site-discovery.js';
import worker from '../index.js';
import { testEnv } from '../../test-utils/env.js';

describe('cross-site discovery (B11 J8)', () => {
  it('names the four namespaces and explicitly marks missing interfaces', () => {
    const result = sitesDiscovery();
    expect(result.sites.map(s => s.namespace)).toEqual(['dba', 'hashbin', 'cronly', 'subetha']);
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
      expect(path === 'dba-site.json' ? body.namespace : body.sites.length).toBe(path === 'dba-site.json' ? 'dba' : 4);
    }
  });
});

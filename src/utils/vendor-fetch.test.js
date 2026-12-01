import { describe, it, expect, vi, afterEach } from 'vitest';
import { vendorFetch, localVendorFetch } from './vendor-fetch.js';
import { cimdClient, clearCimdCache } from '../auth/cimd.js';

// STATUS B17 VX14: the docs samples point vendor calls at local fakes; production never can.
afterEach(() => vi.unstubAllGlobals());

describe('vendorFetch', () => {
  it('prefers an injected fetcher, then the local redirect, then fetch', async () => {
    const injected = async () => new Response('x');
    expect(vendorFetch({ PROVIDER_FETCH: injected, ENVIRONMENT: 'local', LOCAL_VENDOR_ORIGIN: 'http://localhost:1' })).toBe(injected);
    const seen = [];
    vi.stubGlobal('fetch', async (url, init) => { seen.push([url, init?.method]); return new Response('ok'); });
    await vendorFetch({ ENVIRONMENT: 'local', LOCAL_VENDOR_ORIGIN: 'http://localhost:8789/' })('https://sts.googleapis.com/v1/token?a=1', { method: 'POST' });
    expect(seen).toEqual([['http://localhost:8789/sts.googleapis.com/v1/token?a=1', 'POST']]);
  });
  it('ignores LOCAL_VENDOR_ORIGIN outside a local server', () => {
    for (const ENVIRONMENT of ['production', 'staging', undefined]) expect(vendorFetch({ ENVIRONMENT, LOCAL_VENDOR_ORIGIN: 'http://localhost:8789' })).toBe(fetch);
  });
  it('routes Client ID Metadata Documents to the local fakes only on a local server', async () => {
    for (const ENVIRONMENT of ['production', 'staging']) expect(localVendorFetch({ ENVIRONMENT, LOCAL_VENDOR_ORIGIN: 'http://localhost:8789' })).toBeNull();
    clearCimdCache();
    const id = 'https://claude.ai/oauth/mcp-oauth-client-metadata';
    const seen = [];
    vi.stubGlobal('fetch', async url => { seen.push(String(url)); return new Response(JSON.stringify({ client_id: id, client_name: 'Claude', redirect_uris: ['https://claude.ai/api/mcp/auth_callback'], token_endpoint_auth_method: 'none' }), { headers: { 'Content-Type': 'application/json' } }); });
    const client = await cimdClient({ ENVIRONMENT: 'local', LOCAL_VENDOR_ORIGIN: 'http://localhost:8789', ISSUER: 'http://localhost:8787' }, id);
    expect(seen).toEqual(['http://localhost:8789/claude.ai/oauth/mcp-oauth-client-metadata']);
    expect(client?.client_id).toBe(id);
  });
});

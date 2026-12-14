import { it, expect } from 'vitest';
import { networkLocation } from './verifier.js';

// done/network_constraints.md §10: off Cloudflare a client can send CF-Connecting-IP itself, so
// the header gives the client's address only on Workers (request.cf) or when the caller trusts it.

const request = (headers, cf) => Object.assign(new Request('https://site.example/', { headers }), cf === undefined ? {} : { cf });

it('trusts CF-Connecting-IP on Cloudflare Workers, where request.cf is set', () => {
  expect(networkLocation(request({ 'CF-Connecting-IP': '203.0.113.9' }, { country: 'US', regionCode: 'MO' }))).toEqual({ country: 'US', region: 'US-MO', lat: undefined, lon: undefined, ip: '203.0.113.9' });
});

it('ignores the header elsewhere unless the caller trusts its proxy', () => {
  const spoofed = request({ 'CF-Connecting-IP': '203.0.113.9' });
  expect(networkLocation(spoofed)).toBeUndefined();
  expect(networkLocation(spoofed, { trustProxyHeaders: true })).toMatchObject({ ip: '203.0.113.9' });
  expect(networkLocation(spoofed, { trustProxyHeaders: 'yes' })).toBeUndefined();
});

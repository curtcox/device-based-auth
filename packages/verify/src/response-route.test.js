import { expect, it } from 'vitest';
import { checkNetServer, meetsServerRules } from './server-net.js';
import { routeChallengeOf, responseRouteFromHeaders, newRouteChallenge } from './response-route.js';

// done/server_routes.md: a server rule with a route is met by the route the response hops gave,
// and its addresses are the last relay's upstream.
const route = { relays: ['dev_RELAY0000'], origin: '203.0.113.7', upstream: '192.0.2.80', attested: [false] };
const rule = { route: { relays: ['dev_RELAY0000'], max_hops: 1 }, addresses: { cidrs: ['192.0.2.0/24'] } };

it('passes with a listed relay that reached an allowed address', () => {
  expect(checkNetServer(rule, { route })).toEqual([]);
});

it('fails without hops, with an error, an unlisted relay, too many hops or another upstream', () => {
  expect(checkNetServer(rule, {})).toContain('route_invalid:server_route_missing');
  expect(checkNetServer(rule, { route_error: 'hop_stale' })).toContain('route_invalid:hop_stale');
  expect(checkNetServer(rule, { route: { ...route, relays: ['dev_OTHER0000'] } })).toContain('route_relay_not_allowed');
  expect(checkNetServer(rule, { route: { ...route, relays: ['dev_RELAY0000', 'dev_RELAY0000'], attested: [false, false] } })).toContain('route_invalid:hop_count');
  expect(checkNetServer(rule, { route: { ...route, upstream: '198.51.100.1' } }).join(' ')).toMatch(/address_not_allowed/);
  expect(checkNetServer({ route: { relays: ['dev_RELAY0000'], require_attested: true } }, { route })).toContain('route_invalid:relay_not_attested');
});

it('ignores the device\'s own view of the server address when a route decides', () => {
  expect(checkNetServer(rule, { route, address: '198.51.100.1' })).toEqual([]);
  expect(meetsServerRules([rule, { latency: { max_rtt_ms: 10 } }], { route }).ok).toBe(true);
});

it('reads challenges and response hops from headers', () => {
  const chal = newRouteChallenge();
  expect(routeChallengeOf(new Headers({ 'DBA-Route-Challenge': chal }))).toBe(chal);
  expect(routeChallengeOf({ 'dba-route-challenge': chal })).toBe(chal);
  expect(routeChallengeOf(new Headers({ 'DBA-Route-Challenge': 'short' }))).toBeNull();
  expect(responseRouteFromHeaders(new Headers({ 'DBA-Route-Response': 'a, b', 'DBA-Route-Response-Credentials': 'c,d' }))).toEqual({ hops: ['a', 'b'], credentials: ['c', 'd'] });
  expect(responseRouteFromHeaders(new Headers())).toBeNull();
});

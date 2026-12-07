import { expect, it } from 'vitest';
import { checkConnect, checkRequest } from './policy.js';

const gate = 'gate_0123456789ABCDEF', selfOrigin = 'https://devicebasedauth.org';
const grant = { audience: 'devicebasedauth.org', actions: ['dba:circles:read'], resources: [gate], limits: { spend_usd_per_month: 0.01 } };
const payload = { aud: [grant.audience], grants: [grant] };
const ctx = { selfOrigin, payload };
const request = { method: 'GET', url: `${selfOrigin}/api/v1/circles/${gate}/policy`, headers: { Accept: 'application/json' } };
it('permits only a capped, exact-circle policy grant and canonical read', () => {
  expect(checkConnect([grant]).aud).toEqual([grant.audience]);
  expect(checkRequest(request, ctx).url).toBe(request.url);
  for (const edit of [{ resources: ['*'] }, { resources: [gate, 'gate_11111111'] }, { actions: ['dba:session'] },
    { actions: ['dba:circles:read', 'dba:gates:read'] }, { limits: { spend_usd_per_month: 1 } }, { limits: {} },
    { limits: { spend_usd_per_month: 0.01, uses: { count: 1, per: 'total' } } }, { audience: 'hashbin.org' }]) {
    expect(checkConnect([{ ...grant, ...edit }]).code).toBe('forbidden_action');
  }
});
it('refuses all other self-origin paths, accounts, methods and URL aliases before dispatch', () => {
  for (const suffix of ['/api/v1/circles', `/api/v1/circles/${gate}`, `/api/v1/circles/gate_11111111/policy`,
    '/api/v1/credentials', '/api/v1/account', `/api/v1/circles/${gate}/policy?x=1`, `/api/v1/circles/${gate}/policy#x`,
    `/api/v1/circles/%67ate_0123456789ABCDEF/policy`, `/api/v1/circles/../circles/${gate}/policy`]) {
    expect(checkRequest({ ...request, url: selfOrigin + suffix }, ctx).code, suffix).toBe('forbidden_destination');
  }
  for (const edit of [{ method: 'POST' }, { method: 'DELETE' }, { body: '' }, { body: null }, { stream: true },
    { headers: { Authorization: 'secret' } }, { headers: { Accept: 'text/html' } }]) {
    expect(checkRequest({ ...request, ...edit }, ctx).code).toBe('forbidden_destination');
  }
  expect(checkRequest(request, { ...ctx, payload: { aud: payload.aud, grants: [] } }).code).toBe('forbidden_destination');
  expect(checkRequest(request, { ...ctx, payload: { aud: [], grants: payload.grants } }).code).toBe('forbidden_destination');
});

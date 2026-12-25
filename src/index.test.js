import { it, expect } from 'vitest';
import { readFileSync } from 'node:fs';
import { API_ROUTES, HANDLERS, matchRoute } from './index.js';
import { PUBLIC, SESSION, DEVICE, AUTHENTICATED, USER_SCOPES, EMA_SCOPE, DASHBOARD_OPEN, DASHBOARD_UNLOCKED } from './auth/scopes.js';
import { QUOTE_KINDS } from './api/dry-run.js';

it('declares valid access for every route', () => {
  for (const route of API_ROUTES) {
    const ok = [PUBLIC, SESSION, DEVICE, AUTHENTICATED].includes(route.access) || USER_SCOPES.includes(route.access) || route.access === EMA_SCOPE;
    expect(ok, `${route.method} ${route.path}`).toBe(true);
  }
});
it('has no duplicate routes and matches parameters', () => {
  const keys = API_ROUTES.map(r => `${r.method} ${r.path}`);
  expect(new Set(keys).size).toBe(keys.length);
  expect(matchRoute('GET', '/api/v1/credentials/crd_1').params).toEqual({ cid: 'crd_1' });
  expect(matchRoute('GET', '/api/v1/credentials/a/b')).toBe(null);
  expect(matchRoute('GET', '/api/v1/credentials/%E0%A4%A')).toBe(null);
});
it('resolves every route to a handler function, and every handler to a route', () => {
  for (const route of API_ROUTES) expect(typeof HANDLERS[route.handler], `${route.method} ${route.path} → ${route.handler}`).toBe('function');
  const used = new Set(API_ROUTES.map(r => r.handler));
  expect(Object.keys(HANDLERS).filter(name => !used.has(name))).toEqual([]);
});
it('declares per-route behaviour with known attribute values', () => {
  const allowed = { dashboard: [DASHBOARD_OPEN, DASHBOARD_UNLOCKED], quote: QUOTE_KINDS, readBudget: ['circle'], cors: ['always'], wwwAuthenticate: ['oauth-resource'], recovery: [true], opens: [true], lifecycle: [true] };
  for (const route of API_ROUTES) for (const [field, values] of Object.entries(allowed)) {
    if (field in route) expect(values, `${route.method} ${route.path} ${field}`).toContain(route[field]);
  }
  // A quote prices a dry run, which only billable routes answer.
  for (const route of API_ROUTES.filter(r => r.quote)) expect(route.billable, `${route.method} ${route.path}`).toBeTruthy();
});
it('dispatches without a switch on handler names', () => {
  expect(readFileSync(new URL('./index.js', import.meta.url), 'utf8')).not.toMatch(/switch \(route\.handler\)/);
});
it('binds every exported Durable Object in both wrangler configs', async () => {
  const exported = Object.keys(await import('./index.js')).filter(name => name.endsWith('DO'));
  for (const file of ['wrangler.toml', 'wrangler.local.toml']) {
    const config = readFileSync(new URL(`../${file}`, import.meta.url), 'utf8');
    for (const name of exported) expect(config, `${file} ${name}`).toContain(`class_name = "${name}"`);
  }
});
it('keeps the local issuer key out of production config', () => {
  expect(readFileSync(new URL('../wrangler.toml', import.meta.url), 'utf8')).not.toMatch(/ISSUER_KEYS\s*=/);
});

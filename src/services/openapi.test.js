import { it, expect } from 'vitest';
import { readFileSync } from 'node:fs';
import { API_ROUTES } from '../index.js';
import { openapi, compactSummaries, expandSummaries, BODIES, SUMMARY_SOURCES } from './openapi.js';
it('matches the checked-in frontend/openapi.json (npm run docs:generate)', () => {
  expect(JSON.parse(readFileSync('frontend/openapi.json', 'utf8'))).toEqual(compactSummaries(openapi(API_ROUTES)));
});
it('writes a repeated summary once and expands it back for the docs', () => {
  const spec = openapi(API_ROUTES);
  const compact = compactSummaries(spec);
  expect(JSON.stringify(compact).length).toBeLessThan(JSON.stringify(spec).length);
  expect(Object.values(compact.paths).flatMap(Object.values).some(op => op['x-summary-of'])).toBe(true);
  expect(expandSummaries(compact)).toEqual(spec);
});
it('documents every non-webhook route with a summary', () => {
  const spec = openapi(API_ROUTES);
  for (const route of API_ROUTES.filter(r => !r.path.startsWith('/webhooks/'))) {
    const op = spec.paths[route.path.replace(/[:*]([a-z_]+)/g, '{$1}')][route.method.toLowerCase()];
    expect(op.summary, `${route.method} ${route.path}`).not.toBe(route.handler);
  }
});
it('keys summaries and bodies only by handler names that routes use', () => {
  const used = new Set(API_ROUTES.map(r => r.handler));
  expect(Object.keys(SUMMARY_SOURCES).filter(name => !used.has(name))).toEqual([]);
  expect(Object.keys(BODIES).filter(name => !used.has(name))).toEqual([]);
});
it('writes a request body that several operations take once, as a component', () => {
  const { paths, components } = openapi(API_ROUTES);
  const bodies = Object.values(paths).flatMap(Object.values).map(op => op.requestBody?.content['application/json'].schema).filter(Boolean);
  const inline = bodies.filter(body => !body.$ref);
  expect(new Set(inline).size).toBe(inline.length);
  for (const { $ref } of bodies.filter(body => body.$ref)) expect(components.schemas).toHaveProperty($ref.split('/').pop());
  expect(components.schemas.LinksRequest).toBe(BODIES.links);
});

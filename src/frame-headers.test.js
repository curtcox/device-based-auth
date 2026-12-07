// Headers for the embeddable frame (spec/frame.md §2, STATUS S16): only the frame document may be
// framed, by any origin, with connect-src narrowed to the registered audiences.
import { it, expect, beforeEach } from 'vitest';
import { readFileSync } from 'node:fs';
import { testEnv, call, worker, ORIGIN } from '../test-utils/env.js';

const SITE_CSP = "default-src 'self'; frame-ancestors 'none'";
let env;
beforeEach(async () => {
  env = await testEnv();
  // The static asset server, sending the _headers defaults for every path.
  env.ASSETS = { fetch: async request => {
    const path = new URL(request.url).pathname;
    const type = path.endsWith('.js') ? 'text/javascript' : path.endsWith('.json') ? 'application/json' : 'text/html; charset=utf-8';
    return new Response(`asset ${path}`, { headers: { 'Content-Type': type, 'Content-Security-Policy': SITE_CSP, 'X-Frame-Options': 'DENY' } });
  } };
});
const get = path => worker.fetch(new Request(`${ORIGIN}${path}`), env);

it('lets any origin frame the frame document, with connect-src limited to registered audiences', async () => {
  await call(env, 'POST', '/api/v1/dev/deposit', { auth: 'alice', body: { amount_microdollars: 1_000_000 } });
  expect((await call(env, 'POST', '/api/v1/audiences', { auth: 'alice', body: { name: 'localhost:8790', namespace: 'framee2e', catalog: [{ action: 'framee2e:read', description: 'Read.' }] } })).status).toBe(200);
  for (const path of ['/frame/v1/', '/frame/v1/index.html', '/frame/v1.2/', '/frame/v1.4/']) {
    const response = await get(path);
    const csp = response.headers.get('Content-Security-Policy');
    expect(csp, path).toContain('frame-ancestors *');
    expect(csp).not.toContain("frame-ancestors 'none'");
    expect(response.headers.get('X-Frame-Options')).toBe(null);
    expect(response.headers.get('Referrer-Policy')).toBe('no-referrer');
    const connect = csp.split('; ').find(d => d.startsWith('connect-src')).split(' ');
    expect(connect).toEqual(expect.arrayContaining(["'self'", 'https://cronly.org', 'https://subetha.us', 'https://hashbin.org', 'http://localhost:8790']));
    // devicebasedauth.org is reachable only as 'self', for enrollment and revocation.
    expect(connect).not.toContain('https://devicebasedauth.org');
    expect(csp).toContain("script-src 'self'");
  }
});

it('keeps frame-ancestors \'none\' and X-Frame-Options on the forget page and every other path', async () => {
  const forget = await get('/frame/v1/forget.html');
  expect(forget.headers.get('Content-Security-Policy')).toContain("frame-ancestors 'none'");
  expect(forget.headers.get('X-Frame-Options')).toBe('DENY');
  for (const path of ['/frame/v1/frame.js', '/frame/integrity.json']) expect((await get(path)).headers.get('Content-Security-Policy'), path).toBe(SITE_CSP);
  const page = await get('/approve.html');
  expect(page.headers.get('Content-Security-Policy')).toBe(SITE_CSP);
  expect(page.headers.get('X-Frame-Options')).toBe('DENY');
});

it('_headers denies framing everywhere and never allows it itself', () => {
  const rules = readFileSync('frontend/_headers', 'utf8').split(/\n(?=\/)/);
  const all = rules.find(rule => rule.startsWith('/*\n'));
  expect(all).toContain("frame-ancestors 'none'");
  expect(all).toContain('X-Frame-Options: DENY');
  expect(readFileSync('frontend/_headers', 'utf8')).not.toContain('frame-ancestors *');
  for (const config of ['wrangler.toml', 'wrangler.local.toml']) expect(readFileSync(config, 'utf8'), config).toMatch(/run_worker_first = \[[^\]]*"\/frame\/\*"/);
});

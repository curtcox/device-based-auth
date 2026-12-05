import { beforeEach, describe, it, expect, vi } from 'vitest';
import { testEnv, call, ORIGIN } from '../test-utils/env.js';
import { verifyJwt } from '../packages/verify/src/jwt.js';
import { jwks } from './services/issuer.js';
import { siteDiscovery } from './services/site-discovery.js';
import { FIRST_PARTY } from './services/first-party.js';
import { siteLink } from './api/site-link.js';

// STATUS B17 VX6: before approving an AI client for a first-party site, the connector consent page
// asks whether the account is linked there (src/api/site-link.js), so it can offer to create or
// link an account first. subetha answers at link_status_url (its workers/api/src/dba.ts).

const SUBETHA = FIRST_PARTY.find(s => s.name === 'subetha.us');
const path = resource => `/api/v1/oauth/site-link?resource=${encodeURIComponent(resource)}`;
// Through the route (a local dashboard session), where discovery is not fetched (as for joined
// balances), or straight to the handler as production runs it, discovery opt-in included.
const route = (resource = 'https://subetha.us/mcp') => call(env, 'GET', path(resource), { auth: 'alice' });
const ask = async (resource = 'https://subetha.us/mcp') => ({ status: 200, body: await siteLink(new Request(`${ORIGIN}${path(resource)}`), { ...env, ENVIRONMENT: 'production' }, { account: 'alice' }) });
let env; let linked;
beforeEach(async () => {
  env = await testEnv();
  env.JOINED_STUBS = 'false';
  env.JOINED_DISCOVERY_FETCH = vi.fn(async () => Response.json(siteDiscovery(SUBETHA)));
  linked = false;
  env.JOINED_FETCH = vi.fn(async () => Response.json({ site: 'subetha.us', linked }));
});

describe('connector consent: is the account linked at the site? (B17 VX6)', () => {
  it('asks subetha with a one-minute link check DBA signs, and passes on its answer with operator links', async () => {
    const r = await route();
    expect(r.status).toBe(200);
    expect(r.body).toMatchObject({ site: 'subetha.us', linked: false, link_url: 'https://subetha.us/console/#tab=devices', signin_url: 'https://subetha.us/console/#signin=dba', cost_microdollars: 0 });
    expect(env.JOINED_DISCOVERY_FETCH).not.toHaveBeenCalled();
    expect((await ask()).body.linked).toBe(false);
    expect(env.JOINED_DISCOVERY_FETCH).toHaveBeenCalledWith('https://subetha.us/.well-known/dba-site.json', expect.objectContaining({ redirect: 'manual' }));
    const [url, init] = env.JOINED_FETCH.mock.calls[0];
    expect(url).toBe('https://subetha.us/v1/dba/link-status');
    expect(init.redirect).toBe('manual');
    // What subetha checks: issuer, audience, type, lifetime, svc and the account.
    const token = init.headers.Authorization.replace(/^Bearer /, '');
    const { header, payload } = await verifyJwt(token, jwks(env), { issuer: ORIGIN, audience: 'subetha.us', typ: 'dba-link-check+jwt', maxLifetime: 120 });
    expect(header.typ).toBe('dba-link-check+jwt');
    expect(payload).toMatchObject({ svc: 'link-check', acct: 'alice', aud: ['subetha.us'] });
    expect(payload.exp - payload.iat).toBe(60);
    linked = true;
    expect((await route()).body.linked).toBe(true);
  });

  it('says null, never an error, when the site cannot answer', async () => {
    // Not opted in.
    env.JOINED_DISCOVERY_FETCH.mockImplementation(async () => Response.json({ ...siteDiscovery(SUBETHA), service_tokens: ['joined-view'] }));
    expect((await ask()).body.linked).toBeNull();
    expect(env.JOINED_FETCH).not.toHaveBeenCalled();
    env.JOINED_DISCOVERY_FETCH.mockImplementation(async () => Response.json(siteDiscovery(SUBETHA)));
    // Down, refusing, redirecting, or answering nonsense.
    for (const bad of [async () => { throw new TypeError('connection refused'); }, async () => new Response('busy', { status: 503 }),
      async () => Response.json({ error: 'unauthorized' }, { status: 401 }), async () => Response.redirect('https://other.example/', 302),
      async () => Response.json({ site: 'hashbin.org', linked: true }), async () => Response.json({ site: 'subetha.us', linked: 'yes' }), async () => new Response('x'.repeat(5000))]) {
      env.JOINED_FETCH.mockImplementation(bad);
      const r = await ask();
      expect(r.status).toBe(200);
      expect(r.body.linked).toBeNull();
      expect(r.body.signin_url).toBe('https://subetha.us/console/#signin=dba');
    }
  });

  it('only sites that advertise link checks are asked, and only first-party MCP resources are accepted', async () => {
    const hashbin = await route('https://hashbin.org/mcp');
    expect(hashbin.body).toMatchObject({ site: 'hashbin.org', linked: null, link_url: 'https://hashbin.org/account#dba', signin_url: null });
    expect(env.JOINED_FETCH).not.toHaveBeenCalled();
    expect((await route('https://evil.example/mcp')).body.code).toBe('invalid_resource');
    expect((await call(env, 'GET', '/api/v1/oauth/site-link')).status).toBe(401);
  });

  it('subetha discovery advertises the link check; the other sites do not', () => {
    expect(siteDiscovery(SUBETHA)).toMatchObject({ service_tokens: ['joined-view', 'link-check'], link_status_url: 'https://subetha.us/v1/dba/link-status', signin_url: 'https://subetha.us/console/#signin=dba' });
    for (const site of FIRST_PARTY.filter(s => s.namespace !== 'subetha')) expect(siteDiscovery(site, env)).toMatchObject({ link_status_url: null, signin_url: null });
  });
});

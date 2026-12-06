import { describe, it, expect, beforeEach, vi } from 'vitest';
import { REFRESH_REUSE_GRACE_MS } from './durable-objects/account/refresh-rotation.js';
import { testEnv, call, worker, ORIGIN } from '../test-utils/env.js';
import { createFakeMcpClient } from '../test-utils/fakes/mcp-client.js';
import { createSiteAuth, decodeJws } from '../packages/verify/src/index.js';
import { KNOWN_CLIENTS } from './auth/known-clients.js';
import { CONNECTOR_SITES } from './services/connectors.js';
import { clearCimdCache } from './auth/cimd.js';
import { clearAssertionKeys } from './auth/client-assertion.js';
import { fakeClientAssertion } from '../test-utils/fakes/client-assertion.js';

// STATUS B17 VX14: every known-client profile (VX6) runs against every first-party site's MCP
// resource through one fake client: register as that client does, one consent for all sites, the
// other sites without a screen, offline verification at each site, refresh per profile, and a
// replayed refresh token.

let env;
const fetcher = (url, init) => worker.fetch(new Request(url, init), env);
const approve = async body => (await call(env, 'POST', '/oauth/authorize', { auth: 'alice', body })).body;
const sites = CONNECTOR_SITES.map(({ site, resources }) => ({ name: site.name, namespace: site.namespace, resource: resources[0], scopes: site.catalog.map(e => e.action.slice(site.namespace.length + 1)) }));
const siteAuth = s => createSiteAuth({ issuer: ORIGIN, audience: s.name, namespace: s.namespace, scopes: s.scopes, linkedUser: async acct => acct, fetch: fetcher, acceptConnectorTokens: true });
const bearer = (token, s) => new Request(s.resource, { method: 'POST', headers: { Authorization: `Bearer ${token}` } });

function clientFor(profile, assertion) {
  const client = createFakeMcpClient({ profile, origin: ORIGIN, fetch: fetcher, approve, assertion });
  const doc = client.cimdDocument();
  env.CIMD_FETCH = async url => String(url) === profile.cimd && doc ? Response.json(doc) : assertion && String(url) === assertion.jwksUri ? Response.json(assertion.jwks()) : new Response('nope', { status: 404 });
  return client;
}

beforeEach(async () => {
  clearCimdCache(); clearAssertionKeys();
  env = await testEnv();
  await call(env, 'POST', '/api/v1/dev/deposit', { auth: 'alice', body: { amount_microdollars: 2_000_000 } });
});

describe('fake MCP clients, one per known-client profile', () => {
  for (const profile of KNOWN_CLIENTS) {
    it(`${profile.name}: one consent, every site, refresh ${profile.refresh}`, async () => {
      const client = clientFor(profile);
      const [first, ...rest] = sites;
      // The first site shows the screen; the owner leaves the other sites ticked.
      const tokens = await client.connect(first.resource, { also: rest.map(s => s.name) });
      expect(decodeJws(tokens.access_token).payload).toMatchObject({ aud: [first.name], svc: 'connector', client_id: client.clientId });
      // The others need no screen.
      for (const s of rest) expect((await client.connect(s.resource, { silent: true })).access_token).toBeTruthy();
      const cids = new Set();
      for (const s of sites) {
        const token = client.tokens.get(s.resource).access_token;
        cids.add(decodeJws(token).payload.cid);
        expect(await siteAuth(s).authenticate(bearer(token, s))).toMatchObject({ ok: true, kind: 'connector' });
        // Never valid at another site.
        const other = sites.find(o => o !== s);
        expect((await siteAuth(other).authenticate(bearer(token, other))).ok).toBe(false);
      }
      expect(cids.size).toBe(1);

      const original = client.tokens.get(first.resource).refresh_token;
      expect((await client.refresh(first.resource)).status).toBe(200);
      // A retry (or a racing copy) inside the grace window gets the same token the client now holds.
      const retried = await client.replay(original, first.resource);
      expect(retried.status).toBe(200);
      expect(retried.body.refresh_token).toBe(client.tokens.get(first.resource).refresh_token);
      const spy = vi.spyOn(Date, 'now').mockReturnValue(Date.now() + REFRESH_REUSE_GRACE_MS + 1000);
      let replayed;
      try { replayed = await client.replay(original, first.resource); } finally { spy.mockRestore(); }
      if (profile.refresh === 'stable') expect(replayed.status).toBe(200);
      else {
        // After the window, a rotating client's old refresh token ends the record at every site (sites
        // see it in the status list once their cached copy expires; connectors.test.js checks that).
        expect(replayed.body.error).toBe('invalid_grant');
        expect((await client.refresh(rest[0].resource)).body.error).toBe('invalid_grant');
        expect((await call(env, 'GET', `/api/v1/credentials/${[...cids][0]}`, { auth: 'alice' })).body.state).toBe('revoked');
      }
    });
  }

  it('ChatGPT proves its key on code redemption and every stable refresh, across all sites', async () => {
    const profile = KNOWN_CLIENTS.find(p => p.id === 'chatgpt');
    const assertion = await fakeClientAssertion(profile.cimd);
    const client = clientFor(profile, assertion);
    const [first, ...rest] = sites;
    await client.connect(first.resource, { also: rest.map(s => s.name) });
    for (const s of rest) await client.connect(s.resource, { silent: true });
    for (const s of sites) {
      const original = client.tokens.get(s.resource).refresh_token;
      expect((await client.replay(original, s.resource, { authenticate: false })).body.error).toBe('invalid_grant');
      expect((await client.refresh(s.resource)).status).toBe(200);
      expect(client.tokens.get(s.resource).refresh_token).toBe(original);
      expect(await siteAuth(s).authenticate(bearer(client.tokens.get(s.resource).access_token, s))).toMatchObject({ ok: true, kind: 'connector' });
    }
    // Only public material is hosted by the fake client.
    expect(assertion.jwks().keys[0]).not.toHaveProperty('d');
  });

  it('a client asking a site for more than the owner allowed goes back to the screen', async () => {
    const client = clientFor(KNOWN_CLIENTS.find(p => p.id === 'claude'));
    const [first, second] = sites;
    await client.connect(first.resource, { also: [second.name] });
    const write = second.scopes.find(s => s.endsWith(':write') || s === 'run' || s === 'publish');
    expect(write).toBeTruthy();
    expect(await client.connect(second.resource, { silent: true, scope: write })).toEqual({ consent_required: true });
  });
});

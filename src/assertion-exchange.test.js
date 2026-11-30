import { describe, it, expect, beforeEach } from 'vitest';
import { testEnv, call, worker, meter, ORIGIN } from '../test-utils/env.js';
import { sha256b64u, decodeJws } from '../packages/verify/src/index.js';
import { fakeOidcIssuer, combineFetchers } from '../test-utils/fakes/oidc-issuer.js';
import { clearIssuerKeys } from './services/oidc-keys.js';
import { clearCimdCache } from './auth/cimd.js';
import { price } from './utils/pricing.js';
import { OPERATIONS } from './utils/cost-policy.js';

// STATUS B17 VX6: inbound assertions (src/auth/assertions.js). An Entra SSO access token or a
// Google add-on ID token for a linked identity, from a client its account already connected,
// becomes a 15-minute connector token; nothing is ever created from one.

const TID = '11111111-2222-3333-4444-555555555555';
const OID = 'aaaaaaaa-bbbb-cccc-dddd-eeeeeeeeeeee';
const ENTRA_API = 'api://devicebasedauth.org';
const ADDON = '987654321-addon.apps.googleusercontent.com';
const CLIENT = 'https://claude.ai/oauth/mcp-oauth-client-metadata';
const CALLBACK = 'https://claude.ai/api/mcp/auth_callback';
const EXCHANGE = 'urn:ietf:params:oauth:grant-type:token-exchange';
const verifier = 'v'.repeat(50);
let env; let entra; let google;

beforeEach(async () => {
  clearCimdCache(); clearIssuerKeys();
  env = await testEnv();
  entra = await fakeOidcIssuer({ issuer: `https://login.microsoftonline.com/${TID}/v2.0` });
  google = await fakeOidcIssuer({ issuer: 'https://accounts.google.com' });
  env.PROVIDER_FETCH = combineFetchers(entra.fetcher, google.fetcher);
  env.ENTRA_SSO_AUDIENCES = ENTRA_API;
  env.GOOGLE_ADDON_AUDIENCES = ADDON;
  env.CIMD_FETCH = async url => String(url) === CLIENT ? Response.json({ client_id: CLIENT, redirect_uris: [CALLBACK] }) : new Response('nope', { status: 404 });
  for (const who of ['alice', 'bob']) await call(env, 'POST', '/api/v1/dev/deposit', { auth: who, body: { amount_microdollars: 1_000_000 } });
});

const form = params => worker.fetch(new Request(`${ORIGIN}/oauth/token`, { method: 'POST', headers: { 'Content-Type': 'application/x-www-form-urlencoded' }, body: new URLSearchParams(params) }), env).then(async r => ({ status: r.status, body: await r.json() }));
async function connect(owner = 'alice', resource = 'https://hashbin.org/mcp') {
  const approved = await call(env, 'POST', '/oauth/authorize', { auth: owner, body: { client_id: CLIENT, redirect_uri: CALLBACK, response_type: 'code', code_challenge: await sha256b64u(verifier), code_challenge_method: 'S256', state: 's', resource, approve: true, scope: 'content:write' } });
  const code = new URL(approved.body.redirect).searchParams.get('code');
  return form({ grant_type: 'authorization_code', code, client_id: CLIENT, redirect_uri: CALLBACK, code_verifier: verifier, resource });
}
const linkEntra = (owner = 'alice') => call(env, 'POST', '/api/v1/dev/identities', { auth: owner, body: { provider: 'microsoft', instance: TID, subject: OID } });
const entraToken = (claims = {}) => entra.token({ aud: ENTRA_API, tid: TID, oid: OID, ...claims });
const exchange = (subject_token, extra = {}) => form({ grant_type: EXCHANGE, subject_token, subject_token_type: 'urn:ietf:params:oauth:token-type:access_token', resource: 'https://hashbin.org/mcp', client_id: CLIENT, ...extra });

describe('inbound assertion exchange (VX6)', () => {
  it('an Entra SSO token for a linked identity with a connector record gets a 15-minute token', async () => {
    await linkEntra();
    expect((await connect()).status).toBe(200);
    const discovery = (await call(env, 'GET', '/.well-known/openid-configuration')).body;
    expect(discovery.grant_types_supported).toContain(EXCHANGE);
    const m = meter(env);
    const answer = await exchange(await entraToken());
    expect(answer.status, JSON.stringify(answer.body)).toBe(200);
    expect(m.read().doRequests).toBeLessThanOrEqual(OPERATIONS.identity_exchange.doRequests);
    expect(answer.body).toMatchObject({ token_type: 'Bearer', expires_in: 900, issued_token_type: 'urn:ietf:params:oauth:token-type:access_token', scope: 'hashbin:content:write', cost_microdollars: price('identity_exchange') });
    expect(answer.body.refresh_token).toBeUndefined();
    const { header, payload } = decodeJws(answer.body.access_token);
    expect(header.typ).toBe('at+jwt');
    expect(payload).toMatchObject({ acct: 'alice', aud: ['hashbin.org'], svc: 'connector', client_id: CLIENT });
    expect(payload.exp - payload.iat).toBe(900);
  });

  it('never creates anything: no link, no record, another site, or the wrong client all fail', async () => {
    expect((await exchange(await entraToken())).body).toMatchObject({ error: 'invalid_grant', error_description: expect.stringContaining('linked') });
    await linkEntra();
    expect((await exchange(await entraToken())).body).toMatchObject({ error: 'invalid_grant', error_description: expect.stringContaining('consent screen') });
    await connect();
    expect((await exchange(await entraToken(), { resource: 'https://cronly.org/mcp' })).body.error).toBe('invalid_grant');
    expect((await exchange(await entraToken(), { client_id: 'https://chatgpt.com/oauth/client.json' })).body.error).toBe('invalid_grant');
    expect((await exchange(await entraToken(), { resource: 'https://example.com/mcp' })).body.error).toBe('invalid_target');
    expect((await call(env, 'GET', '/api/v1/credentials', { auth: 'alice' })).body.items.filter(c => c.purpose === 'connector' || c.kind === 'service')).toHaveLength(1);
  });

  it('refuses tokens that are not for DBA or not from the tenant they claim', async () => {
    await linkEntra(); await connect();
    expect((await exchange(await entraToken({ aud: 'api://someone-else' }))).body.error_description).toContain('wrong_audience');
    expect((await exchange(await entraToken({ tid: '99999999-2222-3333-4444-555555555555' }))).body.error).toBe('invalid_grant');
    expect((await exchange(await entraToken({ oid: undefined }))).body.error).toBe('invalid_grant');
    expect((await exchange(await entraToken({}), { subject_token_type: 'urn:ietf:params:oauth:token-type:saml2' })).body.error).toBe('invalid_request');
    const stranger = await fakeOidcIssuer({ issuer: 'https://idp.example.com' });
    expect((await exchange(await stranger.token({ aud: ENTRA_API, tid: TID, oid: OID }))).body.error_description).toContain('does not take tokens');
    // The tenant's issuer name with a key Microsoft never published.
    const forger = await fakeOidcIssuer({ issuer: `https://login.microsoftonline.com/${TID}/v2.0` });
    expect((await exchange(await forger.token({ aud: ENTRA_API, tid: TID, oid: OID }))).body.error_description).toContain('refused');
    // A kind with no configured audience is off.
    delete env.ENTRA_SSO_AUDIENCES;
    expect((await exchange(await entraToken())).body.error_description).toContain('does not take tokens');
  });

  it('a Google add-on ID token maps to the linked Google account', async () => {
    await call(env, 'POST', '/api/v1/dev/identities', { auth: 'bob', body: { provider: 'google', subject: '110169484474386276334' } });
    await connect('bob');
    const answer = await exchange(await google.token({ aud: ADDON, sub: '110169484474386276334' }), { subject_token_type: 'urn:ietf:params:oauth:token-type:id_token' });
    expect(answer.status, JSON.stringify(answer.body)).toBe(200);
    expect(decodeJws(answer.body.access_token).payload.acct).toBe('bob');
  });

  it('waits on D37 outside local mode', async () => {
    await linkEntra(); await connect();
    env.PROVIDER_FLAGS = '{"d37_prices":false}';
    const answer = await exchange(await entraToken());
    expect(answer.status).toBe(503);
    expect(answer.body.error).toBe('temporarily_unavailable');
  });
});

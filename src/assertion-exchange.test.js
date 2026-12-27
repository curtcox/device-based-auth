import { describe, it, expect, beforeEach } from 'vitest';
import { testEnv, call, meter, ORIGIN, requestToken } from '../test-utils/env.js';
import { sha256b64u, decodeJws } from '../packages/verify/src/index.js';
import { fakeOidcIssuer, combineFetchers } from '../test-utils/fakes/oidc-issuer.js';
import { clearIssuerKeys } from './services/oidc-keys.js';
import { clearCimdCache } from './auth/cimd.js';
import { price } from './utils/pricing.js';
import { OPERATIONS } from './utils/cost-policy.js';

// task B17 VX6: inbound assertions (src/auth/assertions.js). An Entra SSO access token or a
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

async function connect(owner = 'alice', resource = 'https://hashbin.org/mcp') {
  const approved = await call(env, 'POST', '/oauth/authorize', { auth: owner, body: { client_id: CLIENT, redirect_uri: CALLBACK, response_type: 'code', code_challenge: await sha256b64u(verifier), code_challenge_method: 'S256', state: 's', resource, approve: true, scope: 'content:write' } });
  const code = new URL(approved.body.redirect).searchParams.get('code');
  return requestToken(env, { grant_type: 'authorization_code', code, client_id: CLIENT, redirect_uri: CALLBACK, code_verifier: verifier, resource });
}
const linkEntra = (owner = 'alice') => call(env, 'POST', '/api/v1/dev/identities', { auth: owner, body: { provider: 'microsoft', instance: TID, subject: OID } });
const entraToken = (claims = {}) => entra.token({ aud: ENTRA_API, tid: TID, oid: OID, ...claims });
const exchange = (subject_token, extra = {}) => requestToken(env, { grant_type: EXCHANGE, subject_token, subject_token_type: 'urn:ietf:params:oauth:token-type:access_token', resource: 'https://hashbin.org/mcp', client_id: CLIENT, ...extra });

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

// ID-JAG for Enterprise Managed Auth (AN10): an issuer the account registered, matched by email.
describe('ID-JAG exchange (VX6, AN10)', () => {
  const ISSUER = 'https://identity.anthropic.com/issuers/acme';
  let claude;
  beforeEach(async () => {
    claude = await fakeOidcIssuer({ issuer: ISSUER, alg: 'ES256' });
    env.PROVIDER_FETCH = combineFetchers(claude.fetcher, entra.fetcher);
    const storage = env.ACCOUNTS.get('alice').storage;
    await storage.put('profile', { ...(await storage.get('profile')), email: 'Alice@Example.com', email_source: 'verified' });
  });
  const jag = (claims = {}, options = {}) => claude.token({ aud: ORIGIN, client_id: CLIENT, sub: 'u-1', email: 'alice@example.com', resource: 'https://hashbin.org/mcp', ...claims }, { typ: 'oauth-id-jag+jwt', ...options });
  const bearer = (assertion, extra = {}) => requestToken(env, { grant_type: 'urn:ietf:params:oauth:grant-type:jwt-bearer', assertion, client_id: CLIENT, ...extra });
  const trust = (issuer = ISSUER, owner = 'alice') => call(env, 'POST', '/api/v1/assertion-issuers', { auth: owner, body: { issuer } });

  it('a registered issuer\'s assertion for the account\'s email connects an already-connected client once', async () => {
    expect((await bearer(await jag())).body.error_description).toContain('trusts this issuer');
    const added = await trust();
    expect(added.status, JSON.stringify(added.body)).toBe(200);
    expect(added.body).toMatchObject({ issuer: ISSUER, kind: 'claude', cost_microdollars: price('trust_change') });
    expect((await call(env, 'GET', '/.well-known/openid-configuration')).body.grant_types_supported).toContain('urn:ietf:params:oauth:grant-type:jwt-bearer');
    expect((await bearer(await jag())).body.error_description).toContain('consent screen');
    await connect();
    const assertion = await jag();
    const answer = await bearer(assertion);
    expect(answer.status, JSON.stringify(answer.body)).toBe(200);
    expect(answer.body).toMatchObject({ expires_in: 900, scope: 'hashbin:content:write', cost_microdollars: price('identity_exchange') });
    expect(answer.body.refresh_token).toBeUndefined();
    expect(decodeJws(answer.body.access_token).payload).toMatchObject({ acct: 'alice', aud: ['hashbin.org'], client_id: CLIENT });
    expect((await bearer(assertion)).body.error_description).toContain('already used');
  });

  it('refuses the wrong email, client, type, audience or a stranger\'s issuer', async () => {
    await trust(); await connect();
    // Sound, but about someone who is not this account's owner: Claude shows the admin why.
    expect((await bearer(await jag({ email: 'mallory@example.com' }))).body).toMatchObject({ error: 'access_denied', error_description: expect.stringContaining('verified address') });
    expect((await bearer(await jag({ aud: [ORIGIN, 'https://elsewhere.example'] }))).body).toMatchObject({ error: 'invalid_grant', error_description: expect.stringContaining('alone') });
    expect((await bearer(await jag({ client_id: 'https://chatgpt.com/oauth/client.json' }))).body.error_description).toContain('another client');
    expect((await bearer(await jag({}, { typ: 'JWT' }))).body.error_description).toContain('bad_typ');
    expect((await bearer(await jag({ aud: 'https://elsewhere.example' }))).body.error_description).toContain('wrong_audience');
    expect((await bearer(await jag({ email_verified: false }))).body.error).toBe('invalid_grant');
    expect((await bearer(await jag({}, { lifetime: 7200 }))).body.error_description).toContain('too_long');
    expect((await bearer(await jag(), { resource: 'https://cronly.org/mcp' })).body.error).toBe('invalid_target');
    const other = await fakeOidcIssuer({ issuer: 'https://identity.anthropic.com/issuers/other' });
    expect((await bearer(await other.token({ aud: ORIGIN, client_id: CLIENT, sub: 'u', email: 'alice@example.com' }, { typ: 'oauth-id-jag+jwt' }))).body.error_description).toContain('trusts this issuer');
  });

  it('takes the resources an identity provider names as a list, and small differences of spelling', async () => {
    await trust(); await connect();
    const site = 'https://hashbin.org/mcp'; const other = 'https://cronly.org/mcp';
    for (const [resource, asked] of [[[site]], [[other, site], site], [`${site}/`, site], ['https://HASHBIN.org:443/mcp'], [undefined, `${site}/`], [site, `${site}/`]]) {
      const answer = await bearer(await jag({ resource }), asked ? { resource: asked } : {});
      expect(answer.status, JSON.stringify([resource, asked, answer.body])).toBe(200);
      expect(decodeJws(answer.body.access_token).payload.aud).toEqual(['hashbin.org']);
    }
    // Every value must be one of the sites, whichever is asked for, and the one asked for must be named.
    for (const [resource, asked, error] of [[[site, 'https://example.com/mcp'], site, 'invalid_grant'], [[], undefined, 'invalid_target'], [[other], site, 'invalid_target'], [`${site}?x=1`, undefined, 'invalid_grant'], [[7], site, 'invalid_grant'], [site, 'https://example.com/mcp', 'invalid_target'], [undefined, undefined, 'invalid_target'], [Array(11).fill(site), site, 'invalid_grant']]) {
      expect((await bearer(await jag({ resource }), asked ? { resource: asked } : {})).body.error, JSON.stringify([resource, asked])).toBe(error);
    }
  });

  it('remembers a used assertion for as long as it could still be accepted', async () => {
    await trust(); await connect();
    const assertion = await jag(); const { exp } = decodeJws(assertion).payload;
    expect((await bearer(assertion)).status).toBe(200);
    const kept = [...(await env.ACCOUNTS.get('alice').storage.list({ prefix: 'jagjti:' })).values()];
    expect(kept.map(r => r.expires_at)).toEqual([(exp + 60) * 1000]);
  });

  it('one account per issuer; only plain https issuers; removal stops it', async () => {
    expect((await trust('http://idp.example.com')).body.code).toBe('invalid_issuer');
    expect((await trust('https://idp.example.com/?x=1')).body.code).toBe('invalid_issuer');
    expect((await trust('https://IDP.example.com')).body.code).toBe('invalid_issuer');
    expect((await trust('https://idp.example.com')).body.kind).toBe('idp');
    const first = await trust();
    expect((await trust(ISSUER, 'bob')).body.code).toBe('issuer_registered_elsewhere');
    await connect();
    const removed = await call(env, 'DELETE', `/api/v1/assertion-issuers/${first.body.id}`, { auth: 'alice' });
    expect(removed.body).toMatchObject({ removed: true });
    expect((await bearer(await jag())).body.error_description).toContain('trusts this issuer');
    expect((await trust(ISSUER, 'bob')).status).toBe(200);
  });
});

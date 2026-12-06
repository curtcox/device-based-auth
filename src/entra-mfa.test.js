import { describe, it, expect, beforeEach } from 'vitest';
import { testEnv, call, newDevice, enroll, ORIGIN } from '../test-utils/env.js';
import { fakeOidcIssuer } from '../test-utils/fakes/oidc-issuer.js';
import { verifyJwt } from '../packages/verify/src/jwt.js';
import { parseCertificate } from './services/attestation.js';
import { clearIssuerKeys } from './services/oidc-keys.js';
import { price } from './utils/pricing.js';

// STATUS B15 MS12 §12.4: DBA as a Microsoft Entra External MFA provider (/entra-mfa, RS256 + x5c).

const TENANT_ID = '11111111-2222-4333-8444-555555555555';
const USER_OID = 'aaaaaaaa-bbbb-4ccc-8ddd-eeeeeeeeeeee';
const CLIENT_ID = '99999999-8888-4777-8666-555555555555';
const ENTRA_ISSUER = `https://login.microsoftonline.com/${TENANT_ID}/v2.0`;
const REDIRECT_URI = 'https://login.microsoftonline.com/common/federation/externalauthprovider';

let env; let entraIdp;

beforeEach(async () => {
  clearIssuerKeys();
  entraIdp = await fakeOidcIssuer({ issuer: ENTRA_ISSUER, algs: ['RS256'] });
  env = await testEnv({
    ENTRA_MFA_CLIENT_ID: CLIENT_ID,
    PROVIDER_FETCH: entraIdp.fetcher
  });
  for (const who of ['alice', 'bob']) {
    await call(env, 'POST', '/api/v1/dev/deposit', { auth: who, body: { amount_microdollars: 1_000_000 } });
  }
});

async function linkAliceEntra() {
  const res = await call(env, 'POST', '/api/v1/dev/identities', {
    auth: 'alice',
    body: { provider: 'microsoft', instance: TENANT_ID, subject: USER_OID, display: { upn: 'alice@contoso.example' } }
  });
  expect(res.status, JSON.stringify(res.body)).toBe(200);
}

async function hintToken(claims = {}) {
  return entraIdp.token({
    aud: CLIENT_ID,
    tid: TENANT_ID,
    oid: USER_OID,
    sub: 'entra-pairwise-sub-alice',
    preferred_username: 'alice@contoso.example',
    ...claims
  }, { alg: 'RS256' });
}

describe('Microsoft Entra External MFA provider (MS12 §12.4)', () => {
  it('stays off when entra_external_mfa is disabled', async () => {
    const off = await testEnv({ PROVIDER_FLAGS: '{"entra_external_mfa":false}' });
    expect((await call(off, 'GET', '/entra-mfa/.well-known/openid-configuration')).status).toBe(503);
    expect((await call(off, 'GET', '/entra-mfa/jwks.json')).status).toBe(503);
  });

  it('publishes dedicated RS256 discovery and JWKS with valid X.509 x5c certificates separate from main/workload keys', async () => {
    const disc = await call(env, 'GET', '/entra-mfa/.well-known/openid-configuration');
    expect(disc.status).toBe(200);
    expect(disc.body).toMatchObject({
      issuer: `${ORIGIN}/entra-mfa`,
      authorization_endpoint: `${ORIGIN}/entra-mfa/authorize`,
      jwks_uri: `${ORIGIN}/entra-mfa/jwks.json`,
      response_types_supported: ['id_token'],
      response_modes_supported: ['form_post'],
      id_token_signing_alg_values_supported: ['RS256']
    });

    const jwks = await call(env, 'GET', '/entra-mfa/jwks.json');
    expect(jwks.status).toBe(200);
    expect(jwks.body.keys).toHaveLength(1);
    const key = jwks.body.keys[0];
    expect(key).toMatchObject({ kty: 'RSA', alg: 'RS256', use: 'sig' });
    expect(Array.isArray(key.x5c) && key.x5c.length === 1).toBe(true);
    const parsed = parseCertificate(Uint8Array.from(atob(key.x5c[0]), c => c.charCodeAt(0)));
    expect(parsed.notAfter).toBeGreaterThan(parsed.notBefore);

    // Distinct from workload issuer keys
    const workloadJwks = (await call(env, 'GET', '/workload/jwks.json')).body;
    expect(workloadJwks.keys.some(k => k.kid === key.kid)).toBe(false);
  });

  it('runs the full Entra External MFA flow: verifies id_token_hint, resolves linked identity, completes on enrolled device, mints RS256 id_token with x5c/amr/acr and form_post HTML', async () => {
    await linkAliceEntra();
    const idTokenHint = await hintToken();

    const authRes = await call(env, 'POST', '/entra-mfa/authorize', {
      body: {
        client_id: CLIENT_ID,
        redirect_uri: REDIRECT_URI,
        response_type: 'id_token',
        response_mode: 'form_post',
        scope: 'openid',
        state: 'entra-state-123&x=<y>',
        nonce: 'entra-nonce-456',
        id_token_hint: idTokenHint
      }
    });
    expect(authRes.status, JSON.stringify(authRes.body)).toBe(200);
    expect(authRes.body.challenge).toMatch(/^emfa_/);
    expect(authRes.body.tid).toBe(TENANT_ID);
    expect(authRes.body.oid).toBe(USER_OID);

    // Enrolled device holding dba:approvals:answer completes the challenge
    const device = await newDevice();
    const { approve } = await enroll(env, 'alice', device, {
      aud: ['devicebasedauth.org'],
      grants: [{ actions: ['dba:approvals:answer'] }],
      device: { name: 'Alice Laptop', kind: 'laptop', key_protection: 'tpm' }
    });
    expect(approve.status).toBe(200);

    const before = (await call(env, 'GET', '/api/v1/account', { auth: 'alice' })).body.balance_microdollars;
    const done = await call(env, 'POST', '/api/v1/entra-mfa/complete', {
      headers: await device.headers('POST', '/api/v1/entra-mfa/complete', approve.body.credential),
      body: { challenge: authRes.body.challenge }
    });
    expect(done.status, JSON.stringify(done.body)).toBe(200);
    expect(done.body.amr).toEqual(['pop']);
    expect(done.body.acr).toBe('possessionorinherence');
    expect(done.body.cost_microdollars).toBe(price('login'));
    expect((await call(env, 'GET', '/api/v1/account', { auth: 'alice' })).body.balance_microdollars).toBe(before - price('login'));

    // Verify minted RS256 id_token against /entra-mfa/jwks.json
    const jwks = (await call(env, 'GET', '/entra-mfa/jwks.json')).body;
    const { header, payload } = await verifyJwt(done.body.id_token, jwks, {
      issuer: `${ORIGIN}/entra-mfa`,
      audience: CLIENT_ID,
      algs: ['RS256']
    });
    expect(header.x5c).toEqual(jwks.keys[0].x5c);
    expect(payload).toMatchObject({
      iss: `${ORIGIN}/entra-mfa`,
      sub: 'entra-pairwise-sub-alice',
      aud: CLIENT_ID,
      nonce: 'entra-nonce-456',
      amr: ['pop'],
      acr: 'possessionorinherence'
    });
    // form_post HTML properly escapes state and posts to Entra redirect_uri
    expect(done.body.form_post_html).toContain(`action="${REDIRECT_URI}"`);
    expect(done.body.form_post_html).toContain('entra-state-123&amp;x=&lt;y&gt;');
  });

  it('refuses unlinked Entra users, bad redirect URIs, forged hints, wrong accounts, API keys and agent browsers', async () => {
    const idTokenHint = await hintToken();
    const base = {
      client_id: CLIENT_ID, redirect_uri: REDIRECT_URI, response_type: 'id_token',
      response_mode: 'form_post', scope: 'openid', state: 'st', nonce: 'nn', id_token_hint: idTokenHint
    };

    // Unlinked Entra user -> 403 identity_not_linked (never creates an account)
    const unlinked = await call(env, 'POST', '/entra-mfa/authorize', { body: base });
    expect(unlinked.status).toBe(403);
    expect(unlinked.body.code).toBe('identity_not_linked');

    // Bad redirect URI
    const badRedir = await call(env, 'POST', '/entra-mfa/authorize', { body: { ...base, redirect_uri: 'https://evil.example/cb' } });
    expect(badRedir.status).toBe(400);
    expect(badRedir.body.code).toBe('invalid_redirect_uri');

    // Forged id_token_hint signed by an untrusted issuer key
    const rogue = await fakeOidcIssuer({ issuer: ENTRA_ISSUER, algs: ['RS256'] });
    const badHint = await rogue.token({ aud: CLIENT_ID, tid: TENANT_ID, oid: USER_OID, sub: 'x' }, { alg: 'RS256' });
    const forged = await call(env, 'POST', '/entra-mfa/authorize', { body: { ...base, id_token_hint: badHint } });
    expect(forged.status).toBe(401);
    expect(forged.body.code).toBe('invalid_id_token_hint');

    // Link Alice, get challenge, then check completion refusals
    await linkAliceEntra();
    const authRes = await call(env, 'POST', '/entra-mfa/authorize', { body: base });
    expect(authRes.status).toBe(200);

    // Bob cannot complete Alice's challenge
    const bobRes = await call(env, 'POST', '/api/v1/entra-mfa/complete', { auth: 'bob', body: { challenge: authRes.body.challenge } });
    expect(bobRes.status).toBe(403);

    // API key cannot complete External MFA
    const key = await call(env, 'POST', '/api/v1/keys', { auth: 'alice', body: { name: 'k', scopes: ['account:read'] } });
    const apiKeyRes = await call(env, 'POST', '/api/v1/entra-mfa/complete', { auth: `ApiKey ${key.body.secret}`, body: { challenge: authRes.body.challenge } });
    expect(apiKeyRes.status).toBe(403);

    // Agent browser refused
    const agentRes = await call(env, 'POST', '/api/v1/entra-mfa/complete', {
      auth: 'alice', headers: { 'Signature-Agent': '"https://chatgpt.com"' }, body: { challenge: authRes.body.challenge }
    });
    expect(agentRes.status).toBe(403);
    expect(agentRes.body.code).toBe('agent_not_allowed');
  });
});

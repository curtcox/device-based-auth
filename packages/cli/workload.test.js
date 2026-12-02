import { describe, it, expect, beforeEach } from 'vitest';
import { testEnv, call, worker, ORIGIN } from '../../test-utils/env.js';
import { fakeOidcIssuer, combineFetchers } from '../../test-utils/fakes/oidc-issuer.js';
import { clearIssuerKeys } from '../../src/services/oidc-keys.js';
import { inspectCredential } from '../verify/src/index.js';
import { tokenSource, workloadOidcToken, workloadExchangeBody, createClient, newDeviceKey } from './lib.js';

// `dba workload token` (STATUS B17 VX5): getting the job's own OIDC token and exchanging it.

describe('workload token sources', () => {
  it('picks the environment\'s source and refuses when there is none', () => {
    expect(tokenSource(undefined, { ACTIONS_ID_TOKEN_REQUEST_URL: 'https://x', ACTIONS_ID_TOKEN_REQUEST_TOKEN: 't' })).toBe('github');
    expect(tokenSource(undefined, { IDENTITY_ENDPOINT: 'http://127.0.0.1/msi', IDENTITY_HEADER: 'h' })).toBe('azure');
    expect(tokenSource(undefined, { DBA_SUBJECT_TOKEN: 'jwt' })).toBe('env');
    expect(tokenSource('google', {})).toBe('google');
    expect(tokenSource('azure', {})).toBe('azure');
    expect(() => tokenSource(undefined, {})).toThrow(/id-token: write/);
    expect(() => tokenSource('gitlab', {})).toThrow(/--source/);
  });

  it('asks Azure IMDS or IDENTITY_ENDPOINT for a managed identity token', async () => {
    let asked;
    const imds = await workloadOidcToken('azure', { audience: 'https://devicebasedauth.org', env: { AZURE_CLIENT_ID: '11111111-1111-4111-8111-111111111111' }, fetch: async (url, init) => { asked = { url, headers: init.headers }; return Response.json({ access_token: 'az.jwt' }); } });
    expect(imds).toBe('az.jwt');
    expect(asked.headers.Metadata).toBe('true');
    expect(new URL(asked.url).searchParams.get('resource')).toBe('api://devicebasedauth.org');
    expect(new URL(asked.url).searchParams.get('client_id')).toBe('11111111-1111-4111-8111-111111111111');

    const appSvc = await workloadOidcToken('azure', { audience: 'https://devicebasedauth.org', env: { IDENTITY_ENDPOINT: 'http://127.0.0.1:42/msi/token', IDENTITY_HEADER: 'sec', DBA_ENTRA_AUDIENCE: 'api://custom' }, fetch: async (url, init) => { asked = { url, headers: init.headers }; return Response.json({ access_token: 'az2.jwt' }); } });
    expect(appSvc).toBe('az2.jwt');
    expect(asked.headers['X-IDENTITY-HEADER']).toBe('sec');
    expect(new URL(asked.url).searchParams.get('resource')).toBe('api://custom');
  });

  it('asks GitHub Actions for a token with DBA as the audience', async () => {
    let asked;
    const fetch = async (url, init) => { asked = { url, auth: init.headers.Authorization }; return Response.json({ value: 'gh.jwt' }); };
    const token = await workloadOidcToken('github', { audience: 'https://devicebasedauth.org', env: { ACTIONS_ID_TOKEN_REQUEST_URL: 'https://pipelines.example/idtoken?api-version=2.0', ACTIONS_ID_TOKEN_REQUEST_TOKEN: 'req' }, fetch });
    expect(token).toBe('gh.jwt');
    expect(new URL(asked.url).searchParams.get('audience')).toBe('https://devicebasedauth.org');
    expect(new URL(asked.url).searchParams.get('api-version')).toBe('2.0');
    expect(asked.auth).toBe('Bearer req');
  });

  it('asks the Google metadata server with its flavor header', async () => {
    let headers;
    const token = await workloadOidcToken('google', { audience: 'https://devicebasedauth.org', env: {}, fetch: async (url, init) => { headers = init.headers; return new Response('g.jwt\n'); } });
    expect(token).toBe('g.jwt');
    expect(headers['Metadata-Flavor']).toBe('Google');
  });

  it('checks the policy id; --audience only with --bearer', () => {
    expect(() => workloadExchangeBody({ policy: 'nope' })).toThrow(/wtp_/);
    expect(() => workloadExchangeBody({ policy: 'wtp_0123456789ABCDEF', audience: 'hashbin.org' })).toThrow(/--bearer/);
    const body = workloadExchangeBody({ policy: 'wtp_0123456789ABCDEF', subjectToken: 'jwt', bearer: true, audience: 'hashbin.org' });
    expect(body).toMatchObject({ requested_token_type: 'urn:ietf:params:oauth:token-type:access_token', audience: 'hashbin.org' });
    expect(body.public_jwk).toBeUndefined();
  });
});

describe('dba workload token against the Worker', () => {
  let env; let actions;
  beforeEach(async () => {
    clearIssuerKeys();
    env = await testEnv();
    actions = await fakeOidcIssuer({ issuer: 'https://token.actions.githubusercontent.com' });
    env.PROVIDER_FETCH = combineFetchers(actions.fetcher);
    await call(env, 'POST', '/api/v1/dev/deposit', { auth: 'alice', body: { amount_microdollars: 1_000_000 } });
  });

  it('exchanges a GitHub Actions token for a credential the new key can use', async () => {
    const policy = (await call(env, 'POST', '/api/v1/workload/trust-policies', { auth: 'alice', body: { kind: 'github', name: 'ci', match: { repository_id: 5, repository_owner_id: 6, ref: ['refs/heads/main'] }, aud: ['hashbin.org'], grants: [{ actions: ['hashbin:content:write'] }] } })).body;
    const client = createClient({ origin: ORIGIN, fetch: (url, init) => worker.fetch(new Request(url, init), env) });
    const key = await newDeviceKey();
    const subjectToken = await actions.token({ aud: ORIGIN, repository_id: '5', repository_owner_id: '6', ref: 'refs/heads/main', event_name: 'push', run_id: '7' });
    const result = await client.request('POST', '/api/v1/workload/token', { body: workloadExchangeBody({ policy: policy.id, subjectToken, publicJwk: key.publicJwk }) });
    const { payload } = inspectCredential(result.credential);
    expect(payload.device.kind).toBe('workload');
    const who = await client.request('GET', '/api/v1/whoami', { device: { key, credential: result.credential } });
    expect(who.account).toBe('alice');
  });

  it('the bearer form: an access token for one site, no key', async () => {
    const policy = (await call(env, 'POST', '/api/v1/workload/trust-policies', { auth: 'alice', body: { kind: 'github', name: 'curl step', match: { repository_id: 5, repository_owner_id: 6, ref: ['refs/heads/main'] }, aud: ['hashbin.org'], grants: [{ actions: ['hashbin:content:write'] }], bearer_allowed: true } })).body;
    const client = createClient({ origin: ORIGIN, fetch: (url, init) => worker.fetch(new Request(url, init), env) });
    const subjectToken = await actions.token({ aud: ORIGIN, repository_id: '5', repository_owner_id: '6', ref: 'refs/heads/main', event_name: 'push', run_id: '8' });
    const result = await client.request('POST', '/api/v1/workload/token', { body: workloadExchangeBody({ policy: policy.id, subjectToken, bearer: true }) });
    expect(result).toMatchObject({ token_type: 'Bearer', audience: 'hashbin.org' });
    expect(inspectCredential(result.access_token).header.typ).toBe('dba-access+jwt');
  });
});

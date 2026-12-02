import { describe, it, expect, beforeEach } from 'vitest';
import { testEnv, call, worker, ORIGIN } from '../test-utils/env.js';
import { createFakeMcpClient } from '../test-utils/fakes/mcp-client.js';
import { KNOWN_CLIENTS } from './auth/known-clients.js';
import { clearCimdCache } from './auth/cimd.js';
import { createVerifier, inspectCredential, clientCertFromRequest, clientCertMatchesCa } from '../packages/verify/src/index.js';
import { connectorToken } from './services/connectors.js';

// STATUS B17 VX6/VX7/OA1/OA10: client-certificate CA binding (`cnf.ca`, behind `chatgpt_mtls`)
// on ChatGPT connector and gateway tokens, and offline `require.chatgpt_workspace` enforcement.

const OPENAI_CA = 'a1b2c3d4e5f6a1b2c3d4e5f6a1b2c3d4e5f6a1b2';
const OTHER_CA = 'ffffffffffffffffffffffffffffffffffffffff';
const CHATGPT = KNOWN_CLIENTS.find(c => c.id === 'chatgpt');

function mtlsRequest(url, init = {}, tls = null) {
  const req = new Request(url, init);
  if (tls) Object.defineProperty(req, 'cf', { value: { tlsClientAuth: tls } });
  return req;
}

const GOOD_TLS = { certPresented: '1', certVerified: 'SUCCESS', certIssuerSKI: OPENAI_CA.toUpperCase(), certIssuerDN: 'CN=OpenAI Egress Intermediate CA' };
const BAD_CA_TLS = { certPresented: '1', certVerified: 'SUCCESS', certIssuerSKI: OTHER_CA, certIssuerDN: 'CN=Evil CA' };
const UNVERIFIED_TLS = { certPresented: '1', certVerified: 'FAILED:unable to verify', certIssuerSKI: OPENAI_CA };

describe('client-certificate CA binding (VX6/OA1 §6.3) and require.chatgpt_workspace (OA10 §13.2)', () => {
  let env;
  const fetcher = (url, init) => worker.fetch(new Request(url, init), env);
  const approve = async body => (await call(env, 'POST', '/oauth/authorize', { auth: 'alice', body })).body;

  function chatgptClient() {
    const client = createFakeMcpClient({ profile: CHATGPT, origin: ORIGIN, fetch: fetcher, approve });
    const doc = client.cimdDocument();
    env.CIMD_FETCH = async url => String(url) === CHATGPT.cimd && doc ? Response.json(doc) : new Response('nope', { status: 404 });
    return client;
  }

  beforeEach(async () => {
    clearCimdCache();
    env = await testEnv();
    await call(env, 'POST', '/api/v1/dev/deposit', { auth: 'alice', body: { amount_microdollars: 1_000_000 } });
  });

  it('parses Cloudflare tlsClientAuth only when presented and verified, and matches CA case-insensitively', () => {
    expect(clientCertFromRequest(mtlsRequest('https://hashbin.org/mcp'))).toBeNull();
    expect(clientCertFromRequest(mtlsRequest('https://hashbin.org/mcp', {}, UNVERIFIED_TLS))).toBeNull();
    const cert = clientCertFromRequest(mtlsRequest('https://hashbin.org/mcp', {}, GOOD_TLS));
    expect(cert).toMatchObject({ verified: true, issuer_ski: OPENAI_CA.toUpperCase() });
    expect(clientCertMatchesCa(cert, OPENAI_CA)).toBe(true);
    expect(clientCertMatchesCa(cert, 'CN=OpenAI Egress Intermediate CA')).toBe(true);
    expect(clientCertMatchesCa(cert, OTHER_CA)).toBe(false);
    expect(clientCertMatchesCa({ verified: false, issuer_ski: OPENAI_CA }, OPENAI_CA)).toBe(false);
  });

  it('binds ChatGPT connector tokens with cnf.ca only when chatgpt_mtls and CHATGPT_MTLS_CA are configured', async () => {
    const client = chatgptClient();

    // Flag off by default: token has no cnf.ca.
    const unbound = await client.connect('https://hashbin.org/mcp', { scope: 'content:write' });
    expect(inspectCredential(unbound.access_token).payload.cnf).toBeUndefined();

    // Flag on + CHATGPT_MTLS_CA: token carries cnf.ca and verifier enforces mTLS.
    env.PROVIDER_FLAGS = '{"chatgpt_mtls":true}';
    env.CHATGPT_MTLS_CA = OPENAI_CA;
    const bound = await client.connect('https://hashbin.org/mcp', { scope: 'content:write' });
    expect(inspectCredential(bound.access_token).payload.cnf).toEqual({ ca: OPENAI_CA });

    const verifier = createVerifier({ issuer: ORIGIN, audience: 'hashbin.org', acceptConnectorTokens: true, fetch: fetcher });
    const headers = { Authorization: `Bearer ${bound.access_token}` };
    expect(await verifier.verifyRequest(mtlsRequest('https://hashbin.org/mcp', { method: 'POST', headers }), { action: 'hashbin:content:write' }))
      .toMatchObject({ allow: false, status: 401, code: 'client_certificate_required' });
    expect(await verifier.verifyRequest(mtlsRequest('https://hashbin.org/mcp', { method: 'POST', headers }, UNVERIFIED_TLS), { action: 'hashbin:content:write' }))
      .toMatchObject({ allow: false, status: 401, code: 'client_certificate_required' });
    expect(await verifier.verifyRequest(mtlsRequest('https://hashbin.org/mcp', { method: 'POST', headers }, BAD_CA_TLS), { action: 'hashbin:content:write' }))
      .toMatchObject({ allow: false, status: 401, code: 'client_certificate_mismatch' });
    expect(await verifier.verifyRequest(mtlsRequest('https://hashbin.org/mcp', { method: 'POST', headers }, GOOD_TLS), { action: 'hashbin:content:write' }))
      .toMatchObject({ allow: true, status: 200, account: 'alice' });
  });

  it('trusts chatgpt_workspace on connector tokens only when mTLS CA binding verified', async () => {
    const verifier = createVerifier({ issuer: ORIGIN, audience: 'hashbin.org', acceptConnectorTokens: true, fetch: fetcher });
    const record = {
      cid: 'crd_TESTMTLS000001', device_id: 'dev_TESTMTLS000001', kind: 'service', purpose: 'connector',
      client_id: CHATGPT.cimd, aud: ['hashbin.org'], exp: Math.floor(Date.now() / 1000) + 3600,
      device: { name: 'ChatGPT' },
      grants: [{ actions: ['hashbin:content:write'], require: { chatgpt_workspace: 'org-WsAllowed01' } }],
      status: { uri: `${ORIGIN}/status/v1/lists/0`, idx: 0 }
    };

    // Unbound connector token: even if caller passes chatgpt_workspace, verifier ignores it.
    const unboundToken = await connectorToken(env, 'alice', record, 'hashbin.org');
    expect(await verifier.verifyRequest(
      mtlsRequest('https://hashbin.org/mcp', { method: 'POST', headers: { Authorization: `Bearer ${unboundToken}` } }),
      { action: 'hashbin:content:write', chatgpt_workspace: 'org-WsAllowed01' }
    )).toMatchObject({ allow: false, status: 403, reasons: [['chatgpt_workspace_required']] });

    // CA-bound connector token + verified mTLS cert: matching workspace passes, other fails.
    env.PROVIDER_FLAGS = '{"chatgpt_mtls":true}';
    env.CHATGPT_MTLS_CA = OPENAI_CA;
    const boundToken = await connectorToken(env, 'alice', record, 'hashbin.org');
    const auth = { Authorization: `Bearer ${boundToken}` };
    expect(await verifier.verifyRequest(
      mtlsRequest('https://hashbin.org/mcp', { method: 'POST', headers: auth }, GOOD_TLS),
      { action: 'hashbin:content:write', chatgpt_workspace: 'org-WsOther9999' }
    )).toMatchObject({ allow: false, status: 403, reasons: [['chatgpt_workspace_required']] });
    expect(await verifier.verifyRequest(
      mtlsRequest('https://hashbin.org/mcp', { method: 'POST', headers: auth }, GOOD_TLS),
      { action: 'hashbin:content:write', chatgpt_workspace: 'org-WsAllowed01' }
    )).toMatchObject({ allow: true, status: 200 });
  });

  it('enforces cnf.ca on /mcp/all gateway tokens while proxying cleanly to sites', async () => {
    env.PROVIDER_FLAGS = '{"chatgpt_mtls":true}';
    env.CHATGPT_MTLS_CA = OPENAI_CA;
    const client = chatgptClient();
    let siteToken;
    env.GATEWAY_FETCH = async (_url, init) => {
      siteToken = init.headers.Authorization.slice(7);
      return Response.json({ jsonrpc: '2.0', id: 1, result: { content: [{ type: 'text', text: '{"balance_cents":500}' }], isError: false } });
    };

    const gw = await client.connect(`${ORIGIN}/mcp/all`, { scope: 'hashbin:balance:read' });
    expect(inspectCredential(gw.access_token).payload.cnf).toEqual({ ca: OPENAI_CA });

    const body = JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name: 'hashbin_balance', arguments: {} } });
    const headers = { Authorization: `Bearer ${gw.access_token}`, 'Content-Type': 'application/json' };
    // Without mTLS cert -> 401.
    expect((await worker.fetch(mtlsRequest(`${ORIGIN}/mcp/all`, { method: 'POST', headers, body }), env)).status).toBe(401);
    // With wrong CA -> 401.
    expect((await worker.fetch(mtlsRequest(`${ORIGIN}/mcp/all`, { method: 'POST', headers, body }, BAD_CA_TLS), env)).status).toBe(401);
    // With matching OpenAI CA -> 200, and the internal gateway->site token is not CA-bound.
    const ok = await worker.fetch(mtlsRequest(`${ORIGIN}/mcp/all`, { method: 'POST', headers, body }, GOOD_TLS), env);
    expect(ok.status).toBe(200);
    expect((await ok.json()).result.isError).toBe(false);
    expect(inspectCredential(siteToken).payload.cnf).toBeUndefined();
  });
});

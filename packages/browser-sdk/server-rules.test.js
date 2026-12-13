import { it, expect, vi, afterEach } from 'vitest';
import { DBA } from './dba.js';
import { generateKeyPair, exportPublicJwk, signCredential, issuerSigner, rttEcho } from '../verify/src/index.js';

// net.server in the browser SDK (B10 N7): only latency can be checked; addresses and routes refuse.

afterEach(() => vi.unstubAllGlobals());

async function holding(server) {
  const pair = await generateKeyPair(true);
  const signer = await issuerSigner({ kid: 'k1', jwk: await crypto.subtle.exportKey('jwk', pair.privateKey) });
  const iat = Math.floor(Date.now() / 1000);
  const dba = new DBA();
  dba.state = { credential: await signCredential({ iss: 'https://devicebasedauth.org', sub: 'dev_12345678', acct: 'a', aud: ['example.com'], cid: 'crd_12345678', jti: 'crd_12345678.1', iat, nbf: iat, exp: iat + 3600, cnf: { jkt: 'x'.repeat(43) }, grants: [{ actions: ['example:read'], net: { server } }], status: { status_list: { idx: 1, uri: 'https://status.devicebasedauth.org/v1/lists/0' } }, ver: 2 }, signer) };
  return dba;
}

async function siteKeys({ sign = true } = {}) {
  const pair = await generateKeyPair(false);
  const jwk = { ...await exportPublicJwk(pair.publicKey), kid: 's1' };
  vi.stubGlobal('fetch', vi.fn(async (input, init) => {
    const request = new Request(input, init);
    if (request.url.includes('/api/v1/audiences/')) return Response.json({ name: 'example.com', namespace: 'example', server_keys: [jwk] });
    return new Response(null, { headers: sign ? await rttEcho(request, { privateKey: pair.privateKey, kid: 's1' }) : {} });
  }));
}

it('passes a site that signs a fast echo, and refuses one that does not sign', async () => {
  await siteKeys();
  await expect((await holding({ latency: { max_rtt_ms: 5000 } })).checkServer('https://example.com/api')).resolves.toBeUndefined();
  await siteKeys({ sign: false });
  await expect((await holding({ latency: { max_rtt_ms: 5000 } })).checkServer('https://example.com/api')).rejects.toMatchObject({ code: 'server_rules_not_met' });
});

it('refuses address and route rules, at enrollment too', async () => {
  await siteKeys();
  await expect((await holding({ addresses: { cidrs: ['192.0.2.0/24'] } })).checkServer('https://example.com/api')).rejects.toMatchObject({ code: 'server_rules_unenforceable' });
  await expect(new DBA().enroll({ aud: ['example.com'], grants: [{ actions: ['example:read'], net: { server: { route: { relays: ['dev_RELAY00001'] } } } }] })).rejects.toMatchObject({ code: 'server_rules_unenforceable' });
});

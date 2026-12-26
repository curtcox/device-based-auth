import { describe, it, expect, beforeEach } from 'vitest';
import { testEnv, call, ORIGIN, meter } from '../test-utils/env.js';
import { FREE_PATHS } from './utils/free-paths.js';
import { derToRaw, forgetScanningKeys, GITHUB_SCANNING_KEYS_URL } from './services/secret-scanning.js';
import { verifyLeakedKeys } from '../packages/verify/src/leaked-keys.js';
import { toBase64 } from '../test-utils/attestation.js';

// task B12 GH8: GitHub secret scanning partner reports (todo/github_integration.md §12).

let env; let github; let siteCalls; let siteAnswer; let keysFetched;

/** WebCrypto's r‖s as the DER GitHub sends. */
function rawToDer(raw) {
  const int = bytes => { let i = 0; while (i < bytes.length - 1 && bytes[i] === 0) i++; let v = bytes.slice(i); if (v[0] & 0x80) v = Uint8Array.of(0, ...v); return Uint8Array.of(0x02, v.length, ...v); };
  const body = Uint8Array.of(...int(raw.slice(0, 32)), ...int(raw.slice(32)));
  return Uint8Array.of(0x30, body.length, ...body);
}

beforeEach(async () => {
  forgetScanningKeys();
  github = await crypto.subtle.generateKey({ name: 'ECDSA', namedCurve: 'P-256' }, true, ['sign', 'verify']);
  const spki = new Uint8Array(await crypto.subtle.exportKey('spki', github.publicKey));
  const pem = `-----BEGIN PUBLIC KEY-----\n${toBase64(spki).match(/.{1,64}/g).join('\n')}\n-----END PUBLIC KEY-----\n`;
  siteCalls = []; keysFetched = 0;
  siteAnswer = body => Response.json({ results: body.keys.map(k => ({ label: k.token.endsWith('real') ? 'true_positive' : 'false_positive' })) });
  env = await testEnv({ PROVIDER_FLAGS: JSON.stringify({ github_secret_scanning: true }) });
  env.PROVIDER_FETCH = async url => {
    if (String(url) === GITHUB_SCANNING_KEYS_URL) { keysFetched++; return Response.json({ public_keys: [{ key_identifier: 'gh-key-1', key: pem, is_current: true }] }); }
    return null;
  };
  await call(env, 'POST', '/api/v1/dev/deposit', { auth: 'alice', body: { amount_microdollars: 1_000_000 } });
  env.JOINED_FETCH = async (url, init) => {
    const jwks = (await call(env, 'GET', '/.well-known/jwks.json')).body;
    const site = new URL(String(url)).hostname;
    const { payload } = await verifyLeakedKeys(init.body, { jwks, issuer: ORIGIN, audience: site });
    siteCalls.push({ url: String(url), payload });
    return siteAnswer(payload);
  };
});

async function report(secrets, { sign = true, id = 'gh-key-1' } = {}) {
  const body = JSON.stringify(secrets);
  const raw = new Uint8Array(await crypto.subtle.sign({ name: 'ECDSA', hash: 'SHA-256' }, github.privateKey, new TextEncoder().encode(body)));
  const headers = { 'Github-Public-Key-Identifier': id, 'Github-Public-Key-Signature': sign ? toBase64(rawToDer(raw)) : toBase64(rawToDer(raw.map(b => b ^ 1))) };
  return call(env, 'POST', '/api/v1/github/secret-scanning', { headers: { ...headers, 'Content-Type': 'application/json' }, body: JSON.parse(body) });
}
const leak = (token, url = 'https://github.com/someone/repo/blob/main/.env') => ({ token, type: 'devicebasedauth_api_key', url, source: 'content' });
const hex = async v => [...new Uint8Array(await crypto.subtle.digest('SHA-256', new TextEncoder().encode(v)))].map(b => b.toString(16).padStart(2, '0')).join('');

describe('GitHub secret scanning (GH8)', () => {
  it('a leaked API key costs what FREE_PATHS counts per secret (§4.1.2, pricing.md)', async () => {
    const apiKey = (await call(env, 'POST', '/api/v1/keys', { auth: 'alice', body: { name: 'deploy', scopes: ['account:read'] } })).body.secret;
    const m = meter(env);
    expect((await report([leak(apiKey)])).body[0].label).toBe('true_positive');
    const got = m.read();
    expect(got.doRequests, got.ops.join(' ')).toBeLessThanOrEqual(FREE_PATHS.secret_scanning_secret.doRequests);
    expect(got.rowWrites).toBeLessThanOrEqual(FREE_PATHS.secret_scanning_secret.rowWrites);
  });

  it('converts DER signatures, rejecting malformed ones', () => {
    const raw = Uint8Array.from({ length: 64 }, (_, i) => (i === 0 || i === 32 ? 0x80 : i));
    expect(derToRaw(rawToDer(raw))).toEqual(raw);
    expect(derToRaw(Uint8Array.of(0x30, 2, 2, 0))).toBeNull();
    expect(derToRaw(Uint8Array.of(0x31, 6, 2, 1, 1, 2, 1, 1))).toBeNull();
  });

  it('revokes a leaked API key, enrollment token and agent key and tells the owner', async () => {
    const apiKey = (await call(env, 'POST', '/api/v1/keys', { auth: 'alice', body: { name: 'deploy', scopes: ['account:read'] } })).body.secret;
    expect((await call(env, 'GET', '/api/v1/account', { auth: `ApiKey ${apiKey}` })).status).toBe(200);
    const token = (await call(env, 'POST', '/api/v1/enrollment-tokens', { auth: 'alice', body: { name: 'Phones', aud: ['hashbin.org'], grants: [{ actions: ['hashbin:content:write'] }], lifetime_seconds: 3600, max_uses: 5, expires_in_days: 1 } })).body;
    const agent = (await call(env, 'POST', '/api/v1/agent-keys', { auth: 'alice', body: { name: 'CI agent', actions: ['cronly:read'] } })).body;
    expect(agent.key).toMatch(/^dbag_/);

    const answered = await report([leak(apiKey), leak(token.token), leak(agent.key)]);
    expect(answered.status, JSON.stringify(answered.body)).toBe(200);
    expect(answered.body).toEqual([
      { token_hash: await hex(apiKey), token_type: 'devicebasedauth_api_key', label: 'true_positive' },
      { token_hash: await hex(token.token), token_type: 'devicebasedauth_api_key', label: 'true_positive' },
      { token_hash: await hex(agent.key), token_type: 'devicebasedauth_api_key', label: 'true_positive' }
    ]);
    expect(JSON.stringify(answered.body)).not.toContain(apiKey);
    expect((await call(env, 'GET', '/api/v1/account', { auth: `ApiKey ${apiKey}` })).status).toBe(401);
    expect((await call(env, 'GET', '/api/v1/enrollment-tokens', { auth: 'alice' })).body.items[0].revoked_at).toBeTruthy();
    expect((await call(env, 'GET', '/api/v1/agent-keys', { auth: 'alice' })).body.items[0].live).toBe(false);
    const audit = (await call(env, 'GET', '/api/v1/audit', { auth: 'alice' })).body.items.filter(e => e.type === 'key.leaked');
    expect(audit.map(e => e.detail?.kind ?? e.kind).sort()).toEqual(['agent', 'api', 'enrollment']);
    expect(JSON.stringify(audit)).toContain('https://github.com/someone/repo/blob/main/.env');

    // Reported again: still real, nothing more to revoke.
    expect((await report([leak(apiKey)])).body[0].label).toBe('true_positive');
  });

  it('labels look-alikes false positives without touching any account', async () => {
    const before = (await call(env, 'GET', '/api/v1/account', { auth: 'alice' })).body.balance_microdollars;
    const answered = await report([leak('dbak_notreallyakey.abc'), leak('ghp_somethingelse'), leak('dbag_x.y')]);
    expect(answered.body.map(a => a.label)).toEqual(['false_positive', 'false_positive', 'false_positive']);
    expect((await call(env, 'GET', '/api/v1/account', { auth: 'alice' })).body.balance_microdollars).toBe(before);
  });

  it('forwards sibling keys to their sites in signed notices of at most 50', async () => {
    const secrets = [leak('hbk_a.real'), leak('crk_b.fake'), leak('se_c.real'), ...Array.from({ length: 51 }, (_, i) => leak(`tk_${i}.real`))];
    const answered = await report(secrets);
    expect(answered.status).toBe(200);
    expect(answered.body.map(a => a.label)).toEqual(['true_positive', 'false_positive', 'true_positive', ...Array(51).fill('true_positive')]);
    const urls = siteCalls.map(c => c.url);
    expect(urls).toEqual(['https://hashbin.org/api/dba/leaked-keys', 'https://cronly.org/api/dba/leaked-keys', 'https://cronly.org/api/dba/leaked-keys', 'https://subetha.us/v1/dba/leaked-keys']);
    expect(siteCalls[1].payload.keys.map(k => k.token)).toEqual(['crk_b.fake', ...Array.from({ length: 49 }, (_, i) => `tk_${i}.real`)]);
    expect(siteCalls[0].payload.keys[0]).toEqual({ token: 'hbk_a.real', type: 'devicebasedauth_api_key', url: 'https://github.com/someone/repo/blob/main/.env', source: 'content' });

    // A site that does not answer leaves its secrets unjudged (GitHub reports them again).
    siteAnswer = () => new Response('down', { status: 503 });
    expect((await report([leak('hbk_a.real'), leak('ghp_x')])).body.map(a => a.label)).toEqual(['false_positive']);
  });

  it('refuses unsigned, wrongly signed or unknown-key reports, and is off without its flag', async () => {
    expect(await report([leak('hbk_a.real')], { sign: false })).toMatchObject({ status: 401, body: { code: 'invalid_signature' } });
    expect(await report([leak('hbk_a.real')], { id: 'other' })).toMatchObject({ status: 401, body: { code: 'invalid_signature' } });
    expect((await call(env, 'POST', '/api/v1/github/secret-scanning', { body: [leak('hbk_a.real')] })).status).toBe(401);
    expect(siteCalls).toHaveLength(0);
    // Keys are cached: one fetch, plus at most one refresh a minute for an unknown identifier.
    expect(keysFetched).toBe(1);
    expect(await report({ not: 'an array' })).toMatchObject({ status: 400, body: { code: 'invalid_request' } });
    env.PROVIDER_FLAGS = JSON.stringify({ github_secret_scanning: false });
    expect((await report([leak('hbk_a.real')])).status).toBe(404);
  });
});

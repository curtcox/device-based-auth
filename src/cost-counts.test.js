// Circle cost-family regressions live in circle-gates.test.js and circle-changes.test.js.
import { describe, it, expect, beforeEach } from 'vitest';
import { call, newDevice, enroll, settleTally, requestToken } from '../test-utils/env.js';
import { inspectCredential, createProof, signJws, sha256b64u, b64u } from '../packages/verify/src/index.js';
import { rpc } from './utils/rpc.js';
import { DAY, costHarness, later, within, withinSum } from '../test-utils/cost-harness.js';
import { joinedSummary } from '../test-utils/joined.js';
import { hotp } from './services/totp.js';
import { fakeOidcIssuer, combineFetchers } from '../test-utils/fakes/oidc-issuer.js';
import { clearIssuerKeys } from './services/oidc-keys.js';
import { domainProofInstructions } from './services/domain-proof.js';

// The worst cases in src/utils/cost-policy.js are what prices are floored on (AGENTS.md: every
// price must pass the price-floor test). These tests measure what the code really does, so a
// handler that starts making another Durable Object request or writing another row fails here
// instead of quietly selling below cost.

const h = costHarness();
let env; let m;
beforeEach(() => { ({ env, m } = h); });
const { measured } = h;

// Exercise both a plain day rollover and archiving a month summary, regardless of today's date.
describe.each([15, 31])('cost policy matches the code (starting January %i)', day => {
  beforeEach(() => { h.t = Date.UTC(2026, 0, day, 12); });
  it('Apps Script bearer exchanges fit workload_exchange across day/month rollover (B17 GO9)', async () => {
    clearIssuerKeys();
    const google = await fakeOidcIssuer({ issuer: 'https://accounts.google.com' });
    env.PROVIDER_FETCH = combineFetchers(google.fetcher);
    const client = '123456789012.apps.googleusercontent.com'; const sub = '104857600000000000001';
    const policy = await call(env, 'POST', '/api/v1/workload/trust-policies', { auth: 'alice', body: { kind: 'google', name: 'Script', match: { apps_script_client_id: client, subject: sub }, aud: ['subetha.us'], grants: [{ actions: ['subetha:publish'] }], bearer_allowed: true } });
    const got = await measured(async () => call(env, 'POST', '/api/v1/workload/token', { body: { grant_type: 'urn:ietf:params:oauth:grant-type:token-exchange', subject_token_type: 'urn:ietf:params:oauth:token-type:id_token', requested_token_type: 'urn:ietf:params:oauth:token-type:access_token', policy: policy.body.id, subject_token: await google.token({ aud: client, sub, jti: undefined }) } }));
    expect(got.result.status).toBe(200);
    within('workload_exchange', got, later(0, 2));
  });

  it('joined read: four signed service reads, cache writes and month/day rollover (B11)', async () => {
    env.JOINED_FETCH = async url => Response.json(joinedSummary(new URL(url).hostname));
    const enabled = await call(env, 'POST', '/api/v1/joined', { auth: 'alice', body: { sites: ['hashbin.org', 'cronly.org', 'subetha.us', 'tally.devicebasedauth.org'] } });
    expect(enabled.status).toBe(200);
    const key = (await call(env, 'POST', '/api/v1/keys', { auth: 'alice', body: { scopes: ['joined:read'] } })).body.secret;
    const got = await measured(() => call(env, 'GET', '/api/v1/joined?fresh=1', { auth: `ApiKey ${key}` }));
    expect(got.result.body.sites.filter(s => s.joined)).toHaveLength(5);
    within('joined_read', got);
  });

  it('link cap changes fit trust_change, including month rollover and later compaction (B17)', async () => {
    const made = await call(env, 'POST', '/api/v1/links', { auth: 'alice', body: { provider: 'google', name: 'Capped', target: { project_number: '123456789012', pool_id: 'dba-pool', provider_id: 'dba-provider' } } });
    expect(made.status).toBe(200);
    const got = await measured(() => call(env, 'PATCH', `/api/v1/links/${made.body.id}`, { auth: 'alice', body: { monthly_cap_microdollars: 100 } }));
    expect(got.result.status).toBe(200);
    // The charge receipt, ledger entry and audit row are eventually compacted.
    within('trust_change', got, later(0, 3));
  });

  it('app budget setup and checks fit their paid counts, including a later funding pause (B11 J5)', async () => {
    env.JOINED_FETCH = async url => {
      const u = new URL(url); const ids = u.searchParams.get('credentials')?.split(',') || [];
      return Response.json({ ...joinedSummary(u.hostname), credential_spend_version: 1, credential_spend_month: new Date(h.t).toISOString().slice(0, 7), spent_month_by_credential: Object.fromEntries(ids.map(cid => [cid, 0])) });
    };
    await call(env, 'POST', '/api/v1/joined', { auth: 'alice', body: { sites: ['hashbin.org', 'cronly.org', 'subetha.us', 'tally.devicebasedauth.org'] } });
    const device = await newDevice();
    const manifest = { dba_app: 1, name: 'Cost probe', purpose: 'Measure bounded combined app budget checks.', origins: ['https://app.example'], grants: [
      { aud: 'hashbin.org', actions: ['hashbin:content:write'], budget_usd_per_month: 1 },
      { aud: 'cronly.org', actions: ['cronly:run'], budget_usd_per_month: 1 },
      { aud: 'subetha.us', actions: ['subetha:publish'], budget_usd_per_month: 1 }], budget_usd_per_month: 2 };
    const started = await call(env, 'POST', '/api/v1/enrollments', { body: { request: await device.enrollRequest({ manifest, requested_by: 'https://app.example' }) } });
    m.reset();
    const issued = await call(env, 'POST', '/api/v1/enrollments/approve', { auth: 'alice', body: { request: started.body.request } });
    expect(issued.status, JSON.stringify(issued.body)).toBe(200);
    withinSum(['issue', 'app_budget_check'], m.read());
    const path = `/api/v1/credentials/${issued.body.cid}/budget`;
    const got = await measured(() => call(env, 'GET', path, { auth: 'alice' }));
    expect(got.result.body.state).toBe('active');
    within('app_budget_check', got, later(0, 2));
  });

  it('joined low-balance monitoring charges before checking its cache, within joined_read counts', async () => {
    env.JOINED_FETCH = async url => Response.json(joinedSummary(new URL(url).hostname));
    await call(env, 'POST', '/api/v1/joined', { auth: 'alice', body: { sites: ['hashbin.org'] } });
    await call(env, 'GET', '/api/v1/joined', { auth: 'alice' });
    await call(env, 'PATCH', '/api/v1/joined', { auth: 'alice', body: { thresholds: { 'hashbin.org': 1 } } });
    h.t += DAY; await settleTally(env); m.reset();
    await env.ACCOUNTS.objects.get('alice').alertJoinedBalances(h.t);
    within('joined_read', m.read(), later(0, 1)); // the alarm saves its next wake-up
  });

  it('metered read (worst case: two handler calls), also through MCP', async () => {
    const { approve } = await enroll(env, 'alice', await newDevice());
    const cid = inspectCredential(approve.body.credential).payload.cid;
    const key = (await call(env, 'POST', '/api/v1/keys', { auth: 'alice', body: { name: 'k', scopes: ['credentials:read'] } })).body.secret;
    within('read', await measured(() => call(env, 'GET', `/api/v1/credentials/${cid}/decisions`, { auth: `ApiKey ${key}` })));
    // Through MCP: the tool call reuses the /mcp request's authentication and rate limit.
    const mcp = await measured(() => call(env, 'POST', '/mcp', { auth: `ApiKey ${key}`, body: { jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name: 'get_credential', arguments: { cid } } } }));
    expect(mcp.result.body.result.isError).toBeFalsy();
    within('read', mcp);
    const op = (await call(env, 'POST', '/api/v1/keys', { auth: 'operator', body: { name: 'k', scopes: ['audiences:read', 'audiences:write'] } })).body.secret;
    within('read', await measured(() => call(env, 'GET', '/api/v1/audiences/hashbin.org/usage', { auth: `ApiKey ${op}` })));
    within('read', await measured(() => call(env, 'POST', '/api/v1/audiences?dry_run=1', { auth: `ApiKey ${op}`, body: {} })));
    const proof = '/api/v1/audiences/hashbin.org/domain-proof';
    env.DOMAIN_FETCH = async () => Response.json((await domainProofInstructions(env, 'hashbin.org', 'operator')).document);
    const checked = await measured(() => call(env, 'POST', `${proof}/verify`, { auth: `ApiKey ${op}` }));
    expect(checked.result.body.verified).toBe(true);
    within('read', checked);
  });

  it('token and certificate', async () => {
    const device = await newDevice();
    const credential = (await enroll(env, 'alice', device)).approve.body.credential;
    const ask = async (path, body) => call(env, 'POST', path, { headers: await device.headers('POST', path, credential), body });
    within('token', await measured(() => ask('/api/v1/token', { audience: 'hashbin.org' })));
    within('token', await measured(() => ask('/api/v1/certificate', {})));
  });

  /** A device on its own account, and a request that meets a just-started account object (D15). */
  async function nonceDevice() {
    const device = await newDevice();
    const credential = (await enroll(env, 'alice', device, { grants: [{ actions: ['dba:credentials:read', 'hashbin:content:write'] }], aud: ['devicebasedauth.org', 'hashbin.org'] })).approve.body.credential;
    const challenged = (method, path, body) => async () => {
      env.ACCOUNTS.restart('alice');
      const first = await call(env, method, path, { headers: await device.headers(method, path, credential), body });
      expect(first.body.code).toBe('use_dpop_nonce');
      const again = await call(env, method, path, { headers: await device.headers(method, path, credential, first.body.dpop_nonce), body });
      expect(again.status).toBe(200);
      return again;
    };
    return { device, credential, challenged };
  }

  it('a device\'s read when its account object just started: one nonce challenge more (D15)', async () => {
    const { challenged } = await nonceDevice();
    within('read', await measured(challenged('GET', '/api/v1/credentials')));
  });

  it('a device\'s token when its account object just started: one nonce challenge more (D15)', async () => {
    const { challenged } = await nonceDevice();
    within('token', await measured(challenged('POST', '/api/v1/token', { audience: 'hashbin.org' })));
  });

  it('dba curl and dba headers ask for the nonce first: the same one extra request (D15)', async () => {
    const { device, credential } = await nonceDevice();
    within('token', await measured(async () => {
      env.ACCOUNTS.restart('alice');
      const path = '/api/v1/dpop-nonce';
      const asked = await call(env, 'POST', path, { headers: await device.headers('POST', path, credential) });
      expect(asked.body.code).toBe('use_dpop_nonce');
      return call(env, 'POST', '/api/v1/token', { headers: await device.headers('POST', '/api/v1/token', credential, asked.body.dpop_nonce), body: { audience: 'hashbin.org' } });
    }));
  });

  it('renew and rotate', async () => {
    const device = await newDevice();
    let credential = (await enroll(env, 'alice', device)).approve.body.credential;
    const { cid } = inspectCredential(credential).payload;
    const path = `/api/v1/credentials/${cid}/renew`;
    within('renew', await measured(async () => { const r = await call(env, 'POST', path, { headers: await device.headers('POST', path, credential), body: {} }); credential = r.body.credential; return r; }), later(0, 3));
    let holder = device;
    within('issue', await measured(async () => {
      const next = await newDevice();
      const keyProof = await signJws({ typ: 'dba-rotate+jwt', jwk: next.publicJwk }, { cid, iat: Math.floor(h.t / 1000) }, next.privateKey);
      const r = await call(env, 'POST', path, { headers: await holder.headers('POST', path, credential), body: { new_key_proof: keyProof } });
      credential = r.body.credential; holder = next; return r;
      // Rotation revokes the old key's status entry now: that revocation (shard request, ~5 rows) was
      // prepaid by the issue it replaces, so it is credited here; the new entry prepays its own.
    }), later(11 - 1, 16 - 5));
  });

  it('issue', async () => {
    within('issue', await measured(() => enroll(env, 'alice', newDeviceSync())), later(11, 16));
    within('issue', await measured(async () => { const d = await newDevice(); return call(env, 'POST', '/api/v1/credentials', { auth: 'alice', body: { public_jwk: d.publicJwk, aud: ['hashbin.org'], grants: [{ actions: ['hashbin:content:write'] }] } }); }), later(11, 16));
    const token = (await call(env, 'POST', '/api/v1/enrollment-tokens', { auth: 'alice', body: { name: 'f', aud: ['hashbin.org'], grants: [{ actions: ['hashbin:content:write'] }], max_uses: 10, expires_in_days: 5 } })).body.token;
    // require.subject (VX7) reads the account's linked identities once more.
    await call(env, 'POST', '/api/v1/dev/identities', { auth: 'alice', body: { provider: 'github', subject: '583231' } });
    within('issue', await measured(async () => { const d = await newDevice(); return call(env, 'POST', '/api/v1/credentials', { auth: 'alice', body: { public_jwk: d.publicJwk, aud: ['hashbin.org'], grants: [{ actions: ['hashbin:content:write'], require: { subject: ['github'] } }] } }); }), later(11 + 1, 16));
    within('issue', await measured(async () => { const d = await newDevice(); return call(env, 'POST', '/api/v1/enrollments/redeem', { body: { enrollment_token: token, request: await d.enrollRequest({ device: { name: 'a', kind: 'agent' } }) } }); }), later(11, 16));
  });

  it('decision', async () => {
    const key = (await call(env, 'POST', '/api/v1/keys', { auth: 'operator', body: { name: 'v', scopes: ['authorize'] } })).body.secret;
    const device = await newDevice();
    const credential = (await enroll(env, 'alice', device, { grants: [{ actions: ['hashbin:content:write'], limits: { uses: { count: 5, per: 'day' } } }, { actions: ['hashbin:content:delete'], require: { step_up: true } }] })).approve.body.credential;
    const url = 'https://hashbin.org/api/content';
    const ask = async action => call(env, 'POST', '/api/v1/authorize', { auth: `ApiKey ${key}`, body: { credential, proof: await createProof({ privateKey: device.privateKey, publicJwk: device.publicJwk, method: 'POST', url, credential }), request: { method: 'POST', url }, audience: 'hashbin.org', action } });
    within('decision', await measured(() => ask('hashbin:content:write')), later(0, 2));
    // Asking for a step-up opens a gate request, paid by the gates' owner (alice) as one gate.
    withinSum(['decision', 'gate'], await measured(async () => { const r = await ask('hashbin:content:delete'); h.t += 11 * 60000; return r; }), later(0, 2));
  });

  it('decision with extra gates, paid by the site that asks for them (^mp-extra-gates)', async () => {
    const key = (await call(env, 'POST', '/api/v1/keys', { auth: 'operator', body: { name: 'v', scopes: ['authorize'] } })).body.secret;
    const device = await newDevice();
    const credential = (await enroll(env, 'alice', device, { grants: [{ actions: ['hashbin:content:write'], limits: { uses: { count: 5, per: 'day' } } }] })).approve.body.credential;
    const url = 'https://hashbin.org/api/content';
    const ask = async () => call(env, 'POST', '/api/v1/authorize', { auth: `ApiKey ${key}`, body: { credential, proof: await createProof({ privateKey: device.privateKey, publicJwk: device.publicJwk, method: 'POST', url, credential }), request: { method: 'POST', url }, audience: 'hashbin.org', action: 'hashbin:content:write', extra_gates: [{ kinds: ['owner'] }] } });
    // Two decisions (the question, and the use that spends the approval) and the gate with its answer.
    const got = await measured(async () => {
      const { id } = (await ask()).body.gate_request;
      await call(env, 'POST', `/api/v1/gate-requests/${id}/answer`, { auth: 'alice', body: { gate: 'owner', decision: 'allow' } });
      return ask();
    });
    expect(got.result.body.allow).toBe(true);
    withinSum(['decision', 'decision', 'gate'], got, later(0, 4));
  });

  it('decision with an organisation requirement (VX7)', async () => {
    const key = (await call(env, 'POST', '/api/v1/keys', { auth: 'operator', body: { name: 'v', scopes: ['authorize'] } })).body.secret;
    const gh = { provider: 'github', subject: '583231' };
    await call(env, 'POST', '/api/v1/dev/identities', { auth: 'alice', body: gh });
    await call(env, 'POST', '/api/v1/dev/roster', { auth: 'alice', body: { identity: gh, provider: 'github', org: '9919', member: true } });
    const device = await newDevice();
    const credential = (await enroll(env, 'alice', device, { grants: [{ actions: ['hashbin:content:write'], limits: { uses: { count: 5, per: 'day' } }, require: { github: { org_id: '9919' } } }] })).approve.body.credential;
    const url = 'https://hashbin.org/api/content';
    const ask = async () => call(env, 'POST', '/api/v1/authorize', { auth: `ApiKey ${key}`, body: { credential, proof: await createProof({ privateKey: device.privateKey, publicJwk: device.publicJwk, method: 'POST', url, credential }), request: { method: 'POST', url }, audience: 'hashbin.org', action: 'hashbin:content:write' } });
    const got = await measured(ask);
    expect(got.ops).toContain('ACCOUNTS:memberships-for');
    within('decision', got, later(0, 2));
  });

  it('gate answer and settlement by timeout', async () => {
    const key = (await call(env, 'POST', '/api/v1/keys', { auth: 'operator', body: { name: 'v', scopes: ['authorize'] } })).body.secret;
    const device = await newDevice();
    const credential = (await enroll(env, 'alice', device, { grants: [{ actions: ['hashbin:content:delete'], require: { gates: [{ any: ['owner'], timeout_s: 60, on_timeout: 'allow' }] } }] })).approve.body.credential;
    const url = 'https://hashbin.org/api/content';
    const ask = async () => call(env, 'POST', '/api/v1/authorize', { auth: `ApiKey ${key}`, body: { credential, proof: await createProof({ privateKey: device.privateKey, publicJwk: device.publicJwk, method: 'POST', url, credential }), request: { method: 'POST', url }, audience: 'hashbin.org', action: 'hashbin:content:delete' } });
    // The answer: its own request; the decision that spends the approval deletes the row (later).
    within('gate', await measured(async () => {
      const pending = (await ask()).body.gate_request;
      m.reset();
      return call(env, 'POST', `/api/v1/gate-requests/${pending.id}/answer`, { auth: 'alice', body: { gate: 'owner', decision: 'allow' } });
    }), later(1, 2 + 1));
    // A TOTP answer on the approval page (no authentication request; it rewrites the gate row).
    const created = (await call(env, 'POST', '/api/v1/gates', { auth: 'alice', body: { kind: 'totp', label: 'App' } })).body;
    const A = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ234567'; let bits = 0; let value = 0; const secret = [];
    for (const c of created.setup.secret) { value = (value << 5) | A.indexOf(c); bits += 5; if (bits >= 8) { secret.push((value >>> (bits - 8)) & 255); bits -= 8; } }
    const code = () => hotp(new Uint8Array(secret), Math.floor(h.t / 30000));
    await call(env, 'POST', `/api/v1/gates/${created.id}/activate`, { auth: 'alice', body: { code: await code() } });
    const totpDevice = await newDevice();
    const totpCredential = (await enroll(env, 'alice', totpDevice, { grants: [{ actions: ['hashbin:content:write'], require: { gates: [{ any: [created.id] }] } }] })).approve.body.credential;
    const askTotp = async () => call(env, 'POST', '/api/v1/authorize', { auth: `ApiKey ${key}`, body: { credential: totpCredential, proof: await createProof({ privateKey: totpDevice.privateKey, publicJwk: totpDevice.publicJwk, method: 'POST', url, credential: totpCredential }), request: { method: 'POST', url }, audience: 'hashbin.org', action: 'hashbin:content:write' } });
    within('gate', await measured(async () => {
      h.t += 30000;
      const link = (await askTotp()).body.gate_request.approve_url.split('#')[1];
      m.reset();
      return call(env, 'POST', `/api/v1/gate-links/${link}/answer`, { body: { gate: created.id, decision: 'allow', totp: { code: await code() } } });
    }), later(1, 2 + 1));
    // Settling by timeout inside a decision: the decision's own rows plus the gate's settlement.
    withinSum(['decision', 'gate'], await measured(async () => { await ask(); h.t += 61000; m.reset(); return ask(); }), later(0, 2));
  });

  it('login', async () => {
    const verifier = b64u(crypto.getRandomValues(new Uint8Array(32)));
    const challenge = await sha256b64u(verifier);
    const redirect_uri = 'https://cronly.org/auth/dba/callback';
    // At its most: every optional claim shared, from an account with as many linked identities as it may have.
    for (let i = 1; i <= 20; i++) await call(env, 'POST', '/api/v1/dev/identities', { auth: 'alice', body: { provider: 'github', subject: String(i), display: { login: `alice-${i}` } } });
    await rpc(env.ACCOUNTS, 'alice', 'init', { account: 'alice', email: 'alice@example.org' });
    within('login', await measured(async () => {
      const approved = await call(env, 'POST', '/oauth/authorize', { auth: 'alice', body: { client_id: 'cronly.org', redirect_uri, response_type: 'code', scope: 'openid profile email github', share: { name: 'Alice', email: 'alice@example.org', github: 'alice-20' }, code_challenge: challenge, code_challenge_method: 'S256', approve: true } });
      return requestToken(env, { grant_type: 'authorization_code', code: new URL(approved.body.redirect).searchParams.get('code'), redirect_uri, client_id: 'cronly.org', code_verifier: verifier });
    }), later(1, 1));
  });

  it('audience setup: the fetch is a read, the change an audience change', async () => {
    let n = 0;
    env.DOMAIN_FETCH = async () => Response.json({ format: 'dba-audience/1', hostname: 'hashbin.org', accounts: ['operator'], audience: { namespace: 'hashbin', description: `v${n}` } });
    const path = '/api/v1/audiences/hashbin.org/setup';
    const got = await measured(async () => { n++; const { body } = await call(env, 'POST', path, { auth: 'operator', body: { preview: true } }); m.reset(); return call(env, 'POST', path, { auth: 'operator', body: { digest: body.digest } }); });
    expect(got.result.body.outcome).toBe('updated');
    withinSum(['read', 'audience'], got, later(0, 3));
  });

  it('audience change', async () => {
    let n = 0;
    within('audience', await measured(() => call(env, 'PATCH', '/api/v1/audiences/hashbin.org', { auth: 'operator', body: { description: `v${n++}` } })), later(0, 3));
  });

});

function newDeviceSync() { return newDevicePromise; }
let newDevicePromise;
beforeEach(async () => { newDevicePromise = await newDevice(); });

describe('MCP tool calls as a device', () => {
  it('work with a device credential: the forwarded call reuses the /mcp proof instead of replaying it', async () => {
    const device = await newDevice();
    const credential = (await enroll(env, 'alice', device, { aud: ['devicebasedauth.org'], grants: [{ actions: ['dba:credentials:read'] }] })).approve.body.credential;
    const { cid } = inspectCredential(credential).payload;
    const res = await call(env, 'POST', '/mcp', { headers: await device.headers('POST', '/mcp', credential), body: { jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name: 'get_credential', arguments: { cid } } } });
    expect(res.body.result.isError).toBeFalsy();
    expect(JSON.parse(res.body.result.content[0].text).cid).toBe(cid);
    // Grants still apply: this device may not read the balance.
    const denied = await call(env, 'POST', '/mcp', { headers: await device.headers('POST', '/mcp', credential), body: { jsonrpc: '2.0', id: 2, method: 'tools/call', params: { name: 'balance', arguments: {} } } });
    expect(denied.body.result.isError).toBe(true);
  });
});

describe.each([15, 31])('day rollover (starting January %i)', day => {
  beforeEach(() => { h.t = Date.UTC(2026, 0, day, 12); });
  it('writes yesterday\'s aggregate rows once, however often the account is read', async () => {
    const key = (await call(env, 'POST', '/api/v1/keys', { auth: 'alice', body: { name: 'k', scopes: ['credentials:read'] } })).body.secret;
    await call(env, 'GET', '/api/v1/credentials', { auth: `ApiKey ${key}` }); // a metered read: yesterday's aggregate
    h.t += DAY; await settleTally(env); m.reset();
    await call(env, 'GET', '/api/v1/account', { auth: 'alice' });
    const first = m.read().rowWrites;
    // The aggregate, rolled balance, refreshed tally view, and the month-boundary summary.
    expect(first).toBe(day === 31 ? 4 : 3);
    m.reset();
    for (let i = 0; i < 3; i++) await call(env, 'GET', '/api/v1/account', { auth: 'alice' });
    expect(m.read().rowWrites).toBe(0);
    const ledger = (await call(env, 'GET', '/api/v1/transactions', { auth: 'alice' })).body.items;
    expect(ledger.filter(r => r.aggregate)).toHaveLength(1);
  });
});

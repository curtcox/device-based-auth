import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import { testEnv, call, newDevice, enroll } from '../test-utils/env.js';
import { gateHelpers } from '../test-utils/gates.js';

// The dashboard's own sign-in network rule (done/dashboard_net_rule.md, ^net-followups DN1).

let env; const realNow = Date.now; let t;
beforeEach(async () => {
  t = realNow(); Date.now = () => t;
  env = await testEnv();
  await call(env, 'POST', '/api/v1/dev/deposit', { auth: 'alice', body: { amount_microdollars: 1_000_000 } });
});
afterEach(() => { Date.now = realNow; });

const OFFICE = '203.0.113.7'; const CAFE = '198.51.100.9';
/** A request from an address, as Cloudflare would send it. */
const from = (ip, opts = {}) => ({ ...opts, headers: { ...(opts.headers || {}), 'CF-Connecting-IP': ip }, cf: { country: 'US' } });
const as = (method, path, ip, opts = {}) => call(env, method, path, from(ip, { auth: 'alice', ...opts }));
const put = (body, ip = OFFICE) => as('PUT', '/api/v1/settings/sign-in-gates', ip, { body });
const rule = addresses => ({ net: { dashboard: addresses === null ? null : { client: { addresses } } } });
const { phoneGate } = gateHelpers(() => env);
const codes = async () => (await as('POST', '/api/v1/settings/recovery-codes', OFFICE)).body.codes;

describe('dashboard network rule', () => {
  it('needs recovery codes, refuses DNS names, and must include the caller unless confirmed', async () => {
    expect((await put(rule({ cidrs: ['203.0.113.0/24'] }))).body.code).toBe('recovery_codes_required');
    await codes();
    expect((await put(rule({ dns: { names: ['vpn.example.com'] } }))).body.code).toBe('invalid_net');
    const excludes = await put(rule({ cidrs: ['192.0.2.0/24'] }));
    expect(excludes.status).toBe(409);
    expect(excludes.body).toMatchObject({ code: 'net_rule_excludes_you', address: OFFICE });
    expect((await put(rule({ cidrs: ['203.0.113.0/24'] }))).status).toBe(200);
    // A change to the site rules alone keeps the dashboard's.
    expect((await put({ net: { default: null } })).status).toBe(200);
    // And a dashboard-only change keeps the site rules.
    expect((await put({ net: { audiences: { 'cronly.org': { client: { addresses: { cidrs: ['203.0.113.0/24'] } } } } } })).status).toBe(200);
    expect((await put(rule({ cidrs: ['203.0.113.0/25'] }))).status).toBe(200);
    expect((await as('GET', '/api/v1/settings/sign-in-gates', OFFICE)).body.net.audiences).toHaveProperty(['cronly.org']);
    expect((await as('GET', '/api/v1/session', CAFE)).body.address).toBe(CAFE);
    expect((await put(rule({ cidrs: ['203.0.113.0/24'] }))).status).toBe(200);
    expect((await as('GET', '/api/v1/settings/sign-in-gates', OFFICE)).body.net.dashboard).toEqual({ client: { addresses: { cidrs: ['203.0.113.0/24'] } } });
  });

  it('refuses dashboard requests from elsewhere, except who am I and the recovery escape', async () => {
    const [code] = await codes();
    expect((await put(rule({ cidrs: ['203.0.113.0/24', '2001:db8:1::/48'] }))).status).toBe(200);
    expect((await as('GET', '/api/v1/credentials', OFFICE)).status).toBe(200);
    expect((await as('GET', '/api/v1/credentials', '2001:db8:1:2::5')).status).toBe(200);
    const outside = await as('GET', '/api/v1/credentials', CAFE);
    expect(outside.status).toBe(403);
    expect(outside.body).toMatchObject({ code: 'dashboard_net_not_allowed', address: CAFE });
    // No address at all (not through Cloudflare) is outside too.
    expect((await call(env, 'GET', '/api/v1/credentials', { auth: 'alice' })).body.code).toBe('dashboard_net_not_allowed');
    // Revoking is closed from outside (unlike a gate-locked session).
    expect((await as('POST', '/api/v1/revoke-all', CAFE)).body.code).toBe('dashboard_net_not_allowed');
    expect((await as('GET', '/api/v1/whoami', CAFE)).status).toBe(200);
    const status = await as('GET', '/api/v1/session', CAFE);
    expect(status.body).toMatchObject({ dashboard_net: 'denied', address: CAFE, dashboard_net_denials: expect.arrayContaining([expect.objectContaining({ address: CAFE })]) });

    // Denials: one audit row per address an hour, and a notice.
    for (let i = 0; i < 3; i++) await as('GET', '/api/v1/credentials', CAFE);
    const audit = (await as('GET', '/api/v1/audit', OFFICE)).body.items;
    expect(audit.filter(e => e.type === 'dashboard.net_denied' && e.address === CAFE)).toHaveLength(1);

    // A recovery code lets this session in for an hour, then the rule applies again.
    const recovered = await as('POST', '/api/v1/session/recover', CAFE, { body: { code } });
    expect(recovered.body).toMatchObject({ status: 'confirmed', dashboard_net: 'pass' });
    expect((await as('GET', '/api/v1/credentials', CAFE)).status).toBe(200);
    // Another session of the same account from the same place is still outside.
    expect((await call(env, 'GET', '/api/v1/credentials', from(CAFE, { auth: 'alice other' }))).body.code).toBe('dashboard_net_not_allowed');
    t += 61 * 60 * 1000;
    expect((await as('GET', '/api/v1/credentials', CAFE)).body.code).toBe('dashboard_net_not_allowed');
  });

  it('waits for the dashboard gate to widen the rule, not to narrow it', async () => {
    await codes();
    const { gate, as: phone } = await phoneGate();
    expect((await put(rule({ cidrs: ['203.0.113.0/24'] }))).status).toBe(200);
    expect((await put({ dashboard: [{ any: [gate], timeout_s: 120 }] })).status).toBe(200);
    const pending = (await as('POST', '/api/v1/session/confirm', OFFICE, { body: {} })).body;
    await phone('POST', `/api/v1/gate-requests/${pending.gate_request.id}/answer`, { gate, decision: 'allow', number: pending.gate_request.number });
    expect((await as('POST', '/api/v1/session/confirm', OFFICE, { body: {} })).body.status).toBe('confirmed');
    expect((await put(rule({ cidrs: ['203.0.113.0/25'] }))).status).toBe(200);
    const widen = await put(rule({ cidrs: ['203.0.113.0/24', '192.0.2.0/24'] }));
    expect(widen.status).toBe(202);
    await phone('POST', `/api/v1/gate-requests/${widen.body.gate_request.id}/answer`, { gate, decision: 'allow' });
    expect((await put(rule({ cidrs: ['203.0.113.0/24', '192.0.2.0/24'] }))).status).toBe(200);
  });

  it('lets a recovered session remove the rule', async () => {
    const [code] = await codes();
    expect((await put(rule({ cidrs: ['203.0.113.0/24'] }))).status).toBe(200);
    await as('POST', '/api/v1/session/recover', CAFE, { body: { code } });
    expect((await put(rule(null), CAFE)).status).toBe(200);
    expect((await as('GET', '/api/v1/credentials', CAFE)).status).toBe(200);
  });

  it('follows the address lists it names', async () => {
    await codes();
    const list = (await as('POST', '/api/v1/address-lists', OFFICE, { body: { name: 'Office', cidrs: ['203.0.113.0/24'] } })).body;
    expect((await put(rule({ lists: [{ id: list.id, uri: list.uri }] }))).status).toBe(200);
    expect((await as('GET', '/api/v1/credentials', OFFICE)).status).toBe(200);
    expect((await as('GET', '/api/v1/credentials', CAFE)).status).toBe(403);
    // A named list cannot change (or be widened) under the rule.
    expect((await as('PUT', `/api/v1/address-lists/${list.id}`, OFFICE, { body: { cidrs: ['0.0.0.0/0'] } })).body.code).toBe('address_list_in_sign_in_rule');
  });

  it('applies to a dashboard device, not to API keys', async () => {
    const key = (await as('POST', '/api/v1/keys', OFFICE, { body: { name: 'ci', scopes: ['credentials:read'] } })).body.secret;
    const device = await newDevice();
    const credential = (await enroll(env, 'alice', device, { aud: ['devicebasedauth.org'], grants: [{ actions: ['dba:session', 'dba:credentials:read'] }] })).approve.body.credential;
    await codes();
    expect((await put(rule({ cidrs: ['203.0.113.0/24'] }))).status).toBe(200);
    const byDevice = async ip => call(env, 'GET', '/api/v1/credentials', from(ip, { headers: await device.headers('GET', '/api/v1/credentials', credential) }));
    expect((await byDevice(OFFICE)).status).toBe(200);
    expect((await byDevice(CAFE)).body.code).toBe('dashboard_net_not_allowed');
    expect((await call(env, 'GET', '/api/v1/credentials', from(CAFE, { auth: `ApiKey ${key}` }))).status).toBe(200);
  });
});

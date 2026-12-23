// API keys limited to some of the account's sites (^key-one-site), and device grants that name one.
import { beforeEach, describe, expect, it } from 'vitest';
import { testEnv, call, enroll, newDevice, setFunds } from '../test-utils/env.js';
import { API_ROUTES } from './index.js';
import { AUTHENTICATED, PUBLIC, SITE_KEY_SCOPES, canAccess } from './auth/scopes.js';
import { signJws } from '../packages/verify/src/jose.js';
import { sealingKey, openSealed } from '../packages/verify/src/sealed.js';
import { rpc } from './utils/rpc.js';

const KEYS = '/api/v1/keys';
const AUTHORIZE = '/api/v1/authorize';
const TOKEN = '/api/v1/joined/event-token';
const RECEIPT = '/api/v1/joined/event-receipt';
const BIND = '/api/v1/service-circles/bind';
const STATUS = '/api/v1/service-circles/status';

let env;
// `operator` owns every site built in to the test server, so one account has several.
beforeEach(async () => { env = await testEnv(); await setFunds(env, 'operator', 5_000_000); await setFunds(env, 'alice', 5_000_000); });

const owner = (method, path, body) => call(env, method, path, { auth: 'operator', body });
const makeKey = (audiences, scopes = [...SITE_KEY_SCOPES]) => owner('POST', KEYS, { name: 'Server', scopes, ...(audiences === undefined ? {} : { audiences }) });
const asKey = secret => (method, path, body) => call(env, method, path, { headers: { Authorization: `ApiKey ${secret}` }, body });
const asLimited = async (...audiences) => asKey((await makeKey(audiences)).body.secret);
async function asDevice(grants) {
  const device = await newDevice();
  const { credential } = (await enroll(env, 'operator', device, { aud: ['devicebasedauth.org'], grants, name: 'Server' })).approve.body;
  return async (method, path, body) => call(env, method, path, { headers: await device.headers(method, path, credential), body });
}
const decision = audience => ({ credential: 'x.y.z', audience, action: `${audience.split('.')[0]}:anything` });
const event = async site => { const { privateKey } = await newDevice(); return signJws({ typ: 'dba-event+jwt', kid: 'k' }, { iss: `https://${site}`, acct: 'alice' }, privateKey); };
/** Past the gate: whatever the handler then says about these made-up requests, it is not "not yours to ask". */
const expectReached = answer => expect(answer.body.code).not.toBe('insufficient_scope');
const expectRefused = answer => expect([answer.status, answer.body.code]).toEqual([403, 'insufficient_scope']);

/** Every way to act for a site, each naming `site`. */
const requests = async site => [
  [AUTHORIZE, decision(site)], [BIND, { ...decision(site), service_circle: { mode: 'bind' } }],
  [STATUS, { account: 'alice', audience: site, binding: '00000000-0000-0000-0000-000000000000' }],
  [TOKEN, { account: 'alice', source: site }], [RECEIPT, { event: await event(site) }]
];

describe('a key limited to one site', () => {
  it('acts for that site and no other, on every route that acts for one', async () => {
    const as = await asLimited('hashbin.org');
    for (const [path, body] of await requests('hashbin.org')) expectReached(await as('POST', path, body));
    for (const [path, body] of await requests('cronly.org')) expectRefused(await as('POST', path, body));
    const charged = (await owner('GET', '/api/v1/account')).body.balance_microdollars;
    for (const [path] of await requests('cronly.org')) for (const body of [{}, { audience: ['hashbin.org'], source: ['hashbin.org'], event: 'x' }, { audience: null }, []]) expectRefused(await as('POST', path, body));
    // A refusal at the gate costs nothing.
    expect((await owner('GET', '/api/v1/account')).body.balance_microdollars).toBe(charged);
  });

  it('decides for its site as an unlimited key does', async () => {
    const as = await asLimited('hashbin.org');
    const { status, body } = await as('POST', AUTHORIZE, decision('hashbin.org'));
    expect(status).toBe(200);
    expect(body).toMatchObject({ allow: false, code: expect.any(String) });
    expect(body.balance_microdollars).toBeUndefined();
  });

  it('is refused on every other route', async () => {
    const own = new Set([AUTHORIZE, BIND, STATUS, TOKEN, RECEIPT]);
    const reached = [];
    let as; let uses = 0;
    for (const route of API_ROUTES.filter(r => r.access !== PUBLIC && !own.has(r.path))) {
      // A new key now and then, so that the request limit is not what refuses.
      if (uses++ % 40 === 0) as = await asLimited('hashbin.org');
      const answer = await as(route.method, route.path.replace(/[:*]([a-z_]+)/g, 'hashbin.org'), route.method === 'GET' ? undefined : { audience: 'hashbin.org', name: 'hashbin.org' });
      if (answer.status !== 403 || answer.body.code !== 'insufficient_scope') reached.push(`${route.method} ${route.path}`);
    }
    expect(reached).toEqual(['GET /api/v1/whoami']);
    expect((await as('GET', '/api/v1/whoami')).body).toMatchObject({ account: 'operator', audiences: ['hashbin.org'] });
    expect((await as('GET', '/api/v1/audiences?mine=1')).status).toBe(403);
  }, 30000);

  it('holds only scopes whose routes name a site', () => {
    for (const route of API_ROUTES.filter(r => SITE_KEY_SCOPES.includes(r.access))) expect(route.bodyResource ?? route.resource, `${route.method} ${route.path}`).toBeTruthy();
    // Even a stored scope that should never have been allowed reaches nothing.
    const auth = { kind: 'key', scopes: ['authorize', 'credentials:issue', 'audiences:write'], sites: ['example.com'] };
    expect(canAccess(auth, 'authorize', 'example.com')).toBe(true);
    for (const [scope, site] of [['authorize', undefined], ['authorize', 'other.example'], ['credentials:issue', 'example.com'], ['audiences:write', 'example.com']]) expect(canAccess(auth, scope, site)).toBe(false);
    expect(canAccess({ ...auth, sites: [] }, 'authorize', 'example.com')).toBe(false);
    expect(API_ROUTES.filter(r => r.siteKeys).map(r => [r.access, r.path])).toEqual([[AUTHENTICATED, '/api/v1/whoami']]);
  });
});

describe('making one', () => {
  it('takes only sites the account owns, and says which it is limited to', async () => {
    const made = await makeKey(['Hashbin.org', 'cronly.org', 'hashbin.org']);
    expect(made.body).toMatchObject({ audiences: ['hashbin.org', 'cronly.org'], scopes: [...SITE_KEY_SCOPES] });
    expect((await owner('GET', KEYS)).body.items[0].audiences).toEqual(['hashbin.org', 'cronly.org']);
    expect((await owner('GET', '/api/v1/audit')).body.items.find(e => e.key_id === made.body.id || e.detail?.key_id === made.body.id)).toBeTruthy();
    for (const wrong of [[], null, 'hashbin.org', [7], Array(9).fill('hashbin.org')]) expect((await makeKey(wrong)).body.code, JSON.stringify(wrong)).toBe('invalid_audience');
    expect((await makeKey(['not-registered.example'])).body.code).toBe('unknown_audience');
    expect((await call(env, 'POST', KEYS, { auth: 'alice', body: { scopes: ['authorize'], audiences: ['hashbin.org'] } })).body.code).toBe('forbidden');
    for (const scope of ['audiences:write', 'credentials:issue', 'account:read']) expect((await makeKey(['hashbin.org'], ['authorize', scope])).body.code).toBe('invalid_scopes');
  });

  it('refuses to hand out a key that was stored without its limit', async () => {
    const { ACCOUNTS } = env;
    // An account object still running the version before this one drops what it does not know.
    env.ACCOUNTS = { idFromName: name => ACCOUNTS.idFromName(name), get: id => ({ fetch: async request => {
      const body = await request.json();
      if (body.op === 'create-key') delete body.audiences;
      return ACCOUNTS.get(id).fetch(new Request(request.url, { method: 'POST', headers: request.headers, body: JSON.stringify(body) }));
    } }) };
    const made = await makeKey(['hashbin.org']);
    expect(made).toMatchObject({ status: 500, body: { code: 'key_not_limited' } });
    expect(JSON.stringify(made.body)).not.toContain('dbak_');
  });

  it('leaves keys without audiences as they were', async () => {
    const made = (await makeKey()).body;
    expect(made).not.toHaveProperty('audiences');
    expect(await rpc(env.ACCOUNTS, 'operator', 'list-keys')).toEqual({ items: [expect.not.objectContaining({ audiences: expect.anything() })] });
    const as = asKey(made.secret);
    for (const site of ['hashbin.org', 'cronly.org']) for (const [path, body] of await requests(site)) expectReached(await as('POST', path, body));
    expect((await as('GET', '/api/v1/whoami')).body).not.toHaveProperty('audiences');
  });

  it('is asked for by a device, and the owner reads the limit before approving', async () => {
    const as = await asDevice([{ actions: ['dba:keys:write'] }, { actions: ['dba:authorize'], resources: ['hashbin.org'] }]);
    const seal = await sealingKey();
    const ask = async (audiences, scopes = ['authorize']) => (await as('POST', '/api/v1/change-requests', { kind: 'key_create', params: { name: 'Server', scopes, ...(audiences ? { audiences } : {}), seal_to: seal.publicJwk } })).body;
    const made = await ask(['hashbin.org']);
    expect(made.summary).toContain('can act only for hashbin.org with authorize');
    expect(made.summary).not.toContain('WIDER');
    expect((await ask(['hashbin.org', 'cronly.org'])).summary).toContain('WIDER than the asker, which does not hold authorize');
    const open = await ask();
    expect(open.summary).toContain('for your whole account');
    expect(open.summary).toContain('WIDER');
    expect((await ask(['hashbin.org'], ['keys:read'])).code).toBe('invalid_scopes');

    const approved = (await owner('POST', `/api/v1/change-requests/${made.id}/approve`, { digest: made.digest })).body;
    expect(approved.result).toMatchObject({ audiences: ['hashbin.org'] });
    const { sealed_secret } = (await as('POST', `/api/v1/change-requests/${made.id}/collect`)).body;
    const withKey = asKey(await openSealed(seal.privateJwk, sealed_secret));
    expectReached(await withKey('POST', AUTHORIZE, decision('hashbin.org')));
    expectRefused(await withKey('POST', AUTHORIZE, decision('cronly.org')));
  });
});

it('holds a device whose grant names one site to that site', async () => {
  const as = await asDevice([{ actions: ['dba:authorize', 'dba:events:issue'], resources: ['hashbin.org'] }]);
  for (const [path, body] of await requests('hashbin.org')) expectReached(await as('POST', path, body));
  for (const [path, body] of await requests('cronly.org')) expectRefused(await as('POST', path, body));
  for (const [path] of await requests('hashbin.org')) expectRefused(await as('POST', path, {}));
  const any = await asDevice([{ actions: ['dba:authorize', 'dba:events:issue'] }]);
  for (const [path, body] of await requests('cronly.org')) expectReached(await any('POST', path, body));
});

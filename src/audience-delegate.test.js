// Letting another account act for a site (done/site_delegate.md, ^site-delegate).
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { testEnv, call, setFunds, funds, runAlarms, meter, settle, settleTally } from '../test-utils/env.js';
import { deviceOf, ownerOf } from '../test-utils/change-requests.js';
import { serviceCircle } from '../test-utils/service-circles.js';
import { price } from './utils/pricing.js';
import { rpc } from './utils/rpc.js';
import { DAY, MINUTE } from './utils/time.js';
import { OPERATIONS } from './utils/cost-policy.js';

const SITE = 'site.example';
const PATH = `/api/v1/audience-delegates/${SITE}`;
const START = Date.parse('2027-01-04T12:00:00Z');
const ASK_PRICE = price('audience') + 8 * price('notice');
let env; let clock; let published;
const as = (auth, method, path, body) => call(env, method, path, { auth, body });
const later = ms => { clock += ms; };
const ask = (account = 'helper', who = 'old', path = PATH) => as(who, 'POST', path, { account });
const accept = (who = 'helper', path = PATH) => as(who, 'POST', `${path}/accept`);
const end = who => as(who, 'DELETE', PATH);
const auditOf = async who => (await as(who, 'GET', '/api/v1/audit')).body.items.map(e => e.type).filter(t => t.startsWith('audience.deleg')).reverse();
/** Ask for a decision about a credential nobody can read: 200 when the caller may ask, 403 when not. */
const decide = async (who, site = SITE, action = 'site:read') => (await as(who, 'POST', '/api/v1/authorize', { credential: 'x.y.z', proof: 'x', request: { method: 'GET', url: `https://${site}/a` }, audience: site, action })).status;
/** From asked to active. */
async function active(site = SITE, owner = 'old') {
  const path = `/api/v1/audience-delegates/${site}`;
  expect((await ask('helper', owner, path)).status).toBe(200);
  expect((await accept('helper', path)).status).toBe(200);
  later(7 * DAY);
}

beforeEach(async () => {
  clock = START;
  vi.spyOn(Date, 'now').mockImplementation(() => clock);
  published = { account: 'old' };
  env = await testEnv({ DOMAIN_FETCH: async () => Response.json(published) });
  for (const who of ['old', 'helper', 'third', 'operator']) { await as(who, 'GET', '/api/v1/account'); await setFunds(env, who, 5_000_000); }
  expect((await as('old', 'POST', '/api/v1/audiences', { name: SITE, namespace: 'site', catalog: [{ action: 'site:read', description: 'Read' }] })).status).toBe(200);
});
afterEach(() => vi.restoreAllMocks());

describe('from asking to acting', () => {
  it('starts 7 days after the other account accepts, and that account then pays for what it asks', async () => {
    expect(await decide('helper')).toBe(403);
    const asked = await ask();
    expect(asked.body).toMatchObject({ name: SITE, delegate: { owner: 'old', account: 'helper', state: 'asked', expires_at: START + 7 * DAY }, cost_microdollars: ASK_PRICE });
    expect(await decide('helper')).toBe(403);
    expect((await accept()).body.delegate).toMatchObject({ state: 'waiting', since: START + 7 * DAY });
    later(7 * DAY - 1);
    expect(await decide('helper')).toBe(403);
    later(1);
    const before = [await funds(env, 'old'), await funds(env, 'helper')];
    expect(await decide('helper')).toBe(200);
    expect([await funds(env, 'old'), await funds(env, 'helper')]).toEqual([before[0], before[1] - price('decision')]);
    expect(await decide('old')).toBe(200);
    expect(await decide('third')).toBe(403);
    expect((await as('helper', 'GET', '/api/v1/audience-delegates')).body.items).toMatchObject([{ name: SITE, state: 'active' }]);
    expect((await as('third', 'GET', '/api/v1/audience-delegates')).body.items).toEqual([]);
  });

  it('is only between the two: the public record does not show it, nor does a listing', async () => {
    await active();
    expect((await call(env, 'GET', `/api/v1/audiences/${SITE}`)).body).not.toHaveProperty('delegate');
    expect(JSON.stringify((await call(env, 'GET', '/api/v1/audiences')).body)).not.toContain('helper');
  });

  it('either account ends it, and the very next request is refused', async () => {
    for (const who of ['old', 'helper']) {
      await active();
      expect(await decide('helper')).toBe(200);
      expect((await end(who)).body.delegate).toMatchObject({ state: 'stopped', ended_by: who });
      expect(await decide('helper')).toBe(403);
      expect(await decide('old')).toBe(200);
      expect((await end(who)).status).toBe(404);
      later(DAY);
    }
  });

  it('refuses what cannot be asked, and asks the same account again for nothing', async () => {
    const code = async (...args) => (await ask(...args)).body.code;
    expect(await code('old')).toBe('invalid_account');
    expect(await code('not an id')).toBe('invalid_account');
    expect(await code('helper', 'third')).toBe('forbidden');
    expect(await code('helper', 'old', '/api/v1/audience-delegates/nobody.example')).toBe('unknown_audience');
    expect((await accept()).status).toBe(404);
    await ask();
    expect((await ask()).body).toMatchObject({ delegate: { state: 'asked' }, cost_microdollars: 0 });
    expect(await code('third')).toBe('delegate_exists');
    expect((await accept('third')).status).toBe(404); expect((await accept('old')).status).toBe(404); expect((await end('third')).status).toBe(404);
    await accept();
    expect(await code('helper')).toBe('delegate_exists');
    expect(await code('third')).toBe('delegate_exists');
  });

  it('leaves a declined site alone for 7 days, a withdrawn one for a day, and forgets one nobody answered', async () => {
    await ask();
    expect((await end('helper')).body.delegate).toMatchObject({ state: 'declined' });
    later(7 * DAY - 1); expect((await ask('third')).body.code).toBe('delegate_too_soon');
    later(1); await ask();
    expect((await end('old')).body.delegate).toMatchObject({ state: 'withdrawn' });
    expect((await ask()).body.code).toBe('delegate_too_soon');
    later(DAY); await ask(); later(7 * DAY);
    expect((await accept()).status).toBe(404);
    expect((await ask('third')).body.delegate.account).toBe('third');
  });

  it('says the same about an account that does not exist, and makes none', async () => {
    expect((await ask('acct_AAAAAAAAAAAAAAAAAAAA')).body.delegate).toMatchObject({ state: 'asked' });
    expect(await env.ACCOUNTS.get('acct_AAAAAAAAAAAAAAAAAAAA').storage.get('profile')).toBeUndefined();
  });
});

describe('what it may do', () => {
  it('holds a key limited to the site, but only once it may act', async () => {
    const key = () => as('helper', 'POST', '/api/v1/keys', { name: 'Server', scopes: ['authorize'], audiences: [SITE] });
    await ask(); await accept();
    expect((await key()).body.code).toBe('forbidden');
    later(7 * DAY);
    const made = await key();
    expect(made.status).toBe(200);
    expect(await decide(`ApiKey ${made.body.secret}`)).toBe(200);
    await end('old');
    expect(await decide(`ApiKey ${made.body.secret}`)).toBe(403);
  });

  it('may use a device of its own that is limited to the site', async () => {
    await setFunds(env, 'alice', 5_000_000);
    const { as: device } = await deviceOf(env, [{ actions: ['dba:authorize'], resources: [SITE] }]);
    const asked = async site => (await device('POST', '/api/v1/authorize', { credential: 'x.y.z', proof: 'x', request: { method: 'GET', url: `https://${site}/a` }, audience: site, action: 'site:read' })).status;
    expect(await asked(SITE)).toBe(403);
    await ask('alice'); await accept('alice'); later(7 * DAY);
    const renewed = await deviceOf(env, [{ actions: ['dba:authorize'], resources: [SITE] }]);
    const again = async site => (await renewed.as('POST', '/api/v1/authorize', { credential: 'x.y.z', proof: 'x', request: { method: 'GET', url: `https://${site}/a` }, audience: site, action: 'site:read' })).status;
    expect(await again(SITE)).toBe(200);
    expect(await again('hashbin.org')).toBe(403);
    await end('alice');
    expect(await again(SITE)).toBe(403);
  });

  it('changes nothing about the site: settings, lists, usage, another delegate and a handover stay the owner\'s', async () => {
    await active();
    const refused = async (method, path, body) => { const r = await as('helper', method, path, body); return [r.status, r.body.code]; };
    expect(await refused('PATCH', `/api/v1/audiences/${SITE}`, { description: 'Mine' })).toEqual([403, 'forbidden']);
    expect(await refused('POST', `/api/v1/audiences/${SITE}/webhook-test`)).toEqual([403, 'forbidden']);
    expect(await refused('GET', `/api/v1/audiences/${SITE}/usage`)).toEqual([403, 'forbidden']);
    expect(await refused('POST', PATH, { account: 'third' })).toEqual([403, 'forbidden']);
    expect(await refused('POST', `/api/v1/audience-takeovers/${SITE}/allow`)).toEqual([404, 'not_found']);
    expect((await as('old', 'PATCH', `/api/v1/audiences/${SITE}`, { description: 'Still' })).body).toMatchObject({ description: 'Still', delegate: { account: 'helper' } });
    expect(await decide('helper')).toBe(200);
  });

  it('acts for a built-in site: decisions and event tokens', async () => {
    await active('hashbin.org', 'operator');
    expect(await decide('helper', 'hashbin.org', 'hashbin:content:write')).toBe(200);
    const token = async who => (await as(who, 'POST', '/api/v1/joined/event-token', { account: 'third', source: 'hashbin.org' })).body.code;
    expect(await token('helper')).toBe(await token('operator'));
    expect(await token('old')).toBe('forbidden');
  });

  it('binds and reads a service circle as the owner does', async () => {
    vi.restoreAllMocks();
    const fresh = await testEnv();
    for (const who of ['alice', 'bob', 'carol', 'operator', 'helper']) await setFunds(fresh, who, 5_000_000);
    const circle = await serviceCircle(fresh);
    const status = () => circle.status({}, 'helper');
    expect((await status()).status).toBe(403);
    const audience = await rpc(fresh.REGISTRY, 'global', 'get', { name: 'hashbin.org' });
    await fresh.REGISTRY.get('global').storage.put('aud:hashbin.org', { ...audience, delegate: { account: 'helper', since: Date.now() - 1 } });
    expect((await status()).body.code).not.toBe('forbidden');
  });
});

describe('a change of owner', () => {
  it('ends it, and tells the account named', async () => {
    await active(); await runAlarms(env);
    const prove = async () => { published = (await as('third', 'POST', `/api/v1/audiences/${SITE}/domain-proof`)).body.document; };
    const take = async () => { await prove(); return (await as('third', 'POST', `/api/v1/audience-takeovers/${SITE}`)).body; };
    await take(); await as('old', 'POST', `/api/v1/audience-takeovers/${SITE}/allow`);
    const moved = await take();
    expect(moved).toMatchObject({ outcome: 'moved', audience: { owner: 'third' } });
    expect(moved.audience).not.toHaveProperty('delegate');
    expect(await decide('helper')).toBe(403);
    expect((await as('helper', 'GET', '/api/v1/audience-delegates')).body.items).toEqual([]);
    expect((await auditOf('helper')).sort()).toEqual(['audience.delegate_accepted', 'audience.delegate_ended', 'audience.delegate_started', 'audience.delegation_offered']);
    expect((await ask('helper', 'third')).status).toBe(200);
  });
});

describe('both accounts hear of it', () => {
  const subjects = async who => { const { storage } = env.ACCOUNTS.get(who); const rows = await storage.list({ prefix: 'mailq:' }); for (const k of rows.keys()) await storage.delete(k); return [...rows.values()].map(m => m.subject); };
  beforeEach(async () => {
    Object.assign(env, { EMAIL_PROVIDER: 'ses', SES_REGION: 'us-east-1', SES_ACCESS_KEY_ID: 'AKIDTEST', SES_SECRET_ACCESS_KEY: 'secret', EMAIL_FROM: 'dba <security@devicebasedauth.org>' });
    for (const who of ['old', 'helper']) { await rpc(env.ACCOUNTS, who, 'init', { account: who, email: `${who}@example.org` }); await subjects(who); }
  });
  const both = async () => ({ old: await subjects('old'), helper: await subjects('helper') });

  it('once each when it is asked for, accepted, started and ended, paid by the owner alone', async () => {
    const spent = (await funds(env, 'helper'));
    await ask();
    expect(await both()).toEqual({ old: [`You asked helper to act for ${SITE}`], helper: [`You are asked to act for ${SITE}`] });
    await accept();
    expect(await both()).toEqual({ old: [`helper may soon act for ${SITE}`], helper: [`You accepted to act for ${SITE}`] });
    later(7 * DAY); await runAlarms(env);
    const started = await both(); await runAlarms(env);
    expect(started).toEqual({ old: [`helper may now act for ${SITE}`], helper: [`Your account may now act for ${SITE}`] });
    expect(await both()).toEqual({ old: [], helper: [] });
    expect(await funds(env, 'helper')).toEqual(spent);
    await end('helper');
    expect(await both()).toEqual({ old: [`helper does not act for ${SITE}`], helper: [`Your account no longer acts for ${SITE}`] });
  });

  it('the owner even with emails off; the other account only as it chose', async () => {
    for (const who of ['old', 'helper']) await as(who, 'PATCH', '/api/v1/account/settings', { security_email: 'off' });
    await both(); await ask();
    expect(await both()).toEqual({ old: [`You asked helper to act for ${SITE}`], helper: [] });
  });

  it('not that it started when it ended before then, also if nobody could say so', async () => {
    await ask(); await accept(); await both();
    await rpc(env.REGISTRY, 'global', 'delegate-end', { name: SITE, account: 'old' });
    later(7 * DAY); await runAlarms(env);
    expect(await both()).toEqual({ old: [], helper: [] });
    expect((await env.ACCOUNTS.get('old').storage.get('profile')).delegate_starts).toBeUndefined();
  });
});

describe('a device', () => {
  it('asks its owner to name the account, and to accept', async () => {
    await setFunds(env, 'alice', 5_000_000); published = { account: 'alice' };
    await as('alice', 'POST', '/api/v1/audiences', { name: 'mine.example', namespace: 'mine', catalog: [{ action: 'mine:read', description: 'Read' }] });
    const { as: device } = await deviceOf(env, [{ actions: ['dba:audiences:read', 'dba:audiences:write'] }]);
    const mine = '/api/v1/audience-delegates/mine.example';
    expect((await device('POST', mine, { account: 'helper' })).body).toMatchObject({ code: 'reverification_required', change_request: { kind: 'audience_delegate' } });
    const change = async (kind, params) => (await device('POST', '/api/v1/change-requests', { kind, params })).body;
    const naming = await change('audience_delegate', { audience: 'mine.example', account: 'helper' });
    expect(naming.summary).toContain('Ask the account helper to act for mine.example');
    later(MINUTE);
    expect((await ownerOf(env).approve(naming)).body).toMatchObject({ status: 'applied', result: { account: 'helper', state: 'asked', cost_microdollars: ASK_PRICE } });
    expect((await change('audience_delegate', { audience: 'mine.example', account: 'helper' })).code).toBe('already_done');

    expect((await change('audience_delegate_accept', { audience: SITE })).code).toBe('not_found');
    await ask('alice');
    expect((await device('POST', `${PATH}/accept`)).body).toMatchObject({ code: 'reverification_required', change_request: { kind: 'audience_delegate_accept' } });
    const accepting = await change('audience_delegate_accept', { audience: SITE });
    expect(accepting.summary).toContain('which the account old owns');
    later(MINUTE);
    expect((await ownerOf(env).approve(accepting)).body).toMatchObject({ status: 'applied', result: { audience: SITE, state: 'waiting', since: clock + 7 * DAY } });
  });
});

describe('what it costs', () => {
  const sum = (ops, key) => ops.reduce((n, op) => n + OPERATIONS[op][key], 0);
  it('is covered by the price quoted, and a decision by the account named by the decision price', async () => {
    expect((await call(env, 'POST', `${PATH}?dry_run=1`, { auth: 'old', body: { account: 'helper' } })).body.price_microdollars).toBe(ASK_PRICE);
    const m = meter(env); await settleTally(env); m.reset();
    await ask(); await accept(); later(7 * DAY); await runAlarms(env); await end('old'); await settle(env);
    const got = m.read(); const paid = ['audience', ...Array(8).fill('notice')];
    expect(got.doRequests, got.ops.join(' ')).toBeLessThanOrEqual(sum(paid, 'doRequests'));
    expect(got.rowWrites).toBeLessThanOrEqual(sum(paid, 'rowWrites'));
    later(DAY); await active(); await decide('helper'); await settleTally(env); m.reset();
    await decide('helper');
    expect(m.read().doRequests).toBeLessThanOrEqual(OPERATIONS.decision.doRequests);
  });
});

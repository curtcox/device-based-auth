// Taking a site over from the account that registered it (todo/owner_requests.md, ^audience-reclaim).
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { testEnv, call, setFunds, funds, runAlarms, enroll, newDevice, meter, settleTally } from '../test-utils/env.js';
import { deviceOf, ownerOf } from '../test-utils/change-requests.js';
import { price } from './utils/pricing.js';
import { rpc } from './utils/rpc.js';
import { DAY, MINUTE } from './utils/time.js';
import { OPERATIONS } from './utils/cost-policy.js';

const SITE = 'site.example';
const PATH = `/api/v1/audience-takeovers/${SITE}`;
const START = Date.parse('2027-01-04T12:00:00Z');
const RECORD = {
  name: SITE, namespace: 'site', description: 'A site', catalog: [{ action: 'site:read', description: 'Read' }],
  redirect_uris: [`https://${SITE}/cb`, `https://app.${SITE}/cb`, 'https://old-owner.example/cb'],
  revocation_webhook: `https://${SITE}/hook`, grantable_by: ['acct_AAAAAAAAAAAAAAAAAAAA']
};
let env; let published; let clock;
const as = (auth, method, path, body) => call(env, method, path, { auth, body });
const prove = async who => { published = (await as(who, 'POST', `/api/v1/audiences/${SITE}/domain-proof`)).body.document; };
const take = who => as(who, 'POST', PATH);
/** A new proof, then the call: what a person does each time. */
const ask = async who => { await prove(who); return take(who); };
const later = ms => { clock += ms; };
const record = async () => rpc(env.REGISTRY, 'global', 'get', { name: SITE });
const requests = async who => (await as(who, 'GET', '/api/v1/account')).body.audience_takeovers;
const auditOf = async who => (await as(who, 'GET', '/api/v1/audit')).body.items.map(e => e.type);
const issue = async (who, aud, actions) => (await enroll(env, who, await newDevice(), { aud, grants: [{ actions }] })).approve.body;
const stateOf = async (who, cid) => (await as(who, 'GET', `/api/v1/credentials/${cid}`)).body.state;

beforeEach(async () => {
  clock = START;
  vi.spyOn(Date, 'now').mockImplementation(() => clock);
  published = { account: 'old' };
  env = await testEnv({ DOMAIN_FETCH: async () => published ? Response.json(published) : new Response(null, { status: 404 }) });
  for (const who of ['old', 'new', 'third']) await setFunds(env, who, 5_000_000);
  const { grantable_by, ...body } = RECORD;
  const made = await as('old', 'POST', '/api/v1/audiences', { ...body, grantable_by });
  expect(made.status, JSON.stringify(made.body)).toBe(200);
});
afterEach(() => vi.restoreAllMocks());

describe('asking', () => {
  it('needs a current proof naming the new account, and tells the owner before the wait starts', async () => {
    expect((await take('new')).body).toMatchObject({ outcome: 'unproven', reason: 'account_mismatch', cost_microdollars: price('read') });
    published = { account: 'new' }; // the registration's older, undated form is not enough
    expect((await take('new')).body).toMatchObject({ outcome: 'unproven', reason: 'invalid_document' });
    expect(await requests('old')).toBeUndefined();
    const { body } = await ask('new');
    expect(body).toMatchObject({ outcome: 'waiting', takeover: { from: 'old', to: 'new', state: 'waiting', due_at: START + 7 * DAY, expires_at: START + 14 * DAY }, cost_microdollars: price('read') + price('audience') + 3 * price('notice') });
    expect(await requests('old')).toEqual([{ audience: SITE, to: 'new', requested_at: START, due_at: START + 7 * DAY, expires_at: START + 14 * DAY }]);
    expect(await auditOf('old')).toContain('audience.takeover_requested');
    expect((await record()).owner).toBe('old');
  });

  it('costs nothing to ask again while waiting, and quotes the most a call can cost', async () => {
    expect((await call(env, 'POST', `${PATH}?dry_run=1`, { auth: 'new' })).body.price_microdollars).toBe(price('read') + price('audience') + 3 * price('notice'));
    await ask('new');
    const before = await funds(env, 'new');
    later(7 * DAY - 1);
    expect((await take('new')).body).toMatchObject({ outcome: 'waiting', cost_microdollars: 0 });
    expect(await funds(env, 'new')).toEqual(before);
  });

  it('refuses sites that cannot be asked for', async () => {
    const code = async (who, name = SITE) => (await as(who, 'POST', `/api/v1/audience-takeovers/${name}`)).body.code;
    expect(await code('old')).toBe('already_yours');
    expect(await code('new', 'unregistered.example')).toBe('unknown_audience');
    expect(await code('new', 'hashbin.org')).toBe('takeover_refused');
    await ask('new');
    expect(await code('third')).toBe('takeover_pending');
  });
});

describe('the owner', () => {
  it('still sees the running request when another one loses the race to start', async () => {
    const { document } = (await as('third', 'POST', `/api/v1/audiences/${SITE}/domain-proof`)).body;
    await prove('new'); const first = published;
    let raced = false;
    env.DOMAIN_FETCH = async () => {
      if (raced) return Response.json(first);
      raced = true; // third is past the first check; new asks and starts before third's proof is read
      expect((await take('new')).body.outcome).toBe('waiting');
      return Response.json(document);
    };
    expect((await take('third')).body.code).toBe('takeover_pending');
    expect(await requests('old')).toMatchObject([{ audience: SITE, to: 'new' }]);
  });

  it('ends it by refusing, and nobody can ask again for 7 days', async () => {
    await ask('new');
    expect((await as('third', 'DELETE', PATH)).status).toBe(404);
    expect((await as('old', 'DELETE', PATH)).body.takeover).toMatchObject({ state: 'refused', again_at: START + 7 * DAY });
    expect(await requests('old')).toBeUndefined();
    expect((await as('new', 'GET', '/api/v1/audience-takeovers')).body.items).toMatchObject([{ name: SITE, state: 'refused' }]);
    later(7 * DAY - 1);
    expect((await ask('new')).body.code).toBe('takeover_too_soon');
    expect((await ask('third')).body.code).toBe('takeover_too_soon');
    later(1);
    expect((await ask('new')).body.takeover.due_at).toBe(clock + 7 * DAY);
  });

  it('is emailed at once, a day before the end and when it moves, even with no balance and emails off', async () => {
    const mail = [];
    Object.assign(env, { EMAIL_PROVIDER: 'ses', SES_REGION: 'us-east-1', SES_ACCESS_KEY_ID: 'AKIDTEST', SES_SECRET_ACCESS_KEY: 'secret', EMAIL_FROM: 'dba <security@devicebasedauth.org>' });
    await rpc(env.ACCOUNTS, 'old', 'init', { account: 'old', email: 'old@example.org' });
    await as('old', 'PATCH', '/api/v1/account/settings', { security_email: 'off' });
    await setFunds(env, 'old', 0);
    const { storage } = env.ACCOUNTS.get('old');
    for (const k of (await storage.list({ prefix: 'mailq:' })).keys()) await storage.delete(k); // “emails turned off” itself
    const queued = async () => { for (const [k, m] of await storage.list({ prefix: 'mailq:' })) { mail.push(m.subject); await storage.delete(k); } };
    await ask('new'); await queued();
    later(6 * DAY); await env.ACCOUNTS.get('old').checkTakeovers(clock); await queued();
    later(DAY); await ask('new'); await queued();
    const asks = `Another account asks to take over ${SITE}`;
    expect(mail).toEqual([asks, asks, `${SITE} now belongs to another account`]);
  });

  it('is reminded once, and an unfinished request is forgotten', async () => {
    await ask('new');
    later(6 * DAY); await runAlarms(env);
    const profile = async () => (await env.ACCOUNTS.get('old').storage.get('profile')).takeovers?.[SITE];
    expect((await profile()).reminded).toBe(true);
    later(8 * DAY); await runAlarms(env);
    expect(await profile()).toBeUndefined();
    expect((await ask('third')).body.outcome).toBe('waiting');
  });

  it('may hand it over at once; a device asks its owner to', async () => {
    env = await testEnv({ DOMAIN_FETCH: async () => Response.json(published) });
    await setFunds(env, 'alice', 5_000_000); await setFunds(env, 'new', 5_000_000);
    published = { account: 'alice' };
    const { grantable_by: _g, ...body } = RECORD;
    await as('alice', 'POST', '/api/v1/audiences', body);
    const { as: device } = await deviceOf(env, [{ actions: ['dba:audiences:read', 'dba:audiences:write'], resources: [SITE] }]);
    const handover = () => device('POST', '/api/v1/change-requests', { kind: 'audience_handover', params: { audience: SITE } });
    expect((await handover()).body.code).toBe('not_found');
    await ask('new');
    expect((await device('POST', `${PATH}/allow`)).body).toMatchObject({ code: 'reverification_required', change_request: { kind: 'audience_handover' } });
    expect((await as('new', 'POST', `${PATH}/allow`)).status).toBe(404);
    const { body: asked } = await handover();
    expect(asked.summary).toContain('to the account new');
    later(MINUTE);
    expect((await ownerOf(env).approve(asked)).body).toMatchObject({ status: 'applied', result: { state: 'ready' } });
    expect((await handover()).body.code).toBe('already_done');
    expect((await ask('new')).body.outcome).toBe('moved');
  });
});

describe('taking it', () => {
  it('needs a new proof after the wait, then moves the site without what the old owner could still use', async () => {
    await as('old', 'PATCH', `/api/v1/audiences/${SITE}`, { account_events: true, grantable_by: 'any' });
    const forSite = await issue('old', [SITE], ['site:read']);
    const elsewhere = await issue('old', ['hashbin.org'], ['hashbin:content:write']);
    const others = await issue('third', [SITE], ['site:read']);
    await as('old', 'PATCH', `/api/v1/audiences/${SITE}`, { grantable_by: RECORD.grantable_by });
    await ask('new');
    later(7 * DAY);
    expect((await take('new')).body).toMatchObject({ outcome: 'unproven', reason: 'invalid_or_expired_challenge', takeover: { state: 'ready' } });
    const { body } = await ask('new');
    expect(body).toMatchObject({ outcome: 'moved', audience: { name: SITE, namespace: 'site', owner: 'new' }, cost_microdollars: price('read') + price('audience') });
    const now = await record();
    expect(now).toMatchObject({ owner: 'new', catalog: [{ action: 'site:read' }], grantable_by: 'owner', redirect_uris: RECORD.redirect_uris.slice(0, 2) });
    expect(now).not.toHaveProperty('revocation_webhook'); expect(now).not.toHaveProperty('account_events');
    expect(await Promise.all([stateOf('old', forSite.cid), stateOf('old', elsewhere.cid), stateOf('third', others.cid)])).toEqual(['revoked', 'active', 'active']);
    expect(await env.ACCOUNTS.get('old').storage.get('acctev')).toBeUndefined();
    expect(await requests('old')).toBeUndefined();
    expect(await auditOf('old')).toContain('audience.taken_over');
    expect((await as('old', 'PATCH', `/api/v1/audiences/${SITE}`, { description: 'x' })).status).toBe(403);
    expect((await as('new', 'PATCH', `/api/v1/audiences/${SITE}`, { description: 'Mine' })).body.description).toBe('Mine');
  });

  it('clears the old account from its alarm when the call that tells it never arrives', async () => {
    await as('old', 'PATCH', `/api/v1/audiences/${SITE}`, { grantable_by: 'any' });
    const { cid } = await issue('old', [SITE], ['site:read']);
    await ask('new'); later(7 * DAY); await prove('new');
    await rpc(env.ACCOUNTS, 'old', 'audience-takeover-closing', { audience: SITE });
    await rpc(env.REGISTRY, 'global', 'takeover-move', { name: SITE, account: 'new' });
    expect(await stateOf('old', cid)).toBe('active');
    later(10 * MINUTE); await runAlarms(env);
    expect(await stateOf('old', cid)).toBe('revoked');
    expect(await requests('old')).toBeUndefined();
  });

  it('can be withdrawn, and asked for again a day after it was made', async () => {
    await ask('new');
    expect((await as('new', 'DELETE', PATH)).body.takeover).toMatchObject({ state: 'withdrawn', again_at: START + DAY });
    expect(await requests('old')).toBeUndefined();
    expect((await ask('new')).body.code).toBe('takeover_too_soon');
  });
});

describe('what it costs', () => {
  const sum = (ops, key) => ops.reduce((n, op) => n + OPERATIONS[op][key], 0);
  /** One step, measured the day after a check, so its first charge also flushes that day's aggregate. */
  const measured = async outcome => {
    const m = meter(env);
    await prove('new'); await as('new', 'POST', `/api/v1/audiences/${SITE}/domain-proof/verify`);
    later(DAY); await settleTally(env); await prove('new'); m.reset();
    expect((await take('new')).body.outcome).toBe(outcome);
    return m.read();
  };
  // Beside what is measured: an alarm wake-up, and the audit, ledger and receipt rows' later deletes.
  const within = (got, ops) => {
    expect(got.doRequests + 1, got.ops.join(' ')).toBeLessThanOrEqual(sum(ops, 'doRequests'));
    expect(got.rowWrites + 6).toBeLessThanOrEqual(sum(ops, 'rowWrites'));
  };

  it('is covered by the prices charged: two notices when it starts, the third when it moves', async () => {
    within(await measured('waiting'), ['read', 'audience', 'notice', 'notice']);
    await as('old', 'POST', `${PATH}/allow`);
    within(await measured('moved'), ['read', 'audience', 'notice']);
  });
});

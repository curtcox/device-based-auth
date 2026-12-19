// Registering and updating a site from the setup file it publishes (spec/audience-setup.md, ^audience-setup).
import { expect, it, vi } from 'vitest';
import { testEnv, call, enroll, newDevice } from '../test-utils/env.js';
import { FIRST_PARTY } from './services/first-party.js';
import { price } from './utils/pricing.js';

const NAME = 'app.example.org';
const audience = (extra = {}) => ({
  namespace: 'acme', description: 'Acme',
  catalog: [{ action: 'acme:session', description: 'Sign in' }, { action: 'acme:read', description: 'Read' }],
  redirect_uris: [`https://${NAME}/callback`], revocation_webhook: `https://${NAME}/dba/events`, ...extra
});
const setupFile = (extra = {}) => ({ format: 'dba-audience/1', hostname: NAME, accounts: ['alice'], link_url: `https://${NAME}/account`, audience: audience(), ...extra });

async function setup(initial = setupFile()) {
  const site = { file: initial };
  const fetcher = vi.fn(async () => typeof site.file === 'function' ? site.file() : site.file ? Response.json(site.file) : new Response('', { status: 404 }));
  const env = await testEnv({ DOMAIN_FETCH: fetcher });
  for (const auth of ['alice', 'bob', 'operator']) await call(env, 'POST', '/api/v1/dev/deposit', { auth, body: { amount_microdollars: 1_000_000 } });
  const run = (auth, body = {}, name = NAME) => call(env, 'POST', `/api/v1/audiences/${name}/setup`, { auth, body });
  const read = async (name = NAME) => (await call(env, 'GET', `/api/v1/audiences/${name}`)).body;
  return { env, site, fetcher, run, read };
}

it('registers a site that names the account, from its domain alone', async () => {
  const { env, fetcher, run, read } = await setup();
  const before = (await call(env, 'GET', '/api/v1/account', { auth: 'alice' })).body.balance_microdollars;
  const preview = (await run('alice', { preview: true })).body;
  expect(preview).toMatchObject({ outcome: 'ready', audience: { namespace: 'acme' }, cost_microdollars: price('read') });
  expect((await read()).code).toBe('unknown_audience');

  const made = (await run('alice')).body;
  expect(made).toMatchObject({ outcome: 'registered', audience: { name: NAME, owner: 'alice', verified: true, revocation_webhook: `https://${NAME}/dba/events` }, cost_microdollars: price('read') + price('audience') });
  expect(before - made.balance_microdollars).toBe(2 * price('read') + price('audience'));
  expect(fetcher).toHaveBeenLastCalledWith(`https://${NAME}/.well-known/dba-audience.json`, expect.objectContaining({ redirect: 'manual' }));
  expect(await read()).toMatchObject({ owner: 'alice', redirect_uris: [`https://${NAME}/callback`] });
  expect((await run('alice')).body).toMatchObject({ outcome: 'current', cost_microdollars: price('read') });
});

it('refuses an account the site does not name, and points other accounts to the site', async () => {
  const { run, read, site } = await setup();
  expect((await run('bob')).body).toMatchObject({ outcome: 'account_not_listed', account: 'bob' });
  expect((await read()).code).toBe('unknown_audience');
  await run('alice');
  expect((await run('bob')).body).toMatchObject({ outcome: 'registered_elsewhere', link_url: `https://${NAME}/account` });
  // Naming another account later does not hand over an audience that is registered.
  site.file = setupFile({ accounts: ['bob'], audience: audience({ description: 'Taken' }) });
  expect((await run('bob')).body.outcome).toBe('registered_elsewhere');
  expect(await read()).toMatchObject({ owner: 'alice', description: 'Acme' });
  for (const link_url of ['https://evil.example/x', 'javascript:alert(1)', `https://${NAME}.evil.example/`, 7]) {
    site.file = setupFile({ link_url });
    expect((await run('bob')).body.link_url).toBeNull();
  }
});

it('shows the owner what differs and applies exactly what was shown', async () => {
  const { env, run, read, site } = await setup();
  await run('alice');
  await call(env, 'PATCH', `/api/v1/audiences/${NAME}`, { auth: 'alice', body: { catalog: audience().catalog.map(e => e.action === 'acme:read' ? { ...e, gates: { require: true } } : e) } });
  // The order of actions is not a difference, nor is a gate the owner set that the file does not mention.
  site.file = setupFile({ audience: audience({ catalog: [...audience().catalog].reverse() }) });
  expect((await run('alice')).body.outcome).toBe('current');

  const write = { action: 'acme:write', description: 'Write' };
  site.file = setupFile({ audience: audience({ description: 'Acme 2', catalog: [audience().catalog[1], write] }) });
  const shown = (await run('alice')).body;
  expect(shown).toMatchObject({ outcome: 'review', cost_microdollars: price('read'), changes: { description: { from: 'Acme', to: 'Acme 2' }, catalog: { added: [write], removed: [{ action: 'acme:session' }], changed: [] } } });
  expect((await read()).description).toBe('Acme');

  // Swapped after the review: the digest no longer matches, so nothing is applied.
  site.file = setupFile({ audience: audience({ description: 'Acme 2', catalog: [audience().catalog[1], write], redirect_uris: ['https://evil.example/callback'] }) });
  const swapped = (await run('alice', { digest: shown.digest })).body;
  expect(swapped.outcome).toBe('review');
  expect((await read()).redirect_uris).toEqual([`https://${NAME}/callback`]);

  const updated = (await run('alice', { digest: swapped.digest })).body;
  expect(updated).toMatchObject({ outcome: 'updated', cost_microdollars: price('read') + price('audience') });
  expect((await read()).catalog).toEqual([{ action: 'acme:read', description: 'Read', gates: { require: true } }, write]);
  site.file = setupFile({ audience: audience({ namespace: 'other' }) });
  expect((await run('alice')).body).toMatchObject({ outcome: 'unsupported', reason: 'namespace_changed' });
});

it('says why a site cannot be set up, having registered nothing', async () => {
  const { run, read, site } = await setup(null);
  expect((await run('alice')).body).toMatchObject({ outcome: 'unsupported', reason: 'missing' });
  for (const [file, reason] of [
    [() => Response.redirect('https://other.example/', 302), 'http_error'],
    [() => new Response('<!doctype html>'), 'invalid_document'],
    [() => new Response('x'.repeat(70000)), 'invalid_document'],
    [setupFile({ format: 'dba-audience/2' }), 'invalid_document'],
    [setupFile({ hostname: 'other.example.org' }), 'invalid_document'],
    [setupFile({ accounts: 'alice' }), 'invalid_document'],
    [setupFile({ owner: 'alice' }), 'invalid_document'],
    [setupFile({ audience: audience({ first_party: true }) }), 'invalid_document'],
    [setupFile({ audience: audience({ catalog: [{ action: 'dba:session' }] }) }), 'invalid_document'],
    [setupFile({ audience: audience({ revocation_webhook: 'https://evil.example/hook' }) }), 'invalid_document']
  ]) {
    site.file = file;
    expect((await run('alice')).body, JSON.stringify(file)).toMatchObject({ outcome: 'unsupported', reason });
  }
  expect((await read()).code).toBe('unknown_audience');
});

it('updates a first-party site for its owner without losing service actions', async () => {
  const name = 'hashbin.org';
  const site = FIRST_PARTY.find(s => s.name === name);
  const wanted = extra => ({ format: 'dba-audience/1', hostname: name, accounts: ['operator'], audience: { namespace: 'hashbin', description: site.description, catalog: site.catalog.map(({ action, description }) => ({ action, description })), redirect_uris: site.redirect_uris, ...extra } });
  const { run, read, site: published } = await setup(wanted());
  expect((await run('operator', {}, name)).body.outcome).toBe('current');
  published.file = wanted({ description: 'HashBin 2', catalog: [...wanted().audience.catalog, { action: 'hashbin:new', description: 'New' }] });
  const { digest } = (await run('operator', {}, name)).body;
  expect((await run('operator', { digest }, name)).body.outcome).toBe('updated');
  const after = await read(name);
  expect(after).toMatchObject({ first_party: true, description: 'HashBin 2', summary_url: site.summary_url });
  expect(after.catalog.filter(e => e.service).map(e => e.action).sort()).toEqual(['hashbin:balance:read', 'hashbin:transactions:read']);
  // Without a link_url in the file, DBA knows where its own sites link accounts.
  expect((await run('alice', {}, name)).body).toMatchObject({ outcome: 'registered_elsewhere', link_url: 'https://hashbin.org/account#dba' });
});

it('keeps a device to the audience its grant names, quotes the whole price, and charges before fetching', async () => {
  const { env, fetcher } = await setup();
  const device = await newDevice();
  const { approve } = await enroll(env, 'alice', device, { aud: ['devicebasedauth.org'], grants: [{ actions: ['dba:audiences:write'], resources: [NAME] }] });
  const path = name => `/api/v1/audiences/${name}/setup`;
  const post = async (name, query = '') => call(env, 'POST', path(name) + query, { headers: await device.headers('POST', path(name) + query, approve.body.credential), body: {} });
  expect((await post('other.example.org')).body.code).toBe('insufficient_scope');
  expect((await post(NAME, '?dry_run=1')).body.price_microdollars).toBe(price('read') + price('audience'));
  expect((await call(env, 'POST', path(NAME), { auth: 'nobody', body: {} })).status).toBe(402);
  expect(fetcher).not.toHaveBeenCalled();
  expect((await post(NAME)).body.outcome).toBe('registered');
});

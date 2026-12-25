import { expect, it, vi } from 'vitest';
import { audiencesCommand } from './commands/audiences.js';
import { cliDevice } from '../../test-utils/change-requests.js';
import { call, setFunds } from '../../test-utils/env.js';

// `dba audiences delegate` (^site-delegate), as a device of alice's.
const cli = cliDevice(['dba:audiences:read', 'dba:audiences:write']);
const SITE = 'site.example';
const PATH = `/api/v1/audience-delegates/${SITE}`;
const run = (domain, options = {}) => audiencesCommand(cli.profile, { options: { wait: '30', ...options }, positionals: ['delegate', ...(domain ? [domain] : [])] });
const as = (auth, method, path, body) => call(cli.env, method, path, { auth, body });
const register = async who => {
  await setFunds(cli.env, who, 2_000_000);
  cli.env.DOMAIN_FETCH = async () => Response.json({ account: who });
  expect((await as(who, 'POST', '/api/v1/audiences', { name: SITE, namespace: 'site', catalog: [{ action: 'site:read', description: 'Read' }] })).status).toBe(200);
};
const approved = async (domain, options) => {
  const asking = run(domain, options);
  await vi.waitFor(async () => expect(await cli.waiting()).toHaveLength(1));
  await cli.approve((await cli.waiting())[0]);
  return asking;
};

it('names an account with the owner\'s approval, lists it, and ends it alone', async () => {
  await register('alice');
  expect(await run()).toBe(0);
  expect(cli.printed()).toContain('No account was named to act for a site.');
  expect(await approved('Site.Example', { account: 'helper' })).toBe(0);
  expect(await run()).toBe(0);
  expect(cli.printed()).toContain(`${SITE}: alice named helper; asked; it can accept until`);
  await as('helper', 'POST', `${PATH}/accept`);
  expect(await run()).toBe(0);
  expect(cli.printed()).toContain('accepted; it may act from');
  expect(await run(SITE, { end: true })).toBe(0);
  expect(cli.printed()).toContain('stopped; an account can be named again from');
}, 20000);

it('accepts for its own account with the owner\'s approval', async () => {
  await register('old');
  await as('old', 'POST', PATH, { account: 'alice' });
  expect(await approved(SITE, { accept: true })).toBe(0);
  expect((await as('alice', 'GET', '/api/v1/audience-delegates')).body.items).toMatchObject([{ name: SITE, account: 'alice', state: 'waiting' }]);
}, 20000);

it('takes one thing to do for a site, and none without one', async () => {
  for (const [domain, options] of [[SITE, {}], [SITE, { accept: true, end: true }], [undefined, { end: true }]]) await expect(run(domain, options)).rejects.toThrow(/Usage/);
});

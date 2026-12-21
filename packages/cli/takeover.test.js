import { expect, it, vi } from 'vitest';
import { audiencesCommand } from './commands/audiences.js';
import { cliDevice } from '../../test-utils/change-requests.js';
import { call, setFunds } from '../../test-utils/env.js';

// `dba audiences takeover` (^audience-reclaim), as a device of alice's.
const cli = cliDevice(['dba:audiences:read', 'dba:audiences:write']);
const SITE = 'site.example';
const run = (domain, options = {}) => audiencesCommand(cli.profile, { options: { wait: '30', ...options }, positionals: ['takeover', ...(domain ? [domain] : [])] });
const as = (auth, method, path, body) => call(cli.env, method, path, { auth, body });
const register = async who => {
  await setFunds(cli.env, who, 2_000_000);
  cli.env.DOMAIN_FETCH = async () => Response.json({ account: who });
  expect((await as(who, 'POST', '/api/v1/audiences', { name: SITE, namespace: 'site', catalog: [{ action: 'site:read', description: 'Read' }] })).status).toBe(200);
};
const prove = async who => { const { document } = (await as(who, 'POST', `/api/v1/audiences/${SITE}/domain-proof`)).body; cli.env.DOMAIN_FETCH = async () => Response.json(document); };

it('prints the proof to publish, asks, lists and withdraws', async () => {
  await register('old');
  expect(await run(SITE)).toBe(3);
  expect(cli.printed()).toContain(`Publish this as JSON at https://${SITE}/.well-known/devicebasedauth.json`);
  await prove('alice');
  expect(await run('Site.Example')).toBe(3);
  expect(cli.printed()).toContain(`The owner of ${SITE} was told and may refuse.`);
  expect(await run()).toBe(0);
  expect(cli.printed()).toContain(`${SITE}: alice asks to take it from old; waits until`);
  await as('old', 'POST', `/api/v1/audience-takeovers/${SITE}/allow`);
  await prove('alice');
  expect(await run(SITE)).toBe(0);
  expect(cli.printed()).toContain(`${SITE} now belongs to this account`);
}, 20000);

it('hands a site over with the owner\'s approval, or refuses alone', async () => {
  await register('alice');
  await setFunds(cli.env, 'new', 2_000_000); await prove('new');
  await as('new', 'POST', `/api/v1/audience-takeovers/${SITE}`);
  const asking = run(SITE, { allow: true });
  await vi.waitFor(async () => expect(await cli.waiting()).toHaveLength(1));
  await cli.approve((await cli.waiting())[0]);
  expect(await asking).toBe(0);
  expect(await run(SITE, { end: true })).toBe(0);
  expect(cli.printed()).toContain('refused; it can be asked for again from');
  await expect(run(undefined, { end: true })).rejects.toThrow(/Usage/);
}, 20000);

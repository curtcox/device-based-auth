import { expect, it, vi } from 'vitest';
import { balances } from './commands/balances.js';
import { cliDevice } from '../../test-utils/change-requests.js';
import { joinedSummary } from '../../test-utils/joined.js';

// `dba balances` from a device (^joined-share-requests): only sharing asks the owner.
const cli = cliDevice(['dba:joined:read', 'dba:joined:write']);
const run = (positionals = [], options = {}) => balances(cli.profile, { options: { wait: '30', ...options }, positionals });

it('asks to share, reads, sets alerts and stops', async () => {
  cli.env.JOINED_FETCH = async url => new URL(url).hostname === 'cronly.org' ? Response.json({ code: 'account_not_linked' }, { status: 403 }) : Response.json(joinedSummary(new URL(url).hostname));
  const asking = run(['share', 'hashbin.org', 'cronly.org']);
  await vi.waitFor(async () => expect(await cli.waiting()).toHaveLength(1));
  await cli.approve((await cli.waiting())[0]);
  expect(await asking).toBe(0);
  expect(await run()).toBe(0);
  expect(cli.printed()).toMatch(/hashbin\.org +\d+\.\d{6} USD/);
  expect(cli.printed()).toMatch(/cronly\.org +account_not_linked: link your account at https:\/\/cronly\.org\//);
  expect(await run(['alert', 'hashbin.org=500000'])).toBe(0);
  expect((await cli.owner('GET', '/api/v1/joined')).body.thresholds).toEqual({ 'hashbin.org': 500000 });
  expect(await run(['alert'])).toBe(0);
  expect(cli.printed()).toContain('Alerts are off.');
  expect(await run(['stop'], { json: true })).toBe(0);
  expect((await cli.owner('GET', '/api/v1/joined')).body.state).toBe('off');
}, 20000);

it('explains what it cannot read', async () => {
  await expect(run(['share'])).rejects.toThrow(/Usage/);
  await expect(run(['toString'])).rejects.toThrow(/Usage/);
  await expect(run(['alert', 'hashbin.org=$5'])).rejects.toThrow(/Not SITE=MICRODOLLARS/);
});

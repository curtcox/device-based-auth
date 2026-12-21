import { beforeEach, expect, it, vi } from 'vitest';
import { siteEvents } from './commands/site-events.js';
import { cliDevice } from '../../test-utils/change-requests.js';
import { joinedSummary } from '../../test-utils/joined.js';

// `dba site-events` from a device (^site-events-requests): only turning events on asks the owner.
const cli = cliDevice(['dba:joined:write']);
const run = (positionals = [], options = {}) => siteEvents(cli.profile, { options: { wait: '30', ...options }, positionals });

beforeEach(async () => {
  cli.env.JOINED_FETCH = async url => Response.json(joinedSummary(new URL(url).hostname));
  await cli.owner('POST', '/api/v1/joined', { sites: ['hashbin.org', 'cronly.org', 'subetha.us'] });
  await cli.owner('GET', '/api/v1/joined');
});

it('shows, asks to turn on, and stops', async () => {
  expect(await run()).toBe(0);
  expect(cli.printed()).toContain('Site events are off.');
  expect(cli.printed()).toMatch(/cronly\.org +balance\.low, .*run\.failed/);
  const asking = run(['share', 'cronly.org=run.failed,run.finished', 'hashbin.org=content.expiring'], { topic: '@me/alerts', budget: '0.50' });
  await vi.waitFor(async () => expect(await cli.waiting()).toHaveLength(1));
  const [waiting] = await cli.waiting();
  expect(waiting).toMatchObject({ kind: 'joined_events_enable', params: { topic: '@me/alerts', budget_microdollars_per_month: 500_000 } });
  await cli.approve(waiting);
  expect(await asking).toBe(0);
  expect((await cli.owner('GET', '/api/v1/joined/events')).body).toMatchObject({ state: 'active', topic: '@alice/alerts', sources: { 'cronly.org': ['run.finished', 'run.failed'] } });
  expect(await run(['show'])).toBe(0);
  expect(cli.printed()).toMatch(/Site events active: publishing to @alice\/alerts on subetha\.us, up to \$0\.50 a month/);
  expect(await run(['stop'], { json: true })).toBe(0);
  expect((await cli.owner('GET', '/api/v1/joined/events')).body.state).toBe('off');
}, 20000);

it('explains what it cannot read', async () => {
  await expect(run(['toString'])).rejects.toThrow(/Usage/);
  await expect(run(['share', 'cronly.org=run.failed'], { budget: '1' })).rejects.toThrow(/--topic/);
  await expect(run(['share'], { topic: '@me/a', budget: '1' })).rejects.toThrow(/SITE=TYPE/);
  await expect(run(['share', 'cronly.org'], { topic: '@me/a', budget: '1' })).rejects.toThrow(/Not SITE=TYPE/);
  for (const budget of [undefined, '$5', '0.001', '1e3']) await expect(run(['share', 'cronly.org=run.failed'], { topic: '@me/a', budget })).rejects.toThrow(/--budget/);
});

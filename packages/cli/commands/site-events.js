import { UsageError } from '../errors.js';
import { accountAuth, out } from './profile.js';
import { changeOrAsk } from './changes.js';

const PATH = '/api/v1/joined/events';
const USAGE = 'dba site-events [show] [--json] | share SITE=TYPE[,TYPE…]… --topic TOPIC --budget DOLLARS [--wait SECONDS] | stop';
const CENTS = /^\d{1,3}(\.\d{1,2})?$/;

const dollars = microdollars => `$${(microdollars / 1e6).toFixed(2)}`;
const print = (options, value, lines) => { for (const line of options.json ? [JSON.stringify(value, null, 2)] : lines) out(line); };
const writer = profile => accountAuth(profile, 'joined:write');

/** SITE=TYPE,TYPE arguments as the sources the API takes. */
function sourcesFrom(args) {
  if (!args.length) throw new UsageError(`Name at least one SITE=TYPE. Usage: ${USAGE}`);
  return Object.fromEntries(args.map(arg => {
    const [, site, types] = /^([a-z0-9.-]+)=([a-z0-9._,-]+)$/.exec(arg) ?? [];
    if (!site) throw new UsageError(`Not SITE=TYPE[,TYPE…]: ${arg} (for example cronly.org=run.failed,run.finished; see dba site-events for each site's types)`);
    return [site, types.split(',').filter(Boolean)];
  }));
}

/** --budget in dollars, whole cents, as the micro-dollars the API takes. */
function budgetFrom(value) {
  if (typeof value !== 'string' || !CENTS.test(value)) throw new UsageError('--budget is the most these events may cost on your subetha balance each month, in dollars, such as 0.50 (from 0.01 to 100)');
  return Math.round(Number(value) * 100) * 10_000;
}

/** What is on, and every type each site could send. */
function showLines(state) {
  const lines = state.state === 'off'
    ? ['Site events are off.']
    : [`Site events ${state.state}: publishing to ${state.topic} on subetha.us, up to ${dollars(state.budget_microdollars_per_month)} a month, until ${new Date(state.expires_at * 1000).toISOString().slice(0, 10)} unless renewed`,
      ...Object.entries(state.sources).map(([site, types]) => `  ${site.padEnd(22)} ${types.join(', ')}`)];
  return [...lines, 'Each site can send:', ...Object.entries(state.available).map(([site, types]) => `  ${site.padEnd(22)} ${types.join(', ')}`)];
}

const ACTIONS = {
  async show(profile, options) {
    const state = await profile.client.request('GET', PATH, await writer(profile));
    print(options, state, showLines(state));
  },
  async share(profile, options, args) {
    if (!options.topic) throw new UsageError(`--topic is the subetha topic to publish to, such as @me/alerts. Usage: ${USAGE}`);
    const body = { topic: options.topic, sources: sourcesFrom(args), budget_microdollars_per_month: budgetFrom(options.budget) };
    const made = await changeOrAsk(profile, await writer(profile), options, { method: 'POST', path: PATH, body, kind: 'joined_events_enable' });
    if (typeof made === 'number') return made;
    return print(options, made, [`Site events on: ${Object.keys(made.sources).join(', ')} publish to ${made.topic}, up to ${dollars(made.budget_microdollars_per_month)} a month. See them with: dba site-events`]);
  },
  async stop(profile, options) {
    print(options, await profile.client.request('DELETE', PATH, await writer(profile)), ['Site events stopped: no site may publish to your topic now.']);
  }
};

/** `dba site-events`: which linked sites publish their events to a subetha topic (^site-events-requests). */
export async function siteEvents(profile, { options, positionals: [sub = 'show', ...rest] = [] }) {
  if (!Object.hasOwn(ACTIONS, sub)) throw new UsageError(`Usage: ${USAGE}`);
  return await ACTIONS[sub](profile, options, rest) ?? 0;
}

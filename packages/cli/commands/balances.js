import { UsageError } from '../errors.js';
import { accountAuth, out } from './profile.js';
import { changeOrAsk } from './changes.js';

const PATH = '/api/v1/joined';
const USAGE = 'dba balances [--json] [--fresh] | share SITE… [--wait SECONDS] | alert [SITE=MICRODOLLARS…] | stop';
const MICRODOLLARS = 1_000_000;

const usd = microdollars => `${(microdollars / MICRODOLLARS).toFixed(6)} USD`;

/** One line about a site: its balance, or why there is none and where to link the account. */
function siteLine(site) {
  const unlinked = site.reason === 'account_not_linked' && site.link_url ? `: link your account at ${site.link_url}` : '';
  return `${site.site.padEnd(22)} ${site.joined ? `${usd(site.balance_microdollars)}${site.stale ? ' (stale)' : ''}` : `${site.reason}${unlinked}`}`;
}

/** SITE=MICRODOLLARS arguments as the thresholds the API takes. */
function thresholdsFrom(args) {
  return Object.fromEntries(args.map(arg => {
    const [, site, amount] = /^([^=]+)=(\d{1,15})$/.exec(arg) ?? [];
    if (!site) throw new UsageError(`Not SITE=MICRODOLLARS: ${arg} (for example hashbin.org=500000 for 50 cents)`);
    return [site, Number(amount)];
  }));
}

const print = (options, value, lines) => { for (const line of options.json ? [JSON.stringify(value, null, 2)] : lines) out(line); };
const writer = profile => accountAuth(profile, 'joined:write');

const ACTIONS = {
  async read(profile, options) {
    const result = await profile.client.request('GET', `${PATH}${options.fresh ? '?fresh=1' : ''}`, await accountAuth(profile, 'joined:read'));
    print(options, result, [`Joined balances (${result.state}) — total ${usd(result.total_balance_microdollars)}`,
      ...result.sites.map(siteLine), ...result.errors.map(error => `${error.site}: ${error.code}`)]);
  },
  async share(profile, options, sites) {
    if (!sites.length) throw new UsageError(`Usage: ${USAGE}`);
    const made = await changeOrAsk(profile, await writer(profile), options, { method: 'POST', path: PATH, body: { sites }, kind: 'joined_enable' });
    if (typeof made === 'number') return made;
    return print(options, made, [`Sharing balances on ${made.sites.join(', ')}. See them with: dba balances`]);
  },
  async alert(profile, options, args) {
    const made = await profile.client.request('PATCH', PATH, { ...await writer(profile), body: { thresholds: thresholdsFrom(args) } });
    print(options, made, args.length ? [`Alerts saved. Each hourly check costs ${made.check_price_microdollars} µ$.`] : ['Alerts are off.']);
  },
  async stop(profile, options) {
    print(options, await profile.client.request('DELETE', PATH, await writer(profile)), ['Stopped sharing balances on every site.']);
  }
};

/** `dba balances`: the account's joined view, and what it shares (^joined-share-requests). */
export async function balances(profile, { options, positionals: [sub = 'read', ...rest] = [] }) {
  if (!Object.hasOwn(ACTIONS, sub)) throw new UsageError(`Usage: ${USAGE}`);
  return await ACTIONS[sub](profile, options, rest) ?? 0;
}

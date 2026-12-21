import { assert } from '../utils/errors.js';
import { rpc } from '../utils/rpc.js';
import { enableJoined, joinedConsent } from './joined.js';
import { enableEvents, requireEventsService } from './joined-events.js';
import { eventConsent } from '../services/joined-events.js';
import { exactly } from './change-text.js';

/**
 * The change kinds that share linked balances (todo/owner_requests.md, ^joined-share-requests) and
 * let linked sites publish their events to a subetha topic (^site-events-requests). Stopping either,
 * reading the event consent, and alert thresholds need only the scope joined:write.
 */

const list = sites => sites.join(', ');
const same = (a, b) => a.length === b.length && a.every(site => b.includes(site));
const dollars = microdollars => `$${(microdollars / 1e6).toFixed(2)}`;
/** Each source site and the event types it may send, as the owner reads them. */
const sourcesText = sources => Object.entries(sources).map(([site, types]) => `${site} (${types.join(', ')})`).join(', ');
const sameEvents = (on, { topic, sources, budget }) => on.state !== 'off' && on.topic === topic && JSON.stringify(on.sources) === JSON.stringify(sources) && on.budget_microdollars_per_month === budget;

export const JOINED_CHANGES = {
  joined_enable: {
    scope: 'joined:write',
    async prepare(env, account, params) {
      exactly(params, ['sites']);
      const { sites } = params;
      await joinedConsent(env, sites);
      const { sites: shared } = await rpc(env.ACCOUNTS, account, 'joined-consent');
      assert(!same(sites, shared), 'already_done', 'These sites already share their balances', 409);
      const dropped = shared.filter(site => !sites.includes(site));
      return { params: { sites }, summary: [
        `Share your balances on ${list(sites)} with devicebasedauth.org, which may then read each balance, what is held and spent, and spending caps, and nothing else. Anything holding joined:read here can see them`,
        ...(shared.length ? [`Shared now: ${list(shared)}${dropped.length ? `; this stops ${list(dropped)}` : ''}`] : [])
      ].join('. ') };
    },
    async apply(env, account, { sites }, { id }) {
      const { cid, cost_microdollars } = await enableJoined(env, account, sites, id);
      return { sites, cid, cost_microdollars };
    }
  },
  joined_events_enable: {
    scope: 'joined:write',
    async prepare(env, account, params) {
      exactly(params, ['topic', 'sources', 'budget_microdollars_per_month']);
      const consent = eventConsent(params);
      const { topic, sources, budget } = consent;
      await requireEventsService(env);
      const on = await rpc(env.ACCOUNTS, account, 'joined-events-get', {});
      assert(!sameEvents(on, consent), 'already_done', 'Site events are already on with exactly these sites, types, topic and budget', 409);
      // The topic, every site with its types, and the budget are all approved: changing any needs a new approval.
      return { params: { topic, sources, budget_microdollars_per_month: budget }, summary: [
        `Let ${sourcesText(sources)} publish events to the subetha topic ${topic}, paid from your subetha balance up to ${dollars(budget)} a month`,
        ...(on.state === 'off' ? [] : [`On now: ${sourcesText(on.sources)} to ${on.topic}, up to ${dollars(on.budget_microdollars_per_month)} a month; this replaces it`])
      ].join('. ') };
    },
    async apply(env, account, { topic, sources, budget_microdollars_per_month: budget }, { id }) {
      const { repeated: _repeated, balance_microdollars: _balance, ...made } = await enableEvents(env, account, { topic, sources, budget }, id);
      return made;
    }
  }
};

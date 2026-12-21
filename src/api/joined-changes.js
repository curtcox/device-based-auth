import { assert } from '../utils/errors.js';
import { rpc } from '../utils/rpc.js';
import { enableJoined, joinedConsent } from './joined.js';
import { exactly } from './change-text.js';

/**
 * The change kind that shares linked balances (todo/owner_requests.md, ^joined-share-requests).
 * Stopping, and alert thresholds, need only the scope joined:write.
 */

const list = sites => sites.join(', ');
const same = (a, b) => a.length === b.length && a.every(site => b.includes(site));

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
  }
};

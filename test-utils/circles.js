/** Helpers of the circle tests (src/circle-*.test.js). As in gates.js, the env is read through a getter: each test has its own. */
import { expect } from 'vitest';
import { call } from './env.js';

/** @param {() => object} getEnv the env the running test uses; the circles are alice's */
export function circleHelpers(getEnv) {
  const as = (auth, method, path, body, headers) => call(getEnv(), method, path, { auth, ...(body ? { body } : {}), ...(headers ? { headers } : {}) });
  const create = (settings = {}) => as('alice', 'POST', '/api/v1/gates', { kind: 'circle', label: 'My chosen people', n: 2, min_wait_s: 60, ...settings });
  const ok = r => { expect(r.status, JSON.stringify(r.body)).toBe(200); return r.body; };

  /** A link for `member`, with the token it carries. */
  async function invite(gate, member) {
    const made = ok(await as('alice', 'POST', `/api/v1/circles/${gate}/invitations`, { account: member, label: member }, { 'Idempotency-Key': `${gate}-${member}` }));
    return { ...made, token: decodeURIComponent(new URL(made.join_url).hash.slice('#circle-join/'.length)) };
  }
  const accept = (token, auth) => as(auth, 'POST', '/api/v1/circle-invitations/accept', { token });
  const join = async (gate, member) => ok(await accept((await invite(gate, member)).token, member));
  const activate = async gate => ok(await as('alice', 'POST', `/api/v1/gates/${gate}/activate`, {}));

  /** A circle of `members`, turned on. */
  async function ready(members = ['bob', 'carol'], settings) {
    const { id } = ok(await create(settings));
    for (const member of members) await join(id, member);
    await activate(id);
    return id;
  }

  const circle = async id => (await as('alice', 'GET', `/api/v1/circles/${id}`)).body;
  /** Announce `change`, at the version and price now quoted. */
  async function propose(id, change, operation = 'change') {
    const quote = (await as('alice', 'GET', `/api/v1/circles/${id}/change-quote`)).body;
    return as('alice', 'POST', `/api/v1/circles/${id}/changes`, { version: quote.version, max_cost_microdollars: quote.price_microdollars, ...change }, { 'Idempotency-Key': operation });
  }
  const inbox = async auth => (await as(auth, 'GET', '/api/v1/group-invites')).body.items;
  const answer = (auth, id, decision) => as(auth, 'POST', `/api/v1/group-invites/${id}/answer`, { decision });
  return { create, invite, accept, join, activate, ready, circle, propose, inbox, answer };
}

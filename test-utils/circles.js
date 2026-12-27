/** Helpers of the circle tests (src/circle-*.test.js). As in gates.js, the env is read through a getter: each test has its own. */
import { expect } from 'vitest';
import { call } from './env.js';

/** @param {() => object} getEnv the env the running test uses; the circles are alice's */
export function circleHelpers(getEnv) {
  const as = (auth, method, path, body, headers) => call(getEnv(), method, path, { auth, ...(body ? { body } : {}), ...(headers ? { headers } : {}) });
  const create = (settings = {}) => as('alice', 'POST', '/api/v1/gates', { kind: 'circle', label: 'My chosen people', n: 2, min_wait_s: 60, ...settings });
  const ok = r => { expect(r.status, JSON.stringify(r.body)).toBe(200); return r.body; };

  /** A link for `member` (`kind`: a person or an agent, or not said), with the token it carries. */
  async function invite(gate, member, kind, operation = `${gate}-${member}`) {
    const made = ok(await as('alice', 'POST', `/api/v1/circles/${gate}/invitations`, { account: member, label: member, as: kind }, { 'Idempotency-Key': operation }));
    return { ...made, token: decodeURIComponent(new URL(made.join_url).hash.slice('#circle-join/'.length)) };
  }
  const accept = (token, auth, kind, gateKind) => as(auth, 'POST', '/api/v1/circle-invitations/accept', { token, as: kind, kind: gateKind });
  const join = async (gate, member, kind, gateKind) => ok(await accept((await invite(gate, member, kind)).token, member, kind, gateKind));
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
  /** `who` answers the newest request that asks them; how the request then stands. */
  const vote = async (who, decision = 'allow') => (await answer(who, (await inbox(who))[0].id, decision)).body.status;
  return { create, invite, accept, join, activate, ready, circle, propose, inbox, answer, vote };
}

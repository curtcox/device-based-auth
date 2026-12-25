/**
 * Letting another account act for a site (done/site_delegate.md): the owner asks, that account
 * accepts, and 7 days later it may ask for the site's decisions, bind circles and send its events,
 * until either ends it. src/services/site-delegate.js is the one check of it.
 */
import { assert, readJson } from '../utils/errors.js';
import { rpc } from '../utils/rpc.js';
import { price } from '../utils/pricing.js';
import { DELEGATE_LIMITS } from '../utils/limits.js';
import { grantSpendCap } from '../auth/scopes.js';
import { requireRecentSignIn } from '../auth/reverify.js';
import { ACCOUNT_ID } from '../../packages/verify/src/grantors.js';
import { exactly } from './change-text.js';

const V1 = '/api/v1';
/** Each account is emailed when it is asked for, accepted, started and ended. The owner pays for all when it asks. */
const NOTICES = 8;
const POWERS = 'ask for its online decisions, bind circles and send its events. That account pays for what it asks, and cannot change the site\'s settings';

export const delegateMaxPrice = () => price('audience') + NOTICES * price('notice');

const registry = (env, op, args) => rpc(env.REGISTRY, 'global', op, args);
const tell = (env, to, step, { name, owner, account, since }) => rpc(env.ACCOUNTS, to, 'audience-delegate-told', { audience: name, owner, account, step, ...(since ? { since } : {}) });

/** Whom the owner names: checked against the site, and the request already waiting for them, if any. */
async function askable(env, owner, { audience, account }) {
  assert(typeof account === 'string' && ACCOUNT_ID.test(account), 'invalid_account', 'account must be a devicebasedauth.org account id');
  const name = String(audience ?? '');
  return { name, owner, account, waiting: (await registry(env, 'delegate-askable', { name, owner, account })).delegate };
}

/** Ask: the owner pays, hears of it first, and then the other account does. */
async function ask(env, { name, owner, account, waiting }, { id, spend_cap }) {
  if (waiting) return { name, delegate: waiting, cost_microdollars: 0 };
  const paid = await rpc(env.ACCOUNTS, owner, 'charge', { id: `delegate-${name}-${id}`, kind: 'audience', amount: price('audience'), audience_budget: spend_cap });
  const notices = await rpc(env.ACCOUNTS, owner, 'charge', { id: `delegate-${name}-${id}-notices`, kind: 'notice', amount: NOTICES * price('notice'), detail: { audience: name } });
  await tell(env, owner, 'asked', { name, owner, account });
  const delegate = await registry(env, 'delegate-ask', { name, owner, account });
  await tell(env, account, 'asked', delegate);
  return { name, delegate, cost_microdollars: [paid, notices].reduce((sum, p) => sum + (p.duplicate ? 0 : p.charged), 0), balance_microdollars: notices.balance_microdollars };
}

/** What `account` was asked to accept, or a refusal. */
async function offered(env, account, name) {
  const [found] = (await registry(env, 'delegates', { account, name })).items;
  assert(found?.account === account && found.state === 'asked', 'not_found', 'No request to act for that site is waiting for this account', 404);
  return found;
}

/** Accept. Both accounts hear before it is recorded: a power neither heard of must not start. */
async function accept(env, offer) {
  const accepted = { ...offer, since: Date.now() + DELEGATE_LIMITS.waitMs };
  await tell(env, offer.owner, 'accepted', accepted);
  await tell(env, offer.account, 'accepted', accepted);
  return registry(env, 'delegate-accept', accepted);
}

/** It has ended: say so to the owner, and to the other account if it had accepted. Nothing waits on either. */
export const tellEnded = (env, ended) => Promise.allSettled([ended.owner, ...(ended.since ? [ended.account] : [])].map(to => tell(env, to, 'ended', ended)));

async function askDelegate(route, request, env, auth) {
  requireRecentSignIn(auth, 'let another account act for a site', 'audience_delegate');
  const body = await readJson(request, 1024);
  const found = await askable(env, auth.account, { audience: route.params.name, account: body.account });
  return ask(env, found, { id: Date.now(), spend_cap: grantSpendCap(auth, 'dba:audiences:write', found.name) });
}

async function acceptDelegate(route, request, env, auth) {
  requireRecentSignIn(auth, 'act for another account\'s site', 'audience_delegate_accept');
  const { name } = route.params;
  return { name, delegate: await accept(env, await offered(env, auth.account, name)) };
}

async function endDelegate(route, request, env, auth) {
  const { name } = route.params;
  const delegate = await registry(env, 'delegate-end', { name, account: auth.account });
  await tellEnded(env, delegate);
  return { name, delegate };
}

const listDelegates = (route, request, env, auth) => registry(env, 'delegates', { account: auth.account });

const write = { access: 'audiences:write', resource: 'name' };

export const DELEGATE_ROUTES = [
  { method: 'GET', path: `${V1}/audience-delegates`, access: 'audiences:read', handler: 'audience-delegates', summary: 'Accounts named to act for a site: for the sites this account owns, and the sites it was asked to act for. state is asked, waiting (accepted; it may act from since), active, or how it ended: declined, withdrawn, stopped or expired.' },
  { method: 'POST', path: `${V1}/audience-delegates/:name`, ...write, handler: 'audience-delegate-ask', billable: 'audience', quote: 'audience-delegate', summary: `Name one other account that may act for a site you own: { account }. Once it accepts and 7 days have passed it may ${POWERS}. Both accounts are told at each step. Needs a recent sign-in; a device asks with a change request (kind audience_delegate). Charges the audience price and ${NOTICES} notices; asking again while it waits for an answer is free.` },
  { method: 'POST', path: `${V1}/audience-delegates/:name/accept`, ...write, handler: 'audience-delegate-accept', summary: 'Accept to act for a site whose owner asked this account. It starts 7 days later, and this account pays for the decisions and events it asks for. Needs a recent sign-in; a device asks with a change request (kind audience_delegate_accept). Free.' },
  { method: 'DELETE', path: `${V1}/audience-delegates/:name`, ...write, handler: 'audience-delegate-end', summary: 'End it at once, as the owner or as the account named: decline, withdraw or stop. The next request that account makes for the site is refused; an event token it already holds lasts its five minutes. Free.' }
];

export const DELEGATE_HANDLERS = {
  'audience-delegates': listDelegates,
  'audience-delegate-ask': askDelegate,
  'audience-delegate-accept': acceptDelegate,
  'audience-delegate-end': endDelegate
};

/** The change kinds that name a delegate and accept to be one (change-requests.js). */
export const DELEGATE_CHANGES = {
  audience_delegate: {
    scope: 'audiences:write', resource: params => params?.audience, spend: 'dba:audiences:write',
    async prepare(env, owner, params) {
      exactly(params, ['audience', 'account']);
      const { name, account, waiting } = await askable(env, owner, params);
      assert(!waiting, 'already_done', 'That account was already asked and has not answered yet', 409);
      return { params: { audience: name, account }, summary: `Ask the account ${account} to act for ${name}. Once it accepts and 7 days have passed it may ${POWERS}. Either of you can end it at once` };
    },
    async apply(env, owner, params, { id, spend_cap }) {
      const { delegate, cost_microdollars } = await ask(env, await askable(env, owner, params), { id, spend_cap });
      return { audience: params.audience, account: params.account, state: delegate.state, cost_microdollars };
    }
  },
  audience_delegate_accept: {
    scope: 'audiences:write', resource: params => params?.audience,
    async prepare(env, account, params) {
      exactly(params, ['audience']);
      const { name, owner } = await offered(env, account, String(params.audience ?? ''));
      return { params: { audience: name, owner }, summary: `Accept to act for ${name}, which the account ${owner} owns. From 7 days after this, whatever can ask for decisions in your account can ask for that site's too, and you pay for them. Either of you can end it at once` };
    },
    async apply(env, account, { audience, owner }) {
      const [found] = (await registry(env, 'delegates', { account, name: audience })).items;
      assert(found?.owner === owner && found.account === account && ['asked', 'waiting'].includes(found.state), 'change_outdated', 'The request to act for that site is not waiting any more', 409);
      const { state, since } = found.state === 'asked' ? await accept(env, found) : found;
      return { audience, state, since };
    }
  }
};

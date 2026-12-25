/**
 * Taking a site over from the account that registered it (todo/owner_requests.md,
 * ^audience-reclaim): prove the domain, wait while its owner is told and may refuse, prove it again.
 */
import { assert } from '../utils/errors.js';
import { rpc } from '../utils/rpc.js';
import { price } from '../utils/pricing.js';
import { TAKEOVER_LIMITS } from '../utils/limits.js';
import { grantSpendCap } from '../auth/scopes.js';
import { requireRecentSignIn } from '../auth/reverify.js';
import { checkDomainProof, domainProofUrl } from '../services/domain-proof.js';
import { clearConnectorSiteCache } from '../services/audience-connectors.js';
import { finishRevoke } from './credentials.js';
import { exactly } from './change-text.js';
import { tellEnded } from './audience-delegate.js';

const V1 = '/api/v1';
/** The owner is emailed twice (at once and before the end), and again when the site moves. */
const NOTICES = 3;

const isRunning = takeover => takeover.state === 'waiting' || takeover.state === 'ready';
const registry = (env, op, args) => rpc(env.REGISTRY, 'global', op, args);

/** The most one call can cost: checking the proof, then starting (or finishing) the takeover. */
export const takeoverMaxPrice = () => price('read') + price('audience') + NOTICES * price('notice');

/** A charge maker for one call, keeping the total and the balance to report. */
function till(env, auth) {
  const bill = { cost_microdollars: 0 };
  const charge = async item => {
    const paid = await rpc(env.ACCOUNTS, auth.account, 'charge', item);
    bill.cost_microdollars += paid.duplicate ? 0 : paid.charged;
    bill.balance_microdollars = paid.balance_microdollars;
  };
  return { bill, charge };
}

/** Tell the owner first, then start the wait: a request it never heard of must not run. */
async function start(env, name, from, to) {
  const now = Date.now();
  const due_at = now + TAKEOVER_LIMITS.waitMs;
  const times = { requested_at: now, due_at, expires_at: due_at + TAKEOVER_LIMITS.finishMs };
  await rpc(env.ACCOUNTS, from, 'audience-takeover-asked', { audience: name, to, ...times });
  try { return await registry(env, 'takeover-start', { takeover: { name, from, to, ...times } }); } catch (error) {
    // Another request may have started meanwhile: the owner must be left seeing that one, not none.
    const running = (await registry(env, 'takeovers', { account: from, name })).items.find(isRunning);
    if (running) await rpc(env.ACCOUNTS, from, 'audience-takeover-asked', { audience: name, ...running });
    else await rpc(env.ACCOUNTS, from, 'audience-takeover-ended', { audience: name, how: 'withdrawn' });
    throw error;
  }
}

/** Move the site, then clear what its old owner had for it. */
async function move(env, { name, from, to }) {
  await rpc(env.ACCOUNTS, from, 'audience-takeover-closing', { audience: name });
  const { audience, delegate } = await registry(env, 'takeover-move', { name, account: to });
  clearConnectorSiteCache(env);
  await finishRevoke(env, from, await rpc(env.ACCOUNTS, from, 'audience-lost', { audience: name, to }));
  if (delegate) await tellEnded(env, delegate);
  return audience;
}

/** POST /audience-takeovers/:name: ask for the site, or take it once the wait is over. */
async function takeOver(route, request, env, auth) {
  const { name } = route.params;
  domainProofUrl(env, name);
  const { owner, takeover } = await registry(env, 'takeover-ask', { name, account: auth.account });
  if (takeover?.state === 'waiting') return { name, outcome: 'waiting', takeover, cost_microdollars: 0 };
  const { bill, charge } = till(env, auth);
  await charge({ kind: 'read', amount: price('read'), aggregate: true });
  const proof = await checkDomainProof(env, name, auth.account);
  if (!proof.verified) return { name, outcome: 'unproven', url: proof.url, reason: proof.reason, ...(takeover ? { takeover } : {}), ...bill };
  const step = takeover ? `move-${takeover.requested_at}` : `ask-${Date.now()}`;
  await charge({ id: `takeover-${name}-${step}`, kind: 'audience', amount: price('audience'), audience_budget: grantSpendCap(auth, 'dba:audiences:write', name) });
  if (takeover) return { name, outcome: 'moved', audience: await move(env, takeover), ...bill };
  await charge({ id: `takeover-${name}-${step}-notices`, kind: 'notice', amount: NOTICES * price('notice'), detail: { audience: name } });
  return { name, outcome: 'waiting', takeover: await start(env, name, owner, auth.account), ...bill };
}

/** DELETE /audience-takeovers/:name: the owner refuses, or the account that asked withdraws. */
async function endTakeover(route, request, env, auth) {
  const { name } = route.params;
  const takeover = await registry(env, 'takeover-end', { name, account: auth.account });
  await rpc(env.ACCOUNTS, takeover.from, 'audience-takeover-ended', { audience: name, how: takeover.state });
  return { name, takeover };
}

async function allow(env, account, { audience, account: to }) {
  const takeover = await registry(env, 'takeover-allow', { name: audience, account, to });
  await rpc(env.ACCOUNTS, account, 'audience-takeover-allowed', { audience, allowed_at: takeover.allowed_at, due_at: takeover.due_at });
  return takeover;
}

/** The request `account` was asked, or a refusal. */
async function asked(env, account, name) {
  const [takeover] = (await registry(env, 'takeovers', { account, name })).items;
  assert(takeover?.from === account && isRunning(takeover), 'not_found', 'No request to take over that site', 404);
  return takeover;
}

/** POST /audience-takeovers/:name/allow: the owner hands the site over without the wait. */
async function allowTakeover(route, request, env, auth) {
  requireRecentSignIn(auth, 'hand a site over to another account', 'audience_handover');
  const { name } = route.params;
  const { to } = await asked(env, auth.account, name);
  return { name, takeover: await allow(env, auth.account, { audience: name, account: to }) };
}

const listTakeovers = (route, request, env, auth) => registry(env, 'takeovers', { account: auth.account });
async function getTakeover(route, request, env, auth) {
  const [takeover] = (await registry(env, 'takeovers', { account: auth.account, name: route.params.name })).items;
  assert(takeover, 'not_found', 'No request to take over that site', 404);
  return { name: route.params.name, takeover };
}

const write = { access: 'audiences:write', resource: 'name' };

export const TAKEOVER_ROUTES = [
  { method: 'GET', path: `${V1}/audience-takeovers`, access: 'audiences:read', handler: 'audience-takeovers', summary: 'Requests to take over a site: those this account made and those made for its sites. state is waiting, ready (the wait is over), refused, withdrawn or expired.' },
  { method: 'GET', path: `${V1}/audience-takeovers/:name`, access: 'audiences:read', resource: 'name', handler: 'audience-takeover-get', summary: 'One request to take over a site, by hostname, as the account that asked or the one that owns the site.' },
  { method: 'POST', path: `${V1}/audience-takeovers/:name`, ...write, handler: 'audience-takeover', billable: 'audience', quote: 'audience-takeover', noStore: true, summary: 'Take over a site another account registered, by proving you run its domain. Publish the document from POST /api/v1/audiences/{name}/domain-proof, then call this: its owner is told and may refuse, and you wait 7 days. Then publish a new proof and call again within 7 days, and the site moves to this account with its namespace, catalog and settings. Its webhook, address lists, server keys, listed issuing accounts and redirect URIs on other hosts are removed, and every credential the old owner issued for it is revoked. Answers outcome: unproven (with reason and url), waiting (free while it lasts) or moved. Each proof check charges the read price; asking adds the audience price and three notices, and moving adds the audience price. After a refusal nobody can ask again for 7 days.' },
  { method: 'DELETE', path: `${V1}/audience-takeovers/:name`, ...write, handler: 'audience-takeover-end', summary: 'End a request to take over a site: its owner refuses it, or the account that asked withdraws it. Free.' },
  { method: 'POST', path: `${V1}/audience-takeovers/:name/allow`, ...write, handler: 'audience-takeover-allow', summary: 'Hand your site over to the account that asked, without the rest of the wait. Needs a recent sign-in; a device asks with a change request (kind audience_handover). The other account still proves the domain once more. Free.' }
];

export const TAKEOVER_HANDLERS = {
  'audience-takeovers': listTakeovers,
  'audience-takeover-get': getTakeover,
  'audience-takeover': takeOver,
  'audience-takeover-end': endTakeover,
  'audience-takeover-allow': allowTakeover
};

/** The change kind that hands a site over (change-requests.js). */
export const TAKEOVER_CHANGES = {
  audience_handover: {
    scope: 'audiences:write', resource: params => params?.audience,
    async prepare(env, account, params) {
      exactly(params, ['audience']);
      const { name, to, allowed_at } = await asked(env, account, String(params.audience ?? ''));
      assert(!allowed_at, 'already_done', 'You already allowed this', 409);
      return { params: { audience: name, account: to }, summary: `Hand ${name} over to the account ${to}, which proved that it runs the domain. It can take the site at once, with its actions and settings, and every credential your account issued for ${name} is then revoked. You cannot undo this` };
    },
    async apply(env, account, params) {
      const { state } = await allow(env, account, params);
      return { audience: params.audience, account: params.account, state };
    }
  }
};

import { RETRY_AFTER_S, approvalLink, findRequest, hasFactorGates, requestKey, visibleRequest } from '../gate-requests.js';
import { factorView } from '../gate-factors.js';

/**
 * Asking an account's gates from inside a transaction, for every operation that waits on them
 * (sign-ins, confirmations, settings changes, re-verification). An `asking` collects what is to
 * be sent once the transaction commits: the new request, and requests allowed by silence.
 */

/** Start (or, when AccountDO.tx runs a transaction again, restart) an asking. */
export const newAsking = () => ({ asked: null, byTimeout: [] });

/**
 * Open a request to the gates of `candidate`. `stamp` is kept on the request. Answers the request,
 * or { rate_limited: true } when they were asked too often.
 */
export async function openAsk(account, tx, { cred, subject, candidate, rateKey, stamp }, asking, now) {
  const req = await account.openGateRequest(tx, cred, subject, candidate, now, rateKey);
  if (req.rate_limited) return req;
  if (stamp) await tx.put(requestKey(req.id), Object.assign(req, stamp));
  await account.refreshed(tx, req, now, asking.byTimeout);
  if (!req.outcome) asking.asked = req;
  return req;
}

/** The request already open for `subject`, brought up to date, or a new one (openAsk). */
export async function askGates(account, tx, ask, asking, now) {
  const open = await findRequest(tx, ask.subject, now);
  return open ? account.refreshed(tx, open, now, asking.byTimeout) : openAsk(account, tx, ask, asking, now);
}

/** The answer while a request waits. `here`: the asking page may answer it with a factor itself. */
export async function waitingFor(env, account, tx, req, now, { here = false } = {}) {
  const links = hasFactorGates(req) ? { approve_url: await approvalLink(env, account, req), ...(here ? { factors: await factorView(tx, req, env) } : {}) } : {};
  return { status: 'pending', gate_request: { ...visibleRequest(req, now), ...(here ? { number: req.number } : {}), retry_after: RETRY_AFTER_S, ...links } };
}

/** After the transaction: tell the gates about the new request, and the owner about silent allows. */
export async function sendAsked(account, id, { asked, byTimeout }, now) {
  if (asked) {
    await account.announceGateRequest(asked, now, id);
    account.deliverAsync(asked, id);
  }
  account.announceTimeouts(byTimeout, now);
}

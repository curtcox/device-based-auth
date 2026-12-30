import { assert, readJson } from '../utils/errors.js';
import { rpc } from '../utils/rpc.js';
import { randomId } from '../utils/ids.js';
import { signToken, verifyToken } from '../auth/tokens.js';
import { jwkThumbprint } from '../../packages/verify/src/jose.js';
import { verifyProof, VerificationError } from '../../packages/verify/src/credential.js';
import { cleanDevice, issueCredential } from '../services/credentials.js';
import { appAudience } from '../services/issuer.js';
import { readEnrollRequest } from './enrollments.js';
import { COST_POLICY } from '../utils/cost-policy.js';
import { tallyQuote } from '../utils/tally-quote.js';
import { MINIMUM_DEPOSIT_CENTS, MAXIMUM_DEPOSIT_CENTS } from '../utils/pricing.js';
import { devFund, tallyFetch, tallyOrigin } from '../durable-objects/tally.js';
import { DAY_SECONDS } from '../utils/time.js';

// Paid accounts without Clerk (done/clerk_free_accounts.md §3.2, task B9): a device pays the
// first money and the account is created, bound to that device's key, once it arrives. Money
// lives in tally (tally DECISIONS T14): DBA reserves the new `acct_` id and asks tally to open
// the payment; tally's webhook moves the whole credit into the new account's DBA allowance, and
// completing the sign-up activates the account when DBA sees that allowance. Starting writes
// nothing (the request travels in a signed ticket, as anonymous enrollment starts do).

const TICKET_PREFIX = 'sup_';
const TICKET_DAYS = 30;
const POLL_INTERVAL = 3;
/** Version of frontend/terms.html accepted at paid sign-up (B9 O6). */
export const TERMS_VERSION = '2026-12-30';
/** A sign-up always makes a dashboard device, whatever audience and grants the request named. */
export const DASHBOARD_GRANTS = Object.freeze([{ actions: ['dba:session'] }]);

/** Check a first payment: $5 to the first-week cap ($20). */
function assertDeposit(credit) {
  assert(Number.isSafeInteger(credit) && credit >= MINIMUM_DEPOSIT_CENTS && credit <= MAXIMUM_DEPOSIT_CENTS, 'invalid_deposit', 'Deposit must be $5–$1,000');
  assert(credit <= COST_POLICY.newAccountDepositCapCents, 'deposit_cap', 'New accounts may deposit at most $20 per payment in their first week');
}

const quoteOf = (credit, card, fee) => ({ credit_cents: credit, card_cost_cents: card, topup_fee_cents: fee, total_cents: credit + card + fee });

/**
 * What a first payment comes to: tally adds its card cost and any top-up fee on top (tally
 * DECISIONS T3, T27). The rates come from tally's published prices; without them there is no
 * quote, because a guess could be less than what Checkout asks for.
 */
async function quoteDeposit(env, credit) {
  const send = tallyFetch(env);
  const response = send && await send(new Request(`${tallyOrigin(env)}/v1/prices`)).catch(() => null);
  const prices = response?.ok ? await response.json().catch(() => null) : null;
  const quote = tallyQuote(credit, prices?.topup);
  assert(quote, 'payments_unavailable', 'Payment prices are not available right now', 503);
  return quoteOf(credit, quote.card, quote.fee);
}

/** Ask tally (a service call) to open the sign-up payment for the reserved `account`. */
async function openTallySignup(env, { account, credit, id }) {
  const send = tallyFetch(env);
  assert(send && env.TALLY_KEY, 'payments_unavailable', 'Payments are not configured', 503);
  const response = await send(new Request(`${tallyOrigin(env)}/v1/service/signups`, {
    method: 'POST', headers: { Authorization: `Service ${env.TALLY_KEY}`, 'Content-Type': 'application/json', 'Idempotency-Key': `dba-signup-${id}` },
    body: JSON.stringify({ account, credit_microdollars: credit * 10000, return_url: `${env.APP_ORIGIN}/signup.html#paid` })
  }));
  const body = await response.json().catch(() => ({}));
  assert(response.ok && typeof body.checkout_url === 'string', body.code === 'topups_closed' ? 'launch_pending' : 'payments_unavailable', 'Payments are not available right now', 503);
  // The amounts tally put on the payment, not our own estimate.
  return { url: body.checkout_url, ...quoteOf(credit, body.card_cost_microdollars / 10000, (body.topup_fee_microdollars ?? 0) / 10000) };
}

/** The new account's DBA allowance as tally reports it (0 before the payment arrives). */
async function signupAllowance(env, account) {
  const send = tallyFetch(env);
  if (!send || !env.TALLY_KEY) return 0;
  const response = await send(new Request(`${tallyOrigin(env)}/v1/service/accounts/${encodeURIComponent(account)}`, { headers: { Authorization: `Service ${env.TALLY_KEY}` } }));
  if (!response.ok) return 0;
  const view = await response.json().catch(() => ({}));
  return Number.isSafeInteger(view.held_microdollars) ? view.held_microdollars : 0;
}

/**
 * Start a sign-up: body { request (a dba-enroll+jwt signed by the new key; aud and grants may be
 * left out), credit_cents, accept_terms: true }. Opens tally's payment for a new account and
 * returns its URL with a signed ticket the device keeps to complete. ?dry_run=1 only quotes.
 */
export async function startSignup(request, env, dryRun) {
  const body = await readJson(request, 32768);
  const credit = body.credit_cents;
  assertDeposit(credit);
  if (dryRun) return { dry_run: true, ...await quoteDeposit(env, credit) };
  assert(body.accept_terms === true, 'terms_required', 'Accept the terms of service and privacy policy (accept_terms: true) to create an account');
  const { jwk, payload, lifetime, attestation } = await readEnrollRequest(body.request, { env, defaults: { aud: [appAudience(env)], grants: DASHBOARD_GRANTS } });
  const account = randomId('acct', 26); const id = randomId('sup');
  const jkt = await jwkThumbprint(jwk);
  // A local server (npm run dev:local, the browser tests) pays through
  // POST /api/v1/dev/signup-paid instead, which funds the local tally.
  assert(env.ENVIRONMENT === 'local' || env.LAUNCH_APPROVED === 'true', 'launch_pending', 'Paid sign-up opens at launch', 503);
  const opened = env.ENVIRONMENT === 'local' ? { url: `${env.APP_ORIGIN}/signup.html#paid`, local_payment: true, ...await quoteDeposit(env, credit) }
    : await openTallySignup(env, { account, credit, id });
  const exp = Math.floor(Date.now() / 1000) + TICKET_DAYS * DAY_SECONDS;
  const ticket = await signToken(TICKET_PREFIX, { id, account, jwk, jkt, device: cleanDevice(payload.device), attestation, lifetime, credit_cents: credit, terms_version: TERMS_VERSION, exp }, env.TOKEN_SIGNING_KEY);
  return { account, signup_id: id, ...opened, ticket, complete_url: `${env.APP_ORIGIN}/api/v1/signup/complete`, interval: POLL_INTERVAL, expires_at: exp };
}

async function readTicket(env, ticket) {
  const data = await verifyToken(ticket || '', TICKET_PREFIX, env.TOKEN_SIGNING_KEY);
  assert(data, 'invalid_signup', 'Sign-up ticket is invalid or expired', 400);
  return data;
}

/**
 * Complete a sign-up: body { ticket }, with a DPoP proof made by the ticket's key whose `ath` is
 * the ticket's hash. Until the payment arrives this answers { status: 'pending' } (poll every
 * `interval` seconds); then it issues the dashboard credential, charging the issue price to the
 * new balance. Asking again returns the same credential (its charge id is the sign-up's).
 */
export async function completeSignup(request, env) {
  const body = await readJson(request, 32768);
  const data = await readTicket(env, body.ticket);
  const proof = request.headers.get('DPoP');
  assert(proof, 'proof_required', 'A DPoP proof made by the signing-up key, with ath over the ticket, is required', 401);
  // A replayed proof can only fetch the same credential again, which is useless without the key.
  try { await verifyProof(proof, { method: request.method, url: request.url, credential: body.ticket, jkt: data.jkt }); }
  catch (error) { if (error instanceof VerificationError) assert(false, error.code, error.message, 401); throw error; }
  let state = await rpc(env.ACCOUNTS, data.account, 'signup-status', { id: data.id, jkt: data.jkt });
  if (!state.paid && await signupAllowance(env, data.account) > 0) {
    // The money arrived in tally: create the account, bound to this key, and load its allowance.
    await rpc(env.ACCOUNTS, data.account, 'init', { account: data.account, signup: { id: data.id, jkt: data.jkt, ...(data.terms_version ? { terms_version: data.terms_version } : {}) } });
    await rpc(env.ACCOUNTS, data.account, 'tally-refresh');
    state = await rpc(env.ACCOUNTS, data.account, 'signup-status', { id: data.id, jkt: data.jkt });
  }
  if (!state.paid) return { status: 'pending', account: data.account, interval: POLL_INTERVAL };
  const issued = await issueCredential(env, data.account, { public_jwk: data.jwk, device: data.device, aud: [appAudience(env)], grants: DASHBOARD_GRANTS, lifetime_seconds: data.lifetime }, { source: 'signup', chargeId: `signup-${data.id}`, attestation: data.attestation });
  return { status: 'complete', account: data.account, credential: issued.credential, cid: issued.cid, device_id: issued.device_id, cost_microdollars: issued.charged };
}

/** Local development only: pay a sign-up into the local tally, as tally's webhook would. */
export async function devSignupPaid(request, env) {
  assert(env.ENVIRONMENT === 'local', 'not_found', 'Not found', 404);
  const data = await readTicket(env, (await readJson(request, 32768)).ticket);
  await devFund(env, data.account, data.credit_cents * 10000, `signup-${data.id}`);
  return { status: 'paid', account: data.account };
}

import { assert, readJson } from '../utils/errors.js';
import { rpc } from '../utils/rpc.js';
import { money } from '../durable-objects/ledger.js';
import { devFund } from '../durable-objects/tally.js';

/** The most development credit one dev-deposit call adds (µ$): $100. */
export const DEV_DEPOSIT_LIMIT_MICRODOLLARS = 100_000_000;

const localOnly = env => assert(env.ENVIRONMENT === 'local', 'not_found', 'Not found', 404);

/** POST /api/v1/dev/deposit (local only): fund the local tally, then re-read the allowance. */
export async function devDeposit(request, env, auth) {
  localOnly(env);
  const body = await readJson(request); money(body.amount_microdollars);
  assert(body.amount_microdollars <= DEV_DEPOSIT_LIMIT_MICRODOLLARS, 'invalid_money', 'At most $100 of development credit at a time');
  // Money lives in tally: fund the local tally, then re-read the allowance.
  await rpc(env.ACCOUNTS, auth.account, 'init', { account: auth.account });
  await devFund(env, auth.account, body.amount_microdollars, request.headers.get('Idempotency-Key') || crypto.randomUUID());
  const { balance_microdollars } = await rpc(env.ACCOUNTS, auth.account, 'tally-refresh');
  return { development_credit_microdollars: body.amount_microdollars, balance_microdollars, cost_microdollars: 0 };
}

/** POST /api/v1/dev/fresh-object (local only): the samples harness makes the account object act just started (a nonce challenge). */
export function devFreshObject(env, auth) {
  localOnly(env);
  return rpc(env.ACCOUNTS, auth.account, 'dev-fresh-object', {});
}

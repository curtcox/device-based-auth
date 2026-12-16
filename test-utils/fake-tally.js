/**
 * Tests run DBA against this in-memory tally (the ledger that holds users' money since DBA moved
 * onto it; ../tally). testEnv gives every environment one, with the key it accepts.
 */
import { tallyQuote } from '../src/utils/tally-quote.js';

const DAY = 86400000;
// DBA registers with tally for weekly settlement and 30-day leases (docs/ops/deployment.md §4): a settlement
// renews a charged account's lease, so only an account idle for a month renews one inside an
// action, and a cheap action seldom carries a settlement's writes.
const LEASE_TTL = 30 * DAY;

/**
 * A small in-memory tally for tests: the service routes DBA calls (leases, settlements, account
 * views and paid sign-ups) with tally's rules for granting a lease, plus `fund` to put money in a
 * user's DBA allowance and `paySignup` to do what tally's webhook does when a sign-up is paid.
 * The real ledger is tested in ../tally; this only has to behave the same at the boundary.
 */

/** @param {{ now?: () => number, policy?: object }} [options] */
export function fakeTally({ now = () => Date.now(), policy = { settle_count: 1000, settle_amount_microdollars: 10000, settle_max_age_ms: 7 * DAY } } = {}) {
  const holds = new Map(); const users = new Map(); const leases = new Map(); const results = new Map(); const funded = new Set();
  const calls = []; const signups = [];
  const lease = acct => leases.get(acct) ?? { leased: 0, expires_at: 0 };
  const view = acct => ({ account: acct, held_microdollars: holds.get(acct) ?? 0, leased_microdollars: lease(acct).leased, lease_expires_at: lease(acct).expires_at || null, withdrawal_pending: false, policy });
  // tally tells DBA whether the account holds any money, here or elsewhere (T29).
  const holdsMoney = acct => (users.get(acct) ?? 0) > 0 || (holds.get(acct) ?? 0) > 0;
  const grant = (acct, want) => {
    const hold = holds.get(acct) ?? 0;
    leases.set(acct, { leased: Math.min(Math.max(lease(acct).leased, Math.min(want, hold)), hold), expires_at: now() + LEASE_TTL });
  };
  const tally = {
    calls, signups, revenue: 0, down: false, saysHoldsMoney: true,
    /** Sets `acct`'s money in tally outside its DBA allowance. */
    setBalance(acct, amount) { users.set(acct, amount); },
    /** The `topup` part of tally's published prices; set `topup_fee` to charge one. */
    topup: { topup_fee: null, card_cost: { per_mille: 29, fixed_cents: 30 } },
    /** What tally's webhook does for a paid sign-up: the whole credit becomes the DBA allowance. */
    paySignup(signup = signups.at(-1)) { return tally.fund(signup.account, signup.credit_microdollars, signup.session_id); },
    /** Adds `amount` µ$ to `acct`'s DBA allowance (once per `id`, if given). */
    fund(acct, amount, id) {
      if (id !== undefined) { if (funded.has(id)) return false; funded.add(id); }
      holds.set(acct, (holds.get(acct) ?? 0) + amount); return true;
    },
    /** Moves `from`'s allowance to `to`: in tests, money follows an account when it links DBA. */
    merge(from, to) {
      if (from === to || !holds.get(from)) return;
      holds.set(to, (holds.get(to) ?? 0) + holds.get(from)); holds.set(from, 0);
      leases.delete(from);
    },
    /** Sets `acct`'s DBA allowance outright (and caps its lease to it). */
    setHold(acct, amount) { holds.set(acct, amount); if (lease(acct).leased > amount) leases.set(acct, { ...lease(acct), leased: amount }); },
    /** The user's DBA allowance (hold) in tally. */
    hold: acct => holds.get(acct) ?? 0,
    leased: acct => lease(acct).leased,
    async fetch(request) {
      const path = new URL(request.url).pathname; calls.push(path);
      if (tally.down) throw new Error('tally unreachable');
      if (path === '/v1/prices') return Response.json({ topup: tally.topup });
      const local = /^LocalDev (.+)$/.exec(request.headers.get('Authorization') || '')?.[1];
      if (local) {
        // Local-mode user routes, as `wrangler dev` of tally answers them (DBA's /api/v1/dev/deposit).
        const body = await request.json(); const key = `${local}:${request.headers.get('Idempotency-Key')}`; // Keys are per account, as in tally.
        if (results.has(key)) return Response.json(results.get(key));
        if (path === '/v1/dev/topups') users.set(local, (users.get(local) ?? 0) + body.credit_microdollars);
        else if (path === '/v1/allowances/dba') {
          if ((users.get(local) ?? 0) < body.amount_microdollars) return Response.json({ error: 'Insufficient balance', code: 'insufficient_balance' }, { status: 402 });
          users.set(local, users.get(local) - body.amount_microdollars); holds.set(local, (holds.get(local) ?? 0) + body.amount_microdollars);
        } else return Response.json({ error: 'Not found', code: 'not_found' }, { status: 404 });
        results.set(key, { ok: true }); return Response.json({ ok: true });
      }
      if (request.headers.get('Authorization') !== 'Service tly_dba_test') return Response.json({ error: 'Invalid service key', code: 'invalid_auth' }, { status: 401 });
      const viewed = /^\/v1\/service\/accounts\/([^/]+)$/.exec(path);
      if (request.method === 'GET' && viewed) { const acct = decodeURIComponent(viewed[1]); return Response.json({ ...view(acct), ...(tally.saysHoldsMoney ? { holds_money: holdsMoney(acct) } : {}) }); }
      const body = await request.json();
      if (path === '/v1/service/signups') {
        if (holds.has(body.account) || users.has(body.account)) return Response.json({ error: 'That account already exists', code: 'account_exists' }, { status: 409 });
        const key = request.headers.get('Idempotency-Key');
        let signup = signups.find(s => s.key === key);
        if (!signup) {
          signup = { key, session_id: `cs_test_${signups.length + 1}`, account: body.account, credit_microdollars: body.credit_microdollars, return_url: body.return_url };
          signups.push(signup);
        }
        const quote = tallyQuote(signup.credit_microdollars / 10000, tally.topup);
        return Response.json({ checkout_url: `https://checkout.stripe.com/c/pay/${signup.session_id}`, session_id: signup.session_id, account: signup.account, credit_microdollars: signup.credit_microdollars, card_cost_microdollars: quote.card * 10000, topup_fee_microdollars: quote.fee * 10000 });
      }
      if (path === '/v1/service/leases') { grant(body.account, body.want_microdollars); return Response.json(view(body.account)); }
      if (path === '/v1/service/settlements') {
        return Response.json({ results: body.items.map(item => {
          if (results.has(item.settlement_id)) return results.get(item.settlement_id);
          const accepted = Math.min(item.amount_microdollars, lease(item.account).leased, holds.get(item.account) ?? 0);
          holds.set(item.account, (holds.get(item.account) ?? 0) - accepted);
          leases.set(item.account, { ...lease(item.account), leased: lease(item.account).leased - accepted });
          tally.revenue += accepted;
          grant(item.account, item.lease_want_microdollars ?? 0);
          const result = { status: 200, accepted_microdollars: accepted, rejected_microdollars: item.amount_microdollars - accepted, ...view(item.account) };
          results.set(item.settlement_id, result); return result;
        }) });
      }
      return Response.json({ error: 'Not found', code: 'not_found' }, { status: 404 });
    }
  };
  return tally;
}

/** Gives `env` a fake tally (once) and the key it accepts. */
export function withTally(env) {
  if (!env.TALLY) { env.TALLY = fakeTally(); env.TALLY_KEY = 'tly_dba_test'; }
  return env.TALLY;
}

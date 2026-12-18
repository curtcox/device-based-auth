// Money (spec/conventions.md, frontend/docs/index.html "Errors"): integer micro-dollars, quotes
// with ?dry_run=1 that change nothing, charges reported in the body and headers, balance refusals as
// 402, Idempotency-Key replays charged once, and cursor-paged lists.
import { check, checkError, describe } from '../context.js';
import { newDevice } from '../device.js';
import { operations } from './discovery.js';
import { concrete } from './access.js';

/** Who a signed-in owner's session can call (it has every user scope, but is not a device). */
const SESSION_CALLS = access => access !== 'device' && access !== 'ema_issuer:manage';

const balanceOf = async (ctx, owner) => {
  const account = await ctx.call('GET', '/api/v1/account', { auth: owner.authorization });
  check(account.status === 200 && Number.isSafeInteger(account.body.balance_microdollars), `GET /api/v1/account: ${describe(account)}`);
  return account.body.balance_microdollars;
};

const credentialBody = async () => ({ public_jwk: (await newDevice()).publicJwk, aud: ['devicebasedauth.org'], grants: [{ actions: ['dba:credentials:read'] }], device: { name: 'Conformance' } });

export const cases = [
  {
    id: 'rest.money.dry-run', spec: 'spec/conventions.md (dry runs); frontend/openapi.json (x-billable)',
    title: 'Every billable operation quotes its price with ?dry_run=1, and nothing happens',
    async run(ctx) {
      const owner = await ctx.owner('dryrun');
      await ctx.fund(owner, 1_000_000);
      const prices = (await ctx.call('GET', '/api/v1/prices')).body.skus;
      const before = await balanceOf(ctx, owner);
      const problems = [];
      const billable = operations(ctx.reference).filter(entry => entry.op['x-billable'] && SESSION_CALLS(entry.op['x-access']));
      for (const { method, path, op } of billable) {
        const upper = method.toUpperCase();
        const response = await ctx.call(upper, `${concrete(path)}?dry_run=1`, { auth: op['x-access'] === 'public' ? undefined : owner.authorization, ...(upper === 'GET' || upper === 'DELETE' ? {} : { body: {} }) });
        const where = `${upper} ${path}?dry_run=1`;
        // A quote that depends on a resource (a circle's changes, an address list) may find none.
        if (response.status === 404 && path.includes('{')) continue;
        if (response.status !== 200) { problems.push(`${where}: ${describe(response)}`); continue; }
        const quote = response.body;
        if (quote.dry_run !== true || typeof quote.operation !== 'string' || !Number.isSafeInteger(quote.price_microdollars) || quote.price_microdollars < 0) { problems.push(`${where}: not a quote: ${describe(response)}`); continue; }
        if (!prices[quote.operation] && quote.operation !== op['x-billable']) problems.push(`${where}: quoted operation ${quote.operation} is neither in the price list nor the operation's own`);
        if (op['x-access'] !== 'public' && (!Number.isSafeInteger(quote.balance_microdollars) || typeof quote.sufficient !== 'boolean')) problems.push(`${where}: an owner's quote needs balance_microdollars and sufficient`);
        if (response.headers.get('X-Cost-Microdollars') !== String(quote.cost_microdollars ?? 0)) problems.push(`${where}: X-Cost-Microdollars ${response.headers.get('X-Cost-Microdollars')} differs from the body's cost`);
      }
      check(!problems.length, `${problems.length} of ${billable.length} quotes failed:\n    ${problems.slice(0, 20).join('\n    ')}`);
      check(await balanceOf(ctx, owner) === before, 'dry runs changed the owner\'s balance');
      const listed = await ctx.call('GET', '/api/v1/credentials', { auth: owner.authorization });
      check(listed.status === 200 && listed.body.items.length === 0, 'dry runs issued a credential');
    }
  },
  {
    id: 'rest.money.charge', spec: 'spec/conventions.md (billable responses)',
    title: 'A billable call charges its listed price, shown in cost_microdollars and X-Cost-Microdollars',
    async run(ctx) {
      const owner = await ctx.owner('charge');
      await ctx.fund(owner, 1_000_000);
      const before = await balanceOf(ctx, owner);
      const body = await credentialBody();
      const quote = await ctx.call('POST', '/api/v1/credentials?dry_run=1', { auth: owner.authorization, body });
      const made = await ctx.call('POST', '/api/v1/credentials', { auth: owner.authorization, body });
      check(made.status === 200 && typeof made.body.credential === 'string', `POST /api/v1/credentials: ${describe(made)}`);
      check(made.body.cost_microdollars === quote.body.price_microdollars, `charged ${made.body.cost_microdollars} µ$ for a quote of ${quote.body.price_microdollars} µ$`);
      check(made.headers.get('X-Cost-Microdollars') === String(made.body.cost_microdollars), 'X-Cost-Microdollars differs from cost_microdollars');
      check(made.headers.get('X-Balance-Microdollars') === String(made.body.balance_microdollars), 'an owner sees X-Balance-Microdollars equal to balance_microdollars');
      check(await balanceOf(ctx, owner) === before - made.body.cost_microdollars, 'the balance did not fall by exactly the charge');
    }
  },
  {
    id: 'rest.money.insufficient', spec: 'spec/conventions.md (balance refusals); frontend/docs/index.html (Errors)',
    title: 'A billable call the balance cannot cover is a 402 with the price and a top-up link, and does nothing',
    async run(ctx) {
      const owner = await ctx.owner('broke');
      const refused = await ctx.call('POST', '/api/v1/credentials', { auth: owner.authorization, body: await credentialBody() });
      checkError(refused, 402, 'insufficient_balance', 'POST /api/v1/credentials with no money');
      check(Number.isSafeInteger(refused.body.required_microdollars) && refused.body.required_microdollars > 0, `402: required_microdollars must give the price: ${describe(refused)}`);
      check(typeof refused.body.topup_url === 'string' && /^https?:\/\//.test(refused.body.topup_url), `402: topup_url must link to where money is added: ${describe(refused)}`);
      const listed = await ctx.call('GET', '/api/v1/credentials', { auth: owner.authorization });
      check(listed.status === 200 && listed.body.items.length === 0, 'a refused call issued a credential');
    }
  },
  {
    id: 'rest.money.idempotency', spec: 'spec/conventions.md (Idempotency-Key)',
    title: 'Repeating a billable POST with its Idempotency-Key returns the first result and charges once; another body is refused',
    async run(ctx) {
      const owner = await ctx.owner('idem');
      await ctx.fund(owner, 1_000_000);
      const body = await credentialBody();
      const headers = { 'Idempotency-Key': `conformance-${ctx.run}` };
      const first = await ctx.call('POST', '/api/v1/credentials', { auth: owner.authorization, body, headers });
      check(first.status === 200, `first POST /api/v1/credentials: ${describe(first)}`);
      const after = await balanceOf(ctx, owner);
      const again = await ctx.call('POST', '/api/v1/credentials', { auth: owner.authorization, body, headers });
      check(again.status === 200 && again.body.cid === first.body.cid && again.body.credential === first.body.credential, `the repeat must return the first credential: ${describe(again)}`);
      check(again.body.cost_microdollars === 0 && again.headers.get('X-Cost-Microdollars') === '0', 'the repeat must cost nothing');
      check(await balanceOf(ctx, owner) === after, 'the repeat changed the balance');
      checkError(await ctx.call('POST', '/api/v1/credentials', { auth: owner.authorization, body: await credentialBody(), headers }), 422, 'idempotency_key_reused', 'the same key with another body');
      const listed = await ctx.call('GET', '/api/v1/credentials', { auth: owner.authorization });
      check(listed.body.items.length === 1, `one credential must exist, found ${listed.body.items.length}`);
    }
  },
  {
    id: 'rest.lists.cursor', spec: 'spec/conventions.md (lists)',
    title: 'Lists page with an opaque cursor and next_cursor',
    async run(ctx) {
      const owner = await ctx.owner('lists');
      await ctx.fund(owner, 1_000_000);
      for (let i = 0; i < 3; i++) check((await ctx.call('POST', '/api/v1/credentials', { auth: owner.authorization, body: await credentialBody() })).status === 200, 'issuing credentials to list');
      for (const path of ['/api/v1/transactions', '/api/v1/credentials', '/api/v1/devices', '/api/v1/audit']) {
        const seen = new Set(); let cursor = null; let pages = 0;
        do {
          const page = await ctx.call('GET', cursor ? `${path}?cursor=${encodeURIComponent(cursor)}` : path, { auth: owner.authorization });
          check(page.status === 200 && Array.isArray(page.body.items), `GET ${path}: ${describe(page)}`);
          check('next_cursor' in page.body && (page.body.next_cursor === null || typeof page.body.next_cursor === 'string'), `GET ${path}: next_cursor must be present, a string or null`);
          for (const item of page.body.items) { const key = JSON.stringify(item); check(!seen.has(key), `GET ${path}: an item came back on two pages`); seen.add(key); }
          cursor = page.body.next_cursor; pages++;
        } while (cursor && pages < 50);
        check(!cursor, `GET ${path}: more than 50 pages`);
        if (path !== '/api/v1/audit') check(seen.size >= 3, `GET ${path}: expected at least 3 items, got ${seen.size}`);
      }
    }
  }
];

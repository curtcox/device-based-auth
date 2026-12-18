// Errors, CORS and access control. Every operation in the reference OpenAPI document declares its
// access (`x-access`): a caller without the right credential is refused before anything happens.
import { check, checkError, describe } from '../context.js';
import { operations } from './discovery.js';

/** A concrete path for an OpenAPI path template: every {param} becomes a harmless placeholder. */
export const concrete = path => path.replace(/\{[^}]+\}/g, 'conformance0');

/** Which callers an access level admits (`src/auth/scopes.js` in the reference). */
const OPEN = new Set(['public']);
const ANY_CALLER = new Set(['public', 'authenticated']);

/** A request for an operation with `auth`; bodies are an empty JSON object. */
function request(ctx, { method, path }, auth) {
  const upper = method.toUpperCase();
  return ctx.call(upper, concrete(path), { auth, ...(upper === 'GET' || upper === 'DELETE' ? {} : { body: {} }) });
}

async function each(items, limit, run) {
  const queue = [...items]; const workers = [];
  for (let i = 0; i < limit; i++) workers.push((async () => { while (queue.length) await run(queue.shift()); })());
  await Promise.all(workers);
}

export const cases = [
  {
    id: 'rest.errors.not-found', spec: 'spec/conventions.md (errors)',
    title: 'An unknown API path is a JSON 404',
    async run(ctx) {
      checkError(await ctx.call('GET', '/api/v1/conformance-no-such-route'), 404, 'not_found', 'GET /api/v1/conformance-no-such-route');
    }
  },
  {
    id: 'rest.errors.invalid-json', spec: 'spec/conventions.md (errors)',
    title: 'A body that is not JSON is a JSON 400',
    async run(ctx) {
      checkError(await ctx.call('POST', '/api/v1/enrollments', { body: '{not json' }), 400, null, 'POST /api/v1/enrollments with a broken body');
    }
  },
  {
    id: 'rest.errors.idempotency-key', spec: 'frontend/openapi.json (components.parameters.IdempotencyKey)',
    title: 'An Idempotency-Key longer than 128 characters is refused',
    async run(ctx) {
      checkError(await ctx.call('GET', '/health', { headers: { 'Idempotency-Key': 'k'.repeat(129) } }), 400, 'invalid_idempotency_key', 'a 129-character Idempotency-Key');
    }
  },
  {
    id: 'rest.cors', spec: 'spec/conventions.md (billable responses)',
    title: 'The API answers preflights and exposes the cost, balance and nonce headers',
    async run(ctx) {
      const preflight = await ctx.fetch('/api/v1/whoami', { method: 'OPTIONS', headers: { Origin: 'https://app.example', 'Access-Control-Request-Method': 'POST', 'Access-Control-Request-Headers': 'authorization, dpop, content-type, idempotency-key' } });
      check(preflight.status >= 200 && preflight.status < 300, `OPTIONS /api/v1/whoami: ${preflight.status}`);
      check(preflight.headers.get('Access-Control-Allow-Origin') === '*', 'preflight: Access-Control-Allow-Origin must be *');
      const allowed = (preflight.headers.get('Access-Control-Allow-Headers') || '').toLowerCase();
      for (const name of ['authorization', 'dpop', 'content-type', 'idempotency-key']) check(allowed.includes(name), `preflight: Access-Control-Allow-Headers lacks ${name}`);
      const response = await ctx.fetch('/health', { headers: { Origin: 'https://app.example' } });
      const exposed = (response.headers.get('Access-Control-Expose-Headers') || '').toLowerCase();
      for (const name of ['x-cost-microdollars', 'x-balance-microdollars', 'dpop-nonce']) check(exposed.includes(name), `GET /health: Access-Control-Expose-Headers lacks ${name}`);
    }
  },
  {
    id: 'rest.access.anonymous', spec: 'frontend/openapi.json (x-access)',
    title: 'Every operation that is not public refuses a caller without credentials with a JSON 401',
    async run(ctx) {
      const problems = [];
      const closed = operations(ctx.reference).filter(entry => !OPEN.has(entry.op['x-access']));
      await each(closed, 8, async entry => {
        const response = await request(ctx, entry);
        if (response.status !== 401 || typeof response.body?.code !== 'string') problems.push(`${entry.method.toUpperCase()} ${entry.path}: ${describe(response)}`);
      });
      check(!problems.length, `${problems.length} of ${closed.length} operations did not answer 401:\n    ${problems.slice(0, 20).join('\n    ')}`);
    }
  },
  {
    id: 'rest.access.bad-credential', spec: 'spec/credential.md; frontend/openapi.json (x-access)',
    title: 'Every operation that is not public refuses a credential that does not verify with a JSON 401',
    async run(ctx) {
      const problems = [];
      const closed = operations(ctx.reference).filter(entry => !OPEN.has(entry.op['x-access']));
      await each(closed, 8, async entry => {
        const response = await request(ctx, entry, 'DBA conformance.not.a-credential');
        if (response.status !== 401 || typeof response.body?.code !== 'string') problems.push(`${entry.method.toUpperCase()} ${entry.path}: ${describe(response)}`);
      });
      check(!problems.length, `${problems.length} of ${closed.length} operations did not answer 401:\n    ${problems.slice(0, 20).join('\n    ')}`);
    }
  },
  {
    id: 'rest.access.scopes', spec: 'frontend/openapi.json (x-access); frontend/docs/index.html (API keys)',
    title: 'An API key with one scope is refused with a JSON 403 by every operation needing another scope, a session or a device',
    async run(ctx) {
      const owner = await ctx.owner('scopes');
      // API keys pay for reads.
      await ctx.fund(owner, 100_000);
      const refused = operations(ctx.reference).filter(entry => !ANY_CALLER.has(entry.op['x-access']) && entry.op['x-access'] !== 'account:read');
      // An API key has a request limit per minute (120 in the reference): spread the calls over
      // enough keys to stay well under it.
      const keys = [];
      for (let i = 0; i < Math.ceil(refused.length / 60); i++) {
        const made = await ctx.call('POST', '/api/v1/keys', { auth: owner.authorization, body: { name: `conformance ${i}`, scopes: ['account:read'] } });
        check(made.status === 200 && typeof made.body.secret === 'string', `POST /api/v1/keys: ${describe(made)}`);
        keys.push(`ApiKey ${made.body.secret}`);
      }
      const problems = [];
      let next = 0;
      await each(refused, 8, async entry => {
        const response = await request(ctx, entry, keys[Math.floor(next++ / 60)]);
        if (response.status !== 403 || typeof response.body?.code !== 'string') problems.push(`${entry.method.toUpperCase()} ${entry.path} (${entry.op['x-access']}): ${describe(response)}`);
      });
      check(!problems.length, `${problems.length} of ${refused.length} operations did not answer 403:\n    ${problems.slice(0, 20).join('\n    ')}`);
      const allowed = await ctx.call('GET', '/api/v1/account', { auth: keys[0] });
      check(allowed.status === 200, `GET /api/v1/account with an account:read key: ${describe(allowed)}`);
    }
  }
];

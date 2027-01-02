/**
 * Durable Objects that answer only this Worker. Every call rpc() makes carries a key derived from
 * TOKEN_SIGNING_KEY, and an object refuses a call without it, whoever holds a binding to it. Each way
 * into the Worker (a request, the cron, an object starting) names the key for its bindings once, so
 * no operation, object or caller has code for it.
 */
import { createHmac, timingSafeEqual } from 'node:crypto';
import { ApiError, errorResponse } from '../utils/errors.js';
import { CALLER_KEY_HEADER, sendCallerKey } from '../utils/caller-key.js';

/** Every Durable Object binding in wrangler.toml (own-callers.test.js compares them). */
export const OBJECT_BINDINGS = ['ACCOUNTS', 'STATUS', 'REGISTRY', 'ENROLLMENTS', 'SAFETY', 'ROSTERS', 'PROVIDERS_DO'];

let derived = { secret: null, key: null };
/** The key for `env`, or null without TOKEN_SIGNING_KEY. Derived once for each secret. */
function keyFor({ TOKEN_SIGNING_KEY: secret }) {
  if (!secret) return null;
  if (derived.secret !== secret) derived = { secret, key: createHmac('sha256', secret).update('dba-own-caller').digest('base64url') };
  return derived.key;
}

/** Send this Worker's key with every call through `env`'s Durable Object bindings. */
export function identifyCalls(env) {
  const key = keyFor(env);
  if (key) for (const name of OBJECT_BINDINGS) if (env[name]) sendCallerKey(env[name], key);
}

function isOwnCaller(given, key) {
  if (!key || given?.length !== key.length) return false;
  const [a, b] = [given, key].map(value => Buffer.from(value));
  return a.length === b.length && timingSafeEqual(a, b);
}

/**
 * The same Durable Object class, answering only calls that carry this Worker's key. Its alarm is
 * Cloudflare's own clock, which no binding can ring. Without TOKEN_SIGNING_KEY it refuses every call.
 */
export function ownCallersOnly(Stored) {
  return class extends Stored {
    #env;
    constructor(ctx, env) { super(ctx, env); this.#env = env; identifyCalls(env); }

    async fetch(request) {
      if (isOwnCaller(request.headers.get(CALLER_KEY_HEADER), keyFor(this.#env))) return super.fetch(request);
      console.error(`${Stored.name}: refused a call without this service's key`);
      // 503: a caller of our own can only see this while a new signing key spreads, and may try again.
      return errorResponse(new ApiError(503, 'caller_not_recognized', 'This request could not be served just now; try again'));
    }
  };
}

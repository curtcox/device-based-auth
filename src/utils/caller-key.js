/**
 * What each Durable Object binding's calls carry to show that they come from this Worker
 * (src/auth/own-callers.js). It is kept by binding, so that rpc() needs nothing but the binding it
 * is given, and only for as long as the binding is in use.
 */
const keys = new WeakMap();

/** The header rpc() sends it in. Cloudflare redacts a header whose name contains "key" from its logs. */
export const CALLER_KEY_HEADER = 'DBA-Caller-Key';

/** From now on, send `key` with every call through `namespace`. */
export const sendCallerKey = (namespace, key) => { keys.set(namespace, key); };

/** The key for calls through `namespace`, or undefined when none was set. */
export const callerKey = namespace => keys.get(namespace);

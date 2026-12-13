import { createDohResolver } from '../../packages/verify/src/dns.js';
import { failsOnAddressAlone } from './address-check.js';

// One resolver per environment (a Worker has one; tests make many), so its TTL-bounded cache is
// shared by every decision an isolate makes and never crosses environments.
const resolvers = new WeakMap();

/** The DNS-over-HTTPS resolver online decisions use (packages/verify/src/dns.js; env.DNS_FETCH in tests). */
export function onlineResolver(env) {
  let resolver = resolvers.get(env);
  if (!resolver) {
    resolver = createDohResolver({ ...(env.DOH_ENDPOINT ? { endpoint: env.DOH_ENDPOINT } : {}), fetch: env.DNS_FETCH || ((...args) => fetch(...args)) });
    resolvers.set(env, resolver);
  }
  return resolver;
}

/**
 * The host names in `net.client.addresses.dns` of grants that, evaluated without DNS, fail on the
 * address alone: only their answers could change the decision (B10 gap: /authorize did not resolve
 * DNS, so such grants always denied online with dns_unresolved).
 */
export function dnsNamesToResolve(grants, results) {
  const names = new Set();
  (Array.isArray(grants) ? grants : []).forEach((g, i) => {
    const listed = g?.net?.client?.addresses?.dns?.names;
    if (Array.isArray(listed) && failsOnAddressAlone(results?.[i])) for (const n of listed) if (typeof n === 'string') names.add(n);
  });
  return [...names];
}

/** Resolve what could change the decision; {} when nothing needs it. */
export async function resolveOnlineDns(env, grants, results) {
  const names = dnsNamesToResolve(grants, results);
  return names.length ? onlineResolver(env).resolveAll(names) : {};
}

import { inspectCredential, serverRules, serverNeeds, meetsServerRules, newRttChallenge, verifyRttEcho, createDohResolver, createAddressListResolver, RTT_CHALLENGE_HEADER, RTT_ECHO_HEADER, newRouteChallenge, responseRouteFromHeaders, verifyResponseRoute, ROUTE_CHALLENGE_HEADER } from '@devicebasedauth/verify';
import { UsageError } from './errors.js';

/**
 * The server rules of a credential (`net.server`, B10 N7) checked by the CLI before it sends the
 * credential to `url`: the addresses the site's name resolves to, a timed round trip the site
 * signs with its audience's `server_keys`, and (net.server.route, done/server_routes.md) the
 * response hops of the owner's relays, checked on a HEAD sent through `relay` (an inline
 * `dba relay` whose upstream is the site).
 *
 * `io`: { lookup(host) → [addresses], fetch, audience(name) → public audience record, now(),
 * clock() (ms, monotonic), verifyRelay(credential) → payload }. Returns { pin: address | null,
 * via: URL | null } (pin: connect only there; via: send to this relay URL instead), or throws a
 * UsageError naming why the site does not meet any rule.
 */
export async function serverCheck({ credential, url, canPin, relay = null }, io) {
  const { payload } = inspectCredential(credential);
  const host = new URL(url).hostname.replace(/^\[|\]$/g, '');
  const aud = (payload.aud || []).find(a => host === a || host.endsWith(`.${a}`)) ?? null;
  const record = aud ? await io.audience(aud).catch(() => null) : null;
  const rules = serverRules(payload.grants, record?.namespace);
  if (rules === null) return { pin: null, via: null };
  const needs = serverNeeds(rules);
  checkSupported(needs, { host, url, canPin, relay });
  const via = relay ? relayUrl(relay, url) : null;
  const context = await serverContext({ rules, needs, url, via, payload, aud, serverKeys: record?.server_keys }, io);
  // Through a relay the device never connects to the site itself: the route's upstream decides.
  const candidates = needs.addresses && !needs.route ? await io.lookup(host) : [undefined];
  for (const address of candidates) {
    if (meetsServerRules(rules, { ...context, address }).ok) return { pin: address ?? null, via };
  }
  throw new UsageError(refusal({ host, aud, rules, needs, context: { ...context, address: candidates[0] } }));
}

/** What the evaluator is told about the site: its addresses, its route, and its round trip. */
async function serverContext({ rules, needs, url, via, payload, aud, serverKeys }, io) {
  const context = needs.addresses ? await resolveAddresses(rules, io) : {};
  if (needs.route) return { ...context, ...await checkRoute({ url, via, payload, aud, keys: needs.latency ? serverKeys : null }, io) };
  return needs.latency ? { ...context, rtt_ms: await timeServer({ url, keys: serverKeys }, io) } : context;
}

/** Why the site meets no rule, with what it must answer when its round trip could not be timed. */
function refusal({ host, aud, rules, needs, context }) {
  const why = meetsServerRules(rules, context).reasons.map(r => r.join(', ')).join('; ');
  const untimed = needs.latency && context.rtt_ms === undefined ? `. ${aud ?? host} must answer ${RTT_CHALLENGE_HEADER} with a ${RTT_ECHO_HEADER} signed by its audience's server_keys` : '';
  return `${host} does not meet this credential's server rules (net.server): ${why}${untimed}.`;
}

/** Refuse rules this command cannot check, saying which one can. */
function checkSupported(needs, { host, url, canPin, relay }) {
  if (needs.route && !relay) throw new UsageError(`This credential only talks to ${host} through its owner's relays (net.server.route): server_route_unsupported here. Use dba curl --dba-relay=URL with an inline dba relay whose upstream is ${new URL(url).origin}.`);
  if (relay && !needs.route) throw new UsageError('--dba-relay is only for credentials whose grants need a server route (net.server.route)');
  if (needs.addresses && !canPin) throw new UsageError(`This credential only talks to servers at addresses its grants list (net.server.addresses), and this command cannot make the program that sends the request connect only there. Use dba curl, which pins the connection.`);
}

/** The DNS names and address lists the rules name, resolved for the evaluator's context. */
async function resolveAddresses(rules, io) {
  const addresses = rules.map(r => r.addresses).filter(Boolean);
  const names = addresses.flatMap(a => a.dns?.names ?? []);
  const lists = addresses.flatMap(a => a.lists ?? []);
  return {
    ...(names.length ? { dns: await createDohResolver({ fetch: io.fetch }).resolveAll(names) } : {}),
    ...(lists.length ? { address_lists: await createAddressListResolver({ fetch: io.fetch }).resolveAll(lists) } : {})
  };
}

/**
 * One round trip to the site, timed from send to headers, counted only when the site signed the
 * echo of our challenge with one of its audience's server keys. undefined otherwise.
 */
export async function timeServer({ url, keys }, io) {
  if (!Array.isArray(keys) || !keys.length) return undefined;
  const challenge = newRttChallenge();
  const started = io.clock();
  let response;
  try { response = await io.fetch(url, { method: 'HEAD', headers: { [RTT_CHALLENGE_HEADER]: challenge }, redirect: 'manual' }); } catch { return undefined; }
  const elapsed = io.clock() - started;
  try { await response.body?.cancel(); } catch { /* nothing to read */ }
  // The echo names the request it answers: our HEAD, not the method we will send later.
  const ok = await verifyRttEcho(response.headers.get(RTT_ECHO_HEADER), { keys, challenge, method: 'HEAD', url, now: io.now() });
  return ok ? Math.round(elapsed) : undefined;
}

/** The relay URL that carries `url`: the relay's origin with the site URL's path and query. */
export function relayUrl(relay, url) {
  const r = new URL(relay); const u = new URL(url);
  if (!['http:', 'https:'].includes(r.protocol)) throw new UsageError('--dba-relay must be an http(s):// URL');
  return `${r.origin}${u.pathname}${u.search}`;
}

/**
 * One HEAD through the relay with a route challenge (and, for a latency rule, an RTT challenge
 * timed on the same round trip): { route } or { route_error }, plus rtt_ms when timed and signed.
 */
export async function checkRoute({ url, via, payload, aud, keys }, io) {
  const chal = newRouteChallenge();
  const rtt = Array.isArray(keys) && keys.length ? newRttChallenge() : null;
  const started = io.clock();
  let response;
  try { response = await io.fetch(via, { method: 'HEAD', headers: { [ROUTE_CHALLENGE_HEADER]: chal, ...(rtt ? { [RTT_CHALLENGE_HEADER]: rtt } : {}) }, redirect: 'manual' }); }
  catch { return { route_error: 'relay_unreachable' }; }
  const elapsed = io.clock() - started;
  try { await response.body?.cancel(); } catch { /* nothing to read */ }
  const carried = responseRouteFromHeaders(response.headers) ?? { hops: [], credentials: [] };
  const checked = await verifyResponseRoute({ ...carried, chal, method: 'HEAD', url, audience: aud, account: payload.acct, now: io.now(), verifyRelay: io.verifyRelay });
  const timed = rtt && await verifyRttEcho(response.headers.get(RTT_ECHO_HEADER), { keys, challenge: rtt, method: 'HEAD', url, now: io.now() });
  return { ...checked, ...(timed ? { rtt_ms: Math.round(elapsed) } : {}) };
}

/** curl's --resolve for a pinned address: host:port:address (IPv6 in brackets). */
export function curlResolve(url, address) {
  const u = new URL(url);
  const port = u.port || (u.protocol === 'https:' ? 443 : 80);
  return ['--resolve', `${u.hostname}:${port}:${address.includes(':') ? `[${address}]` : address}`];
}

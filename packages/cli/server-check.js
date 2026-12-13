import { inspectCredential, serverRules, serverNeeds, meetsServerRules, newRttChallenge, verifyRttEcho, createDohResolver, createAddressListResolver, RTT_CHALLENGE_HEADER, RTT_ECHO_HEADER } from '@devicebasedauth/verify';
import { UsageError } from './errors.js';

/**
 * The server rules of a credential (`net.server`, B10 N7) checked by the CLI before it sends the
 * credential to `url`: the addresses the site's name resolves to, and a timed round trip the site
 * signs with its audience's `server_keys`. Routes are refused: no CLI command can enforce one yet.
 *
 * `io`: { lookup(host) → [addresses], fetch, audience(name) → public audience record, now(),
 * clock() (ms, monotonic) }. Returns { pin: address | null } (pin: connect only there), or throws
 * a UsageError naming why the site does not meet any rule.
 */
export async function serverCheck({ credential, url, canPin }, io) {
  const { payload } = inspectCredential(credential);
  const host = new URL(url).hostname.replace(/^\[|\]$/g, '');
  const aud = (payload.aud || []).find(a => host === a || host.endsWith(`.${a}`)) ?? null;
  const record = aud ? await io.audience(aud).catch(() => null) : null;
  const rules = serverRules(payload.grants, record?.namespace);
  if (rules === null) return { pin: null };
  const needs = serverNeeds(rules);
  if (needs.addresses && !canPin) throw new UsageError(`This credential only talks to servers at addresses its grants list (net.server.addresses), and this command cannot make the program that sends the request connect only there. Use dba curl, which pins the connection.`);
  const context = {};
  if (needs.addresses) {
    const pseudo = rules.filter(r => r.addresses).map(r => ({ net: { client: { addresses: r.addresses } } }));
    const names = pseudo.flatMap(g => g.net.client.addresses.dns?.names ?? []);
    const lists = pseudo.flatMap(g => g.net.client.addresses.lists ?? []);
    if (names.length) context.dns = await createDohResolver({ fetch: io.fetch }).resolveAll(names);
    if (lists.length) context.address_lists = await createAddressListResolver({ fetch: io.fetch }).resolveAll(lists);
  }
  if (needs.latency) context.rtt_ms = await timeServer({ url, keys: record?.server_keys }, io);
  const candidates = needs.addresses ? await io.lookup(host) : [undefined];
  for (const address of candidates) {
    if (meetsServerRules(rules, { ...context, address }).ok) return { pin: address ?? null };
  }
  const why = meetsServerRules(rules, { ...context, address: candidates[0] }).reasons.map(r => r.join(', ')).join('; ');
  throw new UsageError(`${host} does not meet this credential's server rules (net.server): ${why}${needs.latency && context.rtt_ms === undefined ? `. ${aud ?? host} must answer ${RTT_CHALLENGE_HEADER} with a ${RTT_ECHO_HEADER} signed by its audience's server_keys` : ''}.`);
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

/** curl's --resolve for a pinned address: host:port:address (IPv6 in brackets). */
export function curlResolve(url, address) {
  const u = new URL(url);
  const port = u.port || (u.protocol === 'https:' ? 443 : 80);
  return ['--resolve', `${u.hostname}:${port}:${address.includes(':') ? `[${address}]` : address}`];
}

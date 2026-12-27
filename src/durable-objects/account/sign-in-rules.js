/**
 * The account's sign-in settings as rules: merging a change into them, whether the gates and address
 * lists they name can be used, and whether a change loosens them, so that the gates it loosens approve
 * it first. Applying and storing them is sign-in.js.
 */
import { assert } from '../../utils/errors.js';
import { ipInCidr } from '../../../packages/verify/src/ip.js';
import { gateActive, loadGates, looseningEntries, signInGateLists } from '../gates.js';
import { canMeet } from '../circle-people.js';

/** The settings after a change; each net key replaces its own rule, and one left out keeps it. */
export function mergedSettings(current, settings) {
  const merged = { ...current, ...settings, audiences: settings.audiences ?? current.audiences ?? {} };
  if (settings.net) merged.net = { default: null, audiences: {}, dashboard: null, ...current.net, ...settings.net };
  return merged;
}

/**
 * The entries a change loosens that must approve it, at most three. An entry none of whose gates
 * can answer any more could never approve, so it does not hold the change up: a removed circle
 * (which no longer gates sign-in either), or a gate deleted before deleting a named gate was
 * refused (^deleted-gate-lockout).
 */
export async function heldLoosening(tx, current, merged) {
  const changed = [...looseningEntries(current, merged), ...netLoosening(current, merged)].filter((e, i, all) => all.findIndex(x => JSON.stringify(x) === JSON.stringify(e)) === i);
  const usable = await loadGates(tx, changed.flatMap(e => e.any));
  return changed.filter(e => e.any.some(id => gateActive(usable.get(id)))).slice(0, 3);
}

/** A rule may name only the account's own live address lists. */
export async function requireLiveLists(tx, { net }) {
  const rules = [net?.default, net?.dashboard, ...Object.values(net?.audiences || {})];
  for (const l of rules.flatMap(rule => rule?.client.addresses?.lists || [])) {
    const meta = await tx.get(`adl:${l.id}`);
    assert(meta && !meta.deleted_at, 'unknown_address_list', `Address list ${l.id} is not one of this account's lists`, 400);
  }
}

/** The gates that settings name exist, and none could lock the owner out. */
export async function requireUsableGates(tx, current, merged) {
  const named = [merged.default, merged.dashboard, ...Object.values(merged.audiences)].filter(Boolean).flatMap(entries => entries.flatMap(e => e.any));
  const gates = await loadGates(tx, named);
  // Each gate the change adds must be live; one the settings already named may have gone since,
  // and keeping it is no reason to refuse an unrelated change (it still approves nothing).
  const before = new Set(signInGateLists(current).flatMap(([, entries]) => entries.flatMap(e => e.any)));
  for (const id of new Set(named)) assert(before.has(id) || gateActive(gates.get(id)), 'unknown_gate', `Gate ${id} does not exist or is not set up yet`, 400);
  for (const [id, gate] of gates) {
    if (before.has(id) || !gate.owner_votes) continue;
    assert(canMeet(gate, gate.members.filter(m => m.approval_announced !== false), true), 'circle_not_ready', `Your own vote does not count for a sign-in, and the others in circle ${id} cannot meet its rule alone`, 409);
  }
  // A group gate in the dashboard's own gate would lock the owner out when the team is away
  // (todo/group_gate.md decision 6).
  assert(!merged.dashboard?.some(e => e.any.some(id => gates.get(id)?.kind === 'group')), 'invalid_gates', 'A group gate cannot guard your own dashboard sign-in', 400);
}

/** The sign-in network rule for a site: its own, else the default (null when neither is set). */
export function signInNet(settings, client_id) {
  const audiences = settings.net?.audiences || {};
  return Object.hasOwn(audiences, client_id) ? audiences[client_id] : settings.net?.default ?? null;
}

/** The sign-in network rule for a site; null names the default one. */
const ruleFor = (settings, site) => site === null ? settings.net?.default ?? null : signInNet(settings, site);

/**
 * Removing or changing a sign-in network rule loosens it unless the new one allows no more
 * addresses: each new CIDR inside an old one, no list or host name the old one did not name, and
 * DNSSEC still required if it was. Such a change waits for the gates that guard that sign-in (the
 * site's own list, else the default), like loosening the gates themselves.
 */
function netLoosening(current, merged) {
  const out = [];
  // The dashboard's own rule waits for the dashboard gate (none: the change applies at once).
  const before = current.net?.dashboard ?? null; const after = merged.net?.dashboard ?? null;
  if (before && !(after && ruleNarrower(after, before))) out.push(...(current.dashboard || []));
  const sites = new Set([null, ...Object.keys(current.net?.audiences || {})]);
  for (const site of sites) {
    const before = ruleFor(current, site);
    if (!before) continue;
    const after = ruleFor(merged, site);
    if (after && ruleNarrower(after, before)) continue;
    out.push(...((site === null ? current.default : current.audiences?.[site] ?? current.default) || []));
  }
  return out;
}

/** Does rule `a` allow no sign-in that `b` refuses: addresses as narrow, latency as strict (as low, as few samples)? */
function ruleNarrower(a, b) {
  const addresses = !b.client.addresses || (a.client.addresses && narrower(a.client.addresses, b.client.addresses));
  const lb = b.client.latency; const la = a.client.latency;
  return addresses && (!lb || (la && la.max_rtt_ms <= lb.max_rtt_ms && la.samples <= lb.samples));
}

/** Does address source `a` allow no address that `b` does not? */
function narrower(a, b) {
  const inside = c => (b.cidrs || []).some(o => cidrInside(c, o));
  const listIds = new Set((b.lists || []).map(l => l.id));
  const names = new Set(b.dns?.names || []);
  return (a.cidrs || []).every(inside) && (a.lists || []).every(l => listIds.has(l.id))
    && (a.dns?.names || []).every(n => names.has(n)) && (!a.dns || !b.dns?.dnssec || a.dns.dnssec === true);
}

/** The ids of the address lists any sign-in network rule names (they may not be changed while named). */
export function signInListIds(settings) {
  return new Set([settings?.net?.default, settings?.net?.dashboard, ...Object.values(settings?.net?.audiences || {})].flatMap(rule => (rule?.client.addresses?.lists || []).map(l => l.id)));
}

function cidrInside(inner, outer) {
  const [ia, ib] = inner.split('/'); const [, ob] = outer.split('/');
  return ipInCidr(ia, outer) && Number(ib) >= Number(ob) && ia.includes(':') === outer.includes(':');
}

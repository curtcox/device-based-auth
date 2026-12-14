import { assert } from '../utils/errors.js';
import { parseCidr } from '../../packages/verify/src/ip.js';
import { RELAY_ACTION } from '../../packages/verify/src/route.js';

/** The action a relay's credential needs (spec/relays.md §2); its resources name the audiences it may carry requests to. */
export { RELAY_ACTION };
/** At most this many egress ranges per relay (done/network_constraints.md §6). */
export const RELAY_EGRESS_MAX = 16;

/**
 * The owner's `relay: { egress }` for a relay credential (B10 N5): the CIDR ranges the relay's
 * forwarded requests leave from, which route verification chains the peer address through. Only
 * the owner sets it (never a delegating device or a workload, never the device's own enrollment
 * request), and only on a credential with a `dba:relay:forward` grant. Returns the device claim's
 * `relay` member, or null.
 */
export function cleanRelay(relay, grants, { delegated = false, workload = false } = {}) {
  if (relay === undefined || relay === null) return null;
  assert(!delegated, 'not_narrower', 'Only the account owner can make a relay; a delegating device cannot', 403);
  assert(!workload, 'invalid_relay', 'Workload credentials cannot be relays');
  assert(typeof relay === 'object' && !Array.isArray(relay) && Object.keys(relay).every(k => k === 'egress'), 'invalid_relay', 'relay is { egress: [CIDR, …] }');
  assert(Array.isArray(relay.egress) && relay.egress.length >= 1 && relay.egress.length <= RELAY_EGRESS_MAX, 'invalid_relay', `relay.egress must list 1–${RELAY_EGRESS_MAX} address ranges the relay sends from`);
  const egress = relay.egress.map((cidr, i) => {
    const parsed = typeof cidr === 'string' ? parseCidr(cidr.trim()) : null;
    assert(parsed, 'invalid_relay', `relay.egress[${i}] must be an IPv4 or IPv6 range like 203.0.113.0/24 (one address needs /32 or /128)`);
    const host = BigInt(parsed.bits - parsed.prefix);
    assert(((parsed.value >> host) << host) === parsed.value, 'invalid_relay', `relay.egress[${i}] (${cidr}) has bits set after the /${parsed.prefix}`);
    return cidr.trim().toLowerCase();
  });
  assert(Array.isArray(grants) && grants.some(g => Array.isArray(g?.actions) && g.actions.includes(RELAY_ACTION)), 'invalid_relay', `A relay needs a grant for ${RELAY_ACTION} (its resources name the audiences it may forward to)`);
  return { egress: [...new Set(egress)].sort() };
}

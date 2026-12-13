import { resolveAddressLists } from '../services/address-lists.js';
import { onlineResolver } from '../services/online-dns.js';
import { grantDnsNames } from '../../packages/verify/src/dns.js';
import { checkNetClient } from '../../packages/verify/src/net.js';
import { rttChallenge } from '../auth/dba-net.js';

/**
 * GET /api/v1/net-test (B10 N9, `dba net test`): what devicebasedauth.org sees of this device's
 * network, and how each grant's net.client fares against it. It always times the round trip
 * first (a timed DPoP nonce challenge, ?samples=1–5). Lists and DNS names are looked up; address
 * webhooks and relays are not asked, so grants that need them report it.
 */
export async function netTest(request, env, auth) {
  const device = auth.device;
  const wanted = Math.min(5, Math.max(1, Number.parseInt(new URL(request.url).searchParams.get('samples') ?? '1', 10) || 1));
  const taken = device.rtt?.samples ?? 0;
  if (taken < wanted) await rttChallenge(env, device, { samples_left: wanted - taken });
  const grants = device.payload.grants;
  const withNet = grants.filter(g => g?.net?.client);
  const names = grantDnsNames(withNet);
  const [address_lists, dns] = await Promise.all([resolveAddressLists(env, withNet), names.length ? onlineResolver(env).resolveAll(names) : {}]);
  const context = { location: device.location, online: true, address_lists, dns };
  return {
    address: device.location?.network?.ip ?? null, rtt_ms: device.rtt.rtt_ms, samples: device.rtt.samples,
    grants: grants.map((g, index) => {
      if (!g?.net?.client) return { index, actions: g.actions, net: false, ok: true, reasons: [] };
      const reasons = []; checkNetClient(g.net.client, context, reasons, {});
      return { index, actions: g.actions, net: true, ok: !reasons.length, reasons };
    })
  };
}

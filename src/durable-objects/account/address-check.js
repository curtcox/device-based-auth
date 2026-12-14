import { assert } from '../../utils/errors.js';
import { charge } from '../ledger.js';
import { price } from '../../utils/pricing.js';
import { gateKey } from '../gates.js';

/** Cached answers kept per address webhook; the oldest go first. */
export const ADDRESS_CACHE_ENTRIES = 256;
const cacheKey = id => `addrcache:${id}`;

/**
 * Webhook address checks (B10 N6, done/network_constraints.md §5), in the account that owns the
 * webhooks. The Worker posts the checks itself, so no Durable Object waits on a customer's
 * server: prepare reads the cache and charges for each question to send, store caches answers.
 * Mixed into AccountDO (account-do.js): `this` is the account's Durable Object.
 */
export class AccountAddressCheck {
  /**
   * { gates, addr, audience } → { answers: { id: allow } from the cache, ask: [{ id, url,
   * public_jwk }] }. A gate that is missing, not an active address webhook, or that this account
   * cannot pay to ask is left out of both: it allows nothing.
   */
  async op_address_check_prepare({ gates, addr, audience }, now) {
    assert(Array.isArray(gates) && gates.length <= 2 && gates.every(g => typeof g === 'string') && typeof addr === 'string' && addr.length <= 64, 'invalid_request', 'Invalid address check');
    const answers = {}; const ask = [];
    for (const id of gates) {
      const gate = await this.storage.get(gateKey(id));
      if (gate?.kind !== 'webhook' || gate.purpose !== 'address' || (gate.state ?? 'active') !== 'active') continue;
      const hit = (await this.storage.get(cacheKey(id)))?.[addr];
      if (hit && hit.until > now) { answers[id] = hit.allow; continue; }
      try {
        await this.tx(tx => charge(tx, { kind: 'address_check', amount: price('address_check'), aggregate: true, detail: typeof audience === 'string' ? { audience } : undefined }, now));
      } catch (error) {
        if (error.status === 402 || error.status === 503) continue;
        throw error;
      }
      ask.push({ id, url: gate.url, public_jwk: gate.public_jwk });
    }
    return { answers, ask };
  }

  /** { addr, results: [{ id, allow, cache_s }] }: remember answers for up to cache_s (≤ 300) seconds. */
  async op_address_check_store({ addr, results }, now) {
    assert(typeof addr === 'string' && addr.length <= 64 && Array.isArray(results) && results.length <= 2, 'invalid_request', 'Invalid address check answers');
    await this.tx(async tx => {
      for (const r of results) {
        if (typeof r?.id !== 'string' || typeof r.allow !== 'boolean' || !Number.isSafeInteger(r.cache_s) || r.cache_s <= 0) continue;
        const gate = await tx.get(gateKey(r.id));
        if (gate?.kind !== 'webhook' || gate.purpose !== 'address') continue;
        const cache = Object.fromEntries(Object.entries(await tx.get(cacheKey(r.id)) ?? {}).filter(([, v]) => v.until > now));
        delete cache[addr];
        cache[addr] = { allow: r.allow, until: now + Math.min(r.cache_s, 300) * 1000 };
        const keys = Object.keys(cache);
        for (const k of keys.slice(0, Math.max(0, keys.length - ADDRESS_CACHE_ENTRIES))) delete cache[k];
        await tx.put(cacheKey(r.id), cache);
      }
    });
    return { stored: true };
  }
}

/**
 * Relay revocation for online decisions (B10 N5, src/services/online-route.js): are these relay
 * credentials, in their current versions, all live? One call for every hop of a route. Mixed into
 * AccountDO (account-do.js): `this` is the account's Durable Object.
 */
export class AccountRelayStatus {
  async op_relay_status({ relays }, now) {
    if (!Array.isArray(relays) || relays.length > 4) return { live: false };
    for (const r of relays) {
      const cred = typeof r?.cid === 'string' ? await this.storage.get(`cred:${r.cid}`) : null;
      if (!cred || cred.revoked_at || cred.jti !== r.jti || cred.exp * 1000 <= now) return { live: false };
    }
    return { live: true };
  }
}

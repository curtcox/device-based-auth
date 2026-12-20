/**
 * The dashboard's own sign-in network rule (done/dashboard_net_rule.md, ^net-followups DN1):
 * `net.dashboard` in the sign-in gate settings. Every dashboard session request (a browser session,
 * LocalDev, or a dashboard device) is checked against the address Cloudflare saw. A session from
 * outside the rule is `denied` unless a recovery code gave it a pass. Mixed into AccountDO.
 */
import { ipInCidr } from '../../../packages/verify/src/ip.js';
import { DAY, HOUR } from '../../utils/time.js';

/** How long a recovery code lets one session past the rule. */
export const DASHBOARD_NET_PASS_MS = HOUR;
const DENIAL_QUIET_MS = HOUR;
const DENIAL_ALERTS_PER_DAY = 3;
const RECENT_DENIALS = 20;

export class AccountDashboardNet {
  /** Does this address pass the dashboard rule: its CIDRs or the account's own lists? */
  async dashboardAddrAllowed(storage, rule, addr) {
    if (typeof addr !== 'string') return false;
    const a = rule.client.addresses;
    if ((a.cidrs || []).some(c => ipInCidr(addr, c))) return true;
    // A named list cannot change while named, but may be taken out, changed and named again: key
    // the in-memory copy by its metadata so every request after a change reads the new entries.
    this.dashboardLists ??= new Map();
    for (const l of a.lists || []) {
      const meta = await storage.get(`adl:${l.id}`);
      if (!meta || meta.deleted_at) continue;
      const key = JSON.stringify(meta);
      let cached = this.dashboardLists.get(l.id);
      if (cached?.key !== key) { cached = { key, cidrs: await this.loadCidrs(storage, meta) }; this.dashboardLists.set(l.id, cached); }
      if (cached.cidrs.some(c => ipInCidr(addr, c))) return true;
    }
    return false;
  }

  /**
   * The rule's verdict for one dashboard session: undefined (no rule), 'ok', 'pass' (a recovery
   * code let this session in for an hour) or 'denied'.
   */
  async dashboardNet(storage, session, addr, now) {
    const rule = (await storage.get('signin_gates'))?.net?.dashboard;
    if (!rule) return undefined;
    if (await this.dashboardAddrAllowed(storage, rule, addr)) return 'ok';
    const pass = await storage.get(`dashnet:${session}`);
    return pass && pass.until > now ? 'pass' : 'denied';
  }

  /**
   * Record a denied dashboard request: one audit row per address an hour, the last 20 for the
   * dashboard, and a notice for the first denial from an address, at most three a day. Kept in one
   * bounded row so a flood of denied requests stores nothing more.
   */
  async noteDashboardDenial(addr, now) {
    const address = typeof addr === 'string' ? addr : 'unknown';
    this.dashboardDenied ??= new Map();
    if (this.dashboardDenied.get(address) > now) return;
    this.dashboardDenied.set(address, now + DENIAL_QUIET_MS);
    const day = new Date(now).toISOString().slice(0, 10);
    const alert = await this.tx(async tx => {
      const state = (await tx.get('dashnet_denials')) || { seen: {}, recent: [], day, alerts: 0 };
      if (state.seen[address] > now) return false;
      const fresh = !state.recent.some(d => d.address === address && d.at > now - DAY);
      state.seen = Object.fromEntries(Object.entries(state.seen).filter(([, until]) => until > now).slice(-63));
      state.seen[address] = now + DENIAL_QUIET_MS;
      state.recent = [{ address, at: now }, ...state.recent].slice(0, RECENT_DENIALS);
      if (state.day !== day) { state.day = day; state.alerts = 0; }
      const notify = fresh && state.alerts < DENIAL_ALERTS_PER_DAY;
      if (notify) state.alerts++;
      await tx.put('dashnet_denials', state);
      await this.audit(tx, now, 'dashboard.net_denied', { address });
      return notify;
    });
    if (alert) await this.alert({ title: 'Dashboard request from outside your networks', body: `A signed-in dashboard request came from ${address}, outside the networks your dashboard allows, and was refused. If that was not you, revoke your sessions and sign in again.`, path: '#gates', tag: `dashboard-net-${address}` }, now);
  }

  /** The last denied dashboard requests, newest first. */
  async dashboardDenials() {
    return ((await this.storage.get('dashnet_denials'))?.recent) || [];
  }
}

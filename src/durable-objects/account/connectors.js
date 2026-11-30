import { assert } from '../../utils/errors.js';
import { charge, readBalance } from '../ledger.js';
import { randomId } from '../../utils/ids.js';
import { noticeText } from '../../services/push.js';
import { scheduleCompaction } from './shared.js';
import { CONNECTOR_LIFETIME, MAX_CONNECTORS } from '../../services/connectors.js';

const refreshKey = (cid, site) => `${cid}|${site}`;

/**
 * Connector records (STATUS B17 VX6, src/services/connectors.js). Mixed into AccountDO. A record
 * is `cred:<cid>` of kind "service", purpose "connector"; `connector:<client digest>` points at
 * the client's live record. Refresh-token digests ride on the balance row, as connected apps' do
 * (keys.js), so an hourly refresh costs no row of its own.
 */
export class AccountConnectors {
  /**
   * The client's live record, if any (a read; tells the caller whether to allocate a status
   * index). With `actions`, also whether the record already grants all of them (a consent the
   * owner gave before, perhaps for several sites at once, needs no second screen).
   */
  async op_connector_find({ client, actions }, now) {
    const cid = await this.storage.get(`connector:${client}`);
    const record = cid ? await this.storage.get(`cred:${cid}`) : null;
    const live = record && !record.revoked_at && record.exp * 1000 > now;
    const granted = new Set(live ? record.grants.flatMap(g => g.actions) : []);
    return { cid: live ? record.cid : null, ...(actions ? { covers: live && actions.length > 0 && actions.every(a => granted.has(a)) } : {}) };
  }

  /**
   * A consent's code was redeemed: create the client's record or extend it with this site, set
   * the site's refresh digest, and charge an issuance (every consent changes the record's grants;
   * a new record also takes a status index). Refreshes are charged as tokens. `also` lists other
   * sites the owner allowed on the same screen ([{ site, actions }]): their actions are added to
   * what the record grants there (never narrowed), and their refresh tokens come when the client
   * asks for that site. `keep` is a code an earlier consent answered for: nothing is narrowed.
   */
  async op_connector_connect({ client, client_id, client_name, site, actions, also = [], keep = false, hash, status, price }, now) {
    const outcome = await this.tx(async tx => {
      const pointer = await tx.get(`connector:${client}`);
      let record = pointer ? await tx.get(`cred:${pointer}`) : null;
      if (record && (record.revoked_at || record.exp * 1000 <= now)) record = null;
      const created = !record;
      if (created) {
        if (!status) return { need_status: true };
        const live = [...(await tx.list({ prefix: 'connector:' })).values()];
        let count = 0;
        for (const cid of live) { const r = await tx.get(`cred:${cid}`); if (r && !r.revoked_at && r.exp * 1000 > now) count++; }
        assert(count < MAX_CONNECTORS, 'too_many_connectors', `At most ${MAX_CONNECTORS} connected AI clients; revoke one in the dashboard`, 409);
        const cid = randomId('crd');
        record = { cid, jti: `${cid}.1`, version: 1, kind: 'service', purpose: 'connector', device_id: randomId('dev'), client, client_id,
          aud: [], grants: [], status, device: { name: `${client_name} (connector)`, kind: 'connector' }, source: 'connector', created_at: now,
          events: [{ at: now, type: 'issued', source: 'connector' }] };
      }
      const iat = Math.floor(now / 1000);
      const grantFor = ns => record.grants.find(g => g.actions.every(a => a.startsWith(`${ns}:`)));
      let widened = false;
      for (const [i, entry] of [{ site, actions }, ...also].entries()) {
        const before = grantFor(entry.actions[0].split(':')[0]);
        // The site the client asked for gets exactly what was consented (unless an earlier consent
        // answered for it: `keep`); the others only gain.
        const next = i === 0 && !keep ? entry.actions : [...new Set([...(before?.actions || []), ...entry.actions])];
        widened ||= !before || next.some(a => !before.actions.includes(a));
        record = { ...record, aud: [...new Set([...record.aud, entry.site])], grants: [...record.grants.filter(g => g !== before), { actions: next }] };
      }
      const sites = [site, ...also.map(a => a.site)];
      record = { ...record, client_name, iat, exp: iat + CONNECTOR_LIFETIME,
        events: created ? record.events : [...record.events, ...sites.map(s => ({ at: now, type: 'connected', site: s }))].slice(-20) };
      const paid = await charge(tx, { id: `issue-${record.cid}-${record.events.length}-${now}`, kind: 'issue', amount: price,
        annotate: state => { (state.refresh ||= {})[refreshKey(record.cid, site)] = { hash, at: now }; } }, now);
      await tx.put(`cred:${record.cid}`, record);
      if (created) await tx.put(`connector:${client}`, record.cid);
      await this.audit(tx, now, created ? 'connector.created' : 'connector.extended', { cid: record.cid, client: client_name, site, actions, ...(also.length ? { also } : {}) });
      await scheduleCompaction(tx, now);
      return { record, created, widened, sites, charged: paid.charged };
    });
    if (outcome.need_status) return outcome;
    const all = [actions, ...also.map(a => a.actions)].flat();
    if (outcome.widened) await this.alert({ title: `${noticeText(client_name)} connected to ${outcome.sites.join(', ')}`, body: `“${noticeText(client_name)}” can now use ${outcome.sites.join(', ')} for your account (${all.join(', ')}). Revoke it under Credentials.`, path: '#credentials', tag: `connector-${outcome.record.cid}` }, now);
    return { record: outcome.record, created: outcome.created, charged: outcome.charged };
  }

  /**
   * Rotate one site's refresh token (or keep it, for clients with stable refresh). An old token
   * presented again means a copy leaked or the client raced itself: the whole record is revoked.
   */
  /**
   * An inbound assertion (src/auth/assertions.js) named this account's linked identity: the
   * client's live record must already reach the site. Charged identity_exchange; nothing changes.
   */
  async op_connector_assert({ client, site, price }, now) {
    return this.tx(async tx => {
      const cid = await tx.get(`connector:${client}`);
      const record = cid ? await tx.get(`cred:${cid}`) : null;
      assert(record && record.purpose === 'connector' && !record.revoked_at && record.exp * 1000 > now && record.aud.includes(site), 'not_connected', 'This client is not connected to that site for this account; connect it once through the consent screen', 400);
      const paid = await charge(tx, { kind: 'identity_exchange', amount: price, aggregate: true }, now);
      return { record, charged: paid.charged };
    });
  }

  async op_connector_refresh({ cid, site, client, hash, new_hash, price }, now) {
    const outcome = await this.tx(async tx => {
      const record = await tx.get(`cred:${cid}`);
      if (!record || record.purpose !== 'connector' || record.revoked_at || record.exp * 1000 <= now || record.client !== client || !record.aud.includes(site)) return { refused: true };
      const state = await readBalance(tx, now, { flush: false });
      if (state.refresh?.[refreshKey(cid, site)]?.hash !== hash) {
        await this.revokeOne(tx, record, now, 'refresh token reused');
        await forgetConnectorRefresh(tx, cid, now);
        await scheduleCompaction(tx, now);
        return { refused: true, revoked: true };
      }
      await charge(tx, { kind: 'token', amount: price, aggregate: true, annotate: s => { (s.refresh ||= {})[refreshKey(cid, site)] = { hash: new_hash, at: now }; } }, now);
      return { record };
    });
    if (outcome.revoked) await this.deliverOutbox(now, { send: false });
    assert(!outcome.refused, 'invalid_grant', 'Refresh token is invalid, used or revoked', 400);
    return outcome;
  }
}

/** Drop a revoked record's refresh digests from the balance row. */
export async function forgetConnectorRefresh(tx, cid, now) {
  const state = await readBalance(tx, now, { flush: true });
  const keys = Object.keys(state.refresh || {}).filter(k => k.startsWith(`${cid}|`));
  if (!keys.length) return;
  for (const k of keys) delete state.refresh[k];
  await tx.put('balance', state);
}

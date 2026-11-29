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
  /** The client's live record, if any (a read; tells the caller whether to allocate a status index). */
  async op_connector_find({ client }, now) {
    const cid = await this.storage.get(`connector:${client}`);
    const record = cid ? await this.storage.get(`cred:${cid}`) : null;
    return { cid: record && !record.revoked_at && record.exp * 1000 > now ? record.cid : null };
  }

  /**
   * A consent's code was redeemed: create the client's record or extend it with this site, set
   * the site's refresh digest, and charge an issuance (every consent changes the record's grants;
   * a new record also takes a status index). Refreshes are charged as tokens.
   */
  async op_connector_connect({ client, client_id, client_name, site, actions, hash, status, price }, now) {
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
      const ns = actions[0].split(':')[0];
      const before = record.grants.find(g => g.actions.every(a => a.startsWith(`${ns}:`)));
      const iat = Math.floor(now / 1000);
      record = { ...record, client_name, aud: [...new Set([...record.aud, site])], grants: [...record.grants.filter(g => g !== before), { actions }], iat, exp: iat + CONNECTOR_LIFETIME,
        events: created ? record.events : [...record.events, { at: now, type: 'connected', site }].slice(-20) };
      const paid = await charge(tx, { id: `issue-${record.cid}-${record.events.length}-${now}`, kind: 'issue', amount: price,
        annotate: state => { (state.refresh ||= {})[refreshKey(record.cid, site)] = { hash, at: now }; } }, now);
      await tx.put(`cred:${record.cid}`, record);
      if (created) await tx.put(`connector:${client}`, record.cid);
      await this.audit(tx, now, created ? 'connector.created' : 'connector.extended', { cid: record.cid, client: client_name, site, actions });
      await scheduleCompaction(tx, now);
      return { record, created, widened: !before || actions.some(a => !before.actions.includes(a)), charged: paid.charged };
    });
    if (outcome.need_status) return outcome;
    if (outcome.widened) await this.alert({ title: `${noticeText(client_name)} connected to ${site}`, body: `“${noticeText(client_name)}” can now use ${site} for your account (${actions.join(', ')}). Revoke it under Credentials.`, path: '#credentials', tag: `connector-${outcome.record.cid}` }, now);
    return { record: outcome.record, created: outcome.created, charged: outcome.charged };
  }

  /**
   * Rotate one site's refresh token (or keep it, for clients with stable refresh). An old token
   * presented again means a copy leaked or the client raced itself: the whole record is revoked.
   */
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

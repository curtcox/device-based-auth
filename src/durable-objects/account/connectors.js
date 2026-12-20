import { assert } from '../../utils/errors.js';
import { charge, readBalance, saveBalance } from '../ledger.js';
import { randomId } from '../../utils/ids.js';
import { noticeText } from '../../services/push.js';
import { scheduleCompaction } from './shared.js';
import { FIRST_PARTY } from '../../services/first-party.js';
import { CONNECTOR_LIFETIME, MAX_CONNECTORS, siteNamespace } from '../../services/connectors.js';
import { classifyRefresh, rotatedSlot } from './refresh-rotation.js';
import { DAY_SECONDS } from '../../utils/time.js';

/** A record's grant for one site (its actions are all in that site's namespace). */
const siteGrant = (record, site) => { const ns = siteNamespace(record, site); return record.grants.find(g => g.actions.every(a => a.startsWith(`${ns}:`))); };

/** The `limits` of a site's new grant: the owner's choice on the screen, else what it had. */
function siteLimits(budgets, site, before) {
  if (!Object.hasOwn(budgets, site)) return before?.limits ? { limits: before.limits } : {};
  return budgets[site] === null ? {} : { limits: { spend_usd_per_month: budgets[site] } };
}

const refreshKey = (cid, site) => `${cid}|${site}`;

/**
 * Connector records (task B17 VX6, src/services/connectors.js). Mixed into AccountDO. A record
 * is `cred:<cid>` of kind "service", purpose "connector"; `connector:<client digest>` points at
 * the client's live record. Refresh-token digests ride on the balance row, as connected apps' do
 * (keys.js), so an hourly refresh costs no row of its own.
 */
export class AccountConnectors {
  /**
   * The client's live record, if any (a read; tells the caller whether to allocate a status
   * index). With `actions`, also whether the record already grants all of them (a consent the
   * owner gave before, perhaps for several sites at once, needs no second screen). `budgets` are
   * the monthly limits it has per site, which the next consent screen starts from.
   */
  async op_connector_find({ client, actions }, now) {
    const cid = await this.storage.get(`connector:${client}`);
    const record = cid ? await this.storage.get(`cred:${cid}`) : null;
    const live = record && !record.revoked_at && record.exp * 1000 > now;
    const granted = new Set(live ? record.grants.flatMap(g => g.actions) : []);
    const budgets = Object.fromEntries((live ? record.aud : []).map(site => [site, siteGrant(record, site)?.limits?.spend_usd_per_month]).filter(([, usd]) => usd !== undefined));
    return { cid: live ? record.cid : null, budgets, ...(actions ? { covers: live && actions.length > 0 && actions.every(a => granted.has(a)) } : {}) };
  }

  /**
   * A consent's code was redeemed: create the client's record or extend it with this site, set
   * the site's refresh digest, and charge an issuance (every consent changes the record's grants;
   * a new record also takes a status index). Refreshes are charged as tokens. `also` lists other
   * sites the owner allowed on the same screen ([{ site, actions }]): their actions are added to
   * what the record grants there (never narrowed), and their refresh tokens come when the client
   * asks for that site. `keep` is a code an earlier consent answered for: nothing is narrowed.
   * `budgets` ({ site: dollars or null }) sets or removes a site's monthly limit, which goes into
   * that site's grant (`limits.spend_usd_per_month`); a site not named keeps the one it has.
   */
  async op_connector_connect({ client, client_id, client_name, site, actions, also = [], budgets = {}, keep = false, exact = false, slot = site, hash, status, price }, now) {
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
        // answered for it: `keep`); the others only gain, except on the gateway's consent (`exact`),
        // which names every site's actions.
        const next = (i === 0 || exact) && !keep ? entry.actions : [...new Set([...(before?.actions || []), ...entry.actions])];
        widened ||= !before || next.some(a => !before.actions.includes(a));
        record = { ...record, aud: [...new Set([...record.aud, entry.site])], grants: [...record.grants.filter(g => g !== before), { actions: next, ...siteLimits(budgets, entry.site, before) }] };
        // A registered audience's namespace is noted with the record (first-party ones are known).
        if (!FIRST_PARTY.some(s => s.name === entry.site)) record = { ...record, sites: { ...record.sites, [entry.site]: entry.actions[0].split(':')[0] } };
      }
      const sites = [site, ...also.map(a => a.site)];
      record = { ...record, client_name, iat, exp: iat + CONNECTOR_LIFETIME,
        events: created ? record.events : [...record.events, ...sites.map(s => ({ at: now, type: 'connected', site: s }))].slice(-20) };
      const paid = await charge(tx, { id: `issue-${record.cid}-${record.events.length}-${now}`, kind: 'issue', amount: price,
        annotate: state => { (state.refresh ||= {})[refreshKey(record.cid, slot)] = { hash, at: now }; } }, now);
      await tx.put(`cred:${record.cid}`, record);
      if (created) await tx.put(`connector:${client}`, record.cid);
      await this.audit(tx, now, created ? 'connector.created' : 'connector.extended', { cid: record.cid, client: client_name, site, actions, ...(also.length ? { also } : {}), ...(Object.keys(budgets).length ? { budgets } : {}) }, { security: widened });
      await scheduleCompaction(tx, now);
      return { record, created, widened, sites, charged: paid.charged };
    });
    if (outcome.need_status) return outcome;
    const all = [actions, ...also.map(a => a.actions)].flat();
    if (outcome.widened) await this.alert({ title: `${noticeText(client_name)} connected to ${outcome.sites.join(', ')}`, body: `“${noticeText(client_name)}” can now use ${outcome.sites.join(', ')} for your account (${all.join(', ')}). Revoke it under Credentials.`, path: '#credentials', tag: `connector-${outcome.record.cid}` }, now);
    return { record: outcome.record, created: outcome.created, charged: outcome.charged };
  }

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

  /**
   * Rotate one site's refresh token (or keep it, for clients with stable refresh). The token just
   * rotated away stays good for a short grace window (refresh-rotation.js); any other old token
   * presented again means a copy leaked, and the whole record is revoked.
   *
   * `unpaid_ok`: the site refuses calls on a token marked `unpaid` (services/connectors.js), so an
   * empty balance rotates the token at no charge instead of refusing: a client reads a refused
   * refresh as a dead connection. A replay inside the grace window is unpaid if the rotation was.
   */
  async op_connector_refresh({ unpaid_ok = false, ...input }, now) {
    try {
      return await this.connectorRefresh(input, now);
    } catch (error) {
      if (!unpaid_ok || error?.status !== 402) throw error;
      return this.connectorRefresh({ ...input, price: 0, unpaid: true }, now);
    }
  }

  async connectorRefresh({ cid, site, client, hash, new_hash, price, unpaid = false }, now) {
    const outcome = await this.tx(async tx => {
      const record = await tx.get(`cred:${cid}`);
      if (!record || record.purpose !== 'connector' || record.revoked_at || record.exp * 1000 <= now || record.client !== client || (site !== 'gateway' && !record.aud.includes(site))) return { refused: true };
      const state = await readBalance(tx, now, { flush: false });
      const slot = state.refresh?.[refreshKey(cid, site)];
      const seen = classifyRefresh(slot, { hash, new_hash, now });
      // A race or a retry inside the grace window: the same successor again, nothing written or charged.
      if (seen === 'replay') return { record, replayed: true, unpaid: slot.unpaid === true };
      if (seen === 'reused') {
        await this.revokeOne(tx, record, now, 'refresh token reused');
        await forgetConnectorRefresh(tx, cid, now);
        await scheduleCompaction(tx, now);
        return { refused: true, revoked: true };
      }
      await charge(tx, { kind: 'token', amount: price, aggregate: true, annotate: s => { (s.refresh ||= {})[refreshKey(cid, site)] = { ...rotatedSlot(hash, new_hash, now), ...(unpaid ? { unpaid: true } : {}) }; } }, now);
      return { record, unpaid };
    });
    if (outcome.revoked) await this.deliverOutbox(now, { send: false });
    assert(!outcome.refused, 'invalid_grant', 'Refresh token is invalid, used or revoked', 400);
    return outcome;
  }
}

// ---- Gateway calls and agent keys (task B17 VX8, VX9) ---------------------------------------

/** Is this a live connector record the caller may use (its OAuth client, or its agent key)? */
function usable(record, { client, key_hash }, now) {
  if (!record || record.purpose !== 'connector' || record.revoked_at || record.exp * 1000 <= now) return false;
  return key_hash ? record.agent_key?.hash === key_hash : !record.agent_key && record.client === client;
}

export class AccountGateway {
  /**
   * A gateway request (/mcp/all): the record must be live and the caller's; rate-limited per
   * record; `price` is charged (gateway_call for a site tool, read for a listing) in the same call.
   */
  async op_connector_gateway({ cid, client, key_hash, kind, price, need }, now) {
    await this.op_rate_limit({ id: cid, limit: 120 }, now);
    return this.tx(async tx => {
      const record = await tx.get(`cred:${cid}`);
      assert(usable(record, { client, key_hash }, now), 'invalid_token', 'This connection was revoked or has expired', 401);
      // A site tool's actions (VX6 step-up): checked before anything is charged.
      if (need) {
        const granted = record.grants.flatMap(g => g.actions);
        const reaches = record.aud.includes(need.site);
        const missing = reaches ? need.actions.filter(a => !granted.includes(a)) : need.actions;
        assert(reaches || missing.length, 'site_not_connected', `This connection does not reach ${need.site}; connect it through the consent screen first`, 403);
        assert(!missing.length, 'insufficient_scope', `This connection does not allow ${missing.join(', ')}`, 403, { missing, granted });
      }
      // An agent key's monthly cap (UTC month, µ$): checked and counted with the charge, so two
      // concurrent calls cannot both slip under it.
      const cap = record.agent_key?.cap ?? null;
      let spend = null;
      if (cap !== null && price) {
        const month = new Date(now).toISOString().slice(0, 7);
        spend = record.agent_key.spend?.month === month ? record.agent_key.spend : { month, microdollars: 0 };
        assert(spend.microdollars + price <= cap, 'agent_key_cap_reached', `This agent key has spent ${spend.microdollars} of its ${cap} µ$ cap for ${month}; raise the cap or wait for next month`, 402);
      }
      const paid = price ? await charge(tx, { kind, amount: price, aggregate: true }, now) : { charged: 0 };
      if (spend && paid.charged) {
        record.agent_key = { ...record.agent_key, spend: { month: spend.month, microdollars: spend.microdollars + paid.charged } };
        await tx.put(`cred:${cid}`, record);
      }
      return { record, charged: paid.charged };
    });
  }

  /**
   * A new agent key (VX9): its own connector record with the sites and actions the owner chose,
   * `days` to live, a status index, and the digest of the key. Charged as an issuance.
   */
  async op_agent_key_create({ name, grants, aud, days, hash, status, cid, cap = null, price }, now) {
    const outcome = await this.tx(async tx => {
      const live = [...(await tx.list({ prefix: 'agentkey:' })).keys()];
      let count = 0;
      for (const key of live) { const r = await tx.get(`cred:${key.slice(9)}`); if (r && !r.revoked_at && r.exp * 1000 > now) count++; }
      assert(count < MAX_CONNECTORS, 'too_many_agent_keys', `At most ${MAX_CONNECTORS} live agent keys; revoke one under Credentials`, 409);
      const iat = Math.floor(now / 1000);
      const record = { cid, jti: `${cid}.1`, version: 1, kind: 'service', purpose: 'connector', device_id: randomId('dev'), client: null, client_id: `agent-key:${cid}`,
        client_name: name, aud, grants, status, agent_key: { hash, cap }, device: { name: `${name} (agent key)`, kind: 'connector' }, source: 'agent_key',
        created_at: now, iat, exp: iat + days * DAY_SECONDS, events: [{ at: now, type: 'issued', source: 'agent_key' }] };
      const paid = await charge(tx, { id: `issue-${cid}`, kind: 'issue', amount: price }, now);
      await tx.put(`cred:${cid}`, record); await tx.put(`agentkey:${cid}`, now);
      await this.audit(tx, now, 'agent_key.created', { cid, name, actions: grants.flatMap(g => g.actions), days, cap_microdollars: cap });
      await scheduleCompaction(tx, now);
      return { record, charged: paid.charged };
    });
    await this.alert({ title: 'Agent key created', body: `Agent key “${noticeText(name)}” can now use ${aud.join(', ')} for your account. Revoke it under Credentials.`, path: '#credentials', tag: `agentkey-${cid}` }, now);
    return { ...visibleAgentKey(outcome.record), cost_microdollars: outcome.charged };
  }

  async op_agent_key_list(_, now) {
    const items = [];
    for (const key of (await this.storage.list({ prefix: 'agentkey:' })).keys()) {
      const record = await this.storage.get(`cred:${key.slice(9)}`);
      if (record) items.push({ ...visibleAgentKey(record, now), live: !record.revoked_at && record.exp * 1000 > now });
    }
    return { items };
  }

  /** Extend a live agent key by `days` from now (the key itself is unchanged). Charged as a renewal. */
  async op_agent_key_renew({ cid, days, cap, price }, now) {
    return this.tx(async tx => {
      const record = await tx.get(`cred:${cid}`);
      assert(record?.agent_key && !record.revoked_at && record.exp * 1000 > now, 'not_found', 'No live agent key with that id (an expired or revoked key cannot be renewed; create a new one)', 404);
      const paid = await charge(tx, { kind: 'renew', amount: price, aggregate: true }, now);
      record.exp = Math.floor(now / 1000) + days * DAY_SECONDS;
      if (cap !== undefined) record.agent_key = { ...record.agent_key, cap };
      record.events = [...record.events, { at: now, type: 'renewed', source: 'agent_key' }].slice(-20);
      await tx.put(`cred:${cid}`, record);
      await this.audit(tx, now, 'agent_key.renewed', { cid, days, ...(cap !== undefined ? { cap_microdollars: cap } : {}) });
      return { ...visibleAgentKey(record, now), cost_microdollars: paid.charged };
    });
  }
}

const visibleAgentKey = (r, now = Date.now()) => {
  const month = new Date(now).toISOString().slice(0, 7);
  const spent = r.agent_key?.spend?.month === month ? r.agent_key.spend.microdollars : 0;
  return { cid: r.cid, name: r.client_name, sites: r.aud, actions: r.grants.flatMap(g => g.actions), created_at: r.created_at, expires_at: r.exp, revoked_at: r.revoked_at ?? null,
    cap_microdollars: r.agent_key?.cap ?? null, spent_this_month_microdollars: spent };
};

/** Drop a revoked record's refresh digests from the balance row. */
export async function forgetConnectorRefresh(tx, cid, now) {
  const state = await readBalance(tx, now, { flush: true });
  const keys = Object.keys(state.refresh || {}).filter(k => k.startsWith(`${cid}|`));
  if (!keys.length) return;
  for (const k of keys) delete state.refresh[k];
  await saveBalance(tx, state);
}

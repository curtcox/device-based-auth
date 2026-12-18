import { assert } from '../../utils/errors.js';
import { charge } from '../ledger.js';
import { price } from '../../utils/pricing.js';

/** Records per paged section in one export call. */
export const EXPORT_PAGE = 200;

/** The sections that are paged; every other section comes whole in the first call. */
export const PAGED_SECTIONS = Object.freeze(['credentials', 'devices', 'audit', 'ledger']);

/**
 * Account-wide export (PRINCIPLES.md §3.1.1, spec/account-export.md): the owner-visible form of
 * every record the account keeps, through the same views the API lists them with (no secrets).
 * Each call is charged `export` first; it reads at most EXPORT_PAGE records of each paged section.
 */
export class AccountExport {
  async op_export_page({ cursor = null }, now) {
    const first = cursor === null;
    assert(first || (typeof cursor === 'object' && Object.keys(cursor).every(k => PAGED_SECTIONS.includes(k))), 'invalid_cursor', 'Unknown export cursor', 400);
    const paid = await this.tx(tx => charge(tx, { kind: 'export', amount: price('export') }, now));
    const out = {};
    if (first) {
      out.settings = await this.op_get_settings({}, now);
      const lists = {
        gates: () => this.op_list_gates({}, now), api_keys: () => this.op_list_keys({}, now),
        enrollment_tokens: () => this.op_list_enrollment_tokens({}, now), links: () => this.op_list_links({}, now),
        identities: () => this.op_list_identities({}, now), trust_policies: () => this.op_list_trust_policies({}, now),
        address_lists: () => this.op_list_address_lists({}, now), area_lists: () => this.op_list_named_lists({ kind: 'area' }), hours_lists: () => this.op_list_named_lists({ kind: 'hours' }), assertion_issuers: () => this.op_list_assertion_issuers({}, now),
        memberships: () => this.op_list_memberships({}, now), oauth_clients: () => this.op_oauth_client_list({}, now),
        agent_keys: () => this.op_agent_key_list({}, now), push_subscriptions: () => this.op_push_list({}, now),
      };
      for (const [name, list] of Object.entries(lists)) out[name] = (await list()).items;
    }
    const at = first ? Object.fromEntries(PAGED_SECTIONS.map(k => [k, ''])) : cursor;
    const next = {};
    if ('credentials' in at) {
      const page = await this.op_list_credentials({ cursor: at.credentials || undefined, limit: EXPORT_PAGE }, now);
      out.credentials = page.items; if (page.next_cursor) next.credentials = page.next_cursor;
    }
    if ('devices' in at) {
      const rows = [...await this.storage.list({ prefix: 'device:', limit: EXPORT_PAGE, ...(at.devices ? { startAfter: at.devices } : {}) })];
      out.devices = rows.map(([, d]) => d); if (rows.length === EXPORT_PAGE) next.devices = rows.at(-1)[0];
    }
    for (const section of ['audit', 'ledger']) {
      if (!(section in at)) continue;
      const page = await this.op_list({ prefix: `${section}:`, cursor: at[section] || undefined, limit: EXPORT_PAGE });
      out[section] = page.items; if (page.next_cursor) next[section] = page.next_cursor;
    }
    return { ...out, next: Object.keys(next).length ? next : null, cost_microdollars: paid.charged };
  }
}

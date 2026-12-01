import { assert } from '../../utils/errors.js';

/** At most this many registered-client memo rows per account. */
export const MAX_OAUTH_CLIENTS = 20;

const visible = row => ({ id: row.id, client_id: row.client_id, name: row.name, preset: row.preset, redirect_uris: row.redirect_uris, token_endpoint_auth_method: row.method, resource: row.resource ?? null, created_at: row.created_at });

/**
 * Registered clients (STATUS B17 VX6, src/api/oauth-clients.js). Mixed into AccountDO. `ocl:<id>`
 * is a memo of a client this account registered on the dashboard: never its secret or the
 * secret's digest, and nothing the token endpoint reads.
 */
export class AccountOAuthClients {
  async op_oauth_client_save({ id, client_id, client, name, preset, redirect_uris, method, resource = null }, now) {
    return this.tx(async tx => {
      const count = (await tx.list({ prefix: 'ocl:' })).size;
      assert(count < MAX_OAUTH_CLIENTS, 'too_many_clients', `At most ${MAX_OAUTH_CLIENTS} registered clients; forget one you no longer use`, 409);
      const row = { id, client_id, client, name, preset, redirect_uris, method, resource, created_at: now };
      await tx.put(`ocl:${id}`, row);
      await this.audit(tx, now, 'oauth_client.registered', { id, name, preset, ...(resource ? { resource } : {}), redirect_hosts: [...new Set(redirect_uris.map(r => new URL(r).host))] });
      return visible(row);
    });
  }

  /** Each memo, with the live connector record (if any) this account holds for that client. */
  async op_oauth_client_list(_, now) {
    const items = [];
    for (const row of (await this.storage.list({ prefix: 'ocl:' })).values()) {
      const cid = await this.storage.get(`connector:${row.client}`);
      const record = cid ? await this.storage.get(`cred:${cid}`) : null;
      const live = record && !record.revoked_at && record.exp * 1000 > now;
      items.push({ ...visible(row), connection: live ? { cid: record.cid, sites: record.aud } : null });
    }
    items.sort((a, b) => b.created_at - a.created_at);
    return { items };
  }

  /** Forget a memo. The client itself keeps working for anyone who connected it. */
  async op_oauth_client_forget({ id }, now) {
    return this.tx(async tx => {
      const row = await tx.get(`ocl:${id}`);
      assert(row, 'not_found', 'Registered client not found', 404);
      await tx.delete(`ocl:${id}`);
      await this.audit(tx, now, 'oauth_client.forgotten', { id, name: row.name });
      return { forgotten: id };
    });
  }
}

import { assert } from '../../utils/errors.js';
import { BROKER_RESPONSE_TTL_MS } from '../../services/broker.js';

/**
 * Background responses (VX10, OpenAI's `background: true`): which link and model made a
 * response the vendor keeps, so retrieving, cancelling and deleting it use the same link and the
 * same model grant. Kept as long as OpenAI keeps the response (30 days); each save drops at most
 * one expired record, so the writes per call stay bounded.
 * Mixed into AccountDO (account-do.js): `this` is the account's object.
 */
export class AccountBrokerResponses {
  async op_broker_response_save({ id, family, link, model }, now) {
    for (const [key, row] of await this.storage.list({ prefix: 'brsp:', limit: 50 })) {
      if (row.created_at + BROKER_RESPONSE_TTL_MS <= now) { await this.storage.delete(key); break; }
    }
    await this.storage.put(`brsp:${id}`, { family, link, model, created_at: now });
    return { saved: true };
  }

  async op_broker_response_get({ id }, now) {
    const row = await this.storage.get(`brsp:${id}`);
    assert(row && row.created_at + BROKER_RESPONSE_TTL_MS > now, 'response_not_found', 'No background response with that id was made through this account', 404);
    return row;
  }

  async op_broker_response_forget({ id }) {
    await this.storage.delete(`brsp:${id}`);
    return { forgotten: true };
  }
}

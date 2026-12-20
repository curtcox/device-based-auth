import { assert } from '../../utils/errors.js';
import { credentialState } from './credentials.js';
import { signInGateLists } from '../gates.js';

const names = (value, id) => JSON.stringify(value ?? null).includes(`"${id}"`);

/**
 * What names a gate, so that removing it can say first what stops working (^gates-mcp): live
 * credentials whose grants, network rules or periodic confirmation name it, with the sites they
 * are for, and the sign-in gates. Mixed into AccountDO (account-do.js).
 */
export class AccountGateUses {
  async op_gate_uses({ id }, now) {
    assert(await this.storage.get(`gate:${id}`), 'not_found', 'Gate not found', 404);
    const credentials = [...(await this.storage.list({ prefix: 'cred:' })).values()]
      .filter(c => credentialState(c, now) === 'active' && (names(c.grants, id) || names(c.confirm, id)))
      .map(c => ({ cid: c.cid, device_id: c.device_id, device_name: c.device?.name ?? null, aud: c.aud, exp: c.exp }));
    const sign_in_gates = signInGateLists(await this.storage.get('signin_gates')).filter(([, entries]) => names(entries, id)).map(([name]) => name);
    return { gate: id, credentials, sign_in_gates };
  }
}

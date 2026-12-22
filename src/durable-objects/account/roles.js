import { assert } from '../../utils/errors.js';
import { credentialState } from './shared.js';
import { credentialDeviceKeyId } from '../../../packages/verify/src/device-key.js';

/** Who may do each action, from the live credentials, and the names of every credential's device. */
function grantsByAction(credentials, { action, device }, now) {
  const actions = new Map(); const names = new Map();
  for (const c of credentials) {
    const dk = credentialDeviceKeyId({ dk: c.dk, cnf: { jkt: c.jkt } });
    if (dk && !names.has(dk)) names.set(dk, c.device?.name ?? null);
    if (credentialState(c, now) !== 'active' || (device && dk !== device)) continue;
    for (const [index, grant] of (c.grants || []).entries()) {
      const { actions: granted, resources, ...rules } = grant;
      for (const name of granted) {
        if (action && name !== action) continue;
        if (!actions.has(name)) actions.set(name, []);
        actions.get(name).push({ device: dk, name: c.device?.name ?? null, device_id: c.device_id, cid: c.cid, grant: index, aud: c.aud, resources: resources ?? ['*'], conditions: Object.keys(rules), expires_at: c.exp });
      }
    }
  }
  return { actions, names };
}

/**
 * Roles (spec/roles.md): named sets of devices, kept and published as named lists of kind "role"
 * (named-lists.js), with members added and removed one at a time so that two changes at once cannot
 * lose one another. Mixed into AccountDO (account-do.js): `this` is the account's object.
 */
export class AccountRoles {
  /** Add or remove one device. A full role refuses another until one is removed. */
  async op_role_member({ id, device, remove = false }, now) {
    return this.changeNamedList({ id, kind: 'role', change: ({ max_members, members }) => {
      const held = members.includes(device);
      if (remove) return held ? { max_members, members: members.filter(m => m !== device) } : null;
      if (held) return null;
      assert(members.length < max_members, 'role_full', `This role holds ${members.length} of ${max_members} device${max_members === 1 ? '' : 's'}; remove one first`, 409, { max_members, members });
      return { max_members, members: [...members, device] };
    } }, now);
  }

  /**
   * Who can do what (GET /api/v1/authorizations): for each action, the devices whose live
   * credentials from this account grant it, and the roles with the devices that hold them. Names
   * come from this account's records; a role's member from elsewhere has none.
   */
  async op_authorizations({ action, device }, now) {
    const { actions, names } = grantsByAction((await this.storage.list({ prefix: 'cred:' })).values(), { action, device }, now);
    const roles = [];
    for (const meta of (await this.storage.list({ prefix: 'nl:role_' })).values()) {
      if (meta.deleted_at) continue;
      const { max_members, members } = await this.storage.get(`nlb:${meta.id}`);
      if (!device || members.includes(device)) roles.push({ id: meta.id, name: meta.name, max_members, members: members.map(dk => ({ device: dk, name: names.get(dk) ?? null })) });
    }
    return { items: [...actions].sort(([a], [b]) => a < b ? -1 : 1).map(([name, devices]) => ({ action: name, devices })), roles };
  }
}

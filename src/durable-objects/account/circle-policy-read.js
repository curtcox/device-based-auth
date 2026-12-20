import { circlePolicySnapshot } from '../circle-policy-snapshot.js';

export class AccountCirclePolicyRead {
  async op_circle_policy({ id }, now) { return this.tx(tx => circlePolicySnapshot(tx, id, now)); }
}

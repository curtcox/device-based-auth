import { assert, errorResponse } from '../utils/errors.js';
import { approvalTimeout } from '../services/approval-timeout.js';
import { HOUR } from '../utils/time.js';
import { PAIRING_OPERATIONS } from './pairing.js';

const KEEP_MS = HOUR;

/**
 * Holds one enrollment's outcome so the device can poll for it, written only on approval or denial;
 * or, in an object named by its code, one pairing (pairing.js).
 */
export class EnrollmentDO {
  constructor(ctx) { this.storage = ctx.storage; }
  async fetch(request) {
    try {
      const args = await request.json(); const now = args.now ?? Date.now();
      const pair = Object.hasOwn(PAIRING_OPERATIONS, args.op) ? PAIRING_OPERATIONS[args.op] : null;
      if (pair) return Response.json(await pair(this.storage, args, now));
      if (args.op === 'put') {
        const keepMs = approvalTimeout(args.keep_seconds, KEEP_MS / 1000) * 1000;
        const prior = await this.storage.get('result');
        assert(!prior, 'already_decided', 'This enrollment was already approved or denied', 409);
        await this.storage.put('result', { ...args.result, decided_at: now });
        await this.storage.setAlarm(now + keepMs);
        return Response.json({ ok: true });
      }
      assert(args.op === 'get', 'unknown_operation', 'Unknown enrollment operation', 500);
      return Response.json((await this.storage.get('result')) || { status: 'pending' });
    } catch (error) { return errorResponse(error); }
  }
  async alarm() { await this.storage.deleteAll?.() ?? await this.storage.delete('result'); }
}

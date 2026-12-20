import { assert, errorResponse } from '../utils/errors.js';
import { addFeedback, listFeedback } from './safety-feedback.js';
import { addRevenue, addMeasuredDay, listBooks } from './safety-books.js';
import { HOUR } from '../utils/time.js';

const STALE_MS = 36 * HOUR;

/**
 * The cost-safety brake (ported in spirit from cronly/hashbin). Paid operations are prepaid and
 * keep working; the brake stops the free, unauthenticated paths when measured infrastructure
 * cost is projected past the limit or measurements are missing. It also keeps the docs' problem
 * reports, capped per caller and per day (safety-feedback.js), and the monthly totals the public
 * books are made from (safety-books.js).
 */
export class SafetyDO {
  constructor(ctx, env) { this.storage = ctx.storage; this.env = env; }
  async fetch(request) {
    try {
      const args = await request.json();
      if (args.op === 'feedback-add') return Response.json(await addFeedback(this.storage, args));
      if (args.op === 'feedback-list') return Response.json(await listFeedback(this.storage, args));
      if (args.op === 'books-revenue') return Response.json(await addRevenue(this.storage, args));
      if (args.op === 'books') return Response.json(await listBooks(this.storage, args));
      if (args.op === 'record') {
        await this.storage.put('report', args.report);
        await addMeasuredDay(this.storage, args.report);
        return Response.json(args.report);
      }
      assert(args.op === 'status', 'unknown_operation', 'Unknown safety operation', 500);
      if (this.env.ENVIRONMENT === 'local') return Response.json({ brake: false, local: true });
      const report = await this.storage.get('report');
      const stale = !report || Date.now() - report.checked_at > STALE_MS;
      return Response.json({ ...report, stale, brake: this.env.COST_SAFETY_HARD_STOP === 'true' || stale || !!report?.brake });
    } catch (error) { return errorResponse(error); }
  }
}

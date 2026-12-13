import { UsageError } from './errors.js';

/** Use --wait 345600 for approval work that may span an interrupted agent session. */
export const DEFAULT_APPROVAL_WAIT_SECONDS = 15 * 60;
/** Validate the explicit CLI preference without silently changing its expiration. */
export function approvalWindow(wait) {
  if (!Number.isSafeInteger(wait) || wait < 1 || wait > 96 * 3600) throw new UsageError('Approval waits must be from 1 to 345600 seconds (96 hours).');
  return wait;
}

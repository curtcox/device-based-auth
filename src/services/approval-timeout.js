import { assert } from '../utils/errors.js';
import { HOUR_SECONDS } from '../utils/time.js';

export const DEFAULT_APPROVAL_SECONDS = 15 * 60;
export const MAX_APPROVAL_SECONDS = 96 * HOUR_SECONDS;

/** Pending approval preference, separate from credential and confirmation validity. */
export function approvalTimeout(value, fallback = DEFAULT_APPROVAL_SECONDS) {
  if (value === undefined) return fallback;
  assert(Number.isSafeInteger(value) && value >= 1 && value <= MAX_APPROVAL_SECONDS,
    'invalid_request', 'approval_timeout_seconds must be an integer from 1 to 345600 (96 hours)');
  return value;
}

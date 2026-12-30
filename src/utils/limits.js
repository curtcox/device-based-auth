import { CLOCK_SKEW, PROOF_MAX_AGE } from '../../packages/verify/src/credential.js';
import { MINUTE, HOUR, DAY, DAY_SECONDS } from './time.js';

/**
 * Operational limits that are policy, not code: change them here, not where they are used.
 * Rates and prices have their own homes (cost-policy.js, pricing.js); time units are in time.js.
 */

/** Requests a minute one caller may make: a dashboard session, or any other credential or key. */
export const REQUEST_LIMITS = Object.freeze({ session: 300, other: 120 });

/** The most development credit one local dev-deposit call adds (µ$): $100. */
export const DEV_DEPOSIT_LIMIT_MICRODOLLARS = 100_000_000;

/** The longest answer of a webhook gate, in characters: room for two pieces of evidence (spec/events.md §6). */
export const GATE_ANSWER_MAX = 12 * 1024;

/** The UTC hour at which the hourly cron also runs the daily jobs (capacity alert, cost monitor). */
export const DAILY_CRON_UTC_HOUR = 2;

/**
 * Change requests: pending per credential, per hour, the approval wait in seconds (min, default,
 * max), and the bytes one may hold (its params and summary): change_request prepays keeping them.
 */
export const CHANGE_LIMITS = Object.freeze({ pending: 5, perHour: 10, minWait: 60, defaultWait: 900, maxWait: 4 * DAY_SECONDS, bytes: 10 * 1024 });

/**
 * Taking over a site by domain proof (owner decision 2026-12-21: a 7-day wait): the wait, how long
 * after it the site may still be taken, when before its end the owner is told again, and how long
 * nobody may ask again after a refusal, or after a request that was withdrawn (from its start).
 */
export const TAKEOVER_LIMITS = Object.freeze({ waitMs: 7 * DAY, finishMs: 7 * DAY, reminderMs: DAY, refusedMs: 7 * DAY, withdrawnMs: DAY });

/** Naming an account to act for a site: how long it has to accept, the wait after it does, and before the next may be asked. */
export const DELEGATE_LIMITS = Object.freeze({ askMs: 7 * DAY, waitMs: 7 * DAY, declinedMs: 7 * DAY, withdrawnMs: DAY });

/** Home rules an account may keep, and the devices and actions one rule may name. */
export const HOME_RULE_LIMITS = Object.freeze({ rules: 50, devices: 50, actions: 20 });

/** The membership cache: the longest and default time to keep a record (s), and how many. */
export const MEMBERSHIP_LIMITS = Object.freeze({ maxTtlS: 30 * DAY_SECONDS, defaultTtlS: DAY_SECONDS, records: 500 });

// How long an email recovery waits after its link is used, so the owner's devices and browsers
// can cancel it (done/clerk_free_accounts.md O1, approved by the owner 2026-11-21).
export const EMAIL_RECOVERY_WAIT_MS = 72 * HOUR;
/** How long a verification or recovery link works. */
export const EMAIL_LINK_MS = HOUR;

/**
 * How long a used proof is remembered (s): a verifier takes one dated up to CLOCK_SKEW ahead, for
 * PROOF_MAX_AGE + CLOCK_SKEW after that date. The rest covers rounding to seconds.
 */
export const PROOF_MEMORY_S = PROOF_MAX_AGE + 2 * CLOCK_SKEW + 5;

/**
 * Location sample handoffs (^location-sample-handoff): the most sealed bytes one carries, how long
 * it waits for the phone, and how many one device may have waiting at once. location_handoff
 * prepays keeping that many bytes for that long.
 */
export const LOCATION_HANDOFF_LIMITS = Object.freeze({ bytes: 1024 * 1024, lifetimeMs: DAY, open: 3 });

/**
 * Pairing (spec/pairing.md): how long a code can be read, how long its owner then has to decide, when
 * it is erased, and what one account may do: codes shown an hour, codes read a minute, and devices
 * added an hour, which are free. `nearby`: new devices one network lists at a time, and wrong numbers
 * tried there within `keepMs` before only the code works.
 */
export const PAIRING_LIMITS = Object.freeze({ codeMs: 2 * MINUTE, decideMs: 10 * MINUTE, keepMs: 15 * MINUTE, codesPerHour: 60, claimsPerMinute: 10, devicesPerHour: 10, nearby: Object.freeze({ devices: 20, misses: 10 }) });

/** Google and GitHub sign-ins an account may have besides the one it began with. */
export const LINKED_SIGN_INS = 5;

/** Distinct sites a device credential remembers for `sessions.revoked` notices (spec/events.md §5b). */
export const SIGN_IN_SESSIONS_MAX = 32;

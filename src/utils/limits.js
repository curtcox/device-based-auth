/**
 * Operational limits that are policy, not code: change them here, not where they are used.
 * Rates and prices have their own homes (cost-policy.js, pricing.js); time units are in time.js.
 */

/** Requests a minute one caller may make: a dashboard session, or any other credential or key. */
export const REQUEST_LIMITS = Object.freeze({ session: 300, other: 120 });

/** The most development credit one local dev-deposit call adds (µ$): $100. */
export const DEV_DEPOSIT_LIMIT_MICRODOLLARS = 100_000_000;

/** The UTC hour at which the hourly cron also runs the daily jobs (capacity alert, cost monitor). */
export const DAILY_CRON_UTC_HOUR = 2;

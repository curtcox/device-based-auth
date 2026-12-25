/**
 * Time units, so a duration reads as what it is (`15 * MINUTE`) instead of a literal to decode
 * (`900000`). Durations in milliseconds, for Date.now() arithmetic and timers, are the bare names;
 * the `_SECONDS` names are for JWT and HTTP fields (exp, iat, max-age) that count seconds.
 */
export const SECOND = 1000;
export const MINUTE = 60 * SECOND;
export const HOUR = 60 * MINUTE;
export const DAY = 24 * HOUR;
export const WEEK = 7 * DAY;

export const MINUTE_SECONDS = 60;
export const HOUR_SECONDS = 60 * MINUTE_SECONDS;
export const DAY_SECONDS = 24 * HOUR_SECONDS;

/** The UTC month an instant falls in, "2026-12": what monthly caps and allowances count by. */
export const monthOf = ms => new Date(ms).toISOString().slice(0, 7);

/** An instant as an owner reads it in a notice: "2026-12-25 14:05 UTC". */
export const utcMinute = ms => `${new Date(ms).toISOString().slice(0, 16).replace('T', ' ')} UTC`;

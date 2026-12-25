/** What the CLI prints: text from elsewhere made safe for a terminal, and dates. */

/** Text someone else chose, without control or invisible characters (which could move the cursor or hide text). */
export const cleanText = text => String(text ?? '').replace(/[\p{Cc}\p{Cf}]/gu, '');

/** The UTC day of an instant in seconds: "2026-12-25". */
export const day = seconds => new Date(seconds * 1000).toISOString().slice(0, 10);

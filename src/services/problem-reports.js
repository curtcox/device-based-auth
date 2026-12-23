/** Where this server's problem reports go: its operator's own SubEtha topic, or nowhere. */
const TOPIC = /^@[a-z0-9](?:[a-z0-9-]{0,37}[a-z0-9])?\/[A-Za-z0-9_-]{1,64}$/;
const COORDINATE = /^[A-Za-z0-9_-]{43}$/;
const MOST_DAYS = 90;
const hasOnly = (value, names) => value !== null && typeof value === 'object' && !Array.isArray(value) && Object.keys(value).every(name => names.includes(name));

/**
 * Read PROBLEM_REPORTS: `{ topic, key, days }`, the topic and public key `subetha reports init` prints
 * and the days the topic keeps a report. The key is a P-256 JWK with only kty, crv, x and y; a
 * private one is refused, because GET /api/public/config publishes this. Anything missing, unknown
 * or malformed turns reports off, which leaves the pages without the button.
 * @returns {{ topic: string, key: { kty: 'EC', crv: 'P-256', x: string, y: string }, days: number } | null}
 */
export function problemReportSettings(text) {
  if (typeof text !== 'string') return null;
  let value;
  try { value = JSON.parse(text); } catch { return null; }
  if (!hasOnly(value, ['topic', 'key', 'days']) || !hasOnly(value.key, ['kty', 'crv', 'x', 'y'])) return null;
  const { topic, key, days } = value;
  if (typeof topic !== 'string' || !TOPIC.test(topic)) return null;
  if (key.kty !== 'EC' || key.crv !== 'P-256' || ![key.x, key.y].every(part => typeof part === 'string' && COORDINATE.test(part))) return null;
  if (!Number.isInteger(days) || days < 1 || days > MOST_DAYS) return null;
  return { topic, key: { kty: 'EC', crv: 'P-256', x: key.x, y: key.y }, days };
}

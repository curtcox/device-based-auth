/**
 * Cross-origin access to the API: any origin may call it, since requests carry a credential or a
 * key and never a cookie. A signed request from another origin (the docs runner, a site's own
 * page) is preflighted first, so every API path must answer OPTIONS.
 */

/** Where the Worker, not the static files, answers; these are rate limited by address. */
export const WORKER_PATHS = ['/api/', '/status/', '/.well-known/', '/oauth/', '/webhooks/', '/workload/'];
// Where another origin's preflight is answered: every path the Worker serves an API on.
const CORS_PATHS = [...WORKER_PATHS, '/mcp', '/health'];

/** The headers that let another origin read an answer. */
export const CORS = { 'Access-Control-Allow-Origin': '*', 'Access-Control-Allow-Methods': 'GET, POST, PUT, PATCH, DELETE, OPTIONS', 'Access-Control-Allow-Headers': 'Authorization, DPoP, DBA-Account, Content-Type, Idempotency-Key', 'Access-Control-Expose-Headers': 'X-DBA-Cost-Microdollars, X-DBA-Balance-Microdollars, X-Cost-Microdollars, X-Balance-Microdollars, DPoP-Nonce', 'Access-Control-Max-Age': '86400' };

/** Whether another origin's preflight of this path is answered. */
export const answersPreflight = path => CORS_PATHS.some(prefix => path.startsWith(prefix));

/**
 * A copy of a handler's own response that another origin may read.
 * @param {Response} response
 * @returns {Response}
 */
export function withCors(response) {
  const readable = new Response(response.body, response);
  for (const [name, value] of Object.entries(CORS)) readable.headers.set(name, value);
  return readable;
}

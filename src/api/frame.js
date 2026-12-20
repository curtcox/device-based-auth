/**
 * Headers for the embeddable frame (spec/frame.md §2). Static assets under /frame/ pass through
 * the Worker (run_worker_first) so the frame document, and only it, can be embedded by any origin
 * (frame-ancestors *), with connect-src narrowed to this origin and the registered audiences'
 * origins. Every other page keeps frame-ancestors 'none' and X-Frame-Options: DENY (_headers).
 */
import { rpc } from '../utils/rpc.js';
import { firstParty } from '../services/first-party.js';
import { appAudience } from '../services/issuer.js';
import { audienceOrigin } from '../../packages/browser-sdk/frame/origins.js';
import { MINUTE } from '../utils/time.js';

/** /frame/v1/, /frame/v1.2/ and their index.html: the documents embedders load in an iframe. */
export const FRAME_DOCUMENT = /^\/frame\/v\d+(?:\.\d+)?\/(?:index\.html)?$/;
// Above this many audiences the header would grow too large to list them; the frame's own
// destination lock (packages/browser-sdk/frame/policy.js) stays the control, CSP the backstop.
const MAX_LISTED = 300;
const CACHE_MS = 5 * MINUTE;
let cached = null;

/**
 * Registered audience origins the frame may connect to, cached per isolate for five minutes
 * (not cached locally, where tests register audiences as they go).
 */
export async function frameOrigins(env, now = Date.now()) {
  if (cached && cached.env === env && now - cached.at < CACHE_MS && env.ENVIRONMENT !== 'local') return cached.origins;
  const self = appAudience(env);
  const names = await rpc(env.REGISTRY, 'global', 'list', {}).then(r => r.items.map(a => a.name), () => firstParty(env).map(a => a.name));
  const origins = [...new Set(names.filter(name => name !== self).map(audienceOrigin))].sort();
  cached = { env, at: now, origins };
  return origins;
}

/** The frame document's Content-Security-Policy. */
export function frameCsp(origins) {
  const connect = origins.length > MAX_LISTED ? ['https:', 'http://localhost:*', 'http://127.0.0.1:*', 'http://[::1]:*'] : origins;
  return ["default-src 'none'", "script-src 'self'", "style-src 'self'", "img-src 'self' data:", `connect-src 'self' ${connect.join(' ')}`.trim(), 'frame-ancestors *', "base-uri 'none'", "form-action 'none'", "object-src 'none'"].join('; ');
}

const STRICT = "default-src 'none'; script-src 'self'; style-src 'self'; img-src 'self' data:; frame-ancestors 'none'; base-uri 'none'; form-action 'none'; object-src 'none'";

/** Serve a static file under /frame/, with the frame document's own headers. */
export async function frameAsset(request, env) {
  const response = await env.ASSETS.fetch(request);
  const path = new URL(request.url).pathname;
  const html = (response.headers.get('Content-Type') || '').includes('text/html');
  if (!html || !response.ok) return response;
  const headers = new Headers(response.headers);
  headers.set('Referrer-Policy', 'no-referrer');
  headers.set('X-Content-Type-Options', 'nosniff');
  if (FRAME_DOCUMENT.test(path)) {
    headers.delete('X-Frame-Options');
    headers.set('Content-Security-Policy', frameCsp(await frameOrigins(env)));
    // Short, so a newly registered audience becomes reachable soon; the scripts stay immutable.
    headers.set('Cache-Control', 'public, max-age=300');
  } else {
    // Other pages under /frame/ (the forget confirmation) are top-level only.
    headers.set('Content-Security-Policy', STRICT);
    headers.set('X-Frame-Options', 'DENY');
  }
  return new Response(response.body, { status: response.status, headers });
}

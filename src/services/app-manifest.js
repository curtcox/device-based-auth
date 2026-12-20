import { ApiError, assert, readJson } from '../utils/errors.js';
import { appManifest, approveAppManifest } from '../../packages/browser-sdk/app-manifest.js';
import { DAY_SECONDS } from '../utils/time.js';

export const DEFAULT_APP_BUDGET_INTERVAL_SECONDS = DAY_SECONDS;

/** Turn the shared validator's errors into explicitly public API errors. */
export function readAppManifest(value, origin) {
  assert(new TextEncoder().encode(JSON.stringify(value)).length <= 8192, 'invalid_manifest', 'Manifest exceeds 8 KiB');
  try { return appManifest(value, origin); } catch (error) { throw new ApiError(400, 'invalid_manifest', error.message); }
}

/** Validate owner narrowing without trusting any app metadata supplied in the approval body. */
export function approveManifest(value, origin, body) {
  try { return approveAppManifest(appManifest(value, origin), body); } catch (error) { throw new ApiError(400, 'invalid_manifest', error.message); }
}

/** Fetch only the requesting origin's well-known manifest, bounded and without redirects. */
export async function resolveAppManifest(value, origin, env) {
  if (typeof value !== 'string') return readAppManifest(value, origin);
  let url;
  try { url = new URL(value); } catch { /* refused below */ }
  assert(url && url.href === `${origin}/.well-known/dba-app.json`, 'invalid_manifest', 'Manifest URL must be /.well-known/dba-app.json on requested_by');
  const local = env?.ENVIRONMENT === 'local' && ['localhost', '127.0.0.1', '[::1]'].includes(url.hostname);
  assert(local || (url.protocol === 'https:' && /^[a-z][a-z0-9.-]*\.[a-z]{2,}$/i.test(url.hostname) && !/\.(?:localhost|local|internal)$/i.test(url.hostname)), 'invalid_manifest', 'Remote manifests require a public HTTPS hostname');
  try {
    const response = await (env?.APP_MANIFEST_FETCH || fetch)(url.href, { redirect: 'manual', signal: AbortSignal.timeout(3000), headers: { Accept: 'application/json' } });
    assert(response.ok, 'manifest_unavailable', 'App manifest is unavailable', 502);
    const manifest = await readJson(response, 8192);
    return readAppManifest(manifest, origin);
  } catch (error) {
    if (error instanceof ApiError) throw error;
    throw new ApiError(502, 'manifest_unavailable', 'App manifest could not be fetched');
  }
}

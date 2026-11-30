/**
 * Origin rules shared by the embeddable frame (spec/frame.md) and the Worker: which embedder
 * origins the frame accepts, which hosts serve many apps from one origin, and the registered
 * origin of an audience. The frame bundles a copy into each immutable release; the Worker imports
 * this file, so the approval page always uses the current list.
 */

/** Hosts whose subdomains serve many unrelated apps from one origin (spec/frame.md §8). */
// Release 1.2 adds the vendor hosts of B17 VX13: SharePoint web parts run on the tenant's shared
// *.sharepoint.com origin (MS9), Apps Script HTML on *.googleusercontent.com (GO8).
export const SHARED_ORIGIN_SUFFIXES = Object.freeze(['github.io', 'gitlab.io', 'codeberg.page', 'bitbucket.io', 'srht.site', 'sharepoint.com', 'googleusercontent.com']);

const LOOPBACK = new Set(['localhost', '127.0.0.1', '[::1]']);

/**
 * Parse an origin the frame or an enrollment may name: https, or http on a loopback host with any
 * port (development). Returns { origin, development } or null; never accepts "null", paths,
 * credentials or other schemes.
 * @param {unknown} value
 */
export function parseAppOrigin(value) {
  if (typeof value !== 'string' || value.length > 300 || value === 'null') return null;
  let url;
  try { url = new URL(value); } catch { return null; }
  if (url.origin !== value) return null;
  if (url.protocol === 'https:') return { origin: url.origin, development: false };
  if (url.protocol === 'http:' && LOOPBACK.has(url.hostname)) return { origin: url.origin, development: true };
  return null;
}

/** True when the origin's host is one of the shared hosts or a subdomain of one. */
export function isSharedOrigin(origin) {
  let host;
  try { host = new URL(origin).hostname; } catch { return false; }
  return SHARED_ORIGIN_SUFFIXES.some(suffix => host === suffix || host.endsWith(`.${suffix}`));
}

/** True for audience names that live on a loopback host (localhost, localhost:8790, app.localhost). */
export function isLoopbackAudience(name) {
  return /^localhost(?::\d{1,5})?$/.test(name) || /^[a-z0-9-]+\.localhost(?::\d{1,5})?$/.test(name);
}

/**
 * The registered origin of an audience: https://<name>, or http://<name> for loopback names
 * (which only development embedders may reach).
 */
export function audienceOrigin(name) {
  return `${isLoopbackAudience(name) ? 'http' : 'https'}://${name}`;
}

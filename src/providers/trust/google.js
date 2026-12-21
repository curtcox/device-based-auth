/**
 * Google as a workload issuer (task B16 GO10, todo/google_integration.md §14.1):
 * - a Google service account ID token (Cloud Run, GKE, Compute Engine, `gcloud auth print-identity-token`),
 *   matched by its immutable unique id (`service_account_id`);
 * - a Google Agent Identity / Workload Identity SPIFFE principal (`spiffe_id`, exact match, no wildcards),
 *   optionally pinning a Google-owned OIDC issuer (`https://*.googleapis.com/…`);
 * - an Apps Script effective user's ID token (`apps_script_client_id` + immutable user `subject`).
 */
import { assert } from '../../utils/errors.js';
import { flagEnabled } from '../registry.js';

const GOOGLE_ISSUER = 'https://accounts.google.com';
const SPIFFE_ID = /^spiffe:\/\/[a-z0-9][a-z0-9.-]{1,250}\/[A-Za-z0-9._~:/@-]{1,400}$/;

function cleanGoogleIssuer(raw) {
  let url;
  try { url = new URL(String(raw)); } catch { assert(false, 'invalid_policy', 'match.issuer must be a valid https:// Google OIDC issuer URL'); }
  const host = url.hostname.toLowerCase();
  const okHost = host === 'accounts.google.com' || host.endsWith('.googleapis.com');
  assert(url.protocol === 'https:' && okHost && !url.search && !url.hash && !url.username && !url.password, 'invalid_policy', 'match.issuer must be an https:// URL on accounts.google.com or *.googleapis.com with no query or fragment');
  return url.toString().replace(/\/+$/, '');
}

export default {
  kind: 'google',

  cleanMatch(body) {
    const m = body.match ?? {};
    if (m.apps_script_client_id !== undefined || m.subject !== undefined) {
      assert(Object.keys(m).every(k => ['apps_script_client_id', 'subject'].includes(k)), 'invalid_policy', 'Apps Script match accepts only apps_script_client_id and subject; do not mix it with service_account_id or spiffe_id');
      assert(typeof m.apps_script_client_id === 'string' && /^\d{1,30}(?:-[a-z0-9]{1,100})?\.apps\.googleusercontent\.com$/.test(m.apps_script_client_id), 'invalid_policy', 'match.apps_script_client_id must be the script project\'s OAuth client id');
      assert(typeof m.subject === 'string' && /^[\x21-\x7e]{1,255}$/.test(m.subject), 'invalid_policy', 'match.subject must be the effective user\'s immutable Google sub, not an email');
      assert(!m.subject.includes('@'), 'invalid_policy', 'match.subject must be the immutable Google sub, not an email');
      return { apps_script_client_id: m.apps_script_client_id, subject: m.subject };
    }
    if (m.spiffe_id !== undefined || m.issuer !== undefined) {
      assert(Object.keys(m).every(k => ['spiffe_id', 'issuer'].includes(k)), 'invalid_policy', 'SPIFFE match accepts only spiffe_id and optional issuer; do not mix it with service_account_id or apps_script_client_id');
      assert(typeof m.spiffe_id === 'string' && SPIFFE_ID.test(m.spiffe_id) && !m.spiffe_id.includes('..') && !m.spiffe_id.includes('*'), 'invalid_policy', 'match.spiffe_id must be an exact SPIFFE URI (spiffe://<trust-domain>/<path>) with no wildcards or dot segments');
      const issuer = m.issuer === undefined ? undefined : cleanGoogleIssuer(m.issuer);
      return { spiffe_id: m.spiffe_id, ...(issuer ? { issuer } : {}) };
    }
    assert(/^\d{10,30}$/.test(String(m.service_account_id ?? '')), 'invalid_policy', 'match.service_account_id must be the service account\'s unique id (digits; gcloud iam service-accounts describe … --format="value(uniqueId)")');
    assert(m.email === undefined || /^[a-z][a-z0-9-]{4,28}[a-z0-9]@[a-z0-9.-]{1,100}\.gserviceaccount\.com$/.test(m.email), 'invalid_policy', 'match.email is for display and must be a service account email');
    return { service_account_id: String(m.service_account_id), ...(m.email ? { email: m.email } : {}) };
  },

  /** The workloads a policy trusts, in words. */
  sourceText(match) {
    if (match.apps_script_client_id) return `Apps Script ${match.apps_script_client_id} as Google user ${match.subject}`;
    if (match.spiffe_id) return `Google agent ${match.spiffe_id}${match.issuer ? ` with tokens from ${match.issuer}` : ''}`;
    // The email is the asker's label for the account; only the id is matched.
    return `Google service account ${match.service_account_id}${match.email ? ` (said to be ${match.email})` : ''}`;
  },

  issuers(match) { return match.issuer ? [match.issuer] : [GOOGLE_ISSUER, 'accounts.google.com']; },

  assertAvailable(match, env) {
    assert(!match.apps_script_client_id || flagEnabled(env, 'google_apps_script_workloads'), 'provider_not_available', 'Apps Script workloads await a live Google check; use a Google service account workload instead', 503);
  },

  /** Apps Script cannot choose aud: Google sets it to the script project's OAuth client id. */
  audience(match, issuer) { return match.apps_script_client_id ?? issuer; },

  mismatch(claims, match) {
    if (match.apps_script_client_id) {
      if (claims.aud !== match.apps_script_client_id) return 'aud';
      if (claims.azp !== undefined && claims.azp !== match.apps_script_client_id) return 'azp';
      if (claims.sub !== match.subject) return 'sub';
      return null;
    }
    if (match.spiffe_id) {
      if (claims.sub !== match.spiffe_id) return 'sub';
      return null;
    }
    if (String(claims.sub) !== match.service_account_id) return 'sub';
    if (claims.email !== undefined && claims.email_verified === false) return 'email_verified';
    return null;
  },

  describe(claims, match) {
    if (match.apps_script_client_id) return { wl: { sub: claims.sub, apps_script_client_id: match.apps_script_client_id }, name: `Apps Script ${match.apps_script_client_id}`.slice(0, 100) };
    if (match.spiffe_id) return { wl: { sub: claims.sub, spiffe_id: match.spiffe_id }, name: `Google agent ${match.spiffe_id}`.slice(0, 100) };
    const wl = { sub: String(claims.sub), ...(typeof claims.email === 'string' ? { email: claims.email.slice(0, 200) } : {}) };
    return { wl, name: `Google workload ${String(claims.email ?? claims.sub).slice(0, 80)}` };
  }
};

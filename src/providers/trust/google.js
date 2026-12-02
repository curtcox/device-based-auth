/**
 * Google as a workload issuer (STATUS B16 GO10, todo/google_integration.md §14.1): a Google ID
 * token for a service account (from the metadata server, Cloud Run, GKE workload identity, or
 * `gcloud auth print-identity-token --audiences=…`), matched by its immutable unique id, or an
 * Apps Script effective user's ID token, matched by both the script's OAuth client id and sub.
 * Agent Identity (SPIFFE) is a later addition.
 */
import { assert } from '../../utils/errors.js';
import { flagEnabled } from '../registry.js';

export const GOOGLE_ISSUER = 'https://accounts.google.com';

export default {
  kind: 'google',

  cleanMatch(body) {
    const m = body.match ?? {};
    if (m.apps_script_client_id !== undefined || m.subject !== undefined) {
      assert(Object.keys(m).every(k => ['apps_script_client_id', 'subject'].includes(k)), 'invalid_policy', 'Apps Script match accepts only apps_script_client_id and subject; do not mix it with service_account_id');
      assert(typeof m.apps_script_client_id === 'string' && /^\d{1,30}(?:-[a-z0-9]{1,100})?\.apps\.googleusercontent\.com$/.test(m.apps_script_client_id), 'invalid_policy', 'match.apps_script_client_id must be the script project\'s OAuth client id');
      assert(typeof m.subject === 'string' && /^[\x21-\x7e]{1,255}$/.test(m.subject), 'invalid_policy', 'match.subject must be the effective user\'s immutable Google sub, not an email');
      assert(!m.subject.includes('@'), 'invalid_policy', 'match.subject must be the immutable Google sub, not an email');
      return { apps_script_client_id: m.apps_script_client_id, subject: m.subject };
    }
    assert(/^\d{10,30}$/.test(String(m.service_account_id ?? '')), 'invalid_policy', 'match.service_account_id must be the service account\'s unique id (digits; gcloud iam service-accounts describe … --format="value(uniqueId)")');
    assert(m.email === undefined || /^[a-z][a-z0-9-]{4,28}[a-z0-9]@[a-z0-9.-]{1,100}\.gserviceaccount\.com$/.test(m.email), 'invalid_policy', 'match.email is for display and must be a service account email');
    return { service_account_id: String(m.service_account_id), ...(m.email ? { email: m.email } : {}) };
  },

  issuers() { return [GOOGLE_ISSUER, 'accounts.google.com']; },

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
    if (String(claims.sub) !== match.service_account_id) return 'sub';
    if (claims.email !== undefined && claims.email_verified === false) return 'email_verified';
    return null;
  },

  describe(claims, match) {
    if (match.apps_script_client_id) return { wl: { sub: claims.sub, apps_script_client_id: match.apps_script_client_id }, name: `Apps Script ${match.apps_script_client_id}`.slice(0, 100) };
    const wl = { sub: String(claims.sub), ...(typeof claims.email === 'string' ? { email: claims.email.slice(0, 200) } : {}) };
    return { wl, name: `Google workload ${String(claims.email ?? claims.sub).slice(0, 80)}` };
  }
};

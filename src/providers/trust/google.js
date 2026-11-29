/**
 * Google as a workload issuer (STATUS B16 GO10, todo/google_integration.md §14.1): a Google ID
 * token for a service account (from the metadata server, Cloud Run, GKE workload identity, or
 * `gcloud auth print-identity-token --audiences=…`), matched by the service account's immutable
 * unique id, never its email. Agent Identity (SPIFFE) and Apps Script tokens are later additions.
 */
import { assert } from '../../utils/errors.js';

export const GOOGLE_ISSUER = 'https://accounts.google.com';

export default {
  kind: 'google',

  cleanMatch(body) {
    const m = body.match ?? {};
    assert(/^\d{10,30}$/.test(String(m.service_account_id ?? '')), 'invalid_policy', 'match.service_account_id must be the service account\'s unique id (digits; gcloud iam service-accounts describe … --format="value(uniqueId)")');
    assert(m.email === undefined || /^[a-z][a-z0-9-]{4,28}[a-z0-9]@[a-z0-9.-]{1,100}\.gserviceaccount\.com$/.test(m.email), 'invalid_policy', 'match.email is for display and must be a service account email');
    return { service_account_id: String(m.service_account_id), ...(m.email ? { email: m.email } : {}) };
  },

  issuers() { return [GOOGLE_ISSUER, 'accounts.google.com']; },

  mismatch(claims, match) {
    if (String(claims.sub) !== match.service_account_id) return 'sub';
    if (claims.email !== undefined && claims.email_verified === false) return 'email_verified';
    return null;
  },

  describe(claims) {
    const wl = { sub: String(claims.sub), ...(typeof claims.email === 'string' ? { email: claims.email.slice(0, 200) } : {}) };
    return { wl, name: `Google workload ${String(claims.email ?? claims.sub).slice(0, 80)}` };
  }
};

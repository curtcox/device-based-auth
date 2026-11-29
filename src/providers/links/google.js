/**
 * Google links (STATUS B16 GO2, todo/google_integration.md §7): the user's Google Cloud project
 * trusts DBA's workload issuer through a Workload Identity Federation pool provider whose attribute
 * condition is `assertion.sub == "<subject>"`. DBA exchanges at sts.googleapis.com, and, when the
 * link names a service account, impersonates it through IAM Credentials. Conditions are CEL the
 * project owner can edit at any time, so the negative probe repeats weekly.
 */
import { assert } from '../../utils/errors.js';
import { postJson, lifetimeOf, TOKEN_EXCHANGE, JWT_TOKEN_TYPE, ACCESS_TOKEN_TYPE, vendorJson } from './http.js';

const STS = 'https://sts.googleapis.com/v1/token';
const SCOPES = { vertex: 'https://www.googleapis.com/auth/cloud-platform', pubsub: 'https://www.googleapis.com/auth/pubsub', fcm: 'https://www.googleapis.com/auth/firebase.messaging' };

const resourceName = t => `projects/${t.project_number}/locations/global/workloadIdentityPools/${t.pool_id}/providers/${t.provider_id}`;

export default {
  provider: 'google', alg: 'ES256', kinds: ['vertex', 'pubsub', 'fcm'],
  // Operation → the link kind it needs and the OAuth scope of the token handed out.
  operations: { vertex: { kind: 'vertex', scope: SCOPES.vertex }, pubsub: { kind: 'pubsub', scope: SCOPES.pubsub }, fcm: { kind: 'fcm', scope: SCOPES.fcm } },
  probePolicy: { weekly: true },

  cleanTarget(body) {
    const t = body.target ?? {};
    assert(/^\d{6,20}$/.test(String(t.project_number ?? '')), 'invalid_link', 'target.project_number must be the project number (digits, not the project id)');
    assert(/^[a-z0-9-]{4,32}$/.test(String(t.pool_id ?? '')) && /^[a-z0-9-]{4,32}$/.test(String(t.provider_id ?? '')), 'invalid_link', 'target.pool_id and target.provider_id must be the workload identity pool and provider ids');
    assert(t.service_account === undefined || /^[a-z][a-z0-9-]{4,28}[a-z0-9]@[a-z][a-z0-9-]{4,28}[a-z0-9]\.iam\.gserviceaccount\.com$/.test(t.service_account), 'invalid_link', 'target.service_account must be a service account email (…@<project>.iam.gserviceaccount.com)');
    assert(t.project_id === undefined || /^[a-z][a-z0-9-]{4,28}[a-z0-9]$/.test(t.project_id), 'invalid_link', 'target.project_id must be a project id');
    assert(t.region === undefined || /^[a-z]+-[a-z]+\d{1,2}$|^global$/.test(t.region), 'invalid_link', 'target.region must be a Google Cloud region such as us-central1');
    return { project_number: String(t.project_number), pool_id: t.pool_id, provider_id: t.provider_id, ...(t.service_account ? { service_account: t.service_account } : {}), ...(t.project_id ? { project_id: t.project_id } : {}), ...(t.region ? { region: t.region } : {}) };
  },

  /** The provider's default allowed audience (its full resource name as a URL). */
  audience(link) { return `https://iam.googleapis.com/${resourceName(link.target)}`; },

  async exchange(jwt, link, { fetcher, scope = SCOPES.vertex, now = Date.now() }) {
    const federated = await postJson(fetcher, STS, { grantType: TOKEN_EXCHANGE, audience: `//iam.googleapis.com/${resourceName(link.target)}`, scope, requestedTokenType: ACCESS_TOKEN_TYPE, subjectTokenType: JWT_TOKEN_TYPE, subjectToken: jwt });
    if (!link.target.service_account) return { access_token: federated.access_token, expires_in: lifetimeOf(federated, now) };
    const impersonated = await postJson(fetcher, `https://iamcredentials.googleapis.com/v1/projects/-/serviceAccounts/${encodeURIComponent(link.target.service_account)}:generateAccessToken`, { scope: [scope], lifetime: '3600s' }, { Authorization: `Bearer ${federated.access_token}` });
    return { access_token: impersonated.accessToken, expires_in: lifetimeOf(impersonated, now) };
  },

  /** A harmless call: list one Vertex endpoint when the link names a project for Vertex. */
  async verifyCall(token, link, { fetcher }) {
    const { project_id, region = 'us-central1' } = link.target;
    if (!link.kinds.includes('vertex') || !project_id) return;
    await vendorJson(fetcher, `https://${region}-aiplatform.googleapis.com/v1/projects/${project_id}/locations/${region}/endpoints?pageSize=1`, { headers: { Authorization: `Bearer ${token.access_token}` } });
  },

  setupSnippets(link, { issuer, subject }) {
    const t = link.target; const project = t.project_id ?? '<PROJECT_ID>';
    const principal = `principal://iam.googleapis.com/projects/${t.project_number}/locations/global/workloadIdentityPools/${t.pool_id}/subject/${subject}`;
    const lines = [
      `gcloud iam workload-identity-pools create ${t.pool_id} --project=${project} --location=global --display-name="devicebasedauth.org"`,
      `gcloud iam workload-identity-pools providers create-oidc ${t.provider_id} --project=${project} --location=global --workload-identity-pool=${t.pool_id} --issuer-uri="${issuer}" --attribute-mapping="google.subject=assertion.sub" --attribute-condition='assertion.sub == "${subject}"'`
    ];
    if (t.service_account) lines.push(`gcloud iam service-accounts add-iam-policy-binding ${t.service_account} --project=${project} --role=roles/iam.workloadIdentityUser --member="${principal}"`);
    if (link.kinds.includes('vertex')) lines.push(`gcloud projects add-iam-policy-binding ${project} --role=roles/aiplatform.user --member="${t.service_account ? `serviceAccount:${t.service_account}` : principal}"`);
    if (link.kinds.includes('pubsub')) lines.push(`# Grant roles/pubsub.subscriber on each subscription DBA may pull, to ${t.service_account ? `serviceAccount:${t.service_account}` : principal}`);
    if (link.kinds.includes('fcm')) lines.push(`gcloud projects add-iam-policy-binding ${project} --role=roles/firebasecloudmessaging.admin --member="${t.service_account ? `serviceAccount:${t.service_account}` : principal}"`);
    return { gcloud: lines.join('\n') };
  }
};

/**
 * Google links (task B16 GO2, todo/google_integration.md §7): the user's Google Cloud project
 * trusts DBA's workload issuer through a Workload Identity Federation pool provider whose attribute
 * condition is `assertion.sub == "<subject>"`. DBA exchanges at sts.googleapis.com, and, when the
 * link names a service account, impersonates it through IAM Credentials. Conditions are CEL the
 * project owner can edit at any time, so the negative probe repeats weekly.
 *
 * A `workspace` link (§7.3, domain-wide delegation) names a service account a Workspace super admin
 * granted some scopes. The federated principal holds Token Creator on it, so DBA has IAM sign the
 * delegation JWT (`sub` = one user, ≤ 1 hour) and trades it at Google's token endpoint: no key
 * exists anywhere. Delegation reaches every user in the domain, so a workspace link names its
 * domains and scopes, is its own link (one service account per purpose), and its tokens are never
 * handed out: DBA uses them itself, for one user and the scopes a feature needs (`delegate`).
 */
import { assert } from '../../utils/errors.js';
import { postJson, postForm, lifetimeOf, TOKEN_EXCHANGE, JWT_TOKEN_TYPE, ACCESS_TOKEN_TYPE, vendorJson } from './http.js';
import { HOUR_SECONDS } from '../../utils/time.js';

const STS = 'https://sts.googleapis.com/v1/token';
const SCOPES = { vertex: 'https://www.googleapis.com/auth/cloud-platform', pubsub: 'https://www.googleapis.com/auth/pubsub', fcm: 'https://www.googleapis.com/auth/firebase.messaging', workspace: 'https://www.googleapis.com/auth/iam' };
const TOKEN_URL = 'https://oauth2.googleapis.com/token';
const DELEGATION_LIFETIME_S = HOUR_SECONDS;
/** The delegated scopes a workspace link may hold: Gmail watching and reading, groups and members, the customer id. */
const WORKSPACE_SCOPES = Object.freeze([
  'https://www.googleapis.com/auth/gmail.metadata', 'https://www.googleapis.com/auth/gmail.readonly',
  'https://www.googleapis.com/auth/admin.directory.group.readonly', 'https://www.googleapis.com/auth/admin.directory.group.member.readonly',
  'https://www.googleapis.com/auth/admin.directory.customer.readonly'
]);
const TOPIC_RE = /^(?!goog)[A-Za-z][A-Za-z0-9._~%+-]{2,254}$/;
const GMAIL_SCOPES = ['https://www.googleapis.com/auth/gmail.metadata', 'https://www.googleapis.com/auth/gmail.readonly'];
const DOMAIN_RE = /^(?=.{4,253}$)([a-z0-9]([a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z]{2,63}$/;
const iamUrl = (account, method) => `https://iamcredentials.googleapis.com/v1/projects/-/serviceAccounts/${encodeURIComponent(account)}:${method}`;

const resourceName = t => `projects/${t.project_number}/locations/global/workloadIdentityPools/${t.pool_id}/providers/${t.provider_id}`;

/** A workspace link's target: the federation part `clean`, with its domains, delegated scopes and Gmail topic. */
function workspaceTarget(t, clean) {
  assert(clean.service_account, 'invalid_link', 'A workspace link needs target.service_account, the account the super admin granted domain-wide delegation');
  const domains = Array.isArray(t.domains) ? [...new Set(t.domains.map(d => String(d).toLowerCase()))] : [];
  assert(domains.length >= 1 && domains.length <= 10 && domains.every(d => DOMAIN_RE.test(d)), 'invalid_link', 'target.domains must list 1–10 Workspace domains (example.com)');
  const scopes = Array.isArray(t.delegated_scopes) ? [...new Set(t.delegated_scopes)] : [];
  assert(scopes.length >= 1 && scopes.every(sc => WORKSPACE_SCOPES.includes(sc)), 'invalid_link', `target.delegated_scopes must list some of ${WORKSPACE_SCOPES.join(', ')}`);
  // The topic in this project Gmail publishes to (mailbox routes); it needs target.project_id.
  assert(t.gmail_topic === undefined || (TOPIC_RE.test(String(t.gmail_topic)) && clean.project_id && scopes.some(sc => GMAIL_SCOPES.includes(sc))), 'invalid_link', 'target.gmail_topic must be a Pub/Sub topic id, with target.project_id and a Gmail scope');
  return { ...clean, domains, delegated_scopes: scopes, ...(t.gmail_topic ? { gmail_topic: String(t.gmail_topic) } : {}) };
}

export default {
  provider: 'google', alg: 'ES256', kinds: ['vertex', 'pubsub', 'fcm', 'workspace'],
  // Operation → the link kind it needs and the OAuth scope of the token handed out. `internal`
  // tokens are only for DBA's own use (POST /api/v1/links/:id/token refuses them).
  operations: { vertex: { kind: 'vertex', scope: SCOPES.vertex }, pubsub: { kind: 'pubsub', scope: SCOPES.pubsub }, fcm: { kind: 'fcm', scope: SCOPES.fcm }, workspace: { kind: 'workspace', scope: SCOPES.workspace, internal: true } },
  probePolicy: { weekly: true },

  cleanTarget(body) {
    const t = body.target ?? {};
    assert(/^\d{6,20}$/.test(String(t.project_number ?? '')), 'invalid_link', 'target.project_number must be the project number (digits, not the project id)');
    assert(/^[a-z0-9-]{4,32}$/.test(String(t.pool_id ?? '')) && /^[a-z0-9-]{4,32}$/.test(String(t.provider_id ?? '')), 'invalid_link', 'target.pool_id and target.provider_id must be the workload identity pool and provider ids');
    assert(t.service_account === undefined || /^[a-z][a-z0-9-]{4,28}[a-z0-9]@[a-z][a-z0-9-]{4,28}[a-z0-9]\.iam\.gserviceaccount\.com$/.test(t.service_account), 'invalid_link', 'target.service_account must be a service account email (…@<project>.iam.gserviceaccount.com)');
    assert(t.project_id === undefined || /^[a-z][a-z0-9-]{4,28}[a-z0-9]$/.test(t.project_id), 'invalid_link', 'target.project_id must be a project id');
    assert(t.region === undefined || /^[a-z]+-[a-z]+\d{1,2}$|^global$/.test(t.region), 'invalid_link', 'target.region must be a Google Cloud region such as us-central1');
    const clean = { project_number: String(t.project_number), pool_id: t.pool_id, provider_id: t.provider_id, ...(t.service_account ? { service_account: t.service_account } : {}), ...(t.project_id ? { project_id: t.project_id } : {}), ...(t.region ? { region: t.region } : {}) };
    const kinds = Array.isArray(body.kinds) ? body.kinds : [];
    if (!kinds.includes('workspace')) {
      assert(t.domains === undefined && t.delegated_scopes === undefined && t.gmail_topic === undefined, 'invalid_link', 'target.domains, target.delegated_scopes and target.gmail_topic belong to workspace links');
      return clean;
    }
    assert(kinds.length === 1, 'invalid_link', 'A workspace link is a link of its own: delegation reaches every user in the domain, so give it its own service account');
    return workspaceTarget(t, clean);
  },

  /** The provider's default allowed audience (its full resource name as a URL). */
  audience(link) { return `https://iam.googleapis.com/${resourceName(link.target)}`; },

  async exchange(jwt, link, { fetcher, scope = SCOPES.vertex, now = Date.now() }) {
    const federated = await postJson(fetcher, STS, { grantType: TOKEN_EXCHANGE, audience: `//iam.googleapis.com/${resourceName(link.target)}`, scope, requestedTokenType: ACCESS_TOKEN_TYPE, subjectTokenType: JWT_TOKEN_TYPE, subjectToken: jwt });
    // A workspace link's principal signs as the service account; it never becomes it.
    if (!link.target.service_account || scope === SCOPES.workspace) return { access_token: federated.access_token, expires_in: lifetimeOf(federated, now) };
    const impersonated = await postJson(fetcher, iamUrl(link.target.service_account, 'generateAccessToken'), { scope: [scope], lifetime: '3600s' }, { Authorization: `Bearer ${federated.access_token}` });
    return { access_token: impersonated.accessToken, expires_in: lifetimeOf(impersonated, now) };
  },

  /**
   * A token acting as `user` for `scopes`, from the federated token of a workspace link: IAM signs
   * the delegation JWT, Google's token endpoint trades it. Throws VendorError.
   */
  async delegate(federated, link, { user, scopes, fetcher, now = Date.now() }) {
    const iat = Math.floor(now / 1000);
    const claims = { iss: link.target.service_account, sub: user, scope: scopes.join(' '), aud: TOKEN_URL, iat, exp: iat + DELEGATION_LIFETIME_S };
    const signed = await postJson(fetcher, iamUrl(link.target.service_account, 'signJwt'), { payload: JSON.stringify(claims) }, { Authorization: `Bearer ${federated.access_token}` });
    const answer = await postForm(fetcher, TOKEN_URL, { grant_type: 'urn:ietf:params:oauth:grant-type:jwt-bearer', assertion: signed.signedJwt });
    return { access_token: answer.access_token, expires_in: lifetimeOf(answer, now) };
  },

  /**
   * A harmless call: list one Vertex endpoint when the link names a project for Vertex; for a
   * workspace link, have IAM sign a short JWT addressed to nobody (Token Creator is in place). The
   * super admin's delegation itself is only proven by the first real use.
   */
  async verifyCall(token, link, { fetcher, now = Date.now() }) {
    if (link.kinds.includes('workspace')) {
      const iat = Math.floor(now / 1000);
      await postJson(fetcher, iamUrl(link.target.service_account, 'signJwt'), { payload: JSON.stringify({ iss: link.target.service_account, sub: link.target.service_account, aud: 'https://devicebasedauth.org/link-check', iat, exp: iat + 60 }) }, { Authorization: `Bearer ${token.access_token}` });
      return;
    }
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
    if (link.kinds.includes('workspace')) {
      lines.push(`gcloud iam service-accounts add-iam-policy-binding ${t.service_account} --project=${project} --role=roles/iam.serviceAccountTokenCreator --member="${principal}"`);
      lines.push(`# A super admin of ${t.domains.join(', ')} adds this client id under Admin console > Security > API controls > Domain-wide delegation,`);
      lines.push(`# with exactly these scopes: ${t.delegated_scopes.join(',')}`);
      lines.push(`gcloud iam service-accounts describe ${t.service_account} --project=${project} --format='value(oauth2ClientId)'`);
      if (t.gmail_topic) {
        // Gmail publishes to the topic; its push subscription calls DBA with a token for the service account.
        const origin = String(issuer).replace(/\/workload$/, '');
        lines.push(`gcloud pubsub topics create ${t.gmail_topic} --project=${project}`);
        lines.push(`gcloud pubsub topics add-iam-policy-binding ${t.gmail_topic} --project=${project} --role=roles/pubsub.publisher --member=serviceAccount:gmail-api-push@system.gserviceaccount.com`);
        lines.push(`gcloud pubsub subscriptions create ${t.gmail_topic}-dba --project=${project} --topic=${t.gmail_topic} --ack-deadline=30 --push-endpoint=${origin}/api/v1/google/push/${link.id} --push-auth-service-account=${t.service_account}`);
      }
      return { gcloud: lines.join('\n') };
    }
    if (t.service_account) lines.push(`gcloud iam service-accounts add-iam-policy-binding ${t.service_account} --project=${project} --role=roles/iam.workloadIdentityUser --member="${principal}"`);
    if (link.kinds.includes('vertex')) lines.push(`gcloud projects add-iam-policy-binding ${project} --role=roles/aiplatform.user --member="${t.service_account ? `serviceAccount:${t.service_account}` : principal}"`);
    if (link.kinds.includes('pubsub')) lines.push(`# Grant roles/pubsub.subscriber on each subscription DBA may pull, to ${t.service_account ? `serviceAccount:${t.service_account}` : principal}`);
    if (link.kinds.includes('fcm')) lines.push(`gcloud projects add-iam-policy-binding ${project} --role=roles/firebasecloudmessaging.admin --member="${t.service_account ? `serviceAccount:${t.service_account}` : principal}"`);
    return { gcloud: lines.join('\n') };
  }
};

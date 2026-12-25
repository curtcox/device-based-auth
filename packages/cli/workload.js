/**
 * Workload credentials from the CLI (task B17 VX5): `dba workload token` gets the environment's
 * own OIDC token (GitHub Actions, a Google Cloud metadata server, or one handed in), makes a fresh
 * key, and exchanges both at POST /api/v1/workload/token under a trust policy. Pure parts only;
 * commands/workload.js does the files.
 */
import { UsageError } from './errors.js';

export const TOKEN_EXCHANGE = 'urn:ietf:params:oauth:grant-type:token-exchange';
export const JWT_TOKEN_TYPE = 'urn:ietf:params:oauth:token-type:jwt';
export const ACCESS_TOKEN_TYPE = 'urn:ietf:params:oauth:token-type:access_token';
const POLICY = /^wtp_[0-9A-Z]{16}$/;
const GOOGLE_METADATA = 'http://metadata.google.internal/computeMetadata/v1/instance/service-accounts/default/identity';
const AZURE_IMDS = 'http://169.254.169.254/metadata/identity/oauth2/token';
const DEFAULT_ENTRA_RESOURCE = 'api://devicebasedauth.org';

/** A token handed in through the environment. */
async function handedInToken({ env }) {
  const token = String(env.DBA_SUBJECT_TOKEN ?? '').trim();
  if (!token) throw new UsageError('DBA_SUBJECT_TOKEN is empty');
  return token;
}

/** A GitHub Actions job's OIDC token. */
async function githubToken({ audience, env, fetch }) {
  if (!env.ACTIONS_ID_TOKEN_REQUEST_URL || !env.ACTIONS_ID_TOKEN_REQUEST_TOKEN) throw new UsageError('GitHub Actions did not provide an OIDC token: add `permissions: id-token: write` to the job');
  const url = new URL(env.ACTIONS_ID_TOKEN_REQUEST_URL);
  url.searchParams.set('audience', audience);
  const response = await fetch(url.toString(), { headers: { Authorization: `Bearer ${env.ACTIONS_ID_TOKEN_REQUEST_TOKEN}`, Accept: 'application/json' } });
  if (!response.ok) throw new UsageError(`GitHub refused the OIDC token request (${response.status})`);
  const value = (await response.json()).value;
  if (typeof value !== 'string') throw new UsageError('GitHub answered without a token');
  return value;
}

/** An Azure managed identity's token: App Service and its relatives have their own endpoint, VMs use IMDS. */
async function azureToken({ env, fetch }) {
  const isAppService = Boolean(env.IDENTITY_ENDPOINT && env.IDENTITY_HEADER);
  const url = new URL(isAppService ? env.IDENTITY_ENDPOINT : AZURE_IMDS);
  url.searchParams.set('api-version', isAppService ? '2019-08-01' : '2018-02-01');
  url.searchParams.set('resource', (env.DBA_ENTRA_AUDIENCE || DEFAULT_ENTRA_RESOURCE).trim());
  if (env.AZURE_CLIENT_ID) url.searchParams.set('client_id', env.AZURE_CLIENT_ID);
  const headers = isAppService ? { 'X-IDENTITY-HEADER': env.IDENTITY_HEADER, Accept: 'application/json' } : { Metadata: 'true', Accept: 'application/json' };
  const response = await fetch(url.toString(), { headers }).catch(() => null);
  if (!response?.ok) throw new UsageError('Azure managed identity endpoint did not give a token (is a managed identity enabled with the Workload.Exchange app role?)');
  const value = (await response.json()).access_token;
  if (typeof value !== 'string' || !value) throw new UsageError('Azure answered without an access_token');
  return value;
}

/** The identity token of a Google Cloud service account, from the metadata server. */
async function googleToken({ audience, fetch }) {
  const url = `${GOOGLE_METADATA}?audience=${encodeURIComponent(audience)}&format=full`;
  const response = await fetch(url, { headers: { 'Metadata-Flavor': 'Google' } }).catch(() => null);
  if (!response?.ok) throw new UsageError('The Google Cloud metadata server did not give an identity token (is this running on Google Cloud with a service account?)');
  return (await response.text()).trim();
}

/** How each --source gets the workload's token. */
const TOKEN_SOURCES = { github: githubToken, google: googleToken, azure: azureToken, env: handedInToken };

/** Where the workload's OIDC token comes from: an explicit --source, else what the environment has. */
export function tokenSource(option, env) {
  if (option !== undefined) {
    if (!Object.hasOwn(TOKEN_SOURCES, option)) throw new UsageError('--source must be github, google, azure or env');
    return option;
  }
  if (env.DBA_SUBJECT_TOKEN) return 'env';
  if (env.ACTIONS_ID_TOKEN_REQUEST_URL && env.ACTIONS_ID_TOKEN_REQUEST_TOKEN) return 'github';
  if (env.IDENTITY_ENDPOINT && env.IDENTITY_HEADER) return 'azure';
  throw new UsageError('No workload token here: run in GitHub Actions with `permissions: id-token: write`, pass --source google on Google Cloud or --source azure on Azure, or set DBA_SUBJECT_TOKEN');
}

/**
 * Fetch the workload's OIDC token for `audience` (devicebasedauth.org's origin, or Entra API URI for azure).
 * @param {'github'|'google'|'azure'|'env'} source
 * @param {{ audience: string, env: object, fetch: Function }} options
 */
export const workloadOidcToken = (source, options) => TOKEN_SOURCES[source](options);

/**
 * The exchange request body. With `bearer`, the bearer form (spec/credential.md §6c): no key, an
 * access token for one `audience` (needed when the policy names several), at most five minutes.
 */
export function workloadExchangeBody({ policy, subjectToken, publicJwk, lifetime, bearer = false, audience }) {
  if (!POLICY.test(String(policy ?? ''))) throw new UsageError('--policy must be a trust policy id (wtp_…; the dashboard or GET /api/v1/workload/trust-policies shows it)');
  if (audience !== undefined && !bearer) throw new UsageError('--audience goes with --bearer (a workload credential has every audience of its policy)');
  const base = { grant_type: TOKEN_EXCHANGE, subject_token_type: JWT_TOKEN_TYPE, subject_token: subjectToken, policy };
  if (bearer) return { ...base, requested_token_type: ACCESS_TOKEN_TYPE, ...(audience ? { audience } : {}) };
  return { ...base, public_jwk: publicJwk, ...(lifetime ? { lifetime_seconds: lifetime } : {}) };
}

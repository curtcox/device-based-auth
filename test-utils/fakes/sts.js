/**
 * A fake security token service (STATUS B17, VX14) for all four workload-federation exchanges:
 * Google STS (+ IAM Credentials impersonation), Entra's token endpoint with a client assertion,
 * Anthropic's and OpenAI's token endpoints. Each verifies the presented JWT against DBA's workload
 * JWKS and then applies its rules, so the negative probe is tested once for every vendor.
 *
 * A rule matches a subject `exact`ly, by a trailing-wildcard `prefix`, or by a tiny CEL subset
 * (`assertion.sub == "…"` or `assertion.sub.startsWith("…")`), like the vendors' own rule forms.
 */
import { verifyJwt } from '../../packages/verify/src/jwt.js';

function matches(rule, sub) {
  if (rule.exact !== undefined) return sub === rule.exact;
  if (rule.prefix !== undefined) return sub.startsWith(rule.prefix);
  if (rule.cel !== undefined) {
    const eq = rule.cel.match(/^assertion\.sub == "([^"]*)"$/); if (eq) return sub === eq[1];
    const sw = rule.cel.match(/^assertion\.sub\.startsWith\("([^"]*)"\)$/); if (sw) return sub.startsWith(sw[1]);
    throw new Error(`fake STS does not understand ${rule.cel}`);
  }
  return true; // a rule with no subject condition accepts every subject
}

const form = body => Object.fromEntries(new URLSearchParams(body));

/**
 * @param {{ jwks: () => Promise<object>, issuer: string }} dba DBA's workload JWKS and issuer
 * @returns {{ fetcher: Function, rules: object[], calls: object[], propagating: number }}
 *   rules: { provider, audience?, tenant?, client_id?, ...match }; `propagating` makes Entra answer
 *   AADSTS70021 that many times first; `delegations` ({ client: service account, scopes }) are the
 *   Workspace domain-wide delegations a super admin granted, and `signed` the JWTs IAM signed.
 */
export function fakeSts(dba) {
  const sts = { rules: [], calls: [], propagating: 0, minted: 0, delegations: [], signed: [] };
  async function check(provider, jwt, { audience, algs, where }) {
    let claims;
    try { ({ payload: claims } = await verifyJwt(jwt, await dba.jwks(), { issuer: dba.issuer, audience, algs })); }
    catch (error) { return { refused: error.message }; }
    const rule = sts.rules.find(r => r.provider === provider && (r.audience === undefined || r.audience === audience) && Object.entries(where ?? {}).every(([k, v]) => r[k] === undefined || r[k] === v) && matches(r, claims.sub));
    return rule ? { claims } : { refused: 'no_matching_rule' };
  }
  const token = prefix => `${prefix}-token-${++sts.minted}`;
  sts.fetcher = async (url, init = {}) => {
    const href = String(url);
    const body = typeof init.body === 'string' ? init.body : '';
    sts.calls.push({ url: href, method: init.method || 'GET' });
    if (href === 'https://sts.googleapis.com/v1/token') {
      const req = JSON.parse(body);
      const audience = req.audience.replace(/^\/\//, 'https://');
      const result = await check('google', req.subjectToken, { audience, algs: ['ES256', 'RS256'] });
      if (result.refused) return Response.json({ error: 'invalid_grant', error_description: `The given credential is rejected (${result.refused})` }, { status: 400 });
      return Response.json({ access_token: token('google-federated'), issued_token_type: 'urn:ietf:params:oauth:token-type:access_token', token_type: 'Bearer', expires_in: 3600 });
    }
    // Domain-wide delegation: IAM signs the delegation JWT for the federated principal (it holds
    // Token Creator on the service account), and Google's token endpoint trades it for a token
    // acting as the user, if a super admin granted the service account those scopes.
    const sign = href.match(/^https:\/\/iamcredentials\.googleapis\.com\/v1\/projects\/-\/serviceAccounts\/([^/:]+):signJwt$/);
    if (sign) {
      if (!/^Bearer google-federated-token-/.test(init.headers?.Authorization ?? '')) return Response.json({ error: { code: 401, status: 'UNAUTHENTICATED', message: 'no token' } }, { status: 401 });
      const payload = JSON.parse(JSON.parse(body).payload);
      const b = v => btoa(JSON.stringify(v)).replace(/=+$/, '').replace(/\+/g, '-').replace(/\//g, '_');
      sts.signed.push({ account: decodeURIComponent(sign[1]), payload });
      return Response.json({ keyId: 'k1', signedJwt: `${b({ alg: 'RS256', kid: 'k1', typ: 'JWT' })}.${b({ ...payload, signer: decodeURIComponent(sign[1]) })}.sig` });
    }
    if (href === 'https://oauth2.googleapis.com/token') {
      const f = form(body);
      if (f.grant_type !== 'urn:ietf:params:oauth:grant-type:jwt-bearer') return null;
      const claims = JSON.parse(atob(f.assertion.split('.')[1].replace(/-/g, '+').replace(/_/g, '/')));
      const grant = sts.delegations.find(d => d.client === claims.iss && claims.signer === claims.iss && claims.scope.split(' ').every(sc => d.scopes.includes(sc)));
      if (!grant || claims.aud !== 'https://oauth2.googleapis.com/token') return Response.json({ error: 'unauthorized_client', error_description: 'Client is unauthorized to retrieve access tokens using this method, or client not authorized for any of the scopes requested.' }, { status: 401 });
      return Response.json({ access_token: `${token('google-delegated')}-${claims.sub}`, token_type: 'Bearer', expires_in: 3599 });
    }
    if (href.startsWith('https://iamcredentials.googleapis.com/v1/projects/-/serviceAccounts/')) {
      if (!/^Bearer google-federated-token-/.test(init.headers?.Authorization ?? '')) return Response.json({ error: { code: 401, status: 'UNAUTHENTICATED', message: 'no token' } }, { status: 401 });
      return Response.json({ accessToken: token('google-sa'), expireTime: new Date(Date.now() + 3600000).toISOString() });
    }
    if (href.includes('-aiplatform.googleapis.com/')) return Response.json({ endpoints: [] });
    const entra = href.match(/^https:\/\/login\.microsoftonline\.com\/([^/]+)\/oauth2\/v2\.0\/token$/);
    if (entra) {
      const f = form(body);
      if (sts.propagating > 0) { sts.propagating--; return Response.json({ error: 'invalid_client', error_description: 'AADSTS70021: No matching federated identity record found for presented assertion.' }, { status: 400 }); }
      const result = await check('microsoft', f.client_assertion, { audience: 'api://AzureADTokenExchange', algs: ['RS256'], where: { tenant: entra[1], client_id: f.client_id } });
      if (result.refused) return Response.json({ error: 'invalid_client', error_description: `AADSTS70021: No matching federated identity record found for presented assertion (${result.refused}).` }, { status: 400 });
      return Response.json({ token_type: 'Bearer', expires_in: 3599, access_token: token('entra') });
    }
    if (href === 'https://management.azure.com/subscriptions?api-version=2022-12-01') return Response.json({ value: [] });
    if (href === 'https://api.anthropic.com/v1/oauth/token' || href === 'https://auth.openai.com/oauth/token') {
      const provider = href.includes('anthropic') ? 'anthropic' : 'openai';
      const f = form(body);
      const audience = provider === 'anthropic' ? 'https://api.anthropic.com' : `${dba.issuer}/openai`;
      const result = await check(provider, f.subject_token, { audience, algs: ['ES256'] });
      if (result.refused) return Response.json({ error: 'invalid_grant', error_description: result.refused }, { status: 400 });
      return Response.json({ access_token: token(provider), token_type: 'Bearer', expires_in: 3600 });
    }
    if (href.startsWith('https://api.anthropic.com/v1/models') || href === 'https://api.openai.com/v1/models') return Response.json({ data: [] });
    return null;
  };
  return sts;
}

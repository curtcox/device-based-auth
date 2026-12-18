/**
 * A fake cloudflare-sts broker (^oidc-broker-links) and the Cloudflare token-verify call behind
 * it. The broker follows the real one's contract: an RFC 8693 form at `<broker>/oauth/token`, the
 * subject token checked against a provider (issuer + audience), then a Cedar-like policy: `admit`
 * lists the subjects (exact, or a trailing `*`) its provider admits, and `profiles` maps each
 * profile to the subjects it is for. Refusals are 400 `invalid_request`, as the broker answers.
 */
import { verifyJwt } from '../../packages/verify/src/jwt.js';

const TOKEN_EXCHANGE = 'urn:ietf:params:oauth:grant-type:token-exchange';
const ACCOUNT = '0123456789abcdef0123456789abcdef';
const header = (init, name) => Object.entries(init.headers ?? {}).find(([k]) => k.toLowerCase() === name)?.[1] ?? '';
const allows = (patterns, sub) => patterns.some(p => p.endsWith('*') ? sub.startsWith(p.slice(0, -1)) : p === sub);

/**
 * @param {{ broker: string, issuer: string, jwks: () => Promise<object> }} options the broker's
 *   origin (also its provider's audience), and DBA's workload issuer and JWKS
 * @returns {{ fetcher: Function, admit: string[], profiles: Record<string, string[]>, requests: object[], minted: number }}
 *   `bucketOnly` lists profiles that hand out only R2 credentials (no access token).
 */
export function fakeCloudflareSts({ broker, issuer, jwks }) {
  const sts = { admit: [], profiles: {}, bucketOnly: [], requests: [], minted: 0, verified: [] };
  const refuse = description => Response.json({ error: 'invalid_request', error_description: description }, { status: 400 });
  sts.fetcher = async (url, init = {}) => {
    const href = String(url);
    if (href === `${broker}/oauth/token`) {
      if (init.method !== 'POST' || !/^application\/x-www-form-urlencoded/.test(header(init, 'content-type'))) return refuse('a form-encoded POST is required');
      const form = Object.fromEntries(new URLSearchParams(init.body));
      sts.requests.push(form);
      if (form.grant_type !== TOKEN_EXCHANGE) return Response.json({ error: 'unsupported_grant_type' }, { status: 400 });
      if (form.audience !== undefined || form.actor_token !== undefined) return refuse('audience and actor_token are not accepted');
      let claims;
      try { ({ payload: claims } = await verifyJwt(form.subject_token, await jwks(), { issuer, audience: broker, algs: ['RS256'] })); }
      catch (error) { return refuse(`invalid subject token: ${error.message}`); }
      if (!allows(sts.admit, claims.sub)) return refuse('no provider admits this token');
      const wanted = String(form.scope ?? '').split(' ').filter(Boolean);
      if (!wanted.length || !wanted.every(p => allows(sts.profiles[p] ?? [], claims.sub))) return Response.json({ error: 'invalid_scope', error_description: 'not permitted' }, { status: 400 });
      const id = ++sts.minted;
      if (wanted.every(p => sts.bucketOnly.includes(p))) return Response.json({ bucket: { access_key_id: `ak${id}` }, expires_in: 900, account_id: ACCOUNT, scope: wanted.join(' ') });
      return Response.json({ access_token: `cf-sts-token-${id}`, issued_token_type: 'urn:ietf:params:oauth:token-type:access_token', token_type: 'Bearer', expires_in: 900, expires_at: new Date(Date.now() + 900000).toISOString(), token_id: `tok${id}`, account_id: ACCOUNT, scope: wanted.join(' ') });
    }
    const verify = href.match(/^https:\/\/api\.cloudflare\.com\/client\/v4\/(?:accounts\/([0-9a-f]{32})|user)\/tokens\/verify$/);
    if (verify) {
      const auth = header(init, 'authorization');
      sts.verified.push({ account: verify[1] ?? null, auth });
      if (!/^Bearer cf-sts-token-\d+$/.test(auth)) return Response.json({ success: false, errors: [{ code: 1000, message: 'Invalid API Token' }] }, { status: 401 });
      return Response.json({ success: true, result: { id: 'tok', status: 'active' } });
    }
    return null;
  };
  return sts;
}

export const FAKE_CLOUDFLARE_ACCOUNT = ACCOUNT;

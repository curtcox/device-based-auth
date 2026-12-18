/**
 * OIDC broker links (^oidc-broker-links, done/cloudflare_stripe_links.md option 2): a token
 * service the owner runs, such as cloudflare-sts, trusts devicebasedauth.org's workload issuer and
 * trades a five-minute workload JWT for a short-lived vendor token. DBA holds no vendor secret: the
 * broker does, in the owner's own account. One link is one broker and one set of its profiles
 * (`scope`), handed out as the operation `token`.
 *
 * The exchange is RFC 8693, form-encoded, at `<broker>/oauth/token`, with the JWT as a
 * `urn:ietf:params:oauth:token-type:jwt` subject token and `aud` the broker's URL. The
 * broker verifies RS256 only (its README), so links sign with the workload issuer's RSA key. Its
 * policy must admit exactly this link's subject: the weekly negative probe sends a random subject
 * with the same audience and refuses the link if the broker accepts it.
 */
import { assert } from '../../utils/errors.js';
import { postForm, vendorJson, lifetimeOf, VendorError, TOKEN_EXCHANGE, JWT_TOKEN_TYPE, ACCESS_TOKEN_TYPE } from './http.js';

const PROFILE = /^[A-Za-z0-9._:/@-]{1,128}$/;
const TTL = /^[1-9][0-9]{0,3}[smh]$/;
const LOCAL_HOST = host => host === 'localhost' || host.endsWith('.localhost') || host === '127.0.0.1';
const IP_LITERAL = host => /^[0-9.]+$/.test(host) || host.startsWith('[');

/** The broker's origin: https, a host name (no address, credentials, port or path). Local development also takes http://localhost. */
function cleanBroker(value, env) {
  let u; try { u = new URL(String(value ?? '')); } catch { assert(false, 'invalid_link', 'target.broker must be the broker\'s URL, such as https://cloudflare-sts-api.example.workers.dev'); }
  const local = env?.ENVIRONMENT === 'local' && LOCAL_HOST(u.hostname);
  assert(u.protocol === 'https:' || (local && u.protocol === 'http:'), 'invalid_link', 'target.broker must use https');
  assert(!u.username && !u.password && !u.search && !u.hash && (u.pathname === '/' || u.pathname === ''), 'invalid_link', 'target.broker is an origin only: no path, query, fragment or credentials');
  assert(local || (!u.port && !IP_LITERAL(u.hostname) && u.hostname.includes('.')), 'invalid_link', 'target.broker must be a public host name on the default port');
  return u.origin;
}

export default {
  provider: 'oidc_broker', alg: 'RS256', kinds: ['api'], flag: 'oidc_broker_links',
  operations: { token: { kind: 'api' } },
  probePolicy: { weekly: true },

  cleanTarget(body, env) {
    const t = body.target ?? {};
    const broker = cleanBroker(t.broker, env);
    const profiles = typeof t.scope === 'string' ? t.scope.split(/\s+/).filter(Boolean) : [];
    assert(profiles.length >= 1 && profiles.length <= 8 && profiles.every(p => PROFILE.test(p)), 'invalid_link', 'target.scope must name 1–8 of the broker\'s profiles, space-separated');
    assert(t.ttl === undefined || TTL.test(String(t.ttl)), 'invalid_link', 'target.ttl must be a lifetime such as 15m or 1h');
    assert(t.verify === undefined || ['cloudflare', 'none'].includes(t.verify), 'invalid_link', 'target.verify must be cloudflare (check the token with Cloudflare) or none');
    return { broker, scope: [...new Set(profiles)].join(' '), ...(t.ttl ? { ttl: String(t.ttl) } : {}), verify: t.verify ?? 'cloudflare' };
  },

  /** The broker's own URL: what its provider entry names as `audience`, so no other relying party's token is accepted. */
  audience(link) { return link.target.broker; },

  async exchange(jwt, link, { fetcher, now = Date.now() }) {
    const answer = await postForm(fetcher, `${link.target.broker}/oauth/token`, {
      grant_type: TOKEN_EXCHANGE, subject_token: jwt, subject_token_type: JWT_TOKEN_TYPE, requested_token_type: ACCESS_TOKEN_TYPE,
      scope: link.target.scope, ttl: link.target.ttl
    });
    // A profile with only R2 credentials or an Access service token has no bearer token to hand out.
    if (typeof answer.access_token !== 'string' || !answer.access_token) throw new VendorError(502, 'no_access_token', 'The broker issued no access token for these profiles (only R2 credentials or an Access service token, which links do not hand out)');
    return { access_token: answer.access_token, expires_in: lifetimeOf(answer, now), ...(typeof answer.account_id === 'string' ? { account_id: answer.account_id } : {}) };
  },

  /** A harmless check that the token works: Cloudflare's token verify for the account the broker named. */
  async verifyCall(token, link, { fetcher }) {
    if (link.target.verify !== 'cloudflare') return;
    const path = token.account_id && /^[0-9a-f]{32}$/.test(token.account_id) ? `accounts/${token.account_id}/tokens/verify` : 'user/tokens/verify';
    await vendorJson(fetcher, `https://api.cloudflare.com/client/v4/${path}`, { headers: { Authorization: `Bearer ${token.access_token}` } });
  },

  setupSnippets(link, { issuer, subject, audience }) {
    const profile = link.target.scope.split(' ')[0];
    return {
      config: [
        '# config.toml (cloudflare-sts): trust devicebasedauth.org\'s workload issuer',
        '[[providers]]', 'name     = "org.devicebasedauth"', `issuer   = "${issuer}"`, `audience = "${audience}"`,
        '', `# and each profile this link asks for (${link.target.scope}) names provider = "org.devicebasedauth"`
      ].join('\n'),
      policy: [
        '// policy.cedar: admit only this link\'s subject, and give it its profile',
        '@id("admit-devicebasedauth")',
        'permit (principal, action == Admit::Action::"org.devicebasedauth", resource)',
        `when { context.sub == "${subject}" };`,
        '',
        `@id("dba-link-${link.id}")`,
        `permit (principal, action == Profile::Action::"${profile}", resource)`,
        `when { context.sub == "${subject}" };`
      ].join('\n')
    };
  }
};

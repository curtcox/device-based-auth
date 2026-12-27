/**
 * DBA's OAuth app at Claude (Claude Platform OAuth, beta), shared by "Link Claude"
 * (identity-signin.js) and Linked billing (claude-linked-billing.js). The addresses are the ones in
 * https://platform.claude.com/docs/en/manage-claude/oauth-apps/endpoints-and-parameters: the
 * endpoints are on auth.claude.com, while the issuer that ID tokens and callbacks name is not.
 */
import { mintWorkloadJwt, operatorSubject, workloadIssuerConfigured } from './workload-issuer.js';

export const CLAUDE_ISSUER = 'https://identity.anthropic.com/users';
/** The app's "Expected audience", unless ANTHROPIC_OAUTH_AUDIENCE gives the one its page shows. */
export const CLAUDE_AUDIENCE = 'https://auth.claude.com';
export const CLAUDE_OAUTH = Object.freeze({
  authorize: 'https://auth.claude.com/oauth/authorize',
  par: 'https://auth.claude.com/v1/oauth/par',
  token: 'https://auth.claude.com/v1/oauth/token',
  revoke: 'https://auth.claude.com/v1/oauth/revoke'
});

/** Can DBA authenticate as its Claude app: by the app's client secret, or by its own workload keys? */
export const claudeAppConfigured = env => Boolean(env.ANTHROPIC_OAUTH_CLIENT_ID && (env.ANTHROPIC_OAUTH_CLIENT_SECRET || workloadIssuerConfigured(env)));

/** The body members that authenticate DBA's app at Claude's PAR, token and revocation endpoints. */
export async function claudeClientAuth(env, now = Date.now()) {
  const client_id = env.ANTHROPIC_OAUTH_CLIENT_ID;
  if (env.ANTHROPIC_OAUTH_CLIENT_SECRET) return { client_id, client_secret: env.ANTHROPIC_OAUTH_CLIENT_SECRET };
  return {
    client_id, client_assertion_type: 'urn:ietf:params:oauth:client-assertion-type:jwt-bearer',
    client_assertion: await mintWorkloadJwt(env, { sub: operatorSubject('anthropic'), aud: env.ANTHROPIC_OAUTH_AUDIENCE || CLAUDE_AUDIENCE, alg: 'ES256', now })
  };
}

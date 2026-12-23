// Fails the deploy before anything changes when a required secret is missing or malformed.
// deploymentProblems() is tested in scripts/check-deployment-secrets.test.js.
import { problemReportSettings } from '../src/services/problem-reports.js';

const required = ['CLOUDFLARE_API_TOKEN', 'CLOUDFLARE_ACCOUNT_ID', 'ISSUER_KEYS', 'TOKEN_SIGNING_KEY', 'OPERATOR_ACCOUNT'];
// Clerk is an optional sign-in provider (PRINCIPLES.md §9.2, src/providers/sign-in/): all of it or none.
const clerk = ['CLERK_SECRET_KEY', 'CLERK_PUBLISHABLE_KEY', 'CLERK_WEBHOOK_SECRET'];

/**
 * Parse a JSON secret and let `check(value, problems)` add to its problems. Unreadable JSON, or a
 * value the check cannot read, adds "is not JSON" after whatever the check found first.
 */
function jsonProblems(name, text, check) {
  const problems = [];
  try { check(JSON.parse(text), problems); } catch { problems.push(`${name} is not JSON`); }
  return problems;
}

/** Every name in `names` that is unset, once any of them is set: a configuration that is all or nothing. */
const allOrNone = (env, names, why) => names.some(name => env[name]) ? names.filter(name => !env[name]).map(name => `${name} is not set (${why})`) : [];

const isLocal = k => k.kid?.startsWith('local-');

// Security email (task S8, D9) is optional, but half a configuration would silently send nothing.
const EMAIL = ['EMAIL_PROVIDER', 'SES_REGION', 'EMAIL_FROM', 'SES_ACCESS_KEY_ID', 'SES_SECRET_ACCESS_KEY'];

/** The checks, in the order their problems are listed. */
const CHECKS = [
  env => required.filter(name => !env[name]).map(name => `${name} is not set`),
  env => allOrNone(env, clerk, `Clerk sign-in needs all of ${clerk.join(', ')}, or none`),
  // The operator is an account like any other: a DBA account (acct_…) or a Clerk user (user_…).
  env => env.OPERATOR_ACCOUNT && !/^(acct|user)_[A-Za-z0-9]{1,64}$/.test(env.OPERATOR_ACCOUNT) ? ['OPERATOR_ACCOUNT must be a devicebasedauth.org account id (acct_…) or a Clerk user id (user_…)'] : [],
  env => env.OPERATOR_ACCOUNT?.startsWith('user_') && !env.CLERK_SECRET_KEY ? ['OPERATOR_ACCOUNT is a Clerk user, but Clerk sign-in is not configured'] : [],
  // Money lives in tally. Until TALLY_KEY is set paid work fails closed (503), so it is optional,
  // but a key for another service would be refused by tally on every call.
  env => env.TALLY_KEY && !/^tly_dba_[A-Za-z0-9_-]+$/.test(env.TALLY_KEY) ? ['TALLY_KEY must be a tally service key for dba (tly_dba_…)'] : [],
  env => jsonProblems('ISSUER_KEYS', env.ISSUER_KEYS || '[]', (keys, problems) => {
    if (!Array.isArray(keys) || !keys.some(k => !k.retired && !k.withdrawn && k.jwk?.crv === 'P-256' && k.jwk?.d)) problems.push('ISSUER_KEYS needs an active P-256 private JWK');
    if (keys.some(isLocal)) problems.push('ISSUER_KEYS contains the local development key');
  }),
  env => env.PUSH_VAPID_KEY ? jsonProblems('PUSH_VAPID_KEY', env.PUSH_VAPID_KEY, (k, problems) => { if (k.crv !== 'P-256' || !k.d || !k.x || !k.y) problems.push('PUSH_VAPID_KEY must be a private P-256 JWK'); }) : [],
  env => env.GATE_SEALING_KEYS ? jsonProblems('GATE_SEALING_KEYS', env.GATE_SEALING_KEYS, (keys, problems) => {
    if (!Array.isArray(keys) || !keys.length || keys.some(k => typeof k.kid !== 'string' || Buffer.from(String(k.key), 'base64').length !== 32)) problems.push('GATE_SEALING_KEYS must be a JSON list of { kid, key: 32 bytes base64 }');
    if (keys.some(isLocal)) problems.push('GATE_SEALING_KEYS contains the local development key');
  }) : [],
  env => [
    ...allOrNone(env, EMAIL, `security email needs all of ${EMAIL.join(', ')}`),
    ...(env.EMAIL_PROVIDER && env.EMAIL_PROVIDER !== 'ses' ? ['EMAIL_PROVIDER must be "ses"'] : [])
  ],
  env => env.PROBLEM_REPORTS && !problemReportSettings(env.PROBLEM_REPORTS) ? ['PROBLEM_REPORTS must be { topic, key, days } with only the public part of the key (docs/ops/deployment.md §7a)'] : [],
  env => (env.TOKEN_SIGNING_KEY || '').length < 32 ? ['TOKEN_SIGNING_KEY must be at least 32 characters'] : []
];

/** Everything wrong with the deploy environment `env`, as lines; empty when it is fine. */
export function deploymentProblems(env) {
  return CHECKS.flatMap(check => check(env));
}

if (import.meta.url === `file://${process.argv[1]}`) {
  const problems = deploymentProblems(process.env);
  if (problems.length) { console.error(problems.join('\n')); process.exit(1); }
  console.log('deployment secrets present');
}

// Fails the deploy before anything changes when a required secret is missing or malformed.
// deploymentProblems() is tested in scripts/check-deployment-secrets.test.js.
const required = ['CLOUDFLARE_API_TOKEN', 'CLOUDFLARE_ACCOUNT_ID', 'ISSUER_KEYS', 'TOKEN_SIGNING_KEY', 'OPERATOR_ACCOUNT'];
// Clerk is an optional sign-in provider (PRINCIPLES.md §9.2, src/providers/sign-in/): all of it or none.
const clerk = ['CLERK_SECRET_KEY', 'CLERK_PUBLISHABLE_KEY', 'CLERK_WEBHOOK_SECRET'];

/** Everything wrong with the deploy environment `env`, as lines; empty when it is fine. */
export function deploymentProblems(env) {
  const problems = required.filter(name => !env[name]).map(name => `${name} is not set`);
  if (clerk.some(name => env[name])) for (const name of clerk) if (!env[name]) problems.push(`${name} is not set (Clerk sign-in needs all of ${clerk.join(', ')}, or none)`);
  // The operator is an account like any other: a DBA account (acct_…) or a Clerk user (user_…).
  if (env.OPERATOR_ACCOUNT && !/^(acct|user)_[A-Za-z0-9]{1,64}$/.test(env.OPERATOR_ACCOUNT)) problems.push('OPERATOR_ACCOUNT must be a devicebasedauth.org account id (acct_…) or a Clerk user id (user_…)');
  if (env.OPERATOR_ACCOUNT?.startsWith('user_') && !env.CLERK_SECRET_KEY) problems.push('OPERATOR_ACCOUNT is a Clerk user, but Clerk sign-in is not configured');
  // Money lives in tally. Until TALLY_KEY is set paid work fails closed (503), so it is optional,
  // but a key for another service would be refused by tally on every call.
  if (env.TALLY_KEY && !/^tly_dba_[A-Za-z0-9_-]+$/.test(env.TALLY_KEY)) problems.push('TALLY_KEY must be a tally service key for dba (tly_dba_…)');
  try {
    const keys = JSON.parse(env.ISSUER_KEYS || '[]');
    if (!Array.isArray(keys) || !keys.some(k => !k.retired && !k.withdrawn && k.jwk?.crv === 'P-256' && k.jwk?.d)) problems.push('ISSUER_KEYS needs an active P-256 private JWK');
    if (keys.some(k => k.kid?.startsWith('local-'))) problems.push('ISSUER_KEYS contains the local development key');
  } catch { problems.push('ISSUER_KEYS is not JSON'); }
  if (env.PUSH_VAPID_KEY) {
    try { const k = JSON.parse(env.PUSH_VAPID_KEY); if (k.crv !== 'P-256' || !k.d || !k.x || !k.y) problems.push('PUSH_VAPID_KEY must be a private P-256 JWK'); } catch { problems.push('PUSH_VAPID_KEY is not JSON'); }
  }
  if (env.GATE_SEALING_KEYS) {
    try {
      const keys = JSON.parse(env.GATE_SEALING_KEYS);
      if (!Array.isArray(keys) || !keys.length || keys.some(k => typeof k.kid !== 'string' || Buffer.from(String(k.key), 'base64').length !== 32)) problems.push('GATE_SEALING_KEYS must be a JSON list of { kid, key: 32 bytes base64 }');
      if (keys.some(k => k.kid?.startsWith('local-'))) problems.push('GATE_SEALING_KEYS contains the local development key');
    } catch { problems.push('GATE_SEALING_KEYS is not JSON'); }
  }
  // Security email (task S8, D9) is optional, but half a configuration would silently send nothing.
  const email = ['EMAIL_PROVIDER', 'SES_REGION', 'EMAIL_FROM', 'SES_ACCESS_KEY_ID', 'SES_SECRET_ACCESS_KEY'];
  if (email.some(name => env[name])) {
    for (const name of email) if (!env[name]) problems.push(`${name} is not set (security email needs all of ${email.join(', ')})`);
    if (env.EMAIL_PROVIDER && env.EMAIL_PROVIDER !== 'ses') problems.push('EMAIL_PROVIDER must be "ses"');
  }
  if ((env.TOKEN_SIGNING_KEY || '').length < 32) problems.push('TOKEN_SIGNING_KEY must be at least 32 characters');
  return problems;
}

if (import.meta.url === `file://${process.argv[1]}`) {
  const problems = deploymentProblems(process.env);
  if (problems.length) { console.error(problems.join('\n')); process.exit(1); }
  console.log('deployment secrets present');
}

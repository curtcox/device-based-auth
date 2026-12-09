// Fails the deploy before anything changes when a required secret is missing or malformed.
const required = ['CLOUDFLARE_API_TOKEN', 'CLOUDFLARE_ACCOUNT_ID', 'ISSUER_KEYS', 'TOKEN_SIGNING_KEY', 'CLERK_SECRET_KEY', 'CLERK_PUBLISHABLE_KEY', 'CLERK_WEBHOOK_SECRET', 'OPERATOR_ACCOUNT'];
const missing = required.filter(name => !process.env[name]);
const problems = missing.map(name => `${name} is not set`);
// Money lives in tally. Until TALLY_KEY is set paid work fails closed (503), so it is optional,
// but a key for another service would be refused by tally on every call.
if (process.env.TALLY_KEY && !/^tly_dba_[A-Za-z0-9_-]+$/.test(process.env.TALLY_KEY)) problems.push('TALLY_KEY must be a tally service key for dba (tly_dba_…)');
try {
  const keys = JSON.parse(process.env.ISSUER_KEYS || '[]');
  if (!Array.isArray(keys) || !keys.some(k => !k.retired && !k.withdrawn && k.jwk?.crv === 'P-256' && k.jwk?.d)) problems.push('ISSUER_KEYS needs an active P-256 private JWK');
  if (keys.some(k => k.kid?.startsWith('local-'))) problems.push('ISSUER_KEYS contains the local development key');
} catch { problems.push('ISSUER_KEYS is not JSON'); }
if (process.env.PUSH_VAPID_KEY) {
  try { const k = JSON.parse(process.env.PUSH_VAPID_KEY); if (k.crv !== 'P-256' || !k.d || !k.x || !k.y) problems.push('PUSH_VAPID_KEY must be a private P-256 JWK'); } catch { problems.push('PUSH_VAPID_KEY is not JSON'); }
}
if (process.env.GATE_SEALING_KEYS) {
  try {
    const keys = JSON.parse(process.env.GATE_SEALING_KEYS);
    if (!Array.isArray(keys) || !keys.length || keys.some(k => typeof k.kid !== 'string' || Buffer.from(String(k.key), 'base64').length !== 32)) problems.push('GATE_SEALING_KEYS must be a JSON list of { kid, key: 32 bytes base64 }');
    if (keys.some(k => k.kid?.startsWith('local-'))) problems.push('GATE_SEALING_KEYS contains the local development key');
  } catch { problems.push('GATE_SEALING_KEYS is not JSON'); }
}
// Security email (STATUS S8, D9) is optional, but half a configuration would silently send nothing.
const email = ['EMAIL_PROVIDER', 'SES_REGION', 'EMAIL_FROM', 'SES_ACCESS_KEY_ID', 'SES_SECRET_ACCESS_KEY'];
if (email.some(name => process.env[name])) {
  for (const name of email) if (!process.env[name]) problems.push(`${name} is not set (security email needs all of ${email.join(', ')})`);
  if (process.env.EMAIL_PROVIDER && process.env.EMAIL_PROVIDER !== 'ses') problems.push('EMAIL_PROVIDER must be "ses"');
}
if ((process.env.TOKEN_SIGNING_KEY || '').length < 32) problems.push('TOKEN_SIGNING_KEY must be at least 32 characters');
if (problems.length) { console.error(problems.join('\n')); process.exit(1); }
console.log('deployment secrets present');

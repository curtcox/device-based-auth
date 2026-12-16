// Pushes Worker secrets from the deploy environment with `wrangler secret bulk` (values never printed).
import { spawnSync } from 'node:child_process';
import { resolveNamespaces } from './do-namespaces.mjs';
const names = ['ISSUER_KEYS', 'TOKEN_SIGNING_KEY', 'CLERK_SECRET_KEY', 'CLERK_PUBLISHABLE_KEY', 'CLERK_WEBHOOK_SECRET', 'TALLY_KEY', 'OPERATOR_ACCOUNT', 'CLOUDFLARE_ANALYTICS_TOKEN', 'CLOUDFLARE_ACCOUNT_ID', 'COST_SAFETY_DO_NAMESPACES', 'COST_SAFETY_HARD_STOP', 'LAUNCH_APPROVED', 'DORMANT_CLOSURE', 'ALERT_WEBHOOK_URL', 'PUSH_VAPID_KEY', 'GATE_SEALING_KEYS', 'WORKLOAD_KEYS', 'PROVIDER_FLAGS', 'EMAIL_PROVIDER', 'SES_REGION', 'EMAIL_FROM', 'SES_ACCESS_KEY_ID', 'SES_SECRET_ACCESS_KEY'];
// Runs after the deploy, which creates the namespaces. A failed lookup keeps the hand-set variable
// (or, without one, the value already on the Worker) and says so, rather than failing a live deploy.
try {
  process.env.COST_SAFETY_DO_NAMESPACES = await resolveNamespaces({ accountId: process.env.CLOUDFLARE_ACCOUNT_ID, token: process.env.CLOUDFLARE_API_TOKEN });
  console.log(`cost monitor counts ${process.env.COST_SAFETY_DO_NAMESPACES.split(',').length} Durable Object namespaces`);
} catch (error) {
  console.log(`::warning::${error.message}; the cost monitor keeps its earlier namespace list and may undercount`);
}
const secrets = Object.fromEntries(names.filter(n => process.env[n]).map(n => [n, process.env[n]]));
const result = spawnSync('npx', ['wrangler', 'secret', 'bulk'], { input: JSON.stringify(secrets), stdio: ['pipe', 'inherit', 'inherit'] });
process.exit(result.status ?? 1);

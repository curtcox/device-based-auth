import { it, expect } from 'vitest';
import { deploymentProblems } from './check-deployment-secrets.mjs';

const issuerKeys = JSON.stringify([{ kid: 'dba-2026-12', jwk: { kty: 'EC', crv: 'P-256', x: 'x', y: 'y', d: 'd' } }]);
const base = { CLOUDFLARE_API_TOKEN: 't', CLOUDFLARE_ACCOUNT_ID: 'a', ISSUER_KEYS: issuerKeys, TOKEN_SIGNING_KEY: 'k'.repeat(48), OPERATOR_ACCOUNT: 'acct_ABCDEFGHIJKLMNOPQRSTUVWXYZ' };
const clerk = { CLERK_SECRET_KEY: 'sk', CLERK_PUBLISHABLE_KEY: 'pk', CLERK_WEBHOOK_SECRET: 'wh' };

it('deploys without Clerk, with a DBA operator account (^clerk-optional, PRINCIPLES.md §9.2)', () => {
  expect(deploymentProblems(base)).toEqual([]);
});

it('takes Clerk whole or not at all, and a Clerk operator only with Clerk', () => {
  expect(deploymentProblems({ ...base, ...clerk, OPERATOR_ACCOUNT: 'user_2abc' })).toEqual([]);
  expect(deploymentProblems({ ...base, CLERK_SECRET_KEY: 'sk' }).join('\n')).toMatch(/CLERK_PUBLISHABLE_KEY is not set.*\n.*CLERK_WEBHOOK_SECRET is not set/);
  expect(deploymentProblems({ ...base, OPERATOR_ACCOUNT: 'user_2abc' })).toEqual(['OPERATOR_ACCOUNT is a Clerk user, but Clerk sign-in is not configured']);
});

it('refuses operator ids that are neither, and the other malformed secrets', () => {
  expect(deploymentProblems({ ...base, OPERATOR_ACCOUNT: 'operator' })[0]).toMatch(/OPERATOR_ACCOUNT must be/);
  expect(deploymentProblems({ ...base, ISSUER_KEYS: '[{"kid":"local-1"}]' })).toEqual(expect.arrayContaining(['ISSUER_KEYS contains the local development key']));
  expect(deploymentProblems({ ...base, TALLY_KEY: 'tly_cronly_x' })).toEqual(['TALLY_KEY must be a tally service key for dba (tly_dba_…)']);
});

import { beforeEach, describe, expect, it } from 'vitest';
import { call, ORIGIN, requestToken } from '../test-utils/env.js';
import { costHarness, later, within } from '../test-utils/cost-harness.js';
import { sha256b64u } from '../packages/verify/src/index.js';
import { clearCimdCache } from './auth/cimd.js';

// Trusting an issuer of ID-JAGs is a trust_change (src/utils/cost-policy.js), by hand or by Claude's
// setup, which also forgets the issuers trusted before (^ema-checklist).
const h = costHarness();
const CLAUDE = 'https://claude.ai/oauth/mcp-oauth-client-metadata';
const CALLBACK = 'https://claude.ai/api/mcp/auth_callback';
const verifier = 'v'.repeat(50);
// The charge receipt, ledger entry and audit row are eventually compacted.
const COMPACTED = 3;
// Forgetting an issuer is free later on: its row here and its claim in the registry.
const FORGOTTEN = 2;
let env; let added;

beforeEach(() => { ({ env } = h); added = 0; clearCimdCache(); env.CIMD_FETCH = async () => Response.json({ client_id: CLAUDE, redirect_uris: [CALLBACK] }); });

const trust = () => call(env, 'POST', '/api/v1/assertion-issuers', { auth: 'alice', body: { issuer: `https://idp${added++}.example.com` } });

async function setupToken() {
  const approved = await call(env, 'POST', '/oauth/authorize', { auth: 'alice', body: { client_id: CLAUDE, redirect_uri: CALLBACK, response_type: 'code', code_challenge: await sha256b64u(verifier), code_challenge_method: 'S256', state: 's', resource: `${ORIGIN}/mcp`, approve: true, scope: 'ema_issuer:manage' } });
  return (await requestToken(env, { grant_type: 'authorization_code', code: new URL(approved.body.redirect).searchParams.get('code'), client_id: CLAUDE, redirect_uri: CALLBACK, code_verifier: verifier, resource: `${ORIGIN}/mcp` })).body.access_token;
}

describe.each([15, 31])('trusting an issuer fits trust_change (January %i)', day => {
  beforeEach(() => { h.t = Date.UTC(2026, 0, day, 12); });

  it('by hand, with forgetting it again', async () => {
    const got = await h.measured(trust);
    expect(got.result.status).toBe(200);
    within('trust_change', got, later(1, COMPACTED + FORGOTTEN));
  });

  it.each([1, 5])('by Claude’s setup, in place of %i that paid to be forgotten', async before => {
    for (let i = 0; i < before; i++) expect((await trust()).status).toBe(200);
    const auth = `Bearer ${await setupToken()}`;
    h.m.reset();
    const result = await call(env, 'PUT', '/api/v1/ema/issuer', { auth, body: { ema_issuer: 'https://identity.anthropic.com/issuers/acme' } });
    expect(result.body.replaced).toHaveLength(before);
    within('trust_change', { ...h.m.read(), result }, later(0, COMPACTED - before * FORGOTTEN));
  });
});
